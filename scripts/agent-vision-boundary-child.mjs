/**
 * P2 · 视觉兜底边界探针（Electron 子进程）
 *
 * 场景逐个验证「截图标注 → 坐标点击 → 回读」：
 *   scroll       长页面滚动后，视口坐标是否与截图一致
 *   iframe-same  同源 iframe 内按钮，CDP 坐标点击是否能穿透
 *   iframe-cross 跨域 iframe（两个本地端口），验证浏览器级输入是否仍生效
 *   live         真实站点 example.com，验证复杂页面上的可用性
 *   overlay      对抗：目标被半透明遮挡层覆盖，验证误点可被 elementFromPoint 检测
 *   reflow       对抗：截图后布局变化，验证旧坐标失效、重新快照可恢复
 *
 * 只用隔离临时页 / 本地回环服务，不加载 main.mjs、不开 bridge、不碰用户文件。
 * 支持 AX_V_PICK="x,y"（图像像素坐标）验证模型选点。
 */
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';

const UD = process.env.AX_V_UD;
const SCENARIO = process.env.AX_V_SCENARIO || 'scroll';
const PICK = process.env.AX_V_PICK || '';
const log = (m) => console.log('[boundary:' + SCENARIO + '] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function gridScript() {
  return `(() => {
    const o = document.createElement('div');
    o.id = '__vision_grid';
    o.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;pointer-events:none;z-index:2147483000';
    let h = '';
    for (let x = 0; x < innerWidth; x += 50) {
      h += '<div style="position:absolute;left:' + x + 'px;top:0;width:1px;height:100%;background:rgba(220,30,30,.3)"></div>';
      h += '<span style="position:absolute;left:' + (x + 2) + 'px;top:2px;color:#d00;font:11px monospace;background:#fff9">' + x + '</span>';
    }
    for (let y = 0; y < innerHeight; y += 50) {
      h += '<div style="position:absolute;left:0;top:' + y + 'px;width:100%;height:1px;background:rgba(220,30,30,.3)"></div>';
      h += '<span style="position:absolute;left:2px;top:' + (y + 2) + 'px;color:#d00;font:11px monospace;background:#fff9">' + y + '</span>';
    }
    o.innerHTML = h;
    document.body.appendChild(o);
    return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollY: scrollY };
  })()`;
}

function scrollPage() {
  return (
    '<!doctype html><meta charset="utf-8"><title>滚动边界</title>' +
    '<style>body{margin:0;font:16px sans-serif;background:#eef2f7}#spacer{height:1100px}' +
    '#target{position:absolute;top:1240px;left:180px;width:220px;height:56px;background:#e74c3c;color:#fff;font-size:18px;border:0}' +
    '#out{position:fixed;left:20px;top:20px;font-size:20px;color:#123;background:#fff;padding:4px;z-index:10}</style>' +
    '<div id="out">init</div><div id="spacer"></div>' +
    '<button id="target" onclick="document.getElementById(\'out\').textContent=\'TARGET_CLICKED\'">滚动后的目标</button>'
  );
}

/** 对抗场景：半透明遮挡层覆盖目标，层自身接收点击并写入 BLOCKED_CLICK */
function overlayPage() {
  return (
    '<!doctype html><meta charset="utf-8"><title>遮挡层边界</title>' +
    '<style>body{margin:0;font:16px sans-serif;background:#eef2f7}' +
    '#out{position:absolute;left:20px;top:20px;font-size:20px;color:#123}' +
    '#target{position:absolute;left:180px;top:180px;width:220px;height:56px;background:#e74c3c;color:#fff;font-size:18px;border:0}' +
    '#clear{position:absolute;left:180px;top:320px;width:220px;height:56px;background:#2c7be5;color:#fff;font-size:18px;border:0}' +
    '#veil{position:absolute;left:170px;top:170px;width:240px;height:76px;background:rgba(30,60,200,.42);z-index:5;cursor:pointer}</style>' +
    '<div id="out">init</div>' +
    '<button id="target" onclick="document.getElementById(\'out\').textContent=\'TARGET_CLICKED\'">被遮挡的目标</button>' +
    '<button id="clear" onclick="document.getElementById(\'out\').textContent=\'CLEAR_CLICKED\'">干净目标</button>' +
    '<div id="veil" onclick="document.getElementById(\'out\').textContent=\'BLOCKED_CLICK\'"></div>'
  );
}

