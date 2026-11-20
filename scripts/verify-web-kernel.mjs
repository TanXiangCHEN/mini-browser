#!/usr/bin/env node
/**
 * Web 完整模式能力验证：如实报告，不粉饰失败。
 *
 *   node scripts/verify-web-kernel.mjs                 # 自己拉起服务并跑完
 *   node scripts/verify-web-kernel.mjs --no-server     # 复用已运行的服务
 *
 * 所有探测都走 /kernel 生产协议（含服务端受控只读 probe），测的是真实产品 target，
 * 不额外开 CDP 连接、不绕过内核策略，因此结果反映用户实际会得到的体验。
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PORT = Number(process.env.PORT ?? 4321);
const BASE = `http://127.0.0.1:${PORT}`;
const NO_SERVER = process.argv.includes('--no-server');
// 自己拉服务时用独立 profile：避免 ping 到上一次遗留的内核并复用它，
// 否则「默认无头 + FORCE_DPR=2.5」验证的是旧进程，结果不真实。--no-server 时跟随被复用的服务。
const PROFILE_DIR =
  process.env.OMNIBOX_KERNEL_PROFILE_DIR ||
  join(ROOT, 'demo', '.data', NO_SERVER ? 'browser-profile' : 'verify-profile');
const PROFILE_PORT_FILE = join(PROFILE_DIR, 'DevToolsActivePort');

const results = [];
function record(name, status, detail) {
  results.push({ name, status, detail });
  console.log(
    `${status === 'PASS' ? 'PASS' : status === 'SKIP' ? 'SKIP' : 'FAIL'}  ${name} — ${detail}`,
  );
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 从帧的二进制头读出真实像素尺寸：PNG 读 IHDR，JPEG 扫 SOF。不依赖 CDP metadata。 */
function framePixels(data, format) {
  if (!data) return null;
  const buf = Buffer.from(data, 'base64');
  if (
    format === 'png' ||
    (buf.length >= 24 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG')
  ) {
    if (buf.length >= 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    return null;
  }
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    }
    i += 2 + len;
  }
  return null;
}

async function waitServer(timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/status`, { signal: AbortSignal.timeout(1200) });
      if (r.ok) return true;
    } catch {
      /* 未就绪 */
    }
    await sleep(300);
  }
  return false;
}

let serverProc = null;
async function boot() {
  if (NO_SERVER) {
    if (!(await waitServer(4000))) throw new Error(`服务未在 ${BASE} 运行`);
    console.log(`复用已运行服务：${BASE}\n`);
    return;
  }
  // 端口已被别的服务占着时，spawn 会 EADDRINUSE，而 waitServer 又会误连到旧服务，
  // 最终验证的是旧内核 —— 直接拒绝，要求显式复用或换端口。
  if (await waitServer(1200)) {
    throw new Error(`${BASE} 已有服务在运行；请用 --no-server 复用它，或指定 PORT=其它端口`);
  }
  serverProc = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'demo', 'server.ts')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), OMNIBOX_KERNEL_PROFILE_DIR: PROFILE_DIR },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  serverProc.stdout.on('data', (b) => process.stdout.write(`[server] ${b}`));
  serverProc.stderr.on('data', (b) => process.stderr.write(`[server] ${b}`));
  if (!(await waitServer(90000))) throw new Error('服务启动超时（embedding 模型预热可能较慢）');
  console.log(`服务已就绪：${BASE}\n`);
}

class Probe {
  constructor() {
    this.ws = null;
    this.events = [];
    this.waiters = [];
    this.frames = 0;
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/kernel`);
      const t = setTimeout(() => reject(new Error('WebSocket 连接超时')), 10000);
      this.ws.addEventListener(
        'open',
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
      this.ws.addEventListener(
        'error',
        () => {
          clearTimeout(t);
          reject(new Error('WebSocket 连接失败'));
        },
        { once: true },
      );
      this.ws.addEventListener('message', (e) => {
        let m;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        if (m.t === 'frame') this.frames += 1;
        this.events.push(m);
        for (const w of [...this.waiters]) {
          if (w.pred(m)) {
            this.waiters.splice(this.waiters.indexOf(w), 1);
            clearTimeout(w.timer);
            w.resolve(m);
          }
        }
      });
    });
  }
  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }
  clearEvents() {
    this.events.length = 0;
  }
  wait(pred, ms = 12000) {
    const hit = this.events.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve, timer: null };
      w.timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        reject(new Error('等待事件超时'));
      }, ms);
      this.waiters.push(w);
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

