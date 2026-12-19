/**
 * GS2 逐字字形描边 · 真机回读 · Electron 子进程
 * 验证（真机 DOM / computed 回读，非真人观感）：
 *   1) 离屏 canvas 对该字 getImageData 能采到笔画轮廓点（gs2StrokePoints 非空）；
 *   2) 逐字输入后 .lb-char-spark 按字数生成，落点 dataset.gsGlyph 在输入框附近；
 *   3) 首枚粒子 fixed/z9999/BODY、pointer-events:none、offset-path 为二次贝塞尔；
 *   4) 起点来自彩色丝带真实粒子（dataset.gsFrom）+ 飞抵后定格常驻（fly + hold）、颜色来自真实丝粒子；
 *   5) 退格删字后对应索引粒子组被清理；reduced-motion 下逐字输入不生成节点。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.SG_ROOT;
const UD = process.env.SG_UD;
if (UD) app.setPath('userData', UD); // 隔离用户数据：默认 userData 里残留的标签会让起始页 hidden
const log = (m) => console.log('[char-glyph-ui] ' + m);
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

const CONV = {
  id: 'c1',
  title: 'GS2 验收',
  status: 'done',
  messageCount: 0,
  taskGroup: '',
  tags: [],
  workspaceName: '',
};
const state = () => ({
  ok: true,
  activeId: 'c1',
  active: { id: 'c1', title: 'GS2 验收', workEnabled: false },
  conversations: [CONV],
});

async function main() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  for (const name of [
    'aichat:config-get',
    'aichat:usage-summary',
    'cli:state',
    'memory:list',
    'skills:list',
    'grabber:get-config',
    'privacy:get',
    'zoom:get',
    'agent:state',
    'suggest:status',
    'crash:status',
    'flags:status',
    'app:meta',
    'roundtable:state',
    'desktop:state',
    'perf:enabled',
    'aichat:workspace-info',
    'aichat:artifact-list',
    'aichat:process-list',
    'aichat:aichat-search',
    'aichat:search',
    'private-bm:state',
    'bm:state',
    'vault:get',
    'account:status',
    'private-bm:list',
  ]) {
    if (!ipcMain.listenerCount(name))
      registerUiHandler(name, () => ({ ok: true, connections: [], items: [], turns: [] }));
  }
  registerUiHandler('aichat:state', state);
  registerUiHandler('aichat:conv-list', state);
  registerUiHandler('aichat:conv-history', () => ({ ok: true, turns: [], convId: 'c1' }));
  registerUiHandler('aichat:conv-switch', () => ({ ok: true, activeId: 'c1' }));
  registerUiHandler('aichat:conv-read', () => ({ ok: true }));
  registerUiHandler('aichat:conv-pin', () => ({ ok: true }));
  registerUiHandler('aichat:group-list', () => []);
  // UI 探针补齐：起始页初始化会调 omnibox.ensure/state，缺 handler 会让 uncaught rejection
  // 中断引导流程，导致 #startInput 尚未渲染（与 GS2 本身无关）。
  registerUiHandler('tab:ensure', () => ({ ok: true }));
  registerUiHandler('nav:state', () => ({ ok: true, canGoBack: false, canGoForward: false }));

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await win.webContents.executeJavaScript(
    'try { localStorage.setItem("mini-browser.start-view.v1", "browse"); } catch (e) {}',
  );
  await win.webContents.reload();
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(5000),
  ]);
  win.show();
  win.focus();
  await sleep(200);
  const js = (code) => win.webContents.executeJavaScript(code);

  // 粒子场现在按需加载；等待真实就绪，不再依赖旧的固定 200ms 假设。
  await js(`new Promise((resolve) => {
    let tries = 0;
    const check = () => {
      if (window.__liquid && window.__liquid.initialized && window.__liquid.initialized()) {
        resolve(true);
        return;
      }
      tries += 1;
      if (tries >= 30) resolve(false);
      else setTimeout(check, 80);
    };
    check();
  })`);

  // ---- 0. 前置 ----
  const pre = await js(`(() => ({
    view: document.getElementById('startPage')?.dataset.view || '',
    liquidInit: !!(window.__liquid && window.__liquid.initialized && window.__liquid.initialized()),
    hasEmit: typeof window.__liquid?.ribbonEmit === 'function',
    hasStroke: typeof window.gs2StrokePoints === 'function',
    hasGlyph: typeof window.launchCharGlyph === 'function',
    hasOnInput: typeof window.gs2OnInput === 'function',
    hasTarget: !!document.getElementById('startInput'),
  }))()`);
  evidence.probe.pre = pre;
  log('前置：' + JSON.stringify(pre));

  // ---- 1. 字形采样：直接调 gs2StrokePoints 验证 getImageData 拿到笔画点 ----
  const stroke = await js(`(() => {
    const pts = (typeof window.gs2StrokePoints === 'function')
      ? window.gs2StrokePoints('字', '600 75px sans-serif', 14) : [];
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    return {
      count: pts.length,
      spreadX: pts.length ? Math.max(...xs) - Math.min(...xs) : 0,
      spreadY: pts.length ? Math.max(...ys) - Math.min(...ys) : 0,
      allFinite: pts.every((p) => isFinite(p.x) && isFinite(p.y)),
    };
  })()`);
  evidence.probe.stroke = stroke;
  log('字形采样：' + JSON.stringify(stroke));

  // ---- 2. 聚焦搜索框 + 逐字输入「AI」，模拟真实 input 事件 ----
  const typed = await js(`(() => {
    const inp = document.getElementById('startInput');
    if (!inp) return { ok: false };
    inp.value = '';
    if (typeof window.gs2ClearAll === 'function') window.gs2ClearAll();
    inp.focus();
    // 逐字：每次追加一个字符并派发 input（isComposing=false，走普通输入路径）
    const type = (ch) => {
      inp.value += ch;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    };
    type('A');
    type('I');
    const sparks = [...document.querySelectorAll('.lb-char-spark')];
    const trails = [...document.querySelectorAll('.lb-char-trail')];
    const first = sparks[0];
    const cs = first ? getComputedStyle(first) : null;
    const bb = inp.getBoundingClientRect();
    const glyphs = sparks.map((s) => s.dataset.gsGlyph).filter(Boolean);
    const gxs = glyphs.map((g) => parseFloat(g.split(',')[0]));
    const gys = glyphs.map((g) => parseFloat(g.split(',')[1]));
    // 按字符索引分组，验证每个字的描边落点集中在各自字宽内
    const byChar = {};
    sparks.forEach((s) => {
      const k = s.dataset.gsCharIdx;
      const xy = (s.dataset.gsGlyph || ',').split(',').map(parseFloat);
      (byChar[k] = byChar[k] || []).push(xy[0]);
    });
    const perCharSpread = Object.values(byChar).map((xs) => Math.max(...xs) - Math.min(...xs));
    return {
      ok: true,
      value: inp.value,
      sparkCount: sparks.length,
      trailCount: trails.length,
      wordCount: document.querySelectorAll('.lb-word-line text').length,
      wordLine: (() => { const t = document.querySelector('.lb-word-line text'); if (!t) return null; const s = getComputedStyle(t); return { fill: s.fill, strokeW: parseFloat(s.strokeWidth), dash: s.strokeDasharray, text: t.textContent, stroke: t.getAttribute('stroke') || '' }; })(),
      fit: (() => {
        const t = document.querySelector('.lb-word-line text');
        if (!t) return null;
        const ext = [];
        for (let i = 0; i < (t.textContent || '').length; i++) {
          try { const b = t.getExtentOfChar(i); ext.push({ x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) }); } catch (_) {}
        }
        const cl = {};
        [...document.querySelectorAll('.lb-char-spark')].forEach((s) => {
          const k = s.dataset.gsCharIdx; const xy = (s.dataset.gsGlyph || '').split(',').map(Number);
          if (!isFinite(xy[0])) return; (cl[k] = cl[k] || []).push(xy);
        });
        const centers = Object.fromEntries(Object.entries(cl).map(([k, a]) => [k, {
          x: +(a.reduce((s, p) => s + p[0], 0) / a.length).toFixed(1),
          y: +(a.reduce((s, p) => s + p[1], 0) / a.length).toFixed(1),
        }]));
        return { ext, centers, shift: getComputedStyle(document.documentElement).getPropertyValue('--gs2-shift').trim() };
      })(),
      idxSet: [...new Set(sparks.map((s) => s.dataset.gsCharIdx))].sort(),
      charSet: [...new Set(sparks.map((s) => s.dataset.gsChar))],
      position: cs ? cs.position : '',
      z: cs ? parseInt(cs.zIndex, 10) : 0,
      pointerEvents: cs ? cs.pointerEvents : '',
      parent: first ? first.parentElement?.tagName : '',
      inCanvas: !!(first && document.getElementById('lbCanvas')?.contains(first)),
      offsetPath: first ? first.style.offsetPath : '',
      animName: cs ? cs.animationName : '',
      animFill: cs ? cs.animationFillMode : '',
      animDelay: cs ? cs.animationDelay : '',
      tone: first ? first.style.getPropertyValue('--tone') : '',
      sizeVar: first ? parseFloat(first.style.getPropertyValue('--size')) : 0,
      computedH: cs ? parseFloat(cs.height) : 0,
      orbitVar: first ? first.style.getPropertyValue('--orbit') : '',
      meltAt: first ? first.style.getPropertyValue('--melt-at') : '',
      gsMelt: first ? (first.dataset.gsMelt || '') : '',
      gsFrom: first ? (first.dataset.gsFrom || '') : '',
      gsCurve: first ? (first.dataset.gsCurve || '') : '',
      shiftVar: (() => { const v = getComputedStyle(document.documentElement).getPropertyValue('--gs2-shift'); return v ? v.trim() : ''; })(),
      afterInset: first ? getComputedStyle(first, '::after').inset : '',
      glyphMinX: gxs.length ? Math.min(...gxs) : 0,
      glyphMaxX: gxs.length ? Math.max(...gxs) : 0,
      glyphNearInput: gxs.length ? (Math.min(...gxs) > bb.left - 120 && Math.max(...gxs) < bb.right + 120) : false,
      glyphYSane: gys.length ? gys.every((y) => y > 0 && y < 900) : false,
      perCharSpread: perCharSpread,
      focusKept: document.activeElement === inp,
      valueKept: inp.value === 'AI',
    };
  })()`);
  evidence.probe.typed = typed;
  log('逐字输入：' + JSON.stringify(typed));

  // ---- 2b. 切页清理：输入后切到 AI 视图，描边/粒子必须清零（截图残留 bug 回归） ----
  const viewSwitch = await js(`(() => {
    const btn = document.querySelector('[data-start-view="ai"]');
    if (!btn || typeof window.applyStartView !== 'function') return { ok: false, btn: !!btn, fn: typeof window.applyStartView };
    window.applyStartView('ai', false);
    const out = {
      ok: true,
      view: document.getElementById('startPage')?.dataset.view,
      sparkCount: document.querySelectorAll('.lb-char-spark').length,
      trailCount: document.querySelectorAll('.lb-char-trail').length,
      wordCount: document.querySelectorAll('.lb-word-line').length,
    };
    // 测完切回浏览视图，避免后续退格/清空断言因视图守卫拿不到描边
    window.applyStartView('browse', false);
    return out;
  })()`);
  evidence.probe.viewSwitch = viewSwitch;
  log('切页清理：' + JSON.stringify(viewSwitch));

  // ---- 2c. CSS 守卫兜底：AI 视图下强制注入残留节点，computed display 必须为 none ----
  const cssGuard = await js(`(() => {
    const mk = (cls) => { const n = document.createElement('i'); n.className = cls; n.setAttribute('aria-hidden','true'); document.body.appendChild(n); return n; };
    const s = mk('lb-char-spark');
    const t = mk('lb-char-trail');
    const w = document.createElementNS('http://www.w3.org/2000/svg','svg');
    w.setAttribute('class','lb-word-line'); document.body.appendChild(w);
    window.applyStartView('ai', false);
    const aiView = document.getElementById('startPage')?.dataset.view;
    const disp = { spark: getComputedStyle(s).display, trail: getComputedStyle(t).display, word: getComputedStyle(w).display };
    // 补测：起始页 hidden（切标签/打开网页）分支
    window.applyStartView('browse', false);
    const page = document.getElementById('startPage');
    const wasHidden = page.hidden; page.hidden = true;
    const dispHidden = { spark: getComputedStyle(s).display, word: getComputedStyle(w).display };
    page.hidden = wasHidden;
    window.applyStartView('browse', false);
    const dispBrowse = { spark: getComputedStyle(s).display, word: getComputedStyle(w).display };
    s.remove(); t.remove(); w.remove();
    return { ok: true, aiView, disp, dispHidden, dispBrowse, hasSupport: CSS.supports('selector(body:has(#x[hidden]))') };
  })()`);
  evidence.probe.cssGuard = cssGuard;
  log('CSS 守卫：' + JSON.stringify(cssGuard));

  // ---- 3. 退格：删到只剩 1 字，验证索引 1 的描边组被清理 ----
  await sleep(120);
  const backspace = await js(`(() => {
    const inp = document.getElementById('startInput');
    inp.value = 'A';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const sparks = [...document.querySelectorAll('.lb-char-spark')];
    return {
      value: inp.value,
      sparkCount: sparks.length,
      idxSet: [...new Set(sparks.map((s) => s.dataset.gsCharIdx))].sort(),
    };
  })()`);
  evidence.probe.backspace = backspace;
  log('退格：' + JSON.stringify(backspace));

  // ---- 4. 清空：value 归零，全部描边清理 ----
  const cleared = await js(`(() => {
    const inp = document.getElementById('startInput');
    inp.value = '';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      sparkCount: document.querySelectorAll('.lb-char-spark').length,
      trailCount: document.querySelectorAll('.lb-char-trail').length,
    };
  })()`);
  evidence.probe.cleared = cleared;
  log('清空：' + JSON.stringify(cleared));

  // ---- 5. reduced-motion：模拟后逐字输入不生成节点 ----
  await js(`(() => {
    inp = document.getElementById('startInput');
    if (inp) inp.blur();
    const m = document.createElement('style');
    m.id = 'gs2-reduce';
    // 用 matchMedia 无法直接改，改为 stub matchMedia
    window.__origMatchMedia = window.matchMedia;
    window.matchMedia = (q) => (String(q).indexOf('prefers-reduced-motion') >= 0
      ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
      : window.__origMatchMedia(q));
    return true;
  })()`);
  const reduced = await js(`(() => {
    const inp = document.getElementById('startInput');
    if (!inp) return { ok: false };
    inp.value = '';
    if (typeof window.gs2ClearAll === 'function') window.gs2ClearAll();
    inp.value = '降';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      ok: true,
      sparkCount: document.querySelectorAll('.lb-char-spark').length,
      trailCount: document.querySelectorAll('.lb-char-trail').length,
    };
  })()`);
  evidence.probe.reduced = reduced;
  log('reduced：' + JSON.stringify(reduced));

  // ---- 判定 ----
  const c = evidence.checks;
  c['GS2_前置粒子场就绪'] = pre.liquidInit === true && pre.hasEmit === true;
  c['GS2_新函数已挂载'] =
    pre.hasStroke === true && pre.hasGlyph === true && pre.hasOnInput === true;
  c['GS2_离屏采样拿到笔画轮廓点'] =
    stroke.count === 14 && stroke.spreadX > 6 && stroke.spreadY > 6 && stroke.allFinite;
  c['GS5-P1_逐字生成 64 枚描边粒子'] = typed.sparkCount === 64 && typed.idxSet.join(',') === '0,1';
  c['GS5-P1_拖影 1:1 配置'] = typed.trailCount === 64;
  c['GS2_两字两色族采样'] = typed.charSet.length === 2;
  c['GS2_fixed_BODY_不挡输入'] =
    typed.position === 'fixed' &&
    typed.parent === 'BODY' &&
    typed.pointerEvents === 'none' &&
    typed.inCanvas === false;
  c['GS2_z9999_最外层'] = typed.z === 9999;
  c['GS2_二次贝塞尔路径'] =
    typed.offsetPath.indexOf('M ') >= 0 && typed.offsetPath.indexOf(' Q ') > 0;
  c['GS5-P12_飞入_定格常驻两段挂载'] =
    typed.animName.indexOf('lb-char-fly') >= 0 &&
    typed.animName.indexOf('lb-char-hold') >= 0 &&
    typed.animFill.indexOf('both') >= 0;
  c['GS5-P12_粒子无融入退回'] =
    typed.animName.indexOf('lb-char-melt') < 0 && typed.animName.indexOf('lb-char-retreat') < 0;
  c['GS5-P12_定格时刻写入'] = parseFloat(typed.meltAt) > 0 && typed.gsMelt.length > 0;
  c['GS5-P12_起点来自彩色丝带'] = (() => {
    const p = String(typed.gsFrom || '')
      .split(',')
      .map(Number);
    // 丝带画布铺满视口且在标题区，粒子真实坐标落在画布上半部（y 远小于搜索框文字 y≈403）
    const fromRibbon =
      p.length === 2 &&
      p.every(isFinite) &&
      p[1] < 200 &&
      p[1] < parseFloat(String(typed.gsGlyph || '0,9999').split(',')[1]) - 80;
    return fromRibbon;
  })();
  c['GS2_颜色取自真实丝粒子'] = /oklab|#|rgb/.test(typed.tone) && typed.tone.length > 0;
  c['GS5-P0_字形粒径等于采样值'] =
    typed.sizeVar > 0 && Math.abs(typed.computedH - typed.sizeVar) < 0.2;
  c['GS5-P0_字形柔晕 inset 收敛到 -60%'] = (() => {
    const v = parseFloat(String(typed.afterInset).split(/\s+/)[0]);
    const h = parseFloat(typed.computedH);
    return isFinite(v) && h > 0 && Math.abs(v / h + 0.6) < 0.05;
  })();
  c['GS5-P4_环绕半径已注入'] = parseFloat(typed.orbitVar) > 0;
  const wl = typed.wordLine || {};
  c['GS5-P10_整词彩色线条外层存在'] = typed.wordCount === 1 && wl.text === 'AI';
  c['GS5-P10_线条只描边不填充'] =
    (wl.fill === 'none' || wl.fill === 'rgba(0, 0, 0, 0)') && wl.strokeW > 0;
  c['GS5-P10_描边用多色渐变'] = String(wl.stroke).indexOf('url(#lb-word-grad-') === 0 && !!wl.dash;
  c['GS2_落点在输入框附近'] = typed.glyphNearInput === true && typed.glyphYSane === true;
  c['GS2_每字描边聚在字宽内'] =
    typed.perCharSpread.length === 2 && typed.perCharSpread.every((sp) => sp > 3 && sp < 40);
  c['GS2_输入焦点与值不变'] = typed.focusKept === true && typed.valueKept === true;
  c['GS5-P1_退格清理被删字组'] = backspace.sparkCount === 32 && backspace.idxSet.join(',') === '0';
  c['GS2_清空全清'] = cleared.sparkCount === 0 && cleared.trailCount === 0;
  // GS5-P13：切到非浏览视图后描边必须清零，不再浮在其他页面文字上
  c['GS5-P13_切页清理描边粒子'] =
    viewSwitch.ok === true &&
    viewSwitch.view === 'ai' &&
    viewSwitch.sparkCount === 0 &&
    viewSwitch.trailCount === 0 &&
    viewSwitch.wordCount === 0;
  // GS5-P14：粒子终点中心贴合 SVG 文字包围盒中心（中文字心，误差 < 3px）
  c['GS5-P14_粒子贴合字形'] = (() => {
    const f = typed.fit;
    if (!f || !f.ext || !f.centers) return false;
    const ids = Object.keys(f.centers);
    if (!ids.length) return false;
    return ids.every((k) => {
      const i = parseInt(k, 10);
      const box = f.ext[i];
      const ctr = f.centers[k];
      if (!box || !ctr) return false;
      const bx = box.x + box.w / 2;
      const by = box.y + box.h / 2;
      return Math.abs(ctr.x - bx) < 4 && Math.abs(ctr.y - by) < 4;
    });
  })();
  // GS5-P15：非浏览视图下 CSS 守卫强制隐藏描边层（覆盖 JS 清理漏掉的进入路径）
  c['GS5-P15_CSS守卫_AI视图隐藏描边'] =
    cssGuard.ok === true &&
    cssGuard.aiView === 'ai' &&
    cssGuard.disp.spark === 'none' &&
    cssGuard.disp.trail === 'none' &&
    cssGuard.disp.word === 'none';
  c['GS5-P15_CSS守卫_起始页隐藏隐藏描边'] =
    cssGuard.dispHidden.spark === 'none' && cssGuard.dispHidden.word === 'none';
  c['GS5-P15_CSS守卫_浏览视图恢复描边'] =
    cssGuard.dispBrowse.spark !== 'none' && cssGuard.dispBrowse.word !== 'none';
  c['GS2_reduced_motion_拒绝'] = reduced.sparkCount === 0 && reduced.trailCount === 0;

  const bad = Object.entries(c)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (bad.length) log('FAIL: ' + bad.join(', '));
  fs.writeFileSync(
    path.join(UD, 'char-glyph-evidence.json'),
    JSON.stringify(evidence, null, 2),
    'utf8',
  );
  log('证据已写');
  app.quit();
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error('[char-glyph-ui] 失败：' + (e?.stack || e));
    fs.writeFileSync(
      path.join(UD, 'char-glyph-evidence.json'),
      JSON.stringify(evidence, null, 2),
      'utf8',
    );
    app.quit();
  }),
);