/** 对抗场景：按钮在文档流中，插入占位块会把按钮推下去，旧坐标随之失效 */
function reflowPage() {
  return (
    '<!doctype html><meta charset="utf-8"><title>动态重排边界</title>' +
    '<style>body{margin:0;font:16px sans-serif;background:#eef2f7}' +
    '#out{position:absolute;left:20px;top:20px;font-size:20px;color:#123}' +
    '#slot{height:0;transition:none}' +
    '#target{margin:180px 0 0 180px;width:220px;height:56px;background:#e74c3c;color:#fff;font-size:18px;border:0;display:block}</style>' +
    '<div id="out">init</div><div id="slot"></div>' +
    '<button id="target" onclick="document.getElementById(\'out\').textContent=\'TARGET_CLICKED\'">会被重排的目标</button>' +
    "<script>window.__reflow=function(){document.getElementById('slot').style.height='150px'}</script>"
  );
}

function iframePage(src) {
  return (
    '<!doctype html><meta charset="utf-8"><title>iframe 边界</title>' +
    '<style>body{margin:0;font:16px sans-serif;background:#eef2f7}#out{position:absolute;left:20px;top:20px;font-size:20px;color:#123}' +
    'iframe{position:absolute;left:180px;top:140px;width:460px;height:300px;border:2px solid #888}</style>' +
    '<div id="out">init</div><iframe id="f" src="' +
    src +
    '"></iframe>' +
    (src.startsWith('http')
      ? "<script>addEventListener('message',function(e){if(e.data==='IFRAME_CLICKED')document.getElementById('out').textContent='TARGET_CLICKED'})</script>"
      : '')
  );
}

function childPage(crossOrigin) {
  return (
    '<!doctype html><meta charset="utf-8"><title>iframe 子页</title>' +
    '<style>body{margin:0;background:#fdf;height:100vh;display:flex;align-items:center;justify-content:center;font-family:sans-serif}' +
    'button{width:220px;height:56px;background:#e74c3c;color:#fff;font-size:18px;border:0;cursor:pointer}</style>' +
    '<button id="b">iframe 内目标</button>' +
    '<script>document.getElementById("b").onclick=function(){' +
    (crossOrigin
      ? "parent.postMessage('IFRAME_CLICKED','*');"
      : "parent.document.getElementById('out').textContent='TARGET_CLICKED';") +
    'this.textContent="已点击"}</script>'
  );
}

function serve(pages) {
  const table = typeof pages === 'string' ? { '/': pages } : pages;
  const s = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(table[(req.url || '/').split('?')[0]] || '');
  });
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s)));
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
      if (!png || png.length < 1000) throw new Error('截图为空');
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

async function clickViaCdp(wc, p) {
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
}

/** 对抗场景：遮挡层。预期失败必须被检测出来，而不是静默当成成功。 */
async function overlayCheck(wc, point) {
  const top = await wc.executeJavaScript(
    '(() => { const e = document.elementFromPoint(' +
      point.x +
      ',' +
      point.y +
      '); return e ? { id: e.id, tag: e.tagName } : null; })()',
  );
  await clickViaCdp(wc, point);
  await sleep(350);
  const blocked = await wc.executeJavaScript("document.getElementById('out').textContent");
  await wc.executeJavaScript("document.getElementById('out').textContent='init'");
  const clear = await wc.executeJavaScript(
    "(() => { const r = document.getElementById('clear').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()",
  );
  await clickViaCdp(wc, clear);
  await sleep(350);
  const clean = await wc.executeJavaScript("document.getElementById('out').textContent");
  return {
    data: { topElementAtTarget: top, occludedReadback: blocked, cleanReadback: clean },
    checks: {
      occlusionDetected: top?.id === 'veil',
      occludedClickMisrouted: blocked === 'BLOCKED_CLICK',
      cleanPointStillWorks: clean === 'CLEAR_CLICKED',
    },
  };
}

/** 对抗场景：动态重排。旧坐标必须失效，重新快照后必须恢复。 */
async function reflowCheck(wc, point, shotBefore) {
  const whoAt = (p) =>
    wc.executeJavaScript(
      '(() => { const e = document.elementFromPoint(' +
        p.x +
        ',' +
        p.y +
        '); return e ? e.id : null; })()',
    );
  const before = await whoAt(point);
  await wc.executeJavaScript('window.__reflow()');
  await sleep(400);
  const after = await whoAt(point);
  await clickViaCdp(wc, point);
  await sleep(350);
  const staleRead = await wc.executeJavaScript("document.getElementById('out').textContent");
  const shotAfter = await capturePng(wc, shotBefore.replace('.png', '-after.png'));
  const fresh = await wc.executeJavaScript(
    "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()",
  );
  await wc.executeJavaScript("document.getElementById('out').textContent='init'");
  await clickViaCdp(wc, fresh);
  await sleep(350);
  const freshRead = await wc.executeJavaScript("document.getElementById('out').textContent");
  return {
    data: {
      elementAtOldPoint: { before, after },
      staleReadback: staleRead,
      freshPoint: fresh,
      freshReadback: freshRead,
      imageBytesAfter: shotAfter.bytes,
    },
    checks: {
      reflowDetected: before === 'target' && after !== 'target',
      staleClickMissed: staleRead !== 'TARGET_CLICKED',
      freshSnapshotRecovers: freshRead === 'TARGET_CLICKED',
    },
  };
}

