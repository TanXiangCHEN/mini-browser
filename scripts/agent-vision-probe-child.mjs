/**
 * P2 · 视觉兜底真机探针（Electron 子进程）
 *
 * 目的：在真实 Electron WebContents 上一次验清三件事——
 *   1. wc.capturePage() 能否稳定出图（headless 的 Page.screencastFrame 不是这条通道）；
 *   2. wc.debugger 的 Input.dispatchMouseEvent 坐标点击是否真的触发页面事件；
 *   3. 截图像素坐标 → CDP CSS 坐标的缩放换算（DPI / zoom）是否正确。
 *
 * 支持 AX_V_PICK="x,y"（图像像素坐标）：传入时按缩放比换算后点击，用于验证
 * 「模型看图给坐标 → 坐标点击 → 回读」闭环；不传则用页面真值坐标校验通道。
 * 隔离临时 file:// 页，不加载 main.mjs、不开 bridge、不碰用户文件。
 */
import { app, BrowserWindow } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const UD = process.env.AX_V_UD;
const PICK = process.env.AX_V_PICK || '';
const log = (m) => console.log('[vision-probe] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function testPage() {
  return (
    '<!doctype html><meta charset="utf-8"><title>视觉兜底真机探针</title>' +
    '<style>html,body{margin:0;padding:0;background:#eef2f7;font-family:sans-serif;overflow:hidden}' +
    '#target{position:absolute;left:120px;top:180px;width:200px;height:56px;' +
    'background:#e74c3c;color:#fff;font-size:19px;border:0;cursor:pointer}' +
    '#other{position:absolute;left:420px;top:340px;width:160px;height:46px;background:#2c7be5;color:#fff;border:0}' +
    '#out{position:absolute;left:40px;top:460px;font-size:24px;color:#123}</style>' +
    '<button id="target" onclick="document.getElementById(\'out\').textContent=\'TARGET_CLICKED\'">' +
    '点这里（红色）</button>' +
    '<button id="other" onclick="document.getElementById(\'out\').textContent=\'WRONG_CLICK\'">蓝色干扰项</button>' +
    '<div id="out">init</div>'
  );
}

/** 在页面里叠一层只读网格：标出 CSS 像素坐标，pointer-events:none 不影响点击 */
function gridScript() {
  return `(() => {
    const o = document.createElement('div');
    o.id = '__vision_grid';
    o.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;pointer-events:none;z-index:99999';
    let h = '';
    for (let x = 0; x < innerWidth; x += 50) {
      h += '<div style="position:absolute;left:' + x + 'px;top:0;width:1px;height:100%;background:rgba(220,30,30,.28)"></div>';
      h += '<span style="position:absolute;left:' + (x + 2) + 'px;top:2px;color:#d00;font:11px monospace;background:#fff9">' + x + '</span>';
    }
    for (let y = 0; y < innerHeight; y += 50) {
      h += '<div style="position:absolute;left:0;top:' + y + 'px;width:100%;height:1px;background:rgba(220,30,30,.28)"></div>';
      h += '<span style="position:absolute;left:2px;top:' + (y + 2) + 'px;color:#d00;font:11px monospace;background:#fff9">' + y + '</span>';
    }
    o.innerHTML = h;
    document.body.appendChild(o);
    return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio };
  })()`;
}

async function capturePng(wc, file) {
  let last = null;
  for (let i = 0; i < 4; i++) {
    try {
      await wc.executeJavaScript(
        'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
      );
      const img = await wc.capturePage();
      const png = img.toPNG();
      if (!png || png.length < 1000) throw new Error('截图为空或过小：' + (png ? png.length : 0));
      writeFileSync(file, png);
      return { size: img.getSize(), bytes: png.length };
    } catch (e) {
      last = e;
      log('capturePage 第 ' + (i + 1) + ' 次失败：' + (e?.message || e));
      await sleep(200 + i * 200);
    }
  }
  throw last || new Error('截图失败');
}

