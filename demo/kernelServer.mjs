/**
 * Web 模式「完整浏览器内核」（服务端，零第三方依赖）。
 *
 * 为什么需要它：/app 的 iframe + /proxy 只读快照会把第三方页面的 origin 改成
 * localhost，WebAuthn 的 RP ID、OAuth 的 redirect_uri、支付 3DS 的顶层导航、
 * DRM 授权与 SameSite Cookie 全部失效 —— 这类协议在应用层「补不齐」。
 * 因此 Web 完整模式改为：服务端跑一个真实 Chromium，/app 只做投屏与输入遥控器。
 * 页面在真浏览器里以原始 origin 运行，登录/Cookie/弹窗/证书策略都由 Chromium 自己管。
 *
 * 链路：
 *   /app（默认）   ⇄  ws://127.0.0.1:<PORT>/kernel  ⇄  CDP  ⇄  Chromium
 *                        （自定义白名单协议）              （真实页面）
 *
 * 安全边界（重要）：
 *   - CDP 端口只绑 loopback，且用 --remote-debugging-port=0 随机端口；
 *   - /kernel 只接受 Host=localhost/127.0.0.1 且 Origin 同源的连接；
 *   - 页面只能通过白名单命令操作自己的标签，拿不到完整 CDP（不能读写本机文件）；
 *   - 默认 --ignore-certificate-errors + 允许内网，仅适用于本机可信环境，
 *     不要把这个服务监听在 0.0.0.0 或公网地址上。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
// 可隔离：验证脚本用独立 profile，避免复用上一次遗留的无头内核实例
const PROFILE_DIR = process.env.OMNIBOX_KERNEL_PROFILE_DIR
  ? resolve(process.env.OMNIBOX_KERNEL_PROFILE_DIR)
  : join(HERE, '.data', 'browser-profile');
const PORT_FILE = join(PROFILE_DIR, 'DevToolsActivePort');
const DOWNLOAD_DIR = join(ROOT, 'downloads');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_VIEW = { width: 1280, height: 720, dpr: 1 };

// 默认无头（用户确认）：彻底没有原生窗口 / 任务栏图标，Windows 不会再冒出
// 「about:blank - Google Chrome」。需要真实窗口（平台 Passkey、屏幕共享等）
// 时显式回退：OMNIBOX_KERNEL_HEADED=1。旧变量 OMNIBOX_KERNEL_HEADLESS=1 /
// OMNIBOX_KERNEL_HEADED=0 保留兼容，语义都指向无头。
const HEADED =
  process.env.OMNIBOX_KERNEL_HEADED === '1' && process.env.OMNIBOX_KERNEL_HEADLESS !== '1';
// 无头 Chromium 不响应 Emulation.deviceScaleFactor，实测加启动参数
// --force-device-scale-factor 后帧按该倍数产出，CSS 视口与坐标语义不变。
// 默认 2.5 对齐本机 /app 实测的 devicePixelRatio=2.5，做到「无窗口且不糊」。
const FORCE_DPR = Math.max(1, Math.min(3, Number(process.env.OMNIBOX_KERNEL_FORCE_DPR) || 2.5));
const INSECURE_TLS = process.env.OMNIBOX_KERNEL_SECURE_TLS !== '1'; // 默认放行自签名证书
const WEBAUTHN = process.env.OMNIBOX_KERNEL_WEBAUTHN === '1'; // 虚拟 Passkey 认证器（可选）
// 代理：内核是独立 Chromium，不会继承主浏览器的「扩展 / VPN 应用」代理，
// 因此 github.com 等需代理的站点会 ERR_CONNECTION_TIMED_OUT。
// 默认不传 --proxy-server，由 Chromium 沿用系统代理；若主浏览器靠扩展/VPN 出网，
// 用 OMNIBOX_KERNEL_PROXY 显式指定，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080。
// OMNIBOX_KERNEL_PROXY_BYPASS 让内网/本地站点直连（默认已含 127.0.0.1 / localhost / 内网站点）。
const KERNEL_PROXY = (process.env.OMNIBOX_KERNEL_PROXY || '').trim();
const KERNEL_PROXY_BYPASS = (
  process.env.OMNIBOX_KERNEL_PROXY_BYPASS || '127.0.0.1;localhost;<local>'
).trim();

// 有头回退时窗口只是「渲染引擎」，用户看到的界面应该是 /app：把它移出屏幕，
// 保留有头的 DPR/CDM/Passkey 能力，但不再弹一个原生 Chrome 窗口抢焦点。
// 无头模式本身没有窗口，这些逻辑自动空转。调试时想看到窗口：OMNIBOX_KERNEL_SHOW_WINDOW=1
const HIDE_WINDOW = process.env.OMNIBOX_KERNEL_SHOW_WINDOW !== '1';

// 投屏画质：默认 **JPEG q95**。PNG 无损虽彻底无振铃，但 3200×1800 全帧编码要 50–200ms，
// 打字/交互时每帧都要等 PNG 编码，表现为「输入文字过慢、跟手差」。JPEG 编码快 5–10 倍，
// q95 下文字几乎无振铃（只有 q72 才明显），清晰度足够；loopback 带宽本就不是瓶颈。
// 需要像素级无损（截图/静态审阅）时设为 1 强制 PNG：OMNIBOX_KERNEL_FRAME_PNG=1。
const FRAME_FORMAT = process.env.OMNIBOX_KERNEL_FRAME_PNG === '1' ? 'png' : 'jpeg';
const FRAME_QUALITY = Math.max(
  1,
  Math.min(100, Number(process.env.OMNIBOX_KERNEL_FRAME_QUALITY) || 95),
);

// 有头回退时窗口在 Windows 任务栏上仍会显示为独立「Google Chrome」。给它一个可识别的
// 页面标题，避免悬停预览出现 "about:blank - Google Chrome" 让人误以为又开了个浏览器。
const KERNEL_WINDOW_TITLE = '迷你浏览器渲染内核（无需操作）';
const SELF_PORT = String(Number(process.env.PORT ?? 4321));

/** 内核里打开本服务的 /app 会形成「遥控器投屏遥控器」的递归套娃，必须拒绝。 */
function isSelfAppUrl(url) {
  try {
    const u = new URL(url);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase());
    return local && (u.port || '80') === SELF_PORT && /^\/app\/?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

function log(...args) {
  console.log('[kernel]', ...args);
}

// ---------------------------------------------------------------------------
// Chromium 进程管理（懒启动：第一次 /kernel 连接才拉起）
// ---------------------------------------------------------------------------

let browser = null;
let starting = null;

function browserCandidates() {
  const extra = process.env.OMNIBOX_KERNEL_BROWSER;
  return [
    extra,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    process.env.LOCALAPPDATA + '/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/microsoft-edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
  ].filter(Boolean);
}

async function ping(port) {
  try {
    const ctl = AbortSignal.timeout(1200);
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctl });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function readPort() {
  try {
    const lines = readFileSync(PORT_FILE, 'utf8').trim().split(/\r?\n/);
    const port = Number(lines[0]);
    return port > 0 ? { port, browserPath: lines[1] || '' } : null;
  } catch {
    return null;
  }
}

async function waitPort(timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const found = await readPort();
    if (found) {
      const v = await ping(found.port);
      if (v) return { ...found, version: v };
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(
    'Chromium 未就绪（DevToolsActivePort 未出现）。可用 OMNIBOX_KERNEL_BROWSER 指定浏览器路径',
  );
}

async function ensureBrowser() {
  if (browser) return browser;
  if (starting) return starting;
  starting = (async () => {
    mkdirSync(PROFILE_DIR, { recursive: true });
    mkdirSync(DOWNLOAD_DIR, { recursive: true });

    // 复用上次遗留但仍在运行的实例，避免同 profile 多开导致调试端口不生效
    const old = await readPort();
    if (old) {
      const v = await ping(old.port);
      if (v) {
        browser = { port: old.port, child: null, version: v };
        log(`复用已有内核：127.0.0.1:${old.port} · ${v.Browser}`);
        return browser;
      }
    }

    const bin = browserCandidates().find((p) => existsSync(p));
    if (!bin)
      throw new Error(
        '找不到 Chrome/Edge/Electron。设置 OMNIBOX_KERNEL_BROWSER 指向浏览器可执行文件',
      );
    rmSync(PORT_FILE, { force: true });

    const args = [
      ...(HEADED ? [] : ['--headless=new', `--force-device-scale-factor=${FORCE_DPR}`]),
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--remote-allow-origins=*',
      `--user-data-dir=${PROFILE_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--noerrdialogs',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=Translate',
      // 完整浏览器内核应像真实浏览器一样放行用户侧弹窗（OAuth / 支付 / 登录窗口）。
      // 无头内核默认拦截程序化弹窗，会导致 window.open 出来的 target 根本不创建，
      // 进而发现通道收不到 targetCreated、UI 收不到 newtab 也关不掉孤儿标签。
      '--disable-popup-blocking',
      // 有头窗口被 /app 遥控器盖住时，不能让 Chromium 把页面判为后台而停止合成/推帧
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      `--window-size=${DEFAULT_VIEW.width},${DEFAULT_VIEW.height}`,
      // 启动瞬间就把窗口放到屏幕外，避免先闪一下再被 CDP 移走
      ...(HIDE_WINDOW ? ['--window-position=-32000,-32000'] : []),
      // 用户明确要求允许自签名证书站点；关闭方式：OMNIBOX_KERNEL_SECURE_TLS=1
      ...(INSECURE_TLS ? ['--ignore-certificate-errors', '--allow-insecure-localhost'] : []),
      // 显式代理：内核出网走用户指定的代理（主浏览器靠扩展/VPN 出网时必备）。
      // 本地/内网站点由 bypass 列表直连，不影响自签名证书与内网访问能力。
      ...(KERNEL_PROXY
        ? [`--proxy-server=${KERNEL_PROXY}`, `--proxy-bypass-list=${KERNEL_PROXY_BYPASS}`]
        : []),
      'about:blank',
    ];
    // 有头模式下不能隐藏进程窗口，否则真实窗口不可见、部分站点会拒绝渲染
    const child = spawn(bin, args, { stdio: 'ignore', windowsHide: !HEADED });
    child.on('error', (e) => log('浏览器进程错误：', e.message));
    const found = await waitPort(20000);
    browser = { port: found.port, child, version: found.version, bin };
    log(
      `内核就绪：${bin} · 127.0.0.1:${found.port} · ${found.version.Browser} · ` +
        (HEADED ? '有头回退（窗口移出屏幕）' : `无头 · force DPR=${FORCE_DPR}`),
    );
    if (INSECURE_TLS) log('已放行自签名证书（仅本机可信环境使用）');
    if (KERNEL_PROXY) log(`内核已走代理出网：${KERNEL_PROXY}（bypass：${KERNEL_PROXY_BYPASS}）`);
    return browser;
  })();
  try {
    return await starting;
  } finally {
    starting = null;
  }
}

async function devtools(path, init) {
  const b = await ensureBrowser();
  const r = await fetch(`http://127.0.0.1:${b.port}${path}`, init);
  if (!r.ok) throw new Error(`DevTools ${path} → ${r.status}`);
  return r.json();
}

function createTarget() {
  return devtools('/json/new?about:blank', { method: 'PUT' });
}
function listTargets() {
  return devtools('/json/list', { method: 'GET' });
}

// 启动时 Chrome 已经带了一个 about:blank 标签。以前每个 /app 标签都再 /json/new 一次，
// 结果窗口里堆出一排空白标签（截图里就是两个）。优先复用初始标签。
const usedTargets = new Set();
// 内核自己开出来的空白页（acquire 兜底、closeTab 保活）会被 Target.targetCreated 广播到
// 每个已挂载的标签会话。这些不是用户弹窗，必须标记后过滤掉，否则「关掉一个窗口后凭空
// 又弹一个」——这正是本次要修的现象。
const internalTargets = new Set();
// 已作为 newtab 广播给前端的 target：避免同一个弹窗被多个会话重复广播
// （setDiscoverTargets 会把每个 targetCreated 发给所有挂载会话），也用于销毁时回传 tabClosed。
const announcedTargets = new Set();

async function acquireTarget() {
  const list = await listTargets();
  const blank = list.find(
    (x) => x.type === 'page' && x.url === 'about:blank' && !usedTargets.has(x.id),
  );
  let info;
  if (blank) {
    info = blank;
  } else {
    info = await createTarget();
    internalTargets.add(info.id);
  }
  usedTargets.add(info.id);
  return info;
}

/** 给初始空白页一个可识别标题：任务栏悬停预览不再显示 "about:blank - Google Chrome"。 */
async function labelInitialWindow() {
  try {
    const list = await listTargets();
    const blank = list.find((x) => x.type === 'page' && x.url === 'about:blank' && !x.title);
    if (!blank) return false;
    const cdp = await Cdp.connect(blank.webSocketDebuggerUrl);
    await cdp
      .send('Runtime.evaluate', {
        expression: `document.title=${JSON.stringify(KERNEL_WINDOW_TITLE)};document.documentElement.style.background="#111"`,
      })
      .catch(() => {});
    cdp.close();
    return true;
  } catch {
    return false;
  }
}

/** 启动后立刻隐藏所有内核窗口，不等 attach：消除「先冒出窗口再被移走」的时间窗。 */
async function hideAllKernelWindows() {
  // 无头模式没有原生窗口，不必连 browser 级 CDP 做无意义的 setWindowBounds
  if (!HIDE_WINDOW || !HEADED) return 0;
  try {
    const bc = await browserLevelCdp();
    const r = await bc.send('Target.getTargets');
    const pages = (r?.targetInfos || []).filter((info) => info.type === 'page');
    let hidden = 0;
    for (const info of pages) {
      const result = await hideKernelWindow(info.targetId);
      if (result.hidden) hidden += 1;
    }
    return hidden;
  } catch {
    return 0;
  }
}
function closeTarget(id) {
  return devtools(`/json/close/${encodeURIComponent(id)}`, { method: 'GET' }).catch(() => null);
}

// ---------------------------------------------------------------------------
// 极简 CDP 客户端（Node 22 原生 WebSocket）
// ---------------------------------------------------------------------------

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (e) => {
      let msg;
      try {
        msg = JSON.parse(typeof e.data === 'string' ? e.data : '');
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP 错误'));
        else p.resolve(msg.result || {});
      } else if (msg.method) {
        const set = this.listeners.get(msg.method);
        if (set)
          for (const fn of set) {
            try {
              fn(msg.params || {});
            } catch (err) {
              log('事件处理异常：', err.message);
            }
          }
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), 10000);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('CDP 连接失败'));
        },
        { once: true },
      );
    });
    return new Cdp(ws);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时`));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      const payload = { id, method, params };
      // flatten 模式下，给 auto-attach 出来的子会话发命令必须带 sessionId
      if (sessionId) payload.sessionId = sessionId;
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 已关闭 */
    }
  }
}

// ---------------------------------------------------------------------------
// 有头窗口隐藏（browser 级 CDP，独立于 page target 的连接）
// ---------------------------------------------------------------------------

let browserCdp = null;

async function browserLevelCdp() {
  if (browserCdp) return browserCdp;
  const b = await ensureBrowser();
  const v = await (await fetch(`http://127.0.0.1:${b.port}/json/version`)).json();
  if (!v.webSocketDebuggerUrl) throw new Error('浏览器级 CDP 地址不可用');
  browserCdp = await Cdp.connect(v.webSocketDebuggerUrl);
  return browserCdp;
}