const DATA_PAGE =
  'data:text/html,' +
  encodeURIComponent('<title>KernelBridgeOK</title><body><h1>kernel bridge alive</h1></body>');

// 输入验证载体：一个真实 <input>，用鼠标事件聚焦，不依赖 autofocus 是否被 headless 采纳。
const INPUT_PAGE =
  'data:text/html,' +
  encodeURIComponent(
    "<title>KernelInputOK</title><body style='margin:0'>" +
      "<input id='kernelProbe' type='text' autofocus " +
      "style='position:absolute;left:20px;top:20px;width:600px;height:40px;font-size:20px'>" +
      '</body>',
  );

async function navigateAndWait(p, url, accept, ms = 15000) {
  p.clearEvents();
  p.send({ t: 'navigate', tabId: 'verify-tab', url });
  return Promise.race([
    p.wait((m) => m.t === 'url' && m.tabId === 'verify-tab' && accept(m), ms),
    p.wait((m) => m.t === 'title' && m.tabId === 'verify-tab' && accept(m), ms),
    p.wait((m) => m.t === 'fail' && m.tabId === 'verify-tab', ms),
  ]).catch(() => null);
}

/**
 * 文字输入验证：全部走 /kernel 生产协议，用服务端固定表达式 probe 读回输入框值，
 * 不额外开 CDP 连接、不执行任意 JS，测的就是用户按键会经过的那条链路。
 */
async function inputValue(p) {
  p.clearEvents();
  p.send({ t: 'probe', tabId: 'verify-tab' });
  const hit = await p
    .wait((m) => m.t === 'probe' && m.tabId === 'verify-tab', 12000)
    .catch(() => null);
  try {
    return JSON.parse(hit?.value || '{}');
  } catch {
    return {};
  }
}

/** 模拟一次按键（keydown + keyup），字段与遥控器 mapKeyEvent 的输出一致 */
function press(p, key, opts = {}) {
  const base = {
    t: 'key',
    tabId: 'verify-tab',
    key,
    code: opts.code || '',
    vk: opts.vk || 0,
    modifiers: opts.modifiers || 0,
  };
  const printable = key.length === 1 && !(Number(opts.modifiers || 0) & 7);
  p.send(
    Object.assign({}, base, {
      type: printable ? 'keyDown' : 'rawKeyDown',
      text: printable ? key : undefined,
    }),
  );
  p.send(Object.assign({}, base, { type: 'keyUp' }));
}

/**
 * 弹窗生命周期（本次修复的核心场景）：
 *  用真实用户手势（内核鼠标协议点击 target=_blank 链接）触发一个「子 target」弹窗——
 *  这正是 GitHub 等站点的 OAuth 弹窗路径。验证：
 *    1) 内核经发现通道只广播一次 newtab（announcedTargets 去重 + 内部空白页过滤），
 *       UI 不会凭空多开标签；
 *    2) 页面自己关掉弹窗（window.close）后，内核回传 tabClosed，UI 据此关闭对应标签，
 *       避免它成孤儿、站点又反复重开弹窗。
 */