async function main() {
  const page = join(UD, 'page.html');
  writeFileSync(page, testPage(), 'utf8');

  const win = new BrowserWindow({
    width: 860,
    height: 620,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const wc = win.webContents;
  const ev = { electron: process.versions.electron, chromium: process.versions.chrome, checks: {} };

  try {
    await wc.loadURL(pathToFileURL(page).href);
    await Promise.race([
      wc.executeJavaScript(
        'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), { once: true }); })',
      ),
      sleep(5000),
    ]);

    const grid = await wc.executeJavaScript(gridScript());
    const shot = await capturePng(wc, join(UD, 'annotated.png'));
    const truth = await wc.executeJavaScript(
      "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()",
    );
    const zoom = wc.getZoomFactor();
    const scale = Number((shot.size.width / grid.w).toFixed(4));
    ev.geometry = {
      css: { w: grid.w, h: grid.h },
      image: { w: shot.size.width, h: shot.size.height },
      dpr: grid.dpr,
      zoom,
      scaleX: scale,
      scaleY: Number((shot.size.height / grid.h).toFixed(4)),
      pngBytes: shot.bytes,
      truthCss: truth,
      truthImage: { x: Math.round(truth.x * scale), y: Math.round(truth.y * scale) },
    };
    log(
      '几何：CSS ' +
        grid.w +
        'x' +
        grid.h +
        ' → 图像 ' +
        shot.size.width +
        'x' +
        shot.size.height +
        '（scale=' +
        scale +
        ', dpr=' +
        grid.dpr +
        ', zoom=' +
        zoom +
        '）',
    );
    log(
      '目标真值：CSS ' +
        JSON.stringify(truth) +
        ' / 图像 ' +
        JSON.stringify(ev.geometry.truthImage),
    );

    // ③ 通过 wc.debugger 发真实 CDP 坐标点击（不是 DOM 的 el.click()）
    const attachedBefore = !!(wc.debugger.isAttached && wc.debugger.isAttached());
    if (!attachedBefore && wc.debugger.attach) wc.debugger.attach('1.3');
    const attached = !!(wc.debugger.isAttached && wc.debugger.isAttached());
    ev.debugger = { attachedBefore, attached: attached };

    let point;
    let source;
    if (/^\d+(\.\d+)?\s*,\s*\d+(\.\d+)?$/.test(PICK.trim())) {
      const [px, py] = PICK.split(',').map((n) => Number(n.trim()));
      point = { x: px / scale, y: py / scale };
      source = 'model-pick(image)';
      ev.pick = { image: { x: px, y: py }, css: point };
      log(
        '模型选点：图像 ' +
          px +
          ',' +
          py +
          ' → CSS ' +
          point.x.toFixed(1) +
          ',' +
          point.y.toFixed(1),
      );
    } else {
      point = truth;
      source = 'ground-truth(css)';
      ev.pick = { image: ev.geometry.truthImage, css: point };
    }

    const clickAt = async (p) => {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: p.x,
        y: p.y,
        button: 'none',
        buttons: 0,
      });
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: p.x,
        y: p.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: p.x,
        y: p.y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
    };
    await clickAt(point);
    await sleep(250);
    const out = await wc.executeJavaScript("document.getElementById('out').textContent");
    ev.click = { source, point, readback: out };
    log(source + ' → 回读 out=' + out);

    ev.checks = {
      screenshotNonEmpty: shot.bytes > 1000 && shot.size.width > 0,
      scaleMeasured: scale > 0 && Number.isFinite(scale),
      debuggerAttachable: attached === true,
      coordinateClickWorks: out === 'TARGET_CLICKED' || (!!PICK && out === 'TARGET_CLICKED'),
      noWrongClick: out !== 'WRONG_CLICK',
    };
    if (PICK) ev.checks.modelPickRoundTrip = out === 'TARGET_CLICKED';
  } catch (e) {
    ev.error = String(e?.stack || e?.message || e);
    log('FAIL ' + ev.error);
    ev.checks = { ...ev.checks, noException: false };
  }

  writeFileSync(join(UD, 'vision-evidence.json'), JSON.stringify(ev, null, 2), 'utf8');
  log('EVIDENCE ' + JSON.stringify(ev.checks));
  win.destroy();
  app.exit(Object.values(ev.checks).every((v) => v === true) ? 0 : 1);
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error('[vision-probe] FAIL ' + (e && (e.stack || e)));
    app.exit(1);
  }),
);