/**
 * 把内核窗口移出可视区域。窗口仍是「有头、正常状态」的，合成器照常工作，
 * 所以 screencast 不会因为最小化/遮挡而停帧；用户只看 /app 这一个界面。
 * 返回真实结果而不是假装成功，验证脚本据此判定。
 */
const hideCache = new Map(); // targetId -> 结果，避免同一 target 反复探测
let hideWarned = false;

async function hideKernelWindow(targetId) {
  if (!HIDE_WINDOW) return { hidden: false, mode: 'shown', reason: 'OMNIBOX_KERNEL_SHOW_WINDOW=1' };
  if (!HEADED) return { hidden: false, mode: 'headless', reason: '无头模式没有原生窗口，无需隐藏' };
  if (hideCache.has(targetId)) return hideCache.get(targetId);
  const result = await hideKernelWindowOnce(targetId);
  hideCache.set(targetId, result);
  return result;
}

async function hideKernelWindowOnce(targetId) {
  try {
    const bc = await browserLevelCdp();
    const w = await bc.send('Browser.getWindowForTarget', { targetId });
    const windowId = w?.windowId;
    if (!windowId) return { hidden: false, mode: 'failed', reason: '未取得 windowId' };

    await bc.send('Browser.setWindowBounds', {
      windowId,
      bounds: { left: -32000, top: -32000 },
    });
    let after = await bc.send('Browser.getWindowBounds', { windowId }).catch(() => null);
    let bounds = after?.bounds || {};
    if (typeof bounds.left === 'number' && bounds.left < 0) {
      return { hidden: true, mode: 'offscreen', windowId, left: bounds.left, top: bounds.top };
    }

    // 某些平台会 clamp 负坐标，退而求其次最小化（仍保留有头进程语义）
    await bc.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    after = await bc.send('Browser.getWindowBounds', { windowId }).catch(() => null);
    bounds = after?.bounds || {};
    return {
      hidden: bounds.windowState === 'minimized',
      mode: 'minimized',
      windowId,
      left: bounds.left ?? null,
      top: bounds.top ?? null,
    };
  } catch (err) {
    // 每个进程只提示一次：子 target / 已销毁 target 上取 windowId 会报
    // "No web contents in the target"，大量重复日志会淹没真正的错误。
    if (!hideWarned) {
      log('部分子 target 无独立窗口，已跳过隐藏（不影响投屏）：', err.message);
      hideWarned = true;
    }
    return { hidden: false, mode: 'failed', reason: err.message };
  }
}

