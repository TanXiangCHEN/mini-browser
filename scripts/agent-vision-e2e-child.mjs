/**
 * P2 · 视觉兜底真机闭环（Electron 子进程）
 *
 * 真实 BrowserWindow → createVisionFromWc(wc)：
 *   see() → 带网格缩略图 + 几何 → 按图上坐标 clickAt() → executeJavaScript 回读
 *   遮挡点必须 PICK_OCCLUDED；导航后旧 ref 必须 VIEW_CHANGED。
 *
 * 不加载项目 main.mjs、不开启 agent bridge、不触碰用户文件；
 * 页面是临时 file:// 页，userData 隔离。证据写到 VISION_E2E_UD/vision-e2e-evidence.json。
 */
import { app, BrowserWindow } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.VISION_E2E_ROOT;
const UD = process.env.VISION_E2E_UD;
const log = (m) => console.log('[vision-e2e] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function testPage(veiled) {
  return (
    '<!doctype html><meta charset="utf-8"><title>视觉兜底 E2E</title>' +
    '<style>html,body{margin:0;background:#eef2f7;font-family:sans-serif;overflow:hidden}' +
    '#target{position:absolute;left:120px;top:180px;width:200px;height:56px;background:#e74c3c;color:#fff;font-size:19px;border:0}' +
    '#other{position:absolute;left:420px;top:340px;width:160px;height:46px;background:#2c7be5;color:#fff;border:0}' +
    '#out{position:absolute;left:40px;top:460px;font-size:24px;color:#123}' +
    '#veil{position:absolute;left:100px;top:160px;width:250px;height:95px;background:rgba(20,20,20,.45);' +
    (veiled ? 'display:block' : 'display:none') +
    '}</style>' +
    '<button id="target" onclick="document.getElementById(\'out\').textContent=\'TARGET_CLICKED\'">点这里（红色）</button>' +
    '<button id="other" onclick="document.getElementById(\'out\').textContent=\'WRONG_CLICK\'">蓝色干扰项</button>' +
    '<div id="veil"></div><div id="out">init</div>'
  );
}

async function ready(wc) {
  await Promise.race([
    wc.executeJavaScript(
      'new Promise((r)=>{if(document.readyState==="complete")r(true);else window.addEventListener("load",()=>r(true),{once:true})})',
    ),
    sleep(6000),
  ]);
  await sleep(250);
}

