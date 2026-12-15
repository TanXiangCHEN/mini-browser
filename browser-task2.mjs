/**
 * 任务 2（用户指定）：
 *   1) 分五次点击 5 下主页彩色条带
 *   2) 滑动点击彩色条带约 5 秒（用 clickAt 连续坐标点模拟，桥无拖动动作）
 *   3) 打开北京信息科技大学官网
 *   4) 打开侧栏对话框
 *   5) 在对话框输入文字让 AI 总结网页内容并提出 5 个问题（只发送，不读回）
 * 触发：用户在工具栏点 🤖 开桥后自动开始（脚本后台轮询等待）。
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readToken() {
  try {
    return JSON.parse(readFileSync(BRIDGE_FILE, 'utf8')).token || null;
  } catch {
    return null;
  }
}

async function state(token) {
  return fetch(`${BASE}/state`, { headers: { 'X-MB-Agent-Token': token } }).then((r) => r.json());
}

async function act(token, payload) {
  const res = await fetch(`${BASE}/act`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MB-Agent-Token': token },
    body: JSON.stringify(payload),
  });
  return res.status === 200 ? res.json() : { httpStatus: res.status, ...(await res.json()) };
}

function show(label, r) {
  const steps = Array.isArray(r?.steps) ? r.steps : [r];
  console.log(`${label}: ${steps.map((s) => `${s?.ok ? '✓' : '✗'} ${s?.t || s?.a || '?'}${s?.err ? '(' + s.err + ')' : ''}`).join('  |  ')}`);
}

async function waitBridge() {
  console.log('等待工具栏 🤖 开启 AI 驾驶模式…（最多 240 秒）');
  for (let i = 0; i < 480; i++) {
    const t = readToken();
    if (t) {
      try {
        const s = await state(t);
        if (s?.enabled && !s?.paused) {
          console.log('桥已连上，开始执行任务。');
          return t;
        }
      } catch {
        // 桥还没起来
      }
    }
    await sleep(500);
  }
  throw new Error('240 秒内没等到桥开启，请点工具栏 🤖');
}

async function main() {
  const token = await waitBridge();

  await act(token, {
    action: 'plan',
    steps: [
      '点5下主页彩色条带',
      '滑动点击条带5秒',
      '打开北京信息科技大学官网',
      '打开侧栏对话框',
      '输入指令让AI总结并提出5个问题',
    ],
  });
  console.log('任务清单已上屏');

  // 0) 回到起始页（彩色条带在起始页）
  show('回到起始页', await act(token, {
    steps: [
      { action: 'say', text: '先回到起始页，主页这条彩色丝带是粒子做的，我来点它。' },
      { action: 'goto', url: 'http://localhost:4321/app' },
      { action: 'wait', ms: 900 },
    ],
  }));

  // 1) 分五次点击 5 下彩色条带：先取一张带网格的视觉快照拿 ref
  const see = await act(token, { action: 'see' });
  console.log('视觉快照:', JSON.stringify(see?.r || see).slice(0, 300));
  const vref = see?.r?.ref || see?.ref;

  if (vref) {
    // 5 下单击，沿条带中部取不同坐标（网格坐标；浏览器窗口中部一带）
    const taps = [[300, 300], [360, 320], [420, 340], [480, 320], [540, 300]];
    for (let i = 0; i < taps.length; i++) {
      show(`彩色条带第 ${i + 1} 下`, await act(token, {
        steps: [
          { action: 'clickAt', ref: vref, x: taps[i][0], y: taps[i][1] },
          { action: 'wait', ms: 400 },
        ],
      }));
    }
    // 2) 滑动点击约 5 秒：沿条带连续取 10 个点，每点间隔 500ms
    const slide = [
      [260, 300], [310, 315], [360, 330], [410, 340], [460, 335],
      [510, 320], [560, 305], [610, 295], [660, 300], [710, 310],
    ];
    show('滑动点击开始', await act(token, {
      steps: [{ action: 'say', text: '现在沿着条带滑动点击，大约 5 秒。' }],
    }));
    for (const [x, y] of slide) {
      await act(token, { steps: [{ action: 'clickAt', ref: vref, x, y }] });
      await sleep(500);
    }
    console.log('滑动点击完成（10 点 × 0.5 秒 ≈ 5 秒）');
  } else {
    // 兜底：拿不到视觉 ref 就用 highlight 指向起始页画布，说明限制
    console.log('未拿到视觉 ref，改用元素高亮 + 单击 canvas 兜底');
    show('条带兜底点击', await act(token, {
      steps: [
        { action: 'click', selector: '#lbCanvas' },
        { action: 'wait', ms: 500 },
        { action: 'click', selector: '#lbCanvas' },
        { action: 'wait', ms: 500 },
        { action: 'click', selector: '#lbCanvas' },
      ],
    }));
  }

  // 3) 打开北京信息科技大学官网
  show('打开北信科官网', await act(token, {
    steps: [
      { action: 'say', text: '接下来打开北京信息科技大学官网。' },
      { action: 'goto', url: 'https://www.bistu.edu.cn/' },
      { action: 'wait', ms: 1800 },
    ],
  }));

  // 4) 打开侧栏对话框
  show('打开侧栏对话框', await act(token, {
    steps: [
      { action: 'click', selector: '#btnAiChat' },
      { action: 'wait', ms: 1000 },
    ],
  }));

  // 5) 输入指令并发送（只发送，不读回）
  const prompt = '请总结当前网页《北京信息科技大学官网》的主要内容，并基于页面内容提出 5 个值得进一步了解的问题。';
  show('输入指令', await act(token, {
    steps: [
      { action: 'type', selector: '#aiChatInput', value: prompt },
      { action: 'wait', ms: 400 },
    ],
  }));
  show('发送', await act(token, {
    steps: [
      { action: 'press', key: 'Enter' },
      { action: 'say', text: '指令已发送给 AI：总结这个网页并提出 5 个问题。' },
    ],
  }));

  console.log('✓ 全部步骤执行完毕');
}

main().catch((e) => {
  console.error('任务失败：', e.message);
  process.exit(1);
});