// ---------------------------------------------------------------------------
// 零依赖 WebSocket 服务端（RFC6455：握手 / 帧解析 / 文本帧下发）
// ---------------------------------------------------------------------------

class WsConn {
  constructor(socket, head, onMessage, onClose) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.closed = false;
    this.onMessage = onMessage;
    this.onClose = onClose;
    socket.on('data', (d) => this.feed(d));
    socket.on('close', () => this.destroy());
    socket.on('error', () => this.destroy());
    if (head && head.length) this.feed(head);
  }

  feed(chunk) {
    if (this.closed) return;
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < off + 2) return;
        len = this.buf.readUInt16BE(off);
        off += 2;
      } else if (len === 127) {
        if (this.buf.length < off + 8) return;
        len = Number(this.buf.readBigUInt64BE(off));
        off += 8;
      }
      let mask = null;
      if (masked) {
        if (this.buf.length < off + 4) return;
        mask = this.buf.subarray(off, off + 4);
        off += 4;
      }
      if (this.buf.length < off + len) return;
      let payload = Buffer.from(this.buf.subarray(off, off + len));
      this.buf = this.buf.subarray(off + len);
      if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];

      if (opcode === 0x8) {
        this.destroy();
        return;
      }
      if (opcode === 0x9) {
        this.frame(0xa, payload);
        continue;
      }
      if (opcode === 0xa || opcode === 0x0) continue;
      if (opcode === 0x1 && fin) {
        try {
          this.onMessage(JSON.parse(payload.toString('utf8')));
        } catch {
          /* 忽略非法消息 */
        }
      }
    }
  }

  frame(op, payload) {
    if (this.closed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | op;
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      this.destroy();
    }
  }

  send(obj) {
    this.frame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.onClose?.();
    } catch {
      /* 忽略 */
    }
    try {
      this.socket.destroy();
    } catch {
      /* 忽略 */
    }
  }
}