async function main() {
  const { createVisionFromWc } = await import(
    pathToFileURL(join(ROOT, 'electron/agent/vision.mjs')).href
  );
  const page1 = join(UD, 'page1.html');
  const page2 = join(UD, 'page2.html');
  writeFileSync(page1, testPage(false), 'utf8');
  writeFileSync(page2, testPage(false), 'utf8');

  const win = new BrowserWindow({
    width: 900,
    height: 620,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const wc = win.webContents;
  const ev = { electron: process.versions.electron, chromium: process.versions.chrome, checks: {} };

  try {
    await wc.loadURL(pathToFileURL(page1).href);
    await ready(wc);
    const vision = createVisionFromWc(wc);

    // ① see()：真机截图 + 网格 + 几何
    const shot = await vision.see();
    ev.see = {
      ref: shot.ref,
      w: shot.w,
      h: shot.h,
      geometry: shot.geometry,
      imageBytes: Math.round((shot.image?.length || 0) * 0.75),
    };
    log(
      'see() → ref=' +
        shot.ref +
        ' 缩略图 ' +
        shot.w +
        '×' +
        shot.h +
        ' imageScale=' +
        shot.geometry.imageScale +
        ' dpr=' +
        shot.geometry.dpr,
    );
    writeFileSync(join(UD, 'annotated.jpg'), Buffer.from(shot.image.split(',')[1] || '', 'base64'));

    // ② 真值坐标：页面 CSS 中心 → 缩略图坐标 → clickAt 自己换算回去
    const cssPoint = await wc.executeJavaScript(
      "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()",
    );
    const imagePoint = {
      x: Number((cssPoint.x * shot.geometry.imageScale).toFixed(1)),
      y: Number((cssPoint.y * shot.geometry.imageScale).toFixed(1)),
    };
    const clicked = await vision.clickAt({ ref: shot.ref, ...imagePoint });
    await sleep(300);
    const out = await wc.executeJavaScript("document.getElementById('out').textContent");
    ev.click = {
      cssPoint,
      imagePoint,
      point: clicked.point,
      verified: clicked.verified,
      readback: out,
    };
    log(
      'clickAt(图像 ' +
        imagePoint.x +
        ',' +
        imagePoint.y +
        ') → CSS ' +
        clicked.point.x +
        ',' +
        clicked.point.y +
        ' → 回读 out=' +
        out,
    );

    // ③ 遮挡对抗：可见但点不到，必须报错而不是静默误点
    await wc.executeJavaScript("document.getElementById('out').textContent='init'");
    await wc.executeJavaScript("document.getElementById('veil').style.display='block'");
    await sleep(200);
    const veiled = await vision.see();
    let blockedCode = null;
    try {
      await vision.clickAt({ ref: veiled.ref, ...imagePoint });
    } catch (e) {
      blockedCode = e.code || String(e.message || e);
    }
    const blockedOut = await wc.executeJavaScript("document.getElementById('out').textContent");
    ev.occlusion = { code: blockedCode, readback: blockedOut };
    log('遮挡点 → ' + blockedCode + ' · 回读 out=' + blockedOut);

    // ④ 导航后旧 ref 必须失效
    await wc.loadURL(pathToFileURL(page2).href);
    await ready(wc);
    let staleCode = null;
    try {
      await vision.clickAt({ ref: veiled.ref, x: 100, y: 100 });
    } catch (e) {
      staleCode = e.code || String(e.message || e);
    }
    ev.stale = { code: staleCode };
    log('导航后旧 ref → ' + staleCode);

    // ⑤ 新页重新 see() 后恢复可用
    const fresh = await vision.see();
    const freshPoint = await wc.executeJavaScript(
      "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()",
    );
    const freshImage = {
      x: Number((freshPoint.x * fresh.geometry.imageScale).toFixed(1)),
      y: Number((freshPoint.y * fresh.geometry.imageScale).toFixed(1)),
    };
    const freshClick = await vision.clickAt({ ref: fresh.ref, ...freshImage });
    await sleep(300);
    const freshOut = await wc.executeJavaScript("document.getElementById('out').textContent");
    ev.recovered = { ref: fresh.ref, verified: freshClick.verified, readback: freshOut };
    log('新 see(' + fresh.ref + ') → 回读 out=' + freshOut);

    ev.checks = {
      screenshotNonEmpty: ev.see.imageBytes > 3000 && shot.w > 0 && shot.h > 0,
      geometryMeasured: shot.geometry.imageScale > 0 && shot.geometry.cssW > 0,
      coordinateClickWorks: out === 'TARGET_CLICKED',
      noWrongClick: out !== 'WRONG_CLICK',
      readbackVerified: clicked.verified === true,
      occlusionDetected: blockedCode === 'PICK_OCCLUDED' && blockedOut === 'init',
      staleAfterNavigation: staleCode === 'VIEW_CHANGED',
      sessionRecovered: freshOut === 'TARGET_CLICKED' && freshClick.verified === true,
      debuggerAttachable: !!(wc.debugger.isAttached && wc.debugger.isAttached()),
    };
  } catch (e) {
    ev.error = e?.stack || String(e);
    log('错误：' + ev.error);
  } finally {
    writeFileSync(join(UD, 'vision-e2e-evidence.json'), JSON.stringify(ev, null, 2), 'utf8');
    win.destroy();
  }
}

app
  .whenReady()
  .then(main)
  .then(() => app.quit());