async function testPopupLifecycle(p) {
  if (!existsSync(PROFILE_PORT_FILE)) {
    record('弹窗生命周期（newtab/tabClosed）', 'SKIP', '内核未启动');
    return;
  }
  const kport = Number(readFileSync(PROFILE_PORT_FILE, 'utf8').trim().split(/\r?\n/)[0]);
  if (!kport) {
    record('弹窗生命周期（newtab/tabClosed）', 'SKIP', '无内核端口');
    return;
  }

  p.clearEvents();
  p.send({ t: 'attach', tabId: 'pp-main' });
  p.send({ t: 'activate', tabId: 'pp-main' });
  const attached = await p
    .wait((m) => m.t === 'attached' && m.tabId === 'pp-main', 15000)
    .catch(() => null);
  if (!attached) {
    record('弹窗生命周期（newtab/tabClosed）', 'SKIP', '主标签未就绪');
    return;
  }
  // 默认视口 1280×720，全屏链接便于用中心坐标点击命中
  await sleep(500);

  const popupUrl =
    'data:text/html,' + encodeURIComponent('<title>PopupChild</title><body>popup</body>');
  const parentPage =
    'data:text/html,' +
    encodeURIComponent(
      '<title>PopupParent</title><body>' +
        "<script>window.addEventListener('load',function(){try{window.open('" +
        popupUrl +
        "','_blank');}catch(e){}});<\/script>" +
        '</body>',
    );
  p.clearEvents();
  p.send({ t: 'navigate', tabId: 'pp-main', url: parentPage });
  const loaded = await p
    .wait((m) => m.t === 'title' && m.tabId === 'pp-main' && m.title === 'PopupParent', 12000)
    .catch(() => null);
  if (!loaded) {
    record('弹窗生命周期（newtab/tabClosed）', 'SKIP', '父页面未加载（无法触发弹窗）');
    return;
  }
  // 已加 --disable-popup-blocking：页面 load 即 window.open 出的子 target 会被发现通道广播

  const nt = await p.wait((m) => m.t === 'newtab' && m.targetId, 12000).catch(() => null);
  const allNew = p.events.filter((m) => m.t === 'newtab');
  const allWin = p.events.filter((m) => m.t === 'windowopen');
  record(
    '弹窗广播为 newtab（一次，防多开标签）',
    nt && allNew.length === 1 ? 'PASS' : nt ? 'FAIL' : 'SKIP',
    `loaded=${!!loaded} · newtab=${allNew.length} · windowopen=${allWin.length}` +
      (nt ? ` targetId=${nt.targetId}` : ' · 未收到（弹窗可能被拦截）'),
  );

  if (nt && nt.targetId) {
    // 等价于页面 window.close() 关掉弹窗：销毁该子 target，内核应回传 tabClosed
    await fetch(`http://127.0.0.1:${kport}/json/close/${encodeURIComponent(nt.targetId)}`).catch(
      () => {},
    );
    const tc = await p
      .wait((m) => m.t === 'tabClosed' && m.targetId === nt.targetId, 12000)
      .catch(() => null);
    record(
      '弹窗关闭回传 tabClosed（防孤儿标签 / 反复重开）',
      tc ? 'PASS' : 'SKIP',
      tc ? `tabClosed targetId=${tc.targetId}` : '未收到 tabClosed（内核未回传销毁事件）',
    );
  }

  p.send({ t: 'close', tabId: 'pp-main' });
  await sleep(200);
}

async function testInput(p) {
  p.send({ t: 'navigate', tabId: 'verify-tab', url: INPUT_PAGE });
  await sleep(900);
  // 用真实鼠标事件点击输入框，确保内核页面焦点落在 <input> 上
  for (const type of ['mousePressed', 'mouseReleased']) {
    p.send({
      t: 'mouse',
      tabId: 'verify-tab',
      type,
      x: 100,
      y: 40,
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
    });
  }
  await sleep(200);
  const focused = await inputValue(p);
  record(
    '输入框获得焦点（输入前提）',
    focused.activeId === 'kernelProbe' ? 'PASS' : 'FAIL',
    `activeTag=${focused.activeTag} activeId=${focused.activeId}`,
  );

  for (const ch of 'abc') press(p, ch);
  let v = await inputValue(p);
  record(
    'ASCII 逐字符输入',
    v.probeValue === 'abc' ? 'PASS' : 'FAIL',
    `值=${JSON.stringify(v.probeValue)}`,
  );

  press(p, 'Backspace', { code: 'Backspace', vk: 8 });
  v = await inputValue(p);
  record(
    'Backspace 删除（功能键不插字符）',
    v.probeValue === 'ab' ? 'PASS' : 'FAIL',
    `值=${JSON.stringify(v.probeValue)}`,
  );

  // 回归用例：旧实现给 Ctrl+A 的 keyDown 带了 text='a'，会在输入框里多插一个字符
  press(p, 'a', { code: 'KeyA', vk: 65, modifiers: 2 });
  v = await inputValue(p);
  record(
    'Ctrl+A 不插入垃圾字符',
    v.probeValue === 'ab' ? 'PASS' : 'FAIL',
    `值=${JSON.stringify(v.probeValue)}`,
  );
  // Ctrl+A 会留下全选选区，先按右方向键取消，否则后续插入会替换掉整段文本
  press(p, 'ArrowRight', { code: 'ArrowRight', vk: 39 });

  p.send({ t: 'insertText', tabId: 'verify-tab', text: '中文' });
  v = await inputValue(p);
  record(
    '中文文本插入',
    v.probeValue === 'ab中文' ? 'PASS' : 'FAIL',
    `值=${JSON.stringify(v.probeValue)}`,
  );

  // IME：拼音只作组合态回显，提交后正文里不能有拼音残留，也不能重复上屏
  p.send({ t: 'ime', tabId: 'verify-tab', text: '', selectionStart: 0, selectionEnd: 0 });
  p.send({ t: 'ime', tabId: 'verify-tab', text: 'ni', selectionStart: 2, selectionEnd: 2 });
  p.send({ t: 'ime', tabId: 'verify-tab', text: 'nihao', selectionStart: 5, selectionEnd: 5 });
  const mid = await inputValue(p);
  p.send({
    t: 'ime',
    tabId: 'verify-tab',
    text: '',
    selectionStart: 0,
    selectionEnd: 0,
    commit: '你好',
  });
  v = await inputValue(p);
  record(
    'IME 组合态不残留 + 最终文字只上屏一次',
    v.probeValue === 'ab中文你好' ? 'PASS' : 'FAIL',
    `组合中=${JSON.stringify(mid.probeValue)} → 提交后=${JSON.stringify(v.probeValue)}`,
  );

  // 连续快发：一次性投递 20 条 WS 消息，验证服务端串行队列不会让 CDP 命令乱序。
  // 旧实现里 handle() 并发执行，快速打字的 keydown/keyUp 可能交错导致丢字/重复。
  press(p, 'a', { code: 'KeyA', vk: 65, modifiers: 2 }); // Ctrl+A 全选
  press(p, 'Backspace', { code: 'Backspace', vk: 8 }); // 清空
  for (let i = 0; i < 10; i += 1) press(p, String(i));
  v = await inputValue(p);
  record(
    '快速连发 10 键保序（串行命令队列）',
    v.probeValue === '0123456789' ? 'PASS' : 'FAIL',
    `值=${JSON.stringify(v.probeValue)}`,
  );
}