// ---------------------------------------------------------------------------
// 每个 /kernel 连接 = 一组标签（tabId -> 一个真实 Chromium target）
// ---------------------------------------------------------------------------

const pendingTargets = new Map(); // targetId -> url（window.open 产生，等待 /app 认领）

class KernelClient {
  constructor(conn) {
    this.conn = conn;
    this.tabs = new Map();
    this.active = null;
    this.view = { ...DEFAULT_VIEW };
    // 同一连接上的命令必须串行执行。WS 消息回调是并发的，若让 keydown / keyUp /
    // insertText / ime 各自 await 自己的 CDP 命令，快速打字时到达顺序会乱（丢字、
    // 光标错位、重复输入），诊断类 probe 也会抢在 insertText 之前读到旧值。
    this.chain = Promise.resolve();
  }

  emit(obj) {
    this.conn.send(obj);
  }

  /** 串行编排：每条消息等上一条 handle 完成再执行，异常不影响后续命令。 */
  enqueue(msg) {
    this.chain = this.chain
      .then(() => this.handle(msg))
      .catch((err) => {
        log('命令失败：', err.message);
        this.emit({ t: 'fail', code: 0, desc: err.message });
      });
  }

  async handle(msg) {
    if (!msg || typeof msg.t !== 'string') return;
    switch (msg.t) {
      case 'hello': {
        const b = await ensureBrowser();
        // 启动即收敛：有头回退时窗口在任务栏仍是独立 Chrome，但不能到屏幕里抢焦点
        const windowsHidden = await hideAllKernelWindows();
        await labelInitialWindow();
        this.emit({
          t: 'ready',
          browser: b.version.Browser,
          headed: HEADED,
          insecureTLS: INSECURE_TLS,
          frameFormat: FRAME_FORMAT,
          frameQuality: FRAME_FORMAT === 'jpeg' ? FRAME_QUALITY : null,
          dpr: this.view.dpr,
          windowsHidden,
          windowTitle: KERNEL_WINDOW_TITLE,
          hideWindow: HIDE_WINDOW,
          forceDpr: HEADED ? null : FORCE_DPR,
        });
        return;
      }
      case 'attach':
        return this.attach(String(msg.tabId), msg.targetId ? String(msg.targetId) : null);
      case 'claim':
        return this.attach(String(msg.tabId), String(msg.targetId), false);
      case 'activate':
        return this.activate(String(msg.tabId));
      case 'navigate':
        return this.navigate(String(msg.tabId), String(msg.url || ''));
      case 'back':
        return this.history(String(msg.tabId), -1);
      case 'forward':
        return this.history(String(msg.tabId), 1);
      case 'reload':
        return this.reload(String(msg.tabId));
      case 'stop':
        return this.stop(String(msg.tabId));
      case 'mouse':
        return this.mouse(String(msg.tabId), msg);
      case 'key':
        return this.key(String(msg.tabId), msg);
      case 'insertText':
        return this.insertText(String(msg.tabId), String(msg.text || ''));
      case 'ime':
        return this.ime(String(msg.tabId), msg);
      case 'resize':
        return this.resize(msg.width, msg.height, msg.dpr);
      case 'dialog':
        return this.dialog(String(msg.tabId), msg);
      case 'probe':
        return this.probe(String(msg.tabId));
      case 'probeAsync':
        return this.probeAsync(String(msg.tabId));
      case 'close':
        return this.closeTab(String(msg.tabId));
      default:
        return;
    }
  }

