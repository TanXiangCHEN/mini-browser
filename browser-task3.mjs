/**
 * 任务 3（任务 2 修正版）——用户指定：
 *   1) 分五次点击 5 下主页彩色条带
 *   2) 沿条带滑动约 5 秒
 *   3) 打开北京信息科技大学官网
 *   4) 打开侧栏对话框
 *   5) 输入指令让 AI 总结网页并提 5 个问题（只发送，不读回）
 *
 * 修正：
 *   - 条带改在网页内派发 pointer 事件（liquid-start.js 监听 window），不再用
 *     see/clickAt 缩略图坐标（实测 PICK_OUT_OF_VIEWPORT）。
 *   - #btnAiChat / #aiChatInput 属于应用外壳页（localhost:4321/app），
 *     外部官网里没有；改为 newTab 打开官网后 activate 回应用页再开对话框。
 *   - 节奏放慢：每个动作之间留STOP，便于录屏看清；统一在 SPEED 里配置。
 * 触发：后台轮询等待用户点工具栏 🤖 开桥。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BASE = 'http://127.0.0.1:17860';
const BRIDGE_FILE = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'omnibox-queryparser',
  'agent-bridge.json',
);
const APP_URL = 'http://localhost:4321/app';
const SITE_URL = 'https://www.bistu.edu.cn/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 录屏节奏（毫秒）：想更快/更慢，只改这里 ──────────────────
const SPEED = {
  beat: 1400,        // 每下点击后的停顿（让镜头看清粒子被拨动）
  preTap: 700,       // 每下点击前的预告停顿
  slideStep: 500,    // 滑动每点间隔（10 点 ≈ 5 秒，用户指定 5 秒）
  afterSlide: 1800,  // 滑动结束后的收尾停顿
  pageLoad: 3200,    // 打开网页后等待页面渲染
  panelOpen: 2400,   // 打开侧栏后停留
  afterType: 2000,   // 输入文字后停留（看清输入内容）
  afterSend: 4200,   // 发送后停留（看清 AI 开始响应）
  transition: 1500,  // 标签切换/开场等通用过渡
};

const readToken = () => {
  try {
    return JSON.parse(readFileSync(BRIDGE_FILE, 'utf8')).token || null;
  } catch {
    return null;
  }
};

/** 网络层 fetch failed 时重试（桥偶发短暂断连）；业务错误不重试 */
async function postJson(url, opts, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, opts);
      return await res.json().catch(() => ({}));
    } catch (e) {
      if (i === tries - 1) throw e;
      await sleep(700); // 等桥重连
    }
  }
}