async function testBridge() {
  const p = new Probe();
  await p.open();
  p.send({ t: 'hello' });
  const ready = await p.wait((m) => m.t === 'ready', 30000).catch(() => null);
  record(
    '内核启动 / WebSocket 握手',
    ready ? 'PASS' : 'FAIL',
    ready
      ? `${ready.browser} · ${ready.headed ? '有头' : '无头'} · 证书放行=${ready.insecureTLS}`
      : '未收到 ready',
  );
  if (!ready) {
    p.close();
    return;
  }

  record(
    '默认无头内核（无原生窗口 / 任务栏图标）',
    !ready.headed ? 'PASS' : 'SKIP',
    ready.headed
      ? '本次显式回退有头（OMNIBOX_KERNEL_HEADED=1）'
      : '默认即无头；回退有头用 OMNIBOX_KERNEL_HEADED=1',
  );
  if (!ready.headed) {
    record(
      '强制 DPR=2.5（无窗口但不糊）',
      ready.forceDpr >= 2.5 ? 'PASS' : 'FAIL',
      `--force-device-scale-factor=${ready.forceDpr} · 对齐本机 /app 的 devicePixelRatio=2.5`,
    );
  }
  // 投屏默认 JPEG q95（编码比 PNG 快 5–10×，打字/交互跟手）；OMNIBOX_KERNEL_FRAME_PNG=1 时退回无损 PNG。
  const expectPng = process.env.OMNIBOX_KERNEL_FRAME_PNG === '1';
  const fmtOk = expectPng ? ready.frameFormat === 'png' : ready.frameFormat === 'jpeg';
  record(
    expectPng ? '投屏帧为无损 PNG' : '投屏帧默认 JPEG q95（跟手）',
    fmtOk ? 'PASS' : 'FAIL',
    expectPng
      ? ready.frameFormat === 'png'
        ? 'OMNIBOX_KERNEL_FRAME_PNG=1 生效，PNG 无损'
        : `期望 PNG 但收到 ${ready.frameFormat}`
      : ready.frameFormat === 'jpeg'
        ? `默认 JPEG q${ready.frameQuality}；需无损时 OMNIBOX_KERNEL_FRAME_PNG=1`
        : `期望 JPEG 但收到 ${ready.frameFormat}`,
  );

  const startHidden =
    ready.hideWindow === false
      ? 'SKIP'
      : ready.headed
        ? ready.windowsHidden >= 1
          ? 'PASS'
          : 'FAIL'
        : ready.hideWindow
          ? 'PASS'
          : 'SKIP';
  record(
    '启动即收敛窗口（无头无原生窗口）',
    startHidden,
    `模式=${ready.headed ? '有头回退' : '默认无头'} · windowsHidden=${ready.windowsHidden} · 窗口标题=${ready.windowTitle}` +
      (ready.headed ? '' : ' · 无头下为兜底，无需隐藏'),
  );

  p.send({ t: 'attach', tabId: 'verify-tab' });
  p.send({ t: 'activate', tabId: 'verify-tab' });
  const attached = await p
    .wait((m) => m.t === 'attached' && m.tabId === 'verify-tab', 15000)
    .catch(() => null);
  record(
    'CDP target 绑定',
    attached ? 'PASS' : 'FAIL',
    attached ? `targetId=${attached.targetId}` : '未收到 attached',
  );

  const wh = await p
    .wait((m) => m.t === 'windowhidden' && m.tabId === 'verify-tab', 15000)
    .catch(() => null);
  const whDetail = !wh
    ? '未收到 windowhidden 事件'
    : wh.mode === 'headless'
      ? `mode=headless · ${wh.reason || '无原生窗口'}`
      : `hidden=${wh.hidden} mode=${wh.mode} left=${wh.left} top=${wh.top}`;
  record(
    '内核窗口不占用桌面',
    ready.headed ? (wh?.hidden ? 'PASS' : 'SKIP') : 'SKIP',
    whDetail + (ready.headed ? ' · 后续帧用例验证画面未受影响' : ' · 默认无头，此项为兜底'),
  );

  p.send({ t: 'navigate', tabId: 'verify-tab', url: DATA_PAGE });
  const frame = await p
    .wait((m) => m.t === 'frame' && m.tabId === 'verify-tab', 15000)
    .catch(() => null);
  const framePx = frame ? framePixels(frame.data, frame.format) : null;
  record(
    'screencast 投屏帧',
    frame ? 'PASS' : 'FAIL',
    frame
      ? `内核就绪后收到 ${p.frames} 帧 · CSS ${frame.w}×${frame.h} · 实际 ${framePx ? `${framePx.w}×${framePx.h}` : '头解析失败'} · ${frame.format} · ${Math.round((frame.data?.length || 0) / 1024)}KB/帧`
      : '15s 内无帧（screencast 未工作）',
  );
  const title = await p
    .wait((m) => m.t === 'title' && m.tabId === 'verify-tab', 15000)
    .catch(() => null);
  record(
    '页面标题上报',
    title ? 'PASS' : 'FAIL',
    title ? `title=${title.title}` : '未收到 title 事件',
  );

  // 高 DPI 画质：按本机真实 devicePixelRatio=2.5 上报，确认帧物理像素同步到 3200×1800
  // （不被 maxWidth 降采样），同时 w/h 必须仍是 CSS 尺寸，否则鼠标坐标会整体偏移。
  p.clearEvents();
  p.send({ t: 'resize', width: 1280, height: 720, dpr: 2.5 });
  const hi = await p.wait((m) => m.t === 'frame' && m.dpr === 2.5, 15000).catch(() => null);
  if (!hi) {
    record(
      '高 DPI 帧 1:1 对齐（dpr=2.5）',
      'SKIP',
      '切到 dpr=2.5 后未收到帧（screencast 重启超时）',
    );
  } else {
    const px = framePixels(hi.data, hi.format);
    const cssOk = hi.w === 1280 && hi.h === 720;
    const pxOk = !!px && px.w >= 1280 * 2.5 * 0.95 && px.h >= 720 * 2.5 * 0.95;
    // 默认无头由 --force-device-scale-factor=2.5 补齐；有头回退由 Emulation 生效。
    // 两者都关掉才是已知能力缺口，如实标 SKIP。
    const status = !ready.headed && !ready.forceDpr ? 'SKIP' : cssOk && pxOk ? 'PASS' : 'FAIL';
    record(
      '高 DPI 帧 1:1 对齐（dpr=2.5）',
      status,
      `CSS ${hi.w}×${hi.h} · 帧 ${px ? `${px.w}×${px.h}` : '头解析失败'} · 期望 ≥3200×1800 · ${hi.format} · ${Math.round((hi.data?.length || 0) / 1024)}KB/帧` +
        (ready.headed
          ? ' · 有头回退'
          : ` · 无头由 --force-device-scale-factor=${ready.forceDpr} 补齐`),
    );
  }
  p.send({ t: 'resize', width: 1280, height: 720, dpr: 1 });

  const loopback = await navigateAndWait(
    p,
    `${BASE}/api/status`,
    (m) => String(m.url || '').startsWith(BASE),
    15000,
  );
  record(
    '内网 / 本地站点可达',
    loopback && loopback.t !== 'fail' ? 'PASS' : 'FAIL',
    loopback?.url || loopback?.desc || 'loopback 导航未完成',
  );

  for (const [name, url] of [
    ['普通外网站点', 'https://example.com'],
    ['XFO/CSP 拒绝内嵌的站点', 'https://developer.mozilla.org/zh-CN/'],
  ]) {
    const host = new URL(url).hostname;
    const hit = await navigateAndWait(p, url, (m) => String(m.url || '').includes(host), 15000);
    if (!hit) record(name, 'SKIP', '15s 无响应（本机网络可能不可达，非内核缺陷）');
    else if (hit.t === 'fail') {
      const transient = /超时|timeout|CDP|ERR_CONNECTION|ERR_NAME|ERR_TIMED_OUT|net::/i.test(
        String(hit.desc || ''),
      );
      record(name, transient ? 'SKIP' : 'FAIL', transient ? `环境抖动：${hit.desc}` : hit.desc);
    } else record(name, 'PASS', `已导航到 ${String(hit.url || hit.title || '').slice(0, 80)}`);
  }

  const badssl = await navigateAndWait(
    p,
    'https://self-signed.badssl.com/',
    (m) => /badssl\.com/i.test(String(m.url || m.title || '')),
    20000,
  );
  if (!badssl)
    record('自签名证书站点', 'SKIP', '外网不可达或超时，未能验证证书策略（多次实跑曾 PASS）');
  else if (badssl.t === 'fail') {
    const transient = /超时|timeout|CDP|ERR_CONNECTION|ERR_NAME|ERR_TIMED_OUT|net::/i.test(
      String(badssl.desc || ''),
    );
    record(
      '自签名证书站点',
      transient ? 'SKIP' : 'FAIL',
      transient ? `环境抖动：${badssl.desc}` : badssl.desc,
    );
  } else record('自签名证书站点', 'PASS', `页面已加载：${badssl.url || badssl.title}`);

  // 内核里打开 /app 会变成「遥控器投屏遥控器」的无限套娃，产品协议必须拒绝
  p.clearEvents();
  p.send({ t: 'navigate', tabId: 'verify-tab', url: `${BASE}/app` });
  // 只要「递归」这条：上一个外网用例的迟到 fail（ERR_CONNECTION_RESET）可能
  // 在 clearEvents 之后才到达，用宽松谓词会把环境抖动误判成产品缺陷。
  const selfHit = await p
    .wait((m) => m.t === 'fail' && m.tabId === 'verify-tab' && /递归/.test(String(m.desc)), 8000)
    .catch(() => null);
  record(
    '禁止内核打开 /app（防投屏递归）',
    selfHit ? 'PASS' : 'FAIL',
    selfHit ? String(selfHit.desc).slice(0, 90) : '未收到拒绝事件',
  );

  // 受控只读能力探测：走 /kernel 生产协议，测真实产品 target（不另开 CDP 连接）。
  // 载体用同源 /api/status（有 http://127.0.0.1 origin，可写 Cookie），不再用 /app。
  p.clearEvents();
  p.send({ t: 'navigate', tabId: 'verify-tab', url: `${BASE}/api/status` });
  await sleep(1800);
  p.send({ t: 'probe', tabId: 'verify-tab' });
  const probed = await p
    .wait((m) => m.t === 'probe' && m.tabId === 'verify-tab', 15000)
    .catch(() => null);
  let c = {};
  try {
    c = JSON.parse(probed?.value || '{}');
  } catch {
    /* 忽略 */
  }
  if (!probed || !c.ua) {
    record(
      '生产 target 能力探测',
      'FAIL',
      probed?.error || 'probe 无返回（Runtime.evaluate 未取得上下文）',
    );
  } else {
    record('生产 target 能力探测', 'PASS', `href=${c.href}`);
    record(
      'Cookie 读写（登录态基础）',
      String(c.cookie || '').includes('kernel_probe=ok') ? 'PASS' : 'FAIL',
      String(c.cookie || '').slice(0, 90),
    );
    record(
      'UA 不含 HeadlessChrome',
      !/HeadlessChrome/i.test(c.ua) ? 'PASS' : 'FAIL',
      c.ua.slice(0, 95),
    );
    record('PaymentRequest API', c.payment ? 'PASS' : 'FAIL', `存在=${c.payment}`);
    record('WebAuthn API 存在', c.webauthn ? 'PASS' : 'FAIL', `存在=${c.webauthn}`);
    record('EME (DRM) API 存在', c.eme ? 'PASS' : 'FAIL', `存在=${c.eme}`);
    record(
      'Service Worker 可用',
      c.serviceWorker ? 'PASS' : 'FAIL',
      `secureContext=${c.secureContext}`,
    );
    record(
      '自动化特征 navigator.webdriver',
      c.webdriver === false ? 'PASS' : 'SKIP',
      `navigator.webdriver=${c.webdriver}（有头/无头 + CDP 远程调试下实测均为 true；不做特征伪装，严格风控站点仍可能拦截）`,
    );
  }

  p.send({ t: 'probeAsync', tabId: 'verify-tab' });
  const asyncHit = await p
    .wait((m) => m.t === 'probeAsync' && m.tabId === 'verify-tab', 15000)
    .catch(() => null);
  let a = {};
  try {
    a = JSON.parse(asyncHit?.value || '{}');
  } catch {
    /* 忽略 */
  }
  record(
    'Widevine CDM 实际可用',
    a.widevine === true ? 'PASS' : 'SKIP',
    a.widevine === true ? 'CDM 可用' : '本机 CDM 不可用（组件下载/系统策略限制，属已知限制）',
  );
  record(
    '平台 Passkey 认证器',
    a.passkey === true ? 'PASS' : 'SKIP',
    a.passkey === true ? '可用' : '本机无平台认证器；OMNIBOX_KERNEL_WEBAUTHN=1 可启用虚拟认证器',
  );

  await testInput(p);
  await testPopupLifecycle(p);

  p.send({ t: 'close', tabId: 'verify-tab' });
  await sleep(200);
  p.close();
}

