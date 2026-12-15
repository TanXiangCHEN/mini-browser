/**
 * GS1 进入搜索 · 粒子引导真机回读 · Electron 子进程
 * 验证（真机 DOM/状态回读，非真人观感）：
 *   1) 浏览模式起始页粒子场初始化，__liquid.attractTo/attractState 接口存在；
 *   2) 点「开始浏览」触发后：S.attract 强度>0、remaining>0（有时窗），光点节点 10 枚；
 *   3) 光点用 fixed 定位 + --dx/--dy，起点取骨架点（非零），落点 ping data-guide-hit 出现；
 *   4) 光点自清（1600ms 后 DOM 归零），attract 时窗到期后 strength/remaining 归零；
 *   5) reduced-motion 环境下 attractTo 拒绝、launchSearchGuide 不发节点。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.SG_ROOT;
const UD = process.env.SG_UD;
if (UD) app.setPath('userData', UD); // 隔离用户数据：默认 userData 里残留的标签会让起始页 hidden
const log = (m) => console.log('[search-guide-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), root: ROOT, checks: {}, probe: {} };

const deny = { ok: false, error: 'untrusted sender' };
const assertTrustedSender = (event) => {
  const url = String(event?.senderFrame?.url || '');
  return url.startsWith('file://') && url.endsWith('index.html') ? { ok: true } : deny;
};
const registerUiHandler = (name, fn) => {
  ipcMain.handle(name, (event, ...args) =>
    assertTrustedSender(event).ok ? fn(event, ...args) : deny,
  );
};

const CONV = { id: 'c1', title: 'GS1 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'GS1 验收', workEnabled: false }, conversations: [CONV] });

async function main() {
  const win = new BrowserWindow({
    width: 1440, height: 900, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  // 起始页渲染需要的只读 UI 通道（与内容无关，空响应即可）
  for (const name of ['aichat:config-get', 'aichat:usage-summary', 'cli:state', 'memory:list', 'skills:list',
    'grabber:get-config', 'privacy:get', 'zoom:get', 'agent:state', 'suggest:status', 'crash:status',
    'flags:status', 'app:meta', 'roundtable:state', 'desktop:state', 'perf:enabled', 'aichat:workspace-info',
    'aichat:artifact-list', 'aichat:process-list', 'aichat:search', 'private-bm:state', 'bm:state',
    'vault:get', 'account:status', 'private-bm:list']) {
    if (!ipcMain.listenerCount(name)) registerUiHandler(name, () => ({ ok: true, connections: [], items: [], turns: [] }));
  }
  registerUiHandler('aichat:state', state);
  registerUiHandler('aichat:conv-list', state);
  registerUiHandler('aichat:conv-history', () => ({ ok: true, turns: [], convId: 'c1' }));
  registerUiHandler('aichat:conv-switch', () => ({ ok: true, activeId: 'c1' }));
  registerUiHandler('aichat:conv-read', () => ({ ok: true }));
  registerUiHandler('aichat:conv-pin', () => ({ ok: true }));
  registerUiHandler('aichat:conv-group', () => ({ ok: true }));
  registerUiHandler('aichat:group-list', () => []);
  // UI 探针补齐：起始页初始化会调 omnibox.ensure/state，缺 handler 会中断引导流程。
  registerUiHandler('tab:ensure', () => ({ ok: true }));
  registerUiHandler('nav:state', () => ({ ok: true, canGoBack: false, canGoForward: false }));

  // 预设浏览模式：起始页 init 时读 localStorage 决定默认视图
  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await win.webContents.executeJavaScript(
    'try { localStorage.setItem("mini-browser.start-view.v1", "browse"); } catch (e) {}',
  );
  await win.webContents.reload();
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  // 前台化：后台窗口的 setTimeout 会被 Chromium 节流，导致光点自清/落点 timer 偶发不跑
  win.show();
  win.focus();
  await sleep(200);
  const js = (code) => win.webContents.executeJavaScript(code);

  // ---- 0. 前置：粒子场就绪 + 接口存在 ----
  const pre = await js(`(() => ({
    view: document.getElementById('startPage')?.dataset.view || '',
    liquidInit: !!(window.__liquid && window.__liquid.initialized && window.__liquid.initialized()),
    hasAttract: typeof window.__liquid?.attractTo === 'function',
    hasState: typeof window.__liquid?.attractState === 'function',
    hasSpine: typeof window.__liquid?.spinePoint === 'function',
    canvasW: document.getElementById('lbCanvas')?.width || 0,
    hasStart: !!document.getElementById('lbStart'),
    hasTarget: !!document.getElementById('startInput'),
  }))()`);
  evidence.probe.pre = pre;
  log('前置：' + JSON.stringify(pre));

  // ---- 1. 触发「开始浏览」（真实的 focusSearch 挂点）----
  const fired = await js(`(() => {
    const btn = document.getElementById('lbStart');
    if (!btn) return { clicked: false };
    btn.click();
    const st = window.__liquid?.attractState?.() || {};
    const sparks = [...document.querySelectorAll('.lb-guide-spark')];
    const first = sparks[0];
    const cs = first ? getComputedStyle(first) : null;
    const panel = document.querySelector('.lb__panel');
    const search = document.querySelector('.lb__search');
    // 图层证据：光点是否脱离 canvas/#startPage，挂到 body 且 z-index 高于功能区
    const zOf = (el) => el ? parseInt(getComputedStyle(el).zIndex, 10) || 0 : -999;
    // 数学规律证据：path 的起点/控制点/终点、色值、弧长单调性
    const us = sparks.map((s) => parseFloat(s.dataset.gsU)).filter((v) => isFinite(v));
    let uMono = us.length > 1;
    for (let i = 1; i < us.length; i++) if (us[i] < us[i - 1]) uMono = false;
    const tones = Array.from(new Set(sparks.map((s) => s.style.getPropertyValue('--tone')).filter(Boolean)));
    const path0 = first ? (first.style.offsetPath || '') : '';
    return {
      clicked: true,
      attract: st,
      sparkCount: sparks.length,
      sparkPosition: cs ? cs.position : '',
      sparkLeft: first ? first.style.left : '',
      sparkTop: first ? first.style.top : '',
      sparkOffsetPath: path0,
      sparkHasQuadratic: path0.indexOf('M ') >= 0 && path0.indexOf(' Q ') > 0,
      sparkGsCurve: first ? first.dataset.gsCurve : '',
      sparkGsU: first ? first.dataset.gsU : '',
      sparkUsMonotonic: uMono,
      sparkToneCount: tones.length,
      sparkGsRim: first ? first.dataset.gsRim : '',
      targetCenterY: search ? search.getBoundingClientRect().top + search.getBoundingClientRect().height / 2 : 0,
      sparkZ: cs ? parseInt(cs.zIndex, 10) : 0,
      sparkParent: first ? first.parentElement?.tagName : '',
      inCanvas: !!(first && document.getElementById('lbCanvas')?.contains(first)),
      inStartPage: !!(first && document.getElementById('startPage')?.contains(first)),
      panelZ: zOf(panel),
      searchZ: zOf(search),
      hasRibbonEmit: typeof window.__liquid?.ribbonEmit === 'function',
      // GS1d A 组质感回读（阶段①）
      sparkOffsetRotate: cs ? cs.offsetRotate : '',
      sparkW: cs ? cs.width : '',
      sparkH: cs ? cs.height : '',
      sparkSize: first ? parseFloat(first.style.getPropertyValue('--size')) : 0,
      sparkAfterInset: first ? getComputedStyle(first, '::after').inset : '',
      sparkTiming1: cs ? cs.animationTimingFunction : '',
      sparkBg: cs ? cs.backgroundColor : '',
      sparkAfterBlend: first ? getComputedStyle(first, '::after').mixBlendMode : '',
      sparkAfterBg: first ? getComputedStyle(first, '::after').backgroundImage : '',
      // B 组回读（阶段①）
      trailCount: document.querySelectorAll('.lb-guide-trail').length,
      trailZ: (() => { const t = document.querySelector('.lb-guide-trail'); return t ? parseInt(getComputedStyle(t).zIndex, 10) : 0; })(),
      trailDelay: (() => { const t = document.querySelector('.lb-guide-trail'); return t ? t.style.getPropertyValue('--delay') : ''; })(),
      mainDelay: first ? first.style.getPropertyValue('--delay') : '',
      trailHasRim: (() => { const t = document.querySelector('.lb-guide-trail'); return !!t && t.classList.contains('lb-guide-rim'); })(),
      trailPath0: (() => { const t = document.querySelector('.lb-guide-trail'); return t ? (t.style.offsetPath || '') : ''; })(),
      hoverAnim1: cs ? cs.animationName : '',
    };
  })()`);
  evidence.probe.fired = fired;
  log('触发瞬时（阶段① 外框聚拢）：' + JSON.stringify(fired));

  // ---- 2. 阶段②：外框 → 打出的文字（RIM_HOLD 1830ms 后切 path）----
  await sleep(2100);
  const phase2 = await js(`(() => {
    const sparks = [...document.querySelectorAll('.lb-guide-spark')];
    const first = sparks[0];
    const path2 = first ? (first.style.offsetPath || '') : '';
    const input = document.getElementById('startInput');
    const sparkCs = first ? getComputedStyle(first) : null;
    return {
      sparkCount: sparks.length,
      hasRimClass: !!first && first.classList.contains('lb-guide-rim'),
      hasTextClass: !!first && first.classList.contains('lb-guide-text'),
      path2: path2,
      path2Quadratic: path2.indexOf('M ') >= 0 && path2.indexOf(' Q ') > 0,
      textX: first ? first.dataset.gsTextX : '',
      pointerEvents: sparkCs ? sparkCs.pointerEvents : '',
      sparkZ: sparkCs ? parseInt(sparkCs.zIndex, 10) : 0,
      focusKept: document.activeElement === input,
      sparkTiming2: sparkCs ? sparkCs.animationTimingFunction : '',
      sparkOffsetRotate2: sparkCs ? sparkCs.offsetRotate : '',
      // B 组拖影阶段②回读
      trailHasText: (() => { const t = document.querySelector('.lb-guide-trail'); return !!t && t.classList.contains('lb-guide-text'); })(),
      trailPath2: (() => { const t = document.querySelector('.lb-guide-trail'); return t ? (t.style.offsetPath || '') : ''; })(),
      trailCount2: document.querySelectorAll('.lb-guide-trail').length,
      hoverAnim2: sparkCs ? sparkCs.animationName : '',
    };
  })()`);
  evidence.probe.phase2 = phase2;
  log('阶段②（外框→文字）：' + JSON.stringify(phase2));

  // ---- 3. 落点 ping（ping 在 2620ms）----
  await sleep(700);
  const hit = await js(`(() => {
    const t = document.getElementById('startInput');
    const f = t?.closest('.lb__search');
    return { ping: !!(t && t.dataset.guideHit === '' || f && f.dataset.guideHit === ''), focus: document.activeElement === t };
  })()`);
  evidence.probe.hit = hit;
  log('落点：' + JSON.stringify(hit));

  // ---- 4. 自清 + attract 时窗到期（兜底清场 3400ms）----
  await sleep(900);
  const settled = await js(`(() => ({
    sparkCount: document.querySelectorAll('.lb-guide-spark').length,
    trailCount: document.querySelectorAll('.lb-guide-trail').length,
    attract: window.__liquid?.attractState?.() || {},
    pingLeft: !!(document.getElementById('startInput')?.dataset.guideHit !== undefined),
  }))()`);
  evidence.probe.settled = settled;
  log('落定：' + JSON.stringify(settled));

  // ---- 4b. GS1c：直接点/聚焦搜索框触发，且不影响已打文字 ----
  const inputFocusProbe = await js(`(() => {
    const inp = document.getElementById('startInput');
    if (!inp) return { ok: false };
    inp.value = '数学轨迹';           // 模拟用户已打出的文字
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.blur();                         // 先失焦，确保 focus 事件真实再触发一次
    inp.focus();                        // 真实触发 focus 监听
    const sparks = [...document.querySelectorAll('.lb-guide-spark')];
    const firstRim = sparks.length ? sparks[0].classList.contains('lb-guide-rim') : false;
    return {
      ok: true,
      sparkCount: sparks.length,
      valueKept: inp.value === '数学轨迹',
      focusKept: document.activeElement === inp,
      firstRim: firstRim,
    };
  })()`);
  evidence.probe.inputFocus = inputFocusProbe;
  log('点搜索框 focus：' + JSON.stringify(inputFocusProbe));
  // 清场，避免 4b 触发的微粒影响 reduced 段（onclick 自清要 3.4s，这里直接移除节点）
  await js(`(() => {
    document.getElementById('startInput')?.blur();
    document.querySelectorAll('.lb-guide-spark').forEach((s) => s.remove());
    document.querySelectorAll('.lb-guide-trail').forEach((t) => t.remove());
    return true;
  })()`);
  await sleep(120);

  // ---- 5. reduced-motion 环境：attractTo 拒绝 + 不发节点 ----
  // 用 CDP Emulation 覆盖 prefers-reduced-motion（不改应用代码）
  // Electron 的 webContents 没有 createCDPSession，走 debugger domain。
  try {
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
  } catch (e) {
    log('CDP 覆盖失败（reduced 断言将跳过）：' + String(e));
  }
  await sleep(120);
  const reduced = await js(`(() => {
    const accepted = window.__liquid?.attractTo?.(0.5, 0.94, 0.34, 1100);
    document.getElementById('lbStart')?.click();
    const sparks = document.querySelectorAll('.lb-guide-spark').length;
    const trails = document.querySelectorAll('.lb-guide-trail').length;
    return { accepted: !!accepted, sparkCount: sparks, trailCount: trails };
  })()`);
  evidence.probe.reduced = reduced;
  log('reduced-motion：' + JSON.stringify(reduced));

  // ---- 判定 ----
  const c = evidence.checks;
  c['GS1_粒子场浏览模式就绪'] = pre.view === 'browse' && pre.liquidInit && pre.canvasW > 0;
  c['GS1_attract 与骨架接口存在'] = pre.hasAttract && pre.hasState && pre.hasSpine;
  c['GS1_真实挂点可触发'] = pre.hasStart && pre.hasTarget && fired.clicked;
  c['GS1_attract 时窗生效'] = fired.attract.strength > 0 && fired.attract.remaining > 0;
  c['GS1_attract 目标朝下缘'] = fired.attract.y > 0 && fired.attract.x > 0;
  c['GS1b_丝带微粒 96 枚'] = fired.sparkCount === 96;
  c['GS1b_光点 fixed 定位'] = fired.sparkPosition === 'fixed';
  c['GS1b_真实粒子取样接口存在'] = fired.hasRibbonEmit === true;
  c['GS1b_路径为二次贝塞尔 M…Q…'] = fired.sparkHasQuadratic === true && !!fired.sparkOffsetPath;
  c['GS1b_带控制点 gsCurve'] = !!fired.sparkGsCurve && fired.sparkGsCurve.indexOf(',') > 0;
  c['GS1b_起点弧长 gsU 有序'] = fired.sparkUsMonotonic === true && !!fired.sparkGsU;
  c['GS1b_配色多于一种真色'] = fired.sparkToneCount >= 2;
  c['GS1b_光点跨图层起点在视口系'] = fired.sparkLeft === '0px' && fired.sparkTop === '0px';
  // 阶段①外框锚点落在功能区（hero 底边 ~370 以下、视口内）→ 先飞到搜索框外框
  const rimY = parseFloat(String(fired.sparkGsRim || '').split(',')[1]);
  c['GS1c_阶段①飞到搜索框外框'] = rimY > 370 && rimY < 900;
  // 阶段②：外框 → 打出的文字
  c['GS1c_阶段②切 text class'] = phase2.hasTextClass === true && phase2.hasRimClass === false;
  c['GS1c_阶段②path 仍为二次贝塞尔'] = phase2.path2Quadratic === true && !!phase2.path2;
  c['GS1c_阶段②终点为文字落点 gsTextX'] = !!phase2.textX && parseFloat(phase2.textX) > 0;
  c['GS1c_微粒 pointer-events:none 不挡输入'] = phase2.pointerEvents === 'none';
  c['GS1c_文字输入焦点保留'] = phase2.focusKept === true;
  c['GS1_光点飞出 canvas 图层'] = !fired.inCanvas && !fired.inStartPage && fired.sparkParent === 'BODY';
  c['GS1_光点盖在搜索框图层之上'] = fired.sparkZ > fired.searchZ && fired.sparkZ > fired.panelZ && fired.sparkZ >= 9999;
  c['GS1_落点 ping 出现'] = hit.ping;
  c['GS1_输入聚焦保留'] = hit.focus;
  c['GS1_光点自清'] = settled.sparkCount === 0;
  c['GS1_attract 时窗到期归零'] = settled.attract.remaining === 0;
  c['GS1_ping 自清'] = !settled.pingLeft;
  c['GS1c_点搜索框 focus 触发微粒'] = inputFocusProbe.ok === true && inputFocusProbe.sparkCount === 96;
  c['GS1c_焦点触发走阶段①'] = inputFocusProbe.firstRim === true;
  c['GS1c_已打文字未被改写'] = inputFocusProbe.valueKept === true;
  c['GS1c_焦点触发后输入仍聚焦'] = inputFocusProbe.focusKept === true;
  // GS1d A 组质感（computed style 真机回读）
  c['GS1d_A1_速度形变 offset-rotate:auto'] = fired.sparkOffsetRotate.indexOf('auto') === 0;
  c['GS1d_A1_胶囊 2.2:1 宽高比'] = (() => {
    const w = parseFloat(fired.sparkW), h = parseFloat(fired.sparkH);
    return w > 0 && h > 0 && w / h > 1.9 && w / h < 2.5;
  })();
  c['GS1d_A2_亮核走 oklab 混白'] = fired.sparkBg.indexOf('oklab(') === 0;
  c['GS1d_A2_柔晕 screen 叠加'] = fired.sparkAfterBlend === 'screen';
  c['GS1d_A2_柔晕径向用粒子原色'] = fired.sparkAfterBg.indexOf('radial-gradient') === 0 && fired.sparkAfterBg.indexOf('rgb(') > 0;
  c['GS5-P0_粒径等于条带采样 s.size'] = isFinite(fired.sparkSize) && fired.sparkSize > 0 && Math.abs(parseFloat(fired.sparkH) - fired.sparkSize) < 0.2;
  c['GS5-P0_柔晕 inset 收敛到 -60%'] = (() => {
    const v = parseFloat(String(fired.sparkAfterInset).split(/\s+/)[0]);
    const h = parseFloat(fired.sparkH);
    return isFinite(v) && h > 0 && Math.abs(v / h + 0.6) < 0.05;
  })();
  c['GS1d_A3_阶段① swift-out 曲线'] = fired.sparkTiming1.indexOf('cubic-bezier(0.2, 0.9, 0.3, 1)') === 0;
  c['GS1d_A3_阶段② ease-in-out 曲线'] = phase2.sparkTiming2 === 'cubic-bezier(0.42, 0, 0.28, 1)';
  c['GS1d_A3_两段曲线不同'] = fired.sparkTiming1 !== phase2.sparkTiming2;
  c['GS1d_形变贯穿两段'] = fired.sparkOffsetRotate.indexOf('auto') === 0 && phase2.sparkOffsetRotate2.indexOf('auto') === 0;
  // B 组：拖影尾迹 + 聚拢微动真机回读
  c['GS5-P1_拖影 96 枚独立节点'] = fired.trailCount === 96 && phase2.trailCount2 === 96;
  c['GS1e_拖影 z9998 低于主粒子'] = fired.trailZ === 9998 && fired.trailZ < fired.sparkZ;
  c['GS1e_拖影落后 95ms'] = (() => {
    const lag = parseFloat(fired.trailDelay), main = parseFloat(fired.mainDelay);
    return isFinite(lag) && isFinite(main) && lag - main === 95;
  })();
  c['GS1e_拖影起于阶段①同 path'] = fired.trailHasRim === true && fired.trailPath0 === fired.sparkOffsetPath;
  c['GS1e_拖影同步切阶段②'] = phase2.trailHasText === true && phase2.trailPath2.indexOf(' Q ') > 0;
  c['GS1e_微动叠在 rim 段'] = fired.hoverAnim1.indexOf('lb-guide-hover') > 0;
  c['GS1e_切 text 后微动停止'] = phase2.hoverAnim2.indexOf('lb-guide-hover') < 0 && phase2.hoverAnim2.indexOf('lb-guide-text') >= 0;
  c['GS1e_拖影随主粒子自清'] = settled.trailCount === 0;
  c['GS1_reduced_motion_拒绝'] = reduced.accepted === false && reduced.sparkCount === 0 && reduced.trailCount === 0;

  const bad = Object.entries(c).filter(([, v]) => !v).map(([k]) => k);
  if (bad.length) log('FAIL: ' + bad.join(', '));
  fs.writeFileSync(path.join(UD, 'search-guide-evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  log('证据已写');
  app.quit();
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[search-guide-ui] 失败：' + (e?.stack || e));
  fs.writeFileSync(path.join(UD, 'search-guide-evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  app.quit();
}));