  async attach(tabId, targetId = null, shouldNavigate = false) {
    if (this.tabs.has(tabId)) return this.tabs.get(tabId);
    let info;
    if (targetId) {
      const list = await listTargets();
      info = list.find((x) => x.id === targetId);
      pendingTargets.delete(targetId);
    }
    if (!info) info = await acquireTarget();
    const cdp = await Cdp.connect(info.webSocketDebuggerUrl);
    const tab = {
      tabId,
      targetId: info.id,
      cdp,
      screencast: false,
      url: info.url || 'about:blank',
    };
    this.tabs.set(tabId, tab);

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable').catch(() => {});
    // headless 的 UA 里带 HeadlessChrome，很多站点据此拒绝服务。
    // 与 Electron 模式覆盖 UA 的做法一致：只对齐标识，不做风控特征伪装。
    const b = await ensureBrowser();
    const uaOverride = b.version?.['User-Agent']
      ? {
          userAgent: String(b.version['User-Agent']).replace(/HeadlessChrome\//i, 'Chrome/'),
          acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
        }
      : null;
    if (uaOverride) await cdp.send('Emulation.setUserAgentOverride', uaOverride).catch(() => {});
    if (INSECURE_TLS) {
      await cdp.send('Security.enable').catch(() => {});
      await cdp.send('Security.setIgnoreCertificateErrors', { ignore: true }).catch(() => {});
    }
    // width/height 是 CSS 像素，deviceScaleFactor 决定渲染的物理像素数。
    // 与前端 stage 的 devicePixelRatio 对齐后，一帧的物理像素 = 屏幕物理像素，1:1 显示不糊。
    await cdp
      .send('Emulation.setDeviceMetricsOverride', {
        width: this.view.width,
        height: this.view.height,
        deviceScaleFactor: this.view.dpr,
        mobile: false,
      })
      .catch(() => {});
    await cdp
      .send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR })
      .catch(() => {});
    if (WEBAUTHN) {
      // 虚拟 Passkey 认证器：让「需要通行密钥」的站点能走完注册/登录流程。
      // 凭据只在本次浏览器进程内，不是用户真实硬件密钥，默认关闭。
      await cdp.send('WebAuthn.enable').catch(() => {});
      await cdp
        .send('WebAuthn.addVirtualAuthenticator', {
          options: {
            protocol: 'ctap2',
            transport: 'internal',
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        })
        .catch((err) => log('虚拟认证器启用失败：', err.message));
    }

    cdp.on('Page.screencastFrame', (p) => {
      if (this.active === tabId) {
        this.emit({
          t: 'frame',
          tabId,
          data: p.data,
          // w/h 必须是 CSS 视口尺寸：前端 point() 据此把鼠标坐标换算回内核，
          // 误用物理像素会让高 DPI 下的点击整体偏移。
          w: this.view.width,
          h: this.view.height,
          // pw/ph 是目标物理像素；CDP metadata 的 deviceWidth/Height 是 DIP（CSS 像素），
          // 不能拿来当物理尺寸。真实帧像素由验证脚本解析图片头确认。
          pw: Math.round(this.view.width * this.view.dpr),
          ph: Math.round(this.view.height * this.view.dpr),
          metaW: p.metadata?.deviceWidth ?? null,
          metaH: p.metadata?.deviceHeight ?? null,
          dpr: this.view.dpr,
          format: FRAME_FORMAT,
        });
      }
      // 服务端自动 ack：客户端漏 ack 会导致 Chromium 停止推帧
      cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
    });
    cdp.on('Page.frameNavigated', (p) => {
      if (p.frame?.parentId) return;
      tab.url = p.frame.url;
      this.emit({ t: 'url', tabId, url: p.frame.url });
    });
    cdp.on('Page.loadEventFired', async () => {
      const r = await cdp
        .send('Runtime.evaluate', { expression: 'document.title', returnByValue: true })
        .catch(() => null);
      if (r?.result?.value) this.emit({ t: 'title', tabId, title: String(r.result.value) });
    });
    cdp.on('Page.javascriptDialogOpening', (p) => {
      this.emit({
        t: 'dialog',
        tabId,
        type: p.type,
        message: p.message,
        defaultValue: p.defaultPrompt || '',
      });
    });
    cdp.on('Network.loadingFailed', (p) => {
      if (p.type === 'Document')
        this.emit({ t: 'fail', tabId, code: 0, desc: p.errorText || '加载失败' });
    });
    // 把「新页面 target 冒泡为 newtab」的逻辑抽出来，targetCreated 与 attachedToTarget
    // 两处共用：部分无头 Chromium 在 flatten 自动附加下，window.open 出的子弹窗只以
    // attachedToTarget 形式到达、不伴随 targetCreated —— 只在 targetCreated 认领会漏报。
    const maybeEmitNewtab = (info2) => {
      // CDP 的 Target.targetCreated / attachedToTarget 里，目标标识字段是 targetInfo.targetId，
      // 不是 .id（此前误用 .id 导致始终拿到 undefined，newtab 永远发不出、tabClosed 也对不上）。
      const tid = info2 && info2.targetId;
      if (!info2 || info2.type !== 'page' || !tid || tid === tab.targetId) return;
      // 内核自己开出来的空白页（acquire 兜底、closeTab 保活）不是用户弹窗，必须过滤，
      // 否则每开/关一个标签，其它挂载会话都会凭这些内部 target 收到 newtab，UI 凭空多开标签。
      if (internalTargets.has(tid)) return;
      // setDiscoverTargets / flatten 把同一个创建事件广播给所有会话：用 announcedTargets
      // 去重，保证一个真实弹窗只回传一次 newtab（targetCreated 与 attachedToTarget 都触发也不重复）。
      if (announcedTargets.has(tid)) return;
      announcedTargets.add(tid);
      pendingTargets.set(tid, info2.url || '');
      // window.open 可能另开一个窗口，同样不要让它冒到屏幕上。
      // 用带缓存的 hideKernelWindow：失败静默，避免子 target 刷屏日志。
      void hideKernelWindow(tid).catch(() => {});
      this.emit({ t: 'newtab', tabId, targetId: tid, url: info2.url || '' });
    };
    cdp.on('Target.targetCreated', (p) => {
      maybeEmitNewtab(p.targetInfo);
    });
    cdp.on('Target.targetDestroyed', (p) => {
      const id = p.targetId;
      if (!id || !announcedTargets.has(id)) return;
      announcedTargets.delete(id);
      pendingTargets.delete(id);
      // 页面自己关掉弹窗（如 OAuth 弹窗 window.close）时，内核没有走正常 closeTab，
      // 这里顺手清理已绑定的 KernelTab，避免命令继续发往已销毁的 target 报连接错误。
      for (const [tid, t] of this.tabs) {
        if (t.targetId === id) {
          this.tabs.delete(tid);
          if (this.active === tid) this.active = null;
          try {
            t.cdp.close();
          } catch {
            /* 已销毁 */
          }
          break;
        }
      }
      // 回传给前端关掉对应 UI 标签：否则它成孤儿，GitHub 这类站点检测到弹窗被关会反复重开。
      this.emit({ t: 'tabClosed', targetId: id });
    });
    cdp.on('Target.attachedToTarget', (p) => {
      if (!p.sessionId) return;
      // OAuth 弹窗在 /app 认领之前就发出请求了，必须在这个子会话里尽早对齐 UA
      if (uaOverride)
        cdp.send('Emulation.setUserAgentOverride', uaOverride, p.sessionId).catch(() => {});
      cdp
        .send('Security.setIgnoreCertificateErrors', { ignore: INSECURE_TLS }, p.sessionId)
        .catch(() => {});
      // flatten 自动附加的子弹窗（如 window.open）可能只以 attachedToTarget 到达：
      // 同样认领，确保弹窗稳定冒泡为 newtab。
      maybeEmitNewtab(p.targetInfo);
    });
    cdp.on('Page.windowOpen', (p) => {
      this.emit({ t: 'windowopen', tabId, url: p.url || '' });
    });

    // 允许 window.open 产生的新 target 被感知，保留 opener 关系（OAuth 关键）
    await cdp
      .send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      })
      .catch(() => {});
    await cdp.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});

    await this.startScreencast(tab);
    // 有头回退时内核窗口只作渲染用途，attach 后立刻移出屏幕；/app 是唯一可见界面
    const win = await hideKernelWindow(tab.targetId);
    this.emit({ t: 'windowhidden', tabId, ...win });
    this.emit({ t: 'attached', tabId, targetId: tab.targetId, url: tab.url });
    if (shouldNavigate) await this.navigate(tabId, tab.url);
    return tab;
  }

  async startScreencast(tab) {
    if (tab.screencast) return;
    tab.screencast = true;
    // maxWidth/maxHeight 是物理像素上限：按 CSS 尺寸传会把 dpr>1 的帧降采样回去，
    // 这正是高 DPI 屏上画面发糊的主因。
    const params = {
      format: FRAME_FORMAT,
      maxWidth: Math.max(1, Math.round(this.view.width * this.view.dpr)),
      maxHeight: Math.max(1, Math.round(this.view.height * this.view.dpr)),
      everyNthFrame: 1,
    };
    if (FRAME_FORMAT === 'jpeg') params.quality = FRAME_QUALITY;
    await tab.cdp
      .send('Page.startScreencast', params)
      .catch((err) => log('screencast 启动失败：', err.message));
  }

  async stopScreencast(tab) {
    if (!tab.screencast) return;
    tab.screencast = false;
    await tab.cdp.send('Page.stopScreencast').catch(() => {});
  }

  async activate(tabId) {
    const prev = this.tabs.get(this.active);
    if (prev && prev.tabId !== tabId) await this.stopScreencast(prev);
    this.active = tabId;
    const tab = this.tabs.get(tabId);
    if (tab) await this.startScreencast(tab);
  }

  async navigate(tabId, url) {
    if (isSelfAppUrl(url)) {
      this.emit({
        t: 'fail',
        tabId,
        code: -1,
        desc: '/app 是遥控器页面，不能在内核里打开（会造成投屏递归套娃）。请直接输入目标网站。',
      });
      return;
    }
    if (!/^(https?:|file:|about:|view-source:|data:)/i.test(url)) {
      this.emit({ t: 'fail', tabId, code: -1, desc: '不支持的协议：' + url.split(':')[0] });
      return;
    }
    const tab = await this.attach(tabId);
    const r = await tab.cdp
      .send('Page.navigate', { url })
      .catch((err) => ({ errorText: err.message }));
    if (r?.errorText) this.emit({ t: 'fail', tabId, code: 0, desc: r.errorText });
  }

  async history(tabId, dir) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const h = await tab.cdp.send('Page.getNavigationHistory').catch(() => null);
    if (!h) return;
    const next = h.currentIndex + dir;
    if (next < 0 || next >= h.entries.length) return;
    await tab.cdp
      .send('Page.navigateToHistoryEntry', { entryId: h.entries[next].id })
      .catch(() => {});
  }

  async reload(tabId) {
    await this.tabs
      .get(tabId)
      ?.cdp.send('Page.reload', { ignoreCache: false })
      .catch(() => {});
  }

  async stop(tabId) {
    await this.tabs
      .get(tabId)
      ?.cdp.send('Page.stopLoading')
      .catch(() => {});
  }

  async mouse(tabId, m) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const type = String(m.type || 'mouseMoved');
    const params = {
      type,
      x: Number(m.x) || 0,
      y: Number(m.y) || 0,
      button: m.button || 'none',
      buttons: Number(m.buttons) || 0,
      clickCount: Number(m.clickCount) || 1,
    };
    if (type === 'mouseWheel') {
      params.deltaX = Number(m.deltaX) || 0;
      params.deltaY = Number(m.deltaY) || 0;
      delete params.button;
      delete params.clickCount;
    }
    await tab.cdp.send('Input.dispatchMouseEvent', params).catch(() => {});
  }

  async key(tabId, k) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const modifiers = Number(k.modifiers) || 0;
    const type = String(k.type || 'keyDown');
    // Alt(1)/Ctrl(2)/Meta(4) 组合键一律不插字符：CDP 的 text 字段会无条件把
    // 字符写进页面，早期前端给 Ctrl+A/V 也带 text，导致输入框多出 'a'/'v'。
    // 前端已修正，这里做协议层防御，避免旧遥控器 / 手工消息污染输入。
    const shortcut = modifiers & 1 || modifiers & 2 || modifiers & 4;
    const text = shortcut || type !== 'keyDown' ? undefined : k.text || undefined;
    await tab.cdp
      .send('Input.dispatchKeyEvent', {
        type,
        key: String(k.key || ''),
        code: String(k.code || ''),
        windowsVirtualKeyCode: Number(k.vk) || 0,
        nativeVirtualKeyCode: Number(k.vk) || 0,
        text,
        modifiers,
      })
      .catch(() => {});
  }

  async insertText(tabId, text) {
    await this.tabs
      .get(tabId)
      ?.cdp.send('Input.insertText', { text })
      .catch(() => {});
  }

  /**
   * 中文输入法组合态：Input.imeSetComposition 把拼音/候选下划线同步到内核页面
   * 的焦点输入框，让用户看得见正在输入的内容；commit 时先清掉组合文本，再用
   * Input.insertText 上屏，保证中间态不进正文、最终文字只提交一次。
   */
  async ime(tabId, m) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    if (m.commit) {
      await tab.cdp
        .send('Input.imeSetComposition', {
          text: '',
          selectionStart: 0,
          selectionEnd: 0,
        })
        .catch(() => {});
      await tab.cdp.send('Input.insertText', { text: String(m.commit) }).catch(() => {});
      return;
    }
    const text = String(m.text || '');
    await tab.cdp
      .send('Input.imeSetComposition', {
        text,
        selectionStart: Number(m.selectionStart) || 0,
        selectionEnd: Number(m.selectionEnd) || 0,
      })
      .catch(() => {});
  }

  async dialog(tabId, d) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    await tab.cdp
      .send('Page.handleJavaScriptDialog', {
        accept: d.accept !== false,
        promptText: d.text ? String(d.text) : undefined,
      })
      .catch(() => {});
  }

  async resize(width, height, dpr) {
    const w = Math.max(320, Math.min(3840, Math.round(Number(width) || DEFAULT_VIEW.width)));
    const h = Math.max(240, Math.min(2160, Math.round(Number(height) || DEFAULT_VIEW.height)));
    const d = Math.max(1, Math.min(3, Number(dpr) || 1));
    if (w === this.view.width && h === this.view.height && d === this.view.dpr) return;
    this.view = { width: w, height: h, dpr: d };
    for (const tab of this.tabs.values()) {
      await tab.cdp
        .send('Emulation.setDeviceMetricsOverride', {
          width: w,
          height: h,
          deviceScaleFactor: d,
          mobile: false,
        })
        .catch(() => {});
      if (tab.screencast) {
        await this.stopScreencast(tab);
        await this.startScreencast(tab);
      }
    }
  }

  /**
   * 受控只读诊断：只允许执行服务端固定的表达式，页面不能传入任意 JS。
   * 用于验证脚本确认生产路径上的 UA / Cookie / 各类 Web 能力真实状态。
   */
  async probe(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      this.emit({ t: 'probe', tabId, error: 'target 未绑定' });
      return;
    }
    const expression = [
      'JSON.stringify((function(){',
      "  var cookie = '';",
      "  try { document.cookie = 'kernel_probe=ok; path=/'; cookie = document.cookie; } catch(e) { cookie = 'ERR:' + e.message; }",
      '  return {',
      '    ua: navigator.userAgent, cookie: cookie,',
      "    payment: typeof PaymentRequest !== 'undefined',",
      "    webauthn: typeof PublicKeyCredential !== 'undefined',",
      "    eme: typeof navigator.requestMediaKeySystemAccess === 'function',",
      "    serviceWorker: 'serviceWorker' in navigator,",
      '    secureContext: window.isSecureContext,',
      '    webdriver: navigator.webdriver,',
      "    activeTag: document.activeElement ? document.activeElement.tagName : '',",
      "    activeId: document.activeElement ? document.activeElement.id : '',",
      "    activeValue: (function(){ var a = document.activeElement; if (!a) return '';",
      "      var v = ('value' in a) ? a.value : (a.isContentEditable ? a.textContent : '');",
      "      return String(v == null ? '' : v).slice(0, 200); })(),",
      "    probeValue: (function(){ var e = document.getElementById('kernelProbe');",
      "      return e && 'value' in e ? String(e.value || '').slice(0, 200) : null; })(),",
      '    title: document.title, href: location.href',
      '  };',
      '})())',
    ].join('\n');
    const r = await tab.cdp
      .send('Runtime.evaluate', { expression, returnByValue: true })
      .catch((err) => ({ error: { message: err.message } }));
    this.emit({
      t: 'probe',
      tabId,
      value: r?.result?.value ?? null,
      error: r?.error?.message,
    });
  }

  async probeAsync(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      this.emit({ t: 'probeAsync', tabId, error: 'target 未绑定' });
      return;
    }
    const expression = [
      '(async function(){',
      '  var widevine = false, passkey = false;',
      '  try {',
      '    if (navigator.requestMediaKeySystemAccess) {',
      "      await navigator.requestMediaKeySystemAccess('com.widevine.alpha',",
      "        [{initDataTypes:['cenc'],videoCapabilities:[{contentType:'video/mp4; codecs=\"avc1.42E01E\"'}]}]);",
      '      widevine = true;',
      '    }',
      '  } catch(e) {}',
      '  try {',
      "    if (typeof PublicKeyCredential !== 'undefined' && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable)",
      '      passkey = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();',
      '  } catch(e) {}',
      '  return JSON.stringify({ widevine: widevine, passkey: passkey });',
      '})()',
    ].join('\n');
    const r = await tab.cdp
      .send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })
      .catch((err) => ({ error: { message: err.message } }));
    this.emit({
      t: 'probeAsync',
      tabId,
      value: r?.result?.value ?? null,
      error: r?.error?.message,
    });
  }

  async closeTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    this.tabs.delete(tabId);
    if (this.active === tabId) this.active = null;
    await this.stopScreencast(tab).catch(() => {});
    // 保活：复用初始标签后，若把最后一个 page target 关掉，有头 Chrome 会整个退出，
    // /app 下次连接就得重新懒启动内核。先补一个空白页再关。
    if (this.tabs.size === 0) {
      try {
        const keep = await createTarget();
        usedTargets.delete(keep.id);
        // 标记为内部 target：它的 targetCreated 不该被当作用户弹窗广播成 newtab
        internalTargets.add(keep.id);
        void hideKernelWindow(keep.id).catch(() => {});
      } catch {
        /* 浏览器可能正在退出，忽略 */
      }
    }
    tab.cdp.close();
    usedTargets.delete(tab.targetId);
    await closeTarget(tab.targetId);
  }

  destroy() {
    for (const tabId of [...this.tabs.keys()]) void this.closeTab(tabId);
  }
}