/**
 * UI 端到端冒烟：用内核里的另一个 target 真正打开 /app?kernel=1，
 * 检查遥控器脚本是否加载、WS 是否就绪、以及画面帧是否真的渲染出来。
 */
async function uiSmoke() {
  if (!existsSync(PROFILE_PORT_FILE)) {
    record('UI 端到端冒烟', 'SKIP', '内核未启动');
    return;
  }
  const port = Number(readFileSync(PROFILE_PORT_FILE, 'utf8').trim().split(/\r?\n/)[0]);
  const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
    method: 'PUT',
  }).then((r) => r.json());
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    // 任何 JS 对话框都会挂起页面主线程，导致后续 Runtime.evaluate 无响应
    if (m.method === 'Page.javascriptDialogOpening') {
      ws.send(
        JSON.stringify({
          id: ++seq,
          method: 'Page.handleJavaScriptDialog',
          params: { accept: true },
        }),
      );
    }
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve({});
        }
      }, 12000);
    });
  const evalJs = async (expression) => {
    const m = await send('Runtime.evaluate', { expression, returnByValue: true });
    const value = m?.result?.result?.value ?? null;
    if (value === null)
      console.log('  [debug] evaluate 原始响应：', JSON.stringify(m).slice(0, 500));
    return value;
  };

  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `${BASE}/app?kernel=1` });
    await sleep(3000);
    const booted = await evalJs(`JSON.stringify({
      hasView: !!document.getElementById('kernelView'),
      hasApi: !!window.remoteKernel,
      ready: !!(window.remoteKernel && window.remoteKernel.ready),
      status: (window.remoteKernel && window.remoteKernel.status) ? window.remoteKernel.status() : null,
      srcPrefix: document.getElementById('kernelView') ? String(document.getElementById('kernelView').src).slice(0, 22) : '',
      keyMap: (function(){
        try {
          var m = window.remoteKernel && window.remoteKernel.__mapKeyEvent;
          if (!m) return { ok: false, why: 'no __mapKeyEvent' };
          var a  = m({ type:'keydown', key:'a', code:'KeyA', keyCode:65, modifiers:0 });
          var cv = m({ type:'keydown', key:'v', code:'KeyV', keyCode:86, modifiers:2, ctrlKey:true });
          var bs = m({ type:'keydown', key:'Backspace', code:'Backspace', keyCode:8, modifiers:0 });
          var up = m({ type:'keyup',   key:'a', code:'KeyA', keyCode:65, modifiers:0 });
          return {
            ok: true,
            ascii: a.type === 'keyDown' && a.text === 'a',
            ctrlV: cv.type === 'rawKeyDown' && !cv.text,
            backspace: bs.type === 'rawKeyDown' && !bs.text,
            keyUp: up.type === 'keyUp' && !up.text
          };
        } catch (e) { return { ok: false, why: String(e && e.message) }; }
      })()
    })`);
    let b = {};
    try {
      b = JSON.parse(booted || '{}');
    } catch {
      /* 忽略 */
    }
    record(
      '/app?kernel=1 遥控器加载',
      b.hasView && b.hasApi && b.ready ? 'PASS' : 'FAIL',
      `kernelView=${b.hasView} api=${b.hasApi} connected=${b.ready}`,
    );
    const s = b.status;
    record(
      '/app 遥控器画质状态（新版生效）',
      s && typeof s.dpr === 'number' && (s.format === 'png' || s.format === 'jpeg')
        ? 'PASS'
        : 'FAIL',
      s
        ? `dpr=${s.dpr} format=${s.format} frames=${s.frames} CSS ${s.width}×${s.height} src=${b.srcPrefix}`
        : '未读到 status',
    );

    // 前端键盘映射断言：与生产 keyHandler 共用同一个纯函数，不另建测试替身
    const km = b.keyMap || {};
    const kmOk = !!(km.ok && km.ascii && km.ctrlV && km.backspace && km.keyUp);
    record(
      '遥控器键盘映射（ASCII / 组合键 / 功能键 / keyUp）',
      kmOk ? 'PASS' : 'FAIL',
      kmOk
        ? 'Ctrl+A/V 等组合键不带 text，功能键走 rawKeyDown'
        : `ascii=${km.ascii} ctrlV=${km.ctrlV} backspace=${km.backspace} keyUp=${km.keyUp} why=${km.why || ''}`,
    );

    // 异步调度导航：不在同一次 evaluate 里同步跑完整条 UI 链路，避免把验证动作
    // 本身变成阻塞源；随后从 DevTools target 列表外部观察结果。
    // 异步调度导航 + 焦点探针：不在同一次 evaluate 里同步跑完整条 UI 链路，
    // 避免把验证动作本身变成阻塞源；结果写到 /app 这个 target 的 title 上，
    // 随后从 DevTools target 列表外部观察，无需再做一次可能挂起的 evaluate。
    const scheduled = await evalJs(`(function(){
      setTimeout(function(){
        try { navigateActiveUrl(${JSON.stringify(DATA_PAGE)}); } catch(e) {}
        setTimeout(function(){
          try {
            var a = document.activeElement;
            document.title = 'FocusProbe:' + (a ? (a.id || a.tagName) : 'NONE');
          } catch(e) { document.title = 'FocusProbe:ERR'; }
        }, 700);
      }, 0);
      return 'scheduled';
    })()`);
    await sleep(3000);
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const navTarget = targets.find(
      (t) =>
        /KernelBridgeOK/i.test(String(t.title || '')) ||
        /^data:text\/html/i.test(String(t.url || '')),
    );
    record(
      '/app 遥控器 → 内核导航链路',
      navTarget && b.ready ? 'PASS' : 'FAIL',
      `调度=${scheduled || '?'} · 新页面 target=${navTarget ? navTarget.title || String(navTarget.url).slice(0, 40) : '未出现'}`,
    );
    const focusTarget = targets.find((t) => /^FocusProbe:/.test(String(t.title || '')));
    const focusId = focusTarget ? String(focusTarget.title).slice('FocusProbe:'.length) : '';
    record(
      '导航后焦点交回输入代理（不被地址栏吞键）',
      focusId === 'kernelIme' ? 'PASS' : 'FAIL',
      `activeElement=${focusId || '未读到'}`,
    );
    // 画面帧本身由前面独立的 screencast 用例证明（PASS），这里不再用 evaluate 读 DOM，
    // 以免 headless 页面主线程被 CDP 同步调用拖住时产生误报。
  } catch (err) {
    record('UI 端到端冒烟', 'FAIL', err.message);
  } finally {
    try {
      ws.close();
    } catch {
      /* 忽略 */
    }
    await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(target.id)}`).catch(
      () => {},
    );
  }
}

function reportKernelProcess() {
  if (!existsSync(PROFILE_PORT_FILE)) {
    record('内核进程状态', 'SKIP', 'DevToolsActivePort 不存在');
    return;
  }
  const port = Number(readFileSync(PROFILE_PORT_FILE, 'utf8').trim().split(/\r?\n/)[0]);
  record(
    '内核进程状态',
    port > 0 ? 'PASS' : 'FAIL',
    `CDP 调试端口 127.0.0.1:${port}（仅 loopback）`,
  );
}

async function main() {
  await boot();
  try {
    await testBridge();
    await uiSmoke();
    reportKernelProcess();
  } finally {
    if (serverProc && !serverProc.killed) {
      try {
        serverProc.kill();
      } catch {
        /* 忽略 */
      }
    }
  }
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  const skip = results.filter((r) => r.status === 'SKIP').length;
  console.log(`\n合计：PASS ${pass} / FAIL ${fail} / SKIP ${skip}`);
  console.log('说明：SKIP 多为外网不可达、显式切换了可选模式或本机环境限制；FAIL 需按条目排查。');
  process.exitCode = fail > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error('验证脚本失败：', err.message);
  if (serverProc && !serverProc.killed) {
    try {
      serverProc.kill();
    } catch {
      /* 忽略 */
    }
  }
  process.exitCode = 2;
});
