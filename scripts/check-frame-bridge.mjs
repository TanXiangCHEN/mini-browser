#!/usr/bin/env node
/**
 * 跨域 iframe 资源拷贝桥接 · 静态 + 纯函数自检（npm run frame:test）
 *
 * 覆盖三件事：
 *   1. 源码接线完整（preload 接收器 / 主进程注入 / 触发点 / 没误开会崩的开关）；
 *   2. 桥脚本在 vm + DOM stub 里真实跑：补 draggable、拖动 >10px 松手回传、
 *      blob/MSE 走 stream 分支、开关广播停用、深层 iframe 中继、只信直接子 frame；
 *   3. FRAME_BRIDGE_SOURCE 可被解析成合法 JS（toString 注入的前提）。
 *
 * 真实 Electron 里的跨域 iframe 注入由 scripts/verify-frame-grab.mjs 覆盖。
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const requireCjs = createRequire(import.meta.url);
const pure = requireCjs('../electron/grabber/content-preload.cjs');
const preloadSrc = readFileSync(join(ROOT, 'electron/grabber/content-preload.cjs'), 'utf8');
const mainSrc = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');

let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${err?.message ?? err}`);
  }
}
function has(s, needle) {
  if (!s.includes(needle)) throw new Error(`缺少标记：${needle}`);
  return true;
}
// 源码里 JS 字符串可能是单引号或双引号、语句会换行；用语义正则兼容引号 / 空白 / 换行
function hasRe(s, re, label) {
  if (!re.test(s)) throw new Error(`语义未匹配：${label}（${re}）`);
  return true;
}

console.log('[frame] 跨域 iframe 桥接自检');

// --- 一、源码接线 -----------------------------------------------------------
check('桥脚本已导出且可解析', () => {
  if (typeof pure.FRAME_BRIDGE_SOURCE !== 'string' || !pure.FRAME_BRIDGE_SOURCE.length)
    return false;
  new Function(pure.FRAME_BRIDGE_SOURCE); // eslint-disable-line no-new-func
  return true;
});
check('桥脚本自包含：不引用本文件作用域符号', () => {
  const bad = ['rankCandidates', 'findMediaNear', 'inspectElement', 'ipcRenderer', 'DOCK_ID'];
  return bad.every((k) => !pure.FRAME_BRIDGE_SOURCE.includes(k));
});
check('preload 有子 frame 接收器与来源校验', () => {
  has(preloadSrc, 'initFrameBridgeReceiver');
  has(preloadSrc, 'window.frames[i] === e.source');
  has(preloadSrc, 'd.__mbGrab !== 1');
  has(preloadSrc, 'normalizeFrameItems');
  has(preloadSrc, 'grabber:inject-frames');
  has(preloadSrc, 'broadcastFrameState');
  return true;
});
check('preload 保留子 frame 的 Referer', () => {
  hasRe(
    preloadSrc,
    /saveItems\(\s*items\s*,\s*['"]video['"]\s*,\s*d\.frameUrl\s*\)/,
    '子 frame 地址作为 Referer 传入 saveItems',
  );
  hasRe(
    preloadSrc,
    /pageUrl:\s*isHttpUrl\(String\(pageUrl\s*\|\|\s*['"]{2}\)\)\s*\?\s*String\(pageUrl\)\s*:\s*location\.href/,
    'pageUrl 只接受 http(s)，否则回退当前页面',
  );
  return true;
});
check('preload 动态插入 iframe 会请求补注入', () => {
  hasRe(preloadSrc, /n\.tagName\s*===\s*['"]IFRAME['"]/, 'MutationObserver 识别新增 iframe');
  hasRe(preloadSrc, /requestFrameInject\(\);\s*\/\/\s*初始 iframe/, '初始 iframe 也触发补注入');
  return true;
});
check('主进程有递归 frame 注入与触发点', () => {
  has(mainSrc, 'function eachContentFrame');
  has(mainSrc, 'function injectFrameBridges');
  has(mainSrc, 'frame.executeJavaScript(src)');
  has(mainSrc, 'wc.on("did-frame-navigate"');
  has(mainSrc, 'ipcMain.on("grabber:inject-frames"');
  has(mainSrc, 'injectFrameBridges(wc); // 页面与 iframe 资源都加载完');
  return true;
});
check('没有误开会让渲染进程崩溃的 nodeIntegrationInSubFrames', () => {
  // 只检查 WebContentsView 的 webPreferences 块，注释里提到这个开关是允许的
  const from = mainSrc.indexOf('new WebContentsView({');
  if (from < 0) return false;
  const block = mainSrc.slice(from, mainSrc.indexOf('});', from));
  return !/nodeIntegrationInSubFrames/.test(block);
});
check('桥脚本不碰敏感数据、只放行 http(s)', () => {
  hasRe(
    pure.FRAME_BRIDGE_SOURCE,
    /u\.protocol\s*===\s*['"]http:['"]\s*\|\|\s*u\.protocol\s*===\s*['"]https:['"]/,
    '只接受 http / https 两种协议',
  );
  return !/localStorage\.|document\.cookie|password|fetch\(/.test(pure.FRAME_BRIDGE_SOURCE);
});

// --- 二、vm 里真实跑桥脚本 --------------------------------------------------
function makeEnv(src, opts = {}) {
  const messages = [];
  const blankTarget = {
    tagName: 'DIV',
    className: '',
    id: '',
    parentElement: null,
    querySelector() {
      return null;
    },
    getAttribute() {
      return null;
    },
  };
  const video = opts.noVideo
    ? null
    : {
        tagName: 'VIDEO',
        className: '',
        parentElement: null,
        attrs: {},
        currentSrc: src,
        src,
        hasAttribute(k) {
          return Object.prototype.hasOwnProperty.call(this.attrs, k);
        },
        getAttribute(k) {
          return this.attrs[k] ?? null;
        },
        setAttribute(k, v) {
          this.attrs[k] = String(v);
        },
        style: { setProperty() {} },
        querySelector() {
          return null;
        },
        getBoundingClientRect() {
          return { left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 };
        },
        dispatchEvent() {
          return true;
        },
      };
  const docListeners = {};
  const winListeners = {};
  const document = {
    documentElement: { nodeType: 1 },
    querySelectorAll(sel) {
      if (String(sel).includes('video')) return video ? [video] : [];
      return opts.nodes || [];
    },
    querySelector(sel) {
      const r = this.querySelectorAll(sel);
      return r.length ? r[0] : null;
    },
    elementFromPoint() {
      return video || blankTarget;
    },
    addEventListener(type, fn) {
      (docListeners[type] ||= []).push(fn);
    },
  };
  const parent = {
    postMessage(d) {
      messages.push(d);
    },
  };
  const childFrame = {};
  const window = {
    frames: [childFrame],
    top: {},
    parent,
    addEventListener(type, fn) {
      (winListeners[type] ||= []).push(fn);
    },
  };
  const dnd = {
    data: {},
    setData(k, v) {
      this.data[k] = String(v);
    },
    getData(k) {
      return this.data[k] || '';
    },
  };
  const sandbox = {
    window,
    document,
    location: { href: opts.href || 'http://127.0.0.1:9100/frame.html' },
    URL,
    Math,
    Number,
    String,
    Object,
    Array,
    Set,
    RegExp,
    JSON,
    Date,
    Boolean,
    MutationObserver: class {
      observe() {}
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(pure.FRAME_BRIDGE_SOURCE, sandbox);
  const fire = (type, x, y) => {
    const e = {
      clientX: x,
      clientY: y,
      button: 0,
      isPrimary: true,
      pointerId: 1,
      target: video || opts.target || blankTarget,
      preventDefault() {},
      dataTransfer: dnd,
    };
    for (const fn of docListeners[type] || []) fn(e);
  };
  const message = (data, source) => {
    for (const fn of winListeners.message || []) fn({ data, source });
  };
  return { sandbox, video, messages, parent, childFrame, fire, message, window, dnd };
}

const DIRECT = 'http://127.0.0.1:9100/movie/clip.mp4';

check('注入后留下幂等标记', () => makeEnv(DIRECT).window.__mbFrameBridge === true);
check('video 被补上 draggable 并记下原值', () => {
  const e = makeEnv(DIRECT);
  if (e.video.getAttribute('draggable') !== 'true') return false;
  vm.runInContext(pure.FRAME_BRIDGE_SOURCE, e.sandbox); // 重复注入
  return e.video.getAttribute('draggable') === 'true';
});
check('拖动 >10px 松手回传 http(s) 直链与 frameUrl（pending + commit）', () => {
  const e = makeEnv(DIRECT);
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 80, 45);
  e.fire('pointerup', 80, 45);
  if (e.messages.length !== 2) return false;
  const [pending, commit] = e.messages;
  if (pending.phase !== 'pending' || commit.phase !== 'commit') return false;
  return (
    commit.__mbGrab === 1 &&
    commit.type === 'items' &&
    commit.items[0].url === DIRECT &&
    commit.items[0].filename === 'clip.mp4' &&
    commit.frameUrl === 'http://127.0.0.1:9100/frame.html' &&
    pending.items[0].url === DIRECT
  );
});
check('不足 10px 的点击不触发拷贝', () => {
  const e = makeEnv(DIRECT);
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 54, 33);
  e.fire('pointerup', 54, 33);
  return e.messages.length === 0;
});
check('播放器控制条区域不接管', () => {
  const e = makeEnv(DIRECT);
  e.fire('pointerdown', 50, 92); // bottom 100，底部 24% 内
  e.fire('pointermove', 80, 95);
  e.fire('pointerup', 80, 95);
  return e.messages.length === 0;
});
check('blob / MSE 视频走 stream 分支而非假装能下载', () => {
  const e = makeEnv('blob:http://127.0.0.1:9100/abcd-1234');
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 80, 45);
  e.fire('pointerup', 80, 45);
  return (
    e.messages.length === 2 &&
    e.messages.every((d) => d.type === 'stream' && !Array.isArray(d.items))
  );
});
check('m3u8 清单交给主 frame 候选面板', () => {
  const e = makeEnv('http://127.0.0.1:9100/hls/index.m3u8');
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 80, 45);
  e.fire('pointerup', 80, 45);
  return e.messages.at(-1).type === 'stream';
});
check('关闭开关后桥脚本停用', () => {
  const e = makeEnv(DIRECT);
  e.message({ __mbFrameState: 1, enabled: false }, e.parent);
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 80, 45);
  e.fire('pointerup', 80, 45);
  return e.messages.length === 0;
});
check('伪造的开关消息（非父 frame）不生效', () => {
  const e = makeEnv(DIRECT);
  e.message({ __mbFrameState: 1, enabled: false }, {});
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 80, 45);
  e.fire('pointerup', 80, 45);
  return e.messages.length === 2;
});
check('原生拖放的 pointercancel 不会吞掉拾取结果（真实故障回归）', () => {
  const e = makeEnv(DIRECT);
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 80, 45); // → pending
  e.fire('pointercancel', 80, 45); // Chromium 在 dragstart 后会立刻派发
  e.fire('pointerup', 80, 45); // → commit 必须仍然发出
  return (
    e.messages.length === 2 &&
    e.messages[0].phase === 'pending' &&
    e.messages[1].phase === 'commit' &&
    e.messages[1].items[0].url === DIRECT
  );
});
check('dragstart 把载荷写入自定义 MIME（供主 frame drop 同步读取）', () => {
  const e = makeEnv(DIRECT);
  e.fire('pointerdown', 50, 30);
  e.fire('dragstart', 50, 30);
  const raw = e.dnd.data['application/x-omnibox-grab'];
  if (!raw) return false;
  const d = JSON.parse(raw);
  return (
    d.tag === 'mb-frame-grab' &&
    d.__mbGrab === 1 &&
    d.items[0].url === DIRECT &&
    e.dnd.data['text/uri-list'] === DIRECT
  );
});
check('桥脚本的 pointercancel 不再清空 gesture', () => {
  const src = pure.FRAME_BRIDGE_SOURCE;
  const hit = /addEventListener\(\s*['"]pointercancel['"]\s*,/.exec(src);
  if (!hit) return false;
  // 只看这个监听器自己的函数体，不把相邻的 pointerup / dragend 算进来
  const next = src.indexOf('addEventListener(', hit.index + 1);
  const body = src.slice(hit.index, next < 0 ? hit.index + 300 : next);
  return /gesture\.cancelled\s*=\s*true/.test(body) && !/gesture\s*=\s*null/.test(body);
});
check('主 frame 有多通道消费：drop 载荷 / pending 兜底 / 松手消费', () => {
  has(preloadSrc, 'readFrameDropPayload');
  has(preloadSrc, 'FRAME_DND_MIME');
  hasRe(preloadSrc, /d\.phase\s*===\s*['"]pending['"]/, 'pending 阶段只缓存不保存');
  has(preloadSrc, 'framePending.at < FRAME_PENDING_MS');
  has(preloadSrc, 'consumeFramePayload');
  has(preloadSrc, 'inDock(e)');
  has(preloadSrc, 'takeFramePending');
  return true;
});
check('深层 iframe 消息只中继来自直接子 frame 的', () => {
  const e = makeEnv(DIRECT);
  const payload = { __mbGrab: 1, type: 'stream', frameUrl: 'http://x/deep.html' };
  e.message(payload, {}); // 伪造来源
  if (e.messages.length !== 0) return false;
  e.message(payload, e.childFrame); // 直接子 frame
  return e.messages.length === 1 && e.messages[0].frameUrl === 'http://x/deep.html';
});
check('拖动失败时自动铺出整片候选，不再只留一句报错', () => {
  const from = preloadSrc.indexOf('async function handleDrop');
  if (from < 0) return false;
  const body = preloadSrc.slice(from, from + 2400);
  return (
    body.includes('await showStreamCandidates()') &&
    !body.includes('没识别到图片 / 视频，请直接拖动图片或视频元素')
  );
});
check('虚线框可点击：拖动被吞时仍能手动打开整片拷贝入口', () => {
  has(preloadSrc, 'data-drop');
  hasRe(
    preloadSrc,
    /shadow\.querySelector\(\s*['"]\[data-drop\]['"]\s*\)/,
    '从 shadow DOM 取出虚线框',
  );
  hasRe(preloadSrc, /dropZone\.addEventListener\(\s*['"]click['"]\s*,/, '虚线框绑定 click');
  has(preloadSrc, 'void showStreamCandidates()');
  has(preloadSrc, 'cursor:pointer');
  return true;
});

// --- 三、真实故障回归：拖到虚线框里松手却完全没反应 ------------------------
check('松手落在虚线框内也消费 pending（真实故障回归）', () => {
  const from = preloadSrc.indexOf('function pickerUp');
  const to = preloadSrc.indexOf('function pickerCancel', from);
  if (from < 0 || to < 0) return false;
  const body = preloadSrc.slice(from, to);
  // 旧实现把「拖进面板松手」当成「点击面板」排除，导致静默超时
  return (
    !body.includes('&& !inDock(e)') &&
    body.includes('takeFramePending()') &&
    body.includes('consumeFramePayload(d)')
  );
});
check('消费 pending 时清掉超时还原定时器', () => {
  has(preloadSrc, 'function takeFramePending');
  has(preloadSrc, 'clearTimeout(framePendingTimer)');
  return (preloadSrc.match(/takeFramePending\(\)/g) || []).length >= 5;
});
check('pending 超时给明确提示，不再静默还原初始文案', () => {
  const from = preloadSrc.indexOf('framePendingTimer = setTimeout');
  if (from < 0) return false;
  const body = preloadSrc.slice(from, from + 500);
  return body.includes('没接到这次拖动的松手事件') && !body.includes('setStatus("已开启');
});
check('dragend 补发 commit：pointerup 落在主 frame 也能完成拾取', () => {
  const e = makeEnv(DIRECT);
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 80, 45);
  e.fire('dragend', 80, 45); // 本 frame 没收到 pointerup
  return (
    e.messages.length === 2 &&
    e.messages[0].phase === 'pending' &&
    e.messages[1].phase === 'commit' &&
    e.messages[1].items[0].url === DIRECT
  );
});
check('pointerup 与 dragend 只发一次 commit', () => {
  const e = makeEnv(DIRECT);
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 80, 45);
  e.fire('pointerup', 80, 45);
  e.fire('dragend', 80, 45);
  return e.messages.length === 2;
});
check('无静态 video 的播放器 frame：拖动仍回传 stream pending', () => {
  const e = makeEnv(null, { noVideo: true, href: 'http://127.0.0.1:9100/play.html?url=x' });
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 90, 60); // 弱手势门槛 24px
  return (
    e.messages.length === 1 && e.messages[0].phase === 'pending' && e.messages[0].type === 'stream'
  );
});
check('普通子 frame 里的选词拖动不误报', () => {
  const e = makeEnv(null, { noVideo: true, href: 'http://127.0.0.1:9100/frame.html' });
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 90, 60);
  return e.messages.length === 0;
});
check('弱手势门槛 24px：轻点不触发', () => {
  const e = makeEnv(null, { noVideo: true, href: 'http://127.0.0.1:9100/play.html' });
  e.fire('pointerdown', 50, 30);
  e.fire('pointermove', 60, 36);
  return e.messages.length === 0;
});

console.log('');
if (failures.length) {
  console.log(`[frame] 结论：FAIL（${failures.length} 项）· ${failures.join('、')}`);
  process.exitCode = 1;
} else {
  console.log(`[frame] 结论：PASS（${pass} 项）`);
}