// ---------------------------------------------------------------------------
// 挂到现有 HTTP server：只处理 /kernel 的 upgrade
// ---------------------------------------------------------------------------

export function attachKernelServer(server) {
  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      /* 忽略 */
    }
    if (pathname !== '/kernel') return;

    const host = String(req.headers.host || '');
    const origin = String(req.headers.origin || '');
    const localHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    const localOrigin = !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    const key = String(req.headers['sec-websocket-key'] || '');
    if (!localHost || !localOrigin || !key) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    let client = null;
    const conn = new WsConn(
      socket,
      head,
      (msg) => {
        if (!client) return;
        client.enqueue(msg);
      },
      () => {
        client?.destroy();
      },
    );
    client = new KernelClient(conn);
    conn.send({ t: 'connected' });
  });

  server.on('close', () => void stopKernel());
  process.once('exit', () => {
    if (browser?.child && !browser.child.killed) {
      try {
        browser.child.kill();
      } catch {
        /* 忽略 */
      }
    }
  });
  log('已挂载 /kernel（懒启动，仅本机可连）');
}

export async function stopKernel() {
  if (browser?.child && !browser.child.killed) {
    try {
      browser.child.kill();
    } catch {
      /* 忽略 */
    }
  }
  browser = null;
  // browser 级 CDP 是常驻 socket，不关会吊住事件循环，导致服务进程无法退出
  browserCdp?.close();
  browserCdp = null;
  hideCache.clear();
  usedTargets.clear();
  internalTargets.clear();
  announcedTargets.clear();
  pendingTargets.clear();
  hideWarned = false;
}

export function kernelStatus() {
  return {
    running: !!browser,
    port: browser?.port || null,
    browser: browser?.version?.Browser || null,
    headed: HEADED,
    hideWindow: HIDE_WINDOW,
    forceDpr: HEADED ? null : FORCE_DPR,
    insecureTLS: INSECURE_TLS,
    webauthn: WEBAUTHN,
    frameFormat: FRAME_FORMAT,
    frameQuality: FRAME_FORMAT === 'jpeg' ? FRAME_QUALITY : null,
    pendingTargets: pendingTargets.size,
  };
}
