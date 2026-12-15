/**
 * 正常浏览器操控任务（AI 驾驶模式）
 * 自定任务：打开演示页 → 切换浅色主题 → 地址栏检索「热榜」→ 读回结果并汇报
 * 用法：先在浏览器工具栏点 🤖 开桥，然后 node browser-task.mjs
 *      脚本会先等桥开启（最多 180 秒），一连上就自动执行。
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
  return fetch(`${BASE}/state`, {
    headers: { 'X-MB-Agent-Token': token },
  }).then((r) => r.json());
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
  const short = steps.map((s) => `${s?.ok ? '✓' : '✗'} ${s?.t || s?.a || '?'}`).join('  |  ');
  console.log(`${label}: ${short}`);
}

async function waitBridge() {
  console.log('等待工具栏 🤖 开启 AI 驾驶模式…（最多 180 秒）');
  for (let i = 0; i < 360; i++) {
    const t = readToken();
    if (t) {
      try {
        const s = await state(t);
        if (s?.enabled && !s?.paused) {
          console.log('桥已连上，开始执行任务。');
          return t;
        }
      } catch {
        // 桥还没起来，继续等
      }
    }
    await sleep(500);
  }
  throw new Error('180 秒内没等到桥开启，请点工具栏 🤖');
}

async function main() {
  const token = await waitBridge();

  // 1) 任务清单上屏
  await act(token, {
    action: 'plan',
    steps: ['打开本地演示页', '切换成浅色主题', '地址栏检索「热榜」', '读回结果并汇报'],
  });
  console.log('任务清单已上屏');

  // 2) 说明任务 + 打开页面
  show('打开页面', await act(token, {
    steps: [
      { action: 'say', text: '我给自己的任务：打开演示页、切成浅色、检索热榜，再把结果读回来汇报。' },
      { action: 'goto', url: 'http://localhost:4321/app' },
      { action: 'wait', ms: 900 },
    ],
  }));

  // 3) 点浅色主题按钮（按钮名来自上次快照）
  show('切换主题', await act(token, {
    steps: [
      { action: 'click', selector: '#btnTheme' },
      { action: 'wait', ms: 700 },
    ],
  }));

  // 4) 地址栏检索「热榜」
  show('地址栏检索', await act(token, {
    steps: [
      { action: 'type', selector: '#addrInput', value: '热榜' },
      { action: 'press', key: 'Enter' },
      { action: 'wait', ms: 1600 },
    ],
  }));

  // 5) 读回结果
  const read = await act(token, { action: 'read', limit: 900 });
  const text = read?.r?.text || read?.d || '';
  console.log('读回正文（前 400 字）：', String(text).slice(0, 400));

  // 6) 汇报
  const hit = String(text).includes('热榜') ? '命中了热榜相关结果' : '结果里没有热榜字样';
  show('汇报', await act(token, {
    action: 'say',
    text: `任务完成：已切成浅色主题并检索热榜，${hit}。每一步都由浏览器外部的 AI 通过本地受控桥操作，并记在时间线里。`,
  }));
  console.log('✓ 任务执行完毕');
}

main().catch((e) => {
  console.error('任务失败：', e.message);
  process.exit(1);
});