async function act(steps, token) {
  return postJson(`${BASE}/act`, {
    method: 'POST',
    headers: { 'X-MB-Agent-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ steps }),
  });
}

async function getState(token) {
  return postJson(`${BASE}/state`, { headers: { 'X-MB-Agent-Token': token } });
}

/** 发一组动作后，再真实等待 ms 毫秒（录屏上就是停顿） */
async function actPause(steps, token, ms) {
  const r = await act(steps, token);
  if (ms > 0) await sleep(ms);
  return r;
}

function brief(r, n = 180) {
  const s = (r?.steps || []).map((x) => `${x.ok ? '✓' : '✗'}${x.title || x.action || ''}${x.err ? '(' + x.err + ')' : ''}`).join(' | ');
  return (s || JSON.stringify(r)).slice(0, n);
}

/** 在 canvas 内派发一次 pointer 事件；fx/fy 为画布内相对坐标 [0..1] */
function pointerCode(type, fx, fy) {
  return `(() => {
    const c = document.getElementById('lbCanvas'); if (!c) return {err:'no canvas'};
    const r = c.getBoundingClientRect();
    const x = r.left + r.width * ${fx}, y = r.top + r.height * ${fy};
    window.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
      bubbles: true, cancelable: true, clientX: x, clientY: y,
      pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0,
    }));
    return {ok:true,x:Math.round(x),y:Math.round(y)};
  })()`;
}

async function waitBridge() {
  const t0 = Date.now();
  console.log('等待工具栏 🤖 开启 AI 驾驶模式…（最多 240 秒）');
  while (Date.now() - t0 < 240000) {
    const token = readToken();
    if (token) {
      try {
        const st = await getState(token);
        if (st?.enabled) {
          console.log('桥已连上，开始执行任务。');
          return token;
        }
      } catch {}
    }
    await sleep(1000);
  }
  throw new Error('等待开桥超时（240 秒）');
}

async function main() {
  const token = await waitBridge();

  console.log('任务清单:', brief(await act([
    { action: 'plan', steps: ['点击主页彩色条带 5 下', '沿条带滑动 5 秒', '打开北信科官网', '打开 AI 侧栏', '输入指令总结网页并提 5 问'] },
  ], token)));
  await sleep(SPEED.beat);

  await actPause([
    { action: 'say', text: '先回到起始页。主页这条彩色丝带是粒子做的，我来点它。' },
    { action: 'goto', url: APP_URL },
    { action: 'wait', ms: SPEED.pageLoad },
  ], token, SPEED.transition);

  // 记下当前（应用外壳页）标签 ID——打开官网后靠它切回，不再靠 URL 匹配
  let appTabId = null;
  try {
    const s0 = await getState(token);
    appTabId = (s0.tabs || []).find((t) => t.active)?.id
      || (s0.tabs || []).find((t) => (t.url || '').includes('4321'))?.id
      || null;
  } catch {}
  console.log('应用页标签 ID:', appTabId);

  // 1) 分五次点击 5 下：每下先播报预告、停顿，再点，再停顿
  const taps = [[0.30, 0.48], [0.42, 0.52], [0.54, 0.55], [0.66, 0.51], [0.76, 0.47]];
  for (let i = 0; i < taps.length; i++) {
    const [x, y] = taps[i];
    await actPause([
      { action: 'say', text: `彩色丝带，第 ${i + 1} 下。` },
      { action: 'wait', ms: SPEED.preTap },
    ], token, SPEED.preTap);
    const r = await actPause([
      { action: 'eval', code: pointerCode('pointerdown', x, y) },
      { action: 'eval', code: pointerCode('pointerup', x, y) },
      { action: 'wait', ms: SPEED.beat },
    ], token, SPEED.beat);
    console.log(`条带第 ${i + 1} 下:`, brief(r, 120));
  }

  // 2) 滑动约 5 秒（pointerdown → 10×pointermove@500ms → pointerup）
  await actPause([
    { action: 'say', text: '现在沿着彩色丝带滑动，大约五秒。请看清丝带被一路拨开。' },
    { action: 'wait', ms: SPEED.beat },
  ], token, SPEED.beat);
  console.log('滑动起手:', brief(await act([{ action: 'eval', code: pointerCode('pointerdown', 0.18, 0.56) }], token), 120));
  for (let i = 0; i < 10; i++) {
    const t = i / 9;
    const x = (0.18 + 0.64 * t).toFixed(3);
    const y = (0.56 + 0.05 * Math.sin(t * Math.PI)).toFixed(3);
    await act([{ action: 'eval', code: pointerCode('pointermove', x, y) }], token);
    await sleep(SPEED.slideStep);
  }
  await act([{ action: 'eval', code: pointerCode('pointerup', 0.82, 0.56) }], token);
  await sleep(SPEED.afterSlide);
  console.log('滑动完成（10 点 × 0.5 秒 ≈ 5 秒）');

  // 3) 新标签打开北信科官网（停够让评委看清网址与页面）
  console.log('打开北信科:', brief(await actPause([
    { action: 'say', text: '接下来打开北京信息科技大学官网。' },
    { action: 'goto', url: SITE_URL, newTab: true },
    { action: 'wait', ms: SPEED.pageLoad },
  ], token, SPEED.pageLoad + SPEED.beat), 260));

  // 4) 切回应用外壳页，才能点 #btnAiChat（官网网页里没有这个元素）
  let switched = false;
  if (appTabId) {
    const r = await actPause([
      { action: 'say', text: '回到浏览器，打开侧栏 AI 对话框。' },
      { action: 'activate', tabId: appTabId },
      { action: 'wait', ms: SPEED.transition },
    ], token, SPEED.transition);
    switched = (r.steps || []).some((s) => s.ok);
    console.log('切回应用页(按ID):', brief(r, 160));
  }
  if (!switched) {
    // 兜底：读 state 再找一次，否则导航当前标签回应用页
    let backId = null;
    try {
      const st = await getState(token);
      backId = (st.tabs || []).find((t) => (t.url || '').includes('4321'))?.id || null;
    } catch {}
    if (backId) {
      console.log('切回应用页(重查):', brief(await actPause([
        { action: 'activate', tabId: backId }, { action: 'wait', ms: SPEED.transition },
      ], token, SPEED.transition), 160));
    } else {
      console.log('按 ID 切回失败，导航当前标签回应用页');
      await actPause([{ action: 'goto', url: APP_URL }, { action: 'wait', ms: SPEED.transition }], token, SPEED.transition);
    }
  }
  // #btnAiChat 在 Web 演示页 hidden，点它无效；直接调 openAiChat() 才会渲染出 #aiChatInput
  const openCode = `(() => {
    if (typeof openAiChat === 'function') openAiChat();
    else { const s = document.getElementById('chatSide'); if (s) s.hidden = false; }
    const t = document.getElementById('aiChatPageToggle'); // @ 当前页：把北信科网页内容一起发给 AI
    if (t && !t.classList.contains('on')) t.click();
    const inp = document.getElementById('aiChatInput');
    return { hasInput: !!inp, pageContext: t ? t.classList.contains('on') : false };
  })()`;
  console.log('打开侧栏:', brief(await actPause([
    { action: 'eval', code: openCode },
    { action: 'wait', ms: SPEED.panelOpen },
  ], token, SPEED.panelOpen), 220));

  // 5) 输入指令并回车（只发送，不读回）
  const prompt = `请总结我刚打开的标签页《北京信息科技大学官网》(${SITE_URL}) 的主要内容，并基于页面内容提出 5 个值得进一步了解的问题。`;
  console.log('输入指令:', brief(await actPause([
    { action: 'say', text: '让 AI 总结这个网页，并提出五个问题。' },
    { action: 'type', selector: '#aiChatInput', value: prompt },
    { action: 'wait', ms: SPEED.afterType },
  ], token, SPEED.afterType), 220));
  console.log('发送:', brief(await actPause([
    { action: 'press', key: 'Enter' },
    { action: 'wait', ms: SPEED.afterSend },
    { action: 'say', text: '指令已发送给 AI：总结这个网页并提出 5 个问题。' },
  ], token, SPEED.afterSend), 220));

  console.log('✓ 修正版任务执行完毕（录屏节奏）');
}

main().catch((e) => {
  console.error('任务失败：', e.message);
  process.exit(1);
});