async function main() {
  const ev = { scenario: SCENARIO, electron: process.versions.electron, checks: {} };
  const servers = [];
  let win;

  try {
    let url;
    let truthExpr;
    let readExpr;

    if (SCENARIO === 'scroll') {
      const page = join(UD, 'scroll.html');
      writeFileSync(page, scrollPage(), 'utf8');
      url = pathToFileURL(page).href;
      await new Promise((r) => setTimeout(r, 0));
      truthExpr =
        "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()";
      readExpr = "document.getElementById('out').textContent";
    } else if (SCENARIO === 'iframe-same' || SCENARIO === 'iframe-cross') {
      const cross = SCENARIO === 'iframe-cross';
      if (cross) {
        // 跨域：两个不同端口；子页只能 postMessage 回传结果
        const childSrv = await serve({ '/child.html': childPage(true) });
        servers.push(childSrv);
        const childUrl = 'http://127.0.0.1:' + childSrv.address().port + '/child.html';
        const parentSrv = await serve({ '/parent.html': iframePage(childUrl) });
        servers.push(parentSrv);
        url = 'http://127.0.0.1:' + parentSrv.address().port + '/parent.html';
      } else {
        // 同源：同一端口、不同路径（否则端口不同也会被判为跨域，parent.document 会被拦）
        const srv = await serve({
          '/parent.html': iframePage('/child.html'),
          '/child.html': childPage(false),
        });
        servers.push(srv);
        url = 'http://127.0.0.1:' + srv.address().port + '/parent.html';
      }
      // 子页按钮在 iframe 正中（flex center），所以直接用 iframe 矩形中心即可。
      // 不能读 contentDocument——跨域场景会抛 SecurityError。
      truthExpr =
        "(() => { const f = document.getElementById('f').getBoundingClientRect(); return { x: f.left + f.width/2, y: f.top + f.height/2 }; })()";
      readExpr = "document.getElementById('out').textContent";
    } else if (SCENARIO === 'live') {
      url = 'https://example.com/';
      truthExpr =
        "(() => { const a = document.querySelector('a'); if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2, href: a.href, text: a.textContent.trim() }; })()";
      readExpr = 'location.href';
    } else if (SCENARIO === 'overlay') {
      const page = join(UD, 'overlay.html');
      writeFileSync(page, overlayPage(), 'utf8');
      url = pathToFileURL(page).href;
      truthExpr =
        "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()";
      readExpr = "document.getElementById('out').textContent";
    } else if (SCENARIO === 'reflow') {
      const page = join(UD, 'reflow.html');
      writeFileSync(page, reflowPage(), 'utf8');
      url = pathToFileURL(page).href;
      truthExpr =
        "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()";
      readExpr = "document.getElementById('out').textContent";
    } else {
      throw new Error('未知场景：' + SCENARIO);
    }

    win = new BrowserWindow({
      width: 860,
      height: 620,
      show: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const wc = win.webContents;

    if (SCENARIO === 'scroll') {
      await wc.loadURL(url);
      await sleep(400);
      await wc.executeJavaScript('window.scrollTo(0, 1180)');
      await sleep(400);
    } else {
      await wc.loadURL(url);
      await sleep(SCENARIO === 'live' ? 3500 : 900);
      if (SCENARIO === 'live') {
        // example.com 的链接在首屏以下；先滚动到它可见，否则截图里根本没有目标。
        await wc.executeJavaScript('window.scrollTo(0, 260)');
        await sleep(600);
      }
    }

    const grid = await wc.executeJavaScript(gridScript());
    const shot = await capturePng(wc, join(UD, 'annotated.png'));
    const truth = await wc.executeJavaScript(truthExpr);
    if (!truth) throw new Error('找不到目标元素');

    const scale = Number((shot.size.width / grid.w).toFixed(4));
    ev.geometry = {
      css: { w: grid.w, h: grid.h, scrollY: grid.scrollY },
      image: { w: shot.size.width, h: shot.size.height },
      dpr: grid.dpr,
      scale,
      scaleY: Number((shot.size.height / grid.h).toFixed(4)),
      pngBytes: shot.bytes,
      truth,
      truthImage: { x: Math.round(truth.x * scale), y: Math.round(truth.y * scale) },
    };
    log(
      '几何 CSS ' +
        grid.w +
        'x' +
        grid.h +
        ' scrollY=' +
        grid.scrollY +
        ' → 图像 ' +
        shot.size.width +
        'x' +
        shot.size.height +
        '（scale=' +
        scale +
        '）',
    );
    log(
      '目标真值：CSS ' +
        JSON.stringify(truth) +
        ' / 图像 ' +
        JSON.stringify(ev.geometry.truthImage),
    );

    if (!wc.debugger.isAttached?.()) wc.debugger.attach('1.3');
    const point = /^\d+(\.\d+)?\s*,\s*\d+(\.\d+)?$/.test(PICK.trim())
      ? { x: Number(PICK.split(',')[0]) / scale, y: Number(PICK.split(',')[1]) / scale }
      : { x: truth.x, y: truth.y };
    ev.pick = { source: PICK ? 'model(image)' : 'ground-truth(css)', image: PICK, css: point };

    // 对抗场景走各自的验证分支（预期失败必须被检出，不是简单看点击成功）
    if (SCENARIO === 'overlay' || SCENARIO === 'reflow') {
      const result =
        SCENARIO === 'overlay'
          ? await overlayCheck(wc, point)
          : await reflowCheck(wc, point, join(UD, 'annotated.png'));
      ev.adversarial = result.data;
      ev.checks = {
        screenshotNonEmpty: shot.bytes > 1000,
        scaleMeasured: scale > 0 && Number.isFinite(scale),
        ...result.checks,
      };
      log('对抗结果：' + JSON.stringify(result.data));
      log('EVIDENCE ' + JSON.stringify(ev.checks));
      writeFileSync(join(UD, 'boundary-evidence.json'), JSON.stringify(ev, null, 2), 'utf8');
      for (const s of servers) {
        try {
          s.close();
        } catch {
          /* ignore */
        }
      }
      win?.destroy();
      app.exit(Object.values(ev.checks).every((v) => v === true) ? 0 : 1);
      return;
    }

    await clickViaCdp(wc, point);
    await sleep(SCENARIO === 'live' ? 2200 : 500);
    let read;
    try {
      read = await wc.executeJavaScript(readExpr);
    } catch (e) {
      // 导航会销毁执行上下文，回退到主进程侧 URL
      read = wc.getURL();
    }
    ev.click = { readback: read, url: wc.getURL() };
    if (SCENARIO === 'iframe-same') {
      // 诊断：同源可读子页 DOM，确认点击是否真的落到按钮上
      try {
        ev.click.childState = await wc.executeJavaScript(
          "(() => { const b = document.getElementById('f').contentDocument.getElementById('b'); return { text: b.textContent, rect: (r => ({x:r.left+r.width/2,y:r.top+r.height/2}))(b.getBoundingClientRect()) }; })()",
        );
      } catch (e) {
        ev.click.childState = 'ERR:' + String(e?.message || e);
      }
      log('iframe 子页状态：' + JSON.stringify(ev.click.childState));
    }
    log('点击后回读：' + String(read).slice(0, 160));

    const expectedHit =
      SCENARIO === 'live' ? String(read).includes('iana.org') : read === 'TARGET_CLICKED';
    ev.checks = {
      screenshotNonEmpty: shot.bytes > 1000,
      scaleMeasured: scale > 0 && Number.isFinite(scale),
      targetInsideViewport: truth.x >= 0 && truth.y >= 0 && truth.x <= grid.w && truth.y <= grid.h,
      coordinateClickHit: expectedHit,
    };
    if (PICK) ev.checks.modelPickRoundTrip = expectedHit;
  } catch (e) {
    ev.error = String(e?.stack || e?.message || e);
    log('FAIL ' + ev.error);
    ev.checks = { ...ev.checks, noException: false };
  }

  writeFileSync(join(UD, 'boundary-evidence.json'), JSON.stringify(ev, null, 2), 'utf8');
  log('EVIDENCE ' + JSON.stringify(ev.checks));
  for (const s of servers) {
    try {
      s.close();
    } catch {
      /* ignore */
    }
  }
  win?.destroy();
  app.exit(Object.values(ev.checks).every((v) => v === true) ? 0 : 1);
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error('[boundary] FAIL ' + (e && (e.stack || e)));
    app.exit(1);
  }),
);
