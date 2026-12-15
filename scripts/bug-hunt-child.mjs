/**
 * 粒子改动 bug 实验 · Electron 子进程（只读观察，不改源码）
 * 覆盖 GS1 两段引导 + GS2 逐字描边的高风险场景：
 *   A 控制台错误 / 未捕获异常全程监听
 *   B 快速连续逐字输入（含中文 / emoji / 空格）
 *   C 长文本粘贴（>24 字上限）
 *   D delete/backspace 到空、中间删字索引对齐
 *   E IME composition 中间态不描边、compositionend 兜底
 *   F 提交后清理、失焦处理
 *   G focus 二次触发不叠加（在飞守卫）
 *   H 窗口 resize 后坐标连续
 *   I reduced-motion 守卫
 *   J DOM 有界 + 自清不残留
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.SG_ROOT;
const UD = process.env.SG_UD;
if (UD) app.setPath('userData', UD); // 隔离用户数据：默认 userData 里残留的标签会让起始页 hidden
const log = (m) => console.log('[bug-hunt] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), root: ROOT, checks: {}, probe: {}, consoleErrors: [], pageErrors: [] };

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

const CONV = { id: 'c1', title: 'bug-hunt', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'bug-hunt', workEnabled: false }, conversations: [CONV] });

async function main() {
  // 独立 userData，避免与其他 Electron 探针共享 localStorage 导致起始视图状态污染
  try { app.setPath('userData', UD); } catch (_) {}
  const win = new BrowserWindow({
    width: 1440, height: 900, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });

  // A. 全程监听渲染进程错误
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) evidence.consoleErrors.push({ level, message: String(message).slice(0, 300) });
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    evidence.pageErrors.push({ kind: 'render-process-gone', details: JSON.stringify(details) });
  });

  for (const name of ['aichat:config-get', 'aichat:usage-summary', 'cli:state', 'memory:list', 'skills:list',
    'grabber:get-config', 'privacy:get', 'zoom:get', 'agent:state', 'suggest:status', 'crash:status',
    'flags:status', 'app:meta', 'roundtable:state', 'desktop:state', 'perf:enabled', 'aichat:workspace-info',
    'aichat:artifact-list', 'aichat:process-list', 'aichat:aichat-search', 'aichat:search', 'private-bm:state', 'bm:state',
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
  registerUiHandler('aichat:send', () => ({ ok: true, text: 'stub' }));

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await win.webContents.executeJavaScript(
    'try { localStorage.setItem("mini-browser.start-view.v1", "browse"); } catch (e) {}',
  );
  await win.webContents.reload();
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  // 前台化：后台窗口 rAF/setTimeout 会被 Chromium 节流
  win.show();
  win.focus();
  await sleep(250);
  const js = (code) => win.webContents.executeJavaScript(code);
  const c = (k, v, note) => { evidence.checks[k] = !!v; if (note !== undefined) (evidence.probe.notes ||= {})[k] = note; };

  // ---- 前置 ----
  const pre = await js(`(() => ({
    view: document.getElementById('startPage')?.dataset.view || '',
    liquidInit: !!(window.__liquid && window.__liquid.initialized && window.__liquid.initialized()),
    hasEmit: typeof window.__liquid?.ribbonEmit === 'function',
    hasStroke: typeof window.gs2StrokePoints === 'function',
    hasGlyph: typeof window.launchCharGlyph === 'function',
    hasOnInput: typeof window.gs2OnInput === 'function',
    hasTarget: !!document.getElementById('startInput'),
    errorsAtStart: 0,
  }))()`);
  evidence.probe.pre = pre;
  log('前置：' + JSON.stringify(pre));
  c('前置_五项接口齐备', pre.liquidInit && pre.hasEmit && pre.hasStroke && pre.hasGlyph && pre.hasOnInput && pre.hasTarget);

  const clearAll = () => js(`(() => {
    if (typeof window.gs2ClearAll === 'function') window.gs2ClearAll();
    document.querySelectorAll('.lb-guide-spark,.lb-guide-trail,.lb-char-spark,.lb-char-trail').forEach(n=>n.remove());
    const t = document.getElementById('startInput'); if (t) delete t.dataset.guideHit;
    return true;
  })()`);

  // ---- B. 快速连续逐字输入（含中文/emoji/空格）----
  await clearAll();
  const fast = await js(`(() => {
    const inp = document.getElementById('startInput');
    inp.value = ''; inp.focus();
    const text = 'Hello 世界AI🚀';
    const chars = Array.from(text);
    const events = [];
    for (const ch of chars) {
      inp.value += ch;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      events.push([ch, document.querySelectorAll('.lb-char-spark').length]);
    }
    const cs = getComputedStyle(inp);
    return {
      value: inp.value, expect: text,
      sparkCount: document.querySelectorAll('.lb-char-spark').length,
      trailCount: document.querySelectorAll('.lb-char-trail').length,
      focusKept: document.activeElement === inp,
      pointerNone: getComputedStyle(document.querySelector('.lb-char-spark') || document.body).pointerEvents === 'none',
      idxSet: [...new Set([...document.querySelectorAll('.lb-char-spark')].map(s=>s.dataset.gsCharIdx))].length,
      events: events,
    };
  })()`);
  evidence.probe.fastType = fast;
  log('快速逐字：' + JSON.stringify({ value: fast.value, sparks: fast.sparkCount, trails: fast.trailCount, idx: fast.idxSet }));
  c('B1_快速逐字_value完整', fast.value === fast.expect, fast.value);
  c('B2_快速逐字_焦点保留', fast.focusKept);
  // 空格无字形轮廓 → 不生成描边是预期；用非空字符数作为期望
  const nonSpaceCount = Array.from(fast.expect).filter((ch) => ch.trim()).length;
  c('B3_快速逐字_每非空字符一组描边', fast.idxSet === nonSpaceCount, fast.idxSet + '/' + nonSpaceCount);
  c('B4_快速逐字_粒子不吃指针', fast.pointerNone);
  c('B5_快速逐字_主拖影1比1', fast.trailCount === fast.sparkCount, fast.trailCount + '/' + fast.sparkCount);

  // ---- D2. 退格删尾字：索引对齐（合法场景）----
  const midDel = await js(`(() => {
    const inp = document.getElementById('startInput');
    const set = (v) => { inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); };
    if (typeof window.gs2ClearAll === 'function') window.gs2ClearAll();
    set('ABC');
    set('AB'); // 末尾退格删掉 C
    const idx = [...new Set([...document.querySelectorAll('.lb-char-spark')].map(s=>+s.dataset.gsCharIdx))].sort((a,b)=>a-b);
    const chars = [...new Set([...document.querySelectorAll('.lb-char-spark')].map(s=>s.dataset.gsChar))];
    return { idx, chars, value: inp.value, groups: idx.length };
  })()`);
  evidence.probe.midDelete = midDel;
  log('退格删尾：' + JSON.stringify(midDel));
  c('D2_退格后描边组数=字数', midDel.groups === Array.from(midDel.value).length && midDel.chars.join('') === midDel.value, JSON.stringify(midDel.chars));

  // ---- D3. 中间删字后继续输入：新字应落在正确索引（诊断潜在错位）----
  const midInsert = await js(`(() => {
    const inp = document.getElementById('startInput');
    const set = (v) => { inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); };
    if (typeof window.gs2ClearAll === 'function') window.gs2ClearAll();
    set('ABC'); set('AB'); set('AXB'); // 删 C 后在中间插 X
    const groups = {};
    document.querySelectorAll('.lb-char-spark').forEach(s => {
      const i = s.dataset.gsCharIdx; (groups[i] ||= new Set()).add(s.dataset.gsChar);
    });
    const map = {}; Object.keys(groups).forEach(k => map[k] = [...groups[k]].join(''));
    return { value: inp.value, map };
  })()`);
  evidence.probe.midInsert = midInsert;
  log('中间插入：' + JSON.stringify(midInsert));
  // 期望：每个索引的描边字符 == value 对应字符（中间插入 X 后应为 {0:A,1:X,2:B}）
  const expectedMid = Array.from(midInsert.value).reduce((m, ch, i) => { m[i] = ch; return m; }, {});
  const midOk = JSON.stringify(midInsert.map) === JSON.stringify(expectedMid);
  c('D3_中间插入_描边索引对账', midOk, '期望' + JSON.stringify(expectedMid) + ' 实际' + JSON.stringify(midInsert.map));

  // ---- C. 长文本粘贴（>24 字上限）----
  await clearAll();
  const paste = await js(`(() => {
    const inp = document.getElementById('startInput');
    inp.value = 'a'.repeat(60);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const sparks = document.querySelectorAll('.lb-char-spark');
    const idx = [...new Set([...sparks].map(s=>+s.dataset.gsCharIdx))].sort((a,b)=>a-b);
    return { valueLen: inp.value.length, sparkCount: sparks.length, idxMax: idx.length?idx[idx.length-1]:-1, idxCount: idx.length };
  })()`);
  evidence.probe.paste = paste;
  log('长文本粘贴：' + JSON.stringify(paste));
  c('C1_长粘贴_上限24字', paste.idxCount <= 24 && paste.idxCount > 0, paste.idxCount);
  c('C2_长粘贴_节点有界', paste.sparkCount <= 24*14, paste.sparkCount);

  // ---- D. 清空到空 ----
  const emptied = await js(`(() => {
    const inp = document.getElementById('startInput');
    inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      sparks: document.querySelectorAll('.lb-char-spark').length,
      trails: document.querySelectorAll('.lb-char-trail').length,
      value: inp.value,
    };
  })()`);
  evidence.probe.emptied = emptied;
  log('清空：' + JSON.stringify(emptied));
  c('D1_清空_描边全清', emptied.sparks === 0 && emptied.trails === 0, emptied.sparks + '/' + emptied.trails);

  // ---- E. IME composition ----
  await clearAll();
  const ime = await js(`(() => {
    const inp = document.getElementById('startInput');
    inp.value = ''; inp.focus();
    inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    inp.value = 'ni'; inp.dispatchEvent(new Event('input', { bubbles: true, isComposing: true }));
    const during = document.querySelectorAll('.lb-char-spark').length;
    inp.value = '你';
    inp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }));
    const after = {
      sparks: document.querySelectorAll('.lb-char-spark').length,
      firstChar: document.querySelector('.lb-char-spark')?.dataset.gsChar || '',
      value: inp.value,
    };
    return { during, after };
  })()`);
  evidence.probe.ime = ime;
  log('IME：' + JSON.stringify(ime));
  c('E1_IME_组合期不描边', ime.during === 0, ime.during);
  c('E2_IME_end后落字', ime.after.sparks > 0 && ime.after.firstChar === '你', JSON.stringify(ime.after));

  // ---- G. focus 二次触发不叠加 ----
  await clearAll();
  const guard = await js(`(() => {
    const inp = document.getElementById('startInput');
    inp.value = ''; inp.blur();
    inp.focus();
    const s1 = document.querySelectorAll('.lb-guide-spark').length;
    inp.blur(); inp.focus();
    const s2 = document.querySelectorAll('.lb-guide-spark').length;
    return { first: s1, second: s2 };
  })()`);
  evidence.probe.focusGuard = guard;
  log('focus守卫：' + JSON.stringify(guard));
  c('G1_focus二次触发不叠加', guard.first <= 96 && guard.second <= 96, guard.first + '→' + guard.second);

  // ---- H. resize 坐标连续（先重新输入让粒子存在）----
  await js(`(() => {
    const inp = document.getElementById('startInput');
    if (typeof window.gs2ClearAll === 'function') window.gs2ClearAll();
    inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.focus();
    inp.value = 'AB'; inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  const beforeResize = await js(`(() => {
    const s = document.querySelector('.lb-char-spark');
    return s ? s.style.offsetPath : '';
  })()`);
  await win.setBounds({ x: 100, y: 100, width: 1200, height: 760 });
  await sleep(300);
  const afterResize = await js(`(() => {
    const s = document.querySelector('.lb-char-spark');
    const inp = document.getElementById('startInput');
    return {
      path: s ? s.style.offsetPath : '',
      value: inp.value,
      focusKept: document.activeElement === inp,
    };
  })()`);
  evidence.probe.resize = { before: beforeResize, after: afterResize };
  log('resize：' + JSON.stringify({ before: beforeResize.slice(0, 60), after: afterResize.path.slice(0, 60) }));
  c('H1_resize_值焦点不变', afterResize.value === 'AB' && afterResize.focusKept, afterResize.value + '/' + afterResize.focusKept);
  c('H2_resize_粒子仍在', !!afterResize.path, afterResize.path.length);

  // ---- F/I. reduced-motion ----
  await clearAll();
  const reduced = await js(`(() => {
    const inp = document.getElementById('startInput');
    // 通过覆盖 matchMedia 模拟 reduced（不新开窗口）
    const orig = window.matchMedia;
    window.matchMedia = (q) => q && q.indexOf('reduce') >= 0
      ? { matches: true, media: q, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){} }
      : orig.call(window, q);
    inp.value = ''; inp.focus();
    inp.value = 'AB'; inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('lbStart')?.click();
    const r = {
      charSparks: document.querySelectorAll('.lb-char-spark').length,
      guideSparks: document.querySelectorAll('.lb-guide-spark').length,
      value: inp.value,
    };
    window.matchMedia = orig;
    return r;
  })()`);
  evidence.probe.reduced = reduced;
  log('reduced：' + JSON.stringify(reduced));
  c('I1_reduced_逐字不发', reduced.charSparks === 0);
  c('I2_reduced_引导不发', reduced.guideSparks === 0);

  // ---- F. 提交清理 ----
  await clearAll();
  const submit = await js(`(() => {
    const inp = document.getElementById('startInput');
    const form = document.getElementById('startForm');
    inp.value = '提交测试'; inp.dispatchEvent(new Event('input', { bubbles: true }));
    const before = document.querySelectorAll('.lb-char-spark').length;
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const after = document.querySelectorAll('.lb-char-spark').length;
    return { before, after };
  })()`);
  evidence.probe.submit = submit;
  log('提交：' + JSON.stringify(submit));
  c('F1_提交后描边清理', submit.after === 0, submit.before + '→' + submit.after);

  // ---- J. 控制台/异常汇总 ----
  evidence.probe.errorCounts = { console: evidence.consoleErrors.length, page: evidence.pageErrors.length };
  c('A1_无pageerror', evidence.pageErrors.length === 0, JSON.stringify(evidence.pageErrors));
  c('A2_无console_error', evidence.consoleErrors.length === 0, JSON.stringify(evidence.consoleErrors.slice(0,5)));

  // 写证据
  const p = path.join(UD, 'bug-hunt-evidence.json');
  fs.writeFileSync(p, JSON.stringify(evidence, null, 2));
  log('证据已写：' + p);
  const checks = Object.entries(evidence.checks);
  for (const [k, v] of checks) log((v ? 'PASS ' : 'FAIL ') + k + '  ' + ((evidence.probe.notes||{})[k] ?? ''));
  const all = checks.length > 0 && checks.every(([, v]) => v);
  log('结论：' + (all ? 'ALL PASS' : 'FAIL') + ' (' + checks.filter(([,v])=>v).length + '/' + checks.length + ')');
  app.quit();
}

app.whenReady().then(main).catch((e) => { console.error('[bug-hunt] FATAL ' + (e && e.stack || e)); app.quit(); });
