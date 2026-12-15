/**
 * 任务 4（产品真实用法版）——用户指定：
 *   1) 分五次点击 5 下主页彩色条带
 *   2) 沿条带滑动约 5 秒
 *   3) 打开北京信息科技大学官网
 *   4) 之后停手：AI 总结网页由真人在「真正的应用 UI」里亲手完成
 *
 * 为什么分两段：驾驶桥只能操控网页标签（tabViews 里的 WebContentsView），
 * 它们没有 window.omnibox（isElectron=false），AI 对话会报「Web 演示」错误。
 * 带 AI 通道的是外层 win.webContents（真正的 UI），只能真人点。
 * 所以本脚本只做前 3 步网页操作，做完明确提示用户接管 AI 部分。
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

const SPEED = {
  beat: 1400, preTap: 700, slideStep: 500, afterSlide: 1800,
  pageLoad: 3200, panelOpen: 1600, transition: 1500,
};

const readToken = () => {
  try { return JSON.parse(readFileSync(BRIDGE_FILE, 'utf8')).token || null; }
  catch { return null; }
};

async function postJson(url, opts, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, opts);
      return await res.json().catch(() => ({}));
    } catch (e) {
      if (i === tries - 1) throw e;
      await sleep(700);
    }
  }
}
const act = (steps, token) => postJson(`${BASE}/act`, {
  method: 'POST',
  headers: { 'X-MB-Agent-Token': token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ steps }),
});
const getState = (token) => postJson(`${BASE}/state`, { headers: { 'X-MB-Agent-Token': token } });

async function actPause(steps, token, ms) {
  const r = await act(steps, token);
  if (ms > 0) await sleep(ms);
  return r;
}
function brief(r, n = 180) {
  const s = (r?.steps || []).map((x) => `${x.ok ? '✓' : '✗'}${x.title || x.action || ''}${x.err ? '(' + x.err + ')' : ''}`).join(' | ');
  return (s || JSON.stringify(r)).slice(0, n);
}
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
        if (st?.enabled) { console.log('桥已连上。等你按录屏，8 秒后开始网页操作…'); return token; }
      } catch {}
    }
    await sleep(1000);
  }
  throw new Error('等待开桥超时（240 秒）');
}

async function main() {
  const token = await waitBridge();
  await sleep(8000); // 给用户按录屏的时间

  // 关键改造：整段所有动作 + 停顿打包成一个 /act 请求，服务端连续演完。
  // 脚本端只有一次网络往返，录屏中途即使桥抖动也不会反复 fetch failed。
  const S = [];
  const put = (...xs) => S.push(...xs);

  put(
    { action: 'plan', steps: ['点击主页彩色条带 5 下', '沿条带滑动 5 秒', '打开北信科官网并保持在前台', '（真人）点 chat 让 AI 总结这个网页'] },
    { action: 'wait', ms: SPEED.beat },
    { action: 'say', text: '先回到起始页。主页这条彩色丝带是粒子做的，我来点它。' },
    { action: 'goto', url: APP_URL },
    { action: 'wait', ms: SPEED.pageLoad },
  );

  const taps = [[0.30, 0.48], [0.42, 0.52], [0.54, 0.55], [0.66, 0.51], [0.76, 0.47]];
  taps.forEach(([x, y], i) => put(
    { action: 'say', text: `彩色丝带，第 ${i + 1} 下。` },
    { action: 'wait', ms: SPEED.preTap },
    { action: 'eval', code: pointerCode('pointerdown', x, y) },
    { action: 'eval', code: pointerCode('pointerup', x, y) },
    { action: 'wait', ms: SPEED.beat },
  ));

  put(
    { action: 'say', text: '现在沿着彩色丝带滑动，大约五秒。请看清丝带被一路拨开。' },
    { action: 'wait', ms: SPEED.beat },
    { action: 'eval', code: pointerCode('pointerdown', 0.18, 0.56) },
  );
  for (let i = 0; i < 10; i++) {
    const t = i / 9;
    const x = (0.18 + 0.64 * t).toFixed(3);
    const y = (0.56 + 0.05 * Math.sin(t * Math.PI)).toFixed(3);
    put({ action: 'eval', code: pointerCode('pointermove', x, y) });
    put({ action: 'wait', ms: SPEED.slideStep });
  }
  put(
    { action: 'eval', code: pointerCode('pointerup', 0.82, 0.56) },
    { action: 'wait', ms: SPEED.afterSlide },
    { action: 'say', text: '接下来打开北京信息科技大学官网。' },
    { action: 'goto', url: SITE_URL },
    { action: 'wait', ms: SPEED.pageLoad },
    // 停手：北信科保持前台，不切走/不关闭；AI 对话由真人在应用顶栏点 chat 完成
    { action: 'say', text: '网页我停在北信科官网，不关也不切走。接下来我点 chat，让 AI 总结这个页面。' },
    { action: 'wait', ms: SPEED.panelOpen },
  );

  // 关键：服务端单次 /act 只执行前 30 个动作（实测提交 60 个只回 30 个，
  // 后半段滑动/开官网被静默丢弃）。必须分批，批内用 wait 控节奏、批间连续提交。
  const CHUNK = 26;
  let done = 0;
  const allFail = [];
  console.log(`整段 ${S.length} 个动作，分 ${Math.ceil(S.length / CHUNK)} 批提交（服务端单次上限约 30）…`);
  for (let i = 0; i < S.length; i += CHUNK) {
    const batch = S.slice(i, i + CHUNK);
    const r = await act(batch, token);
    const steps = r?.steps || [];
    done += steps.length;
    allFail.push(...steps.filter((x) => !x.ok));
    console.log(`  批次 ${Math.floor(i / CHUNK) + 1}: ${steps.filter((x) => x.ok).length}/${steps.length} 成功`);
  }
  console.log(`结果合计：${done - allFail.length}/${done} 成功`);
  if (allFail.length) console.log('失败步:', allFail.map((x) => `${x.action}:${x.err || x.title}`).join(' | '));

  console.log('\n================ 网页操作部分完成 ================');
  console.log('北信科官网保持在前台（脚本已停手，不会切走/关闭）。继续录屏，现在点 chat：');
  console.log('  1) 点应用顶栏/侧栏的 AI 对话入口，打开 chat（不是网页里的按钮）');
  console.log('  2) 点「@ 当前页」——它会把前台的北信科网页作为上下文');
  console.log('  3) 输入：请总结当前网页的主要内容，并提出 5 个问题');
  console.log('  4) 回车发送，让回答流出来（录 3~4 秒即可）');
  console.log('==================================================\n');
}

main().catch((e) => {
  console.error('任务失败：', e.message);
  process.exit(1);
});
