/**
 * 挑战杯参赛视频 · AI 驾驶模式操控脚本
 * ------------------------------------------------------------------
 * 分工：AI 编排并驱动浏览器（本脚本），人负责录屏。
 * 用法：
 *   1) 浏览器工具栏点 🤖 开启 AI 驾驶模式（只能人点，AI 开不了）
 *   2) 打开录屏，只框住浏览器窗口（别把终端录进去——令牌会露）
 *   3) node contest-ai-drive.mjs
 *   4) 屏幕提示时，点浏览器【地址栏下方蓝色状态条】最右侧「我来接管」
 *      （按钮在浏览器外壳顶栏，不在网页正文里——录屏窗口要包含顶部）
 * 脚本自动演完整段，最后轮询等你接管（最多 40 秒），检测到后发动作验证被挡。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BASE = 'http://127.0.0.1:17860';
// 令牌每次开桥都会变，从桥配置文件读取（与 CLI 同源），不写死
const BRIDGE_FILE = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'omnibox-queryparser',
  'agent-bridge.json',
);

const steps = [
  // ── 段 0 · 开场 ──────────────────────────────────
  { action: 'goto', url: 'http://localhost:4321/app' },
  { action: 'wait', ms: 1200 },
  { action: 'say', text: '这是 Mini Browser。我是一个浏览器外部的 AI，正在通过本机受控桥操控它。' },
  { action: 'wait', ms: 2500 },
  { action: 'plan', steps: ['看清页面', '三路召回', '每步可视', '交给用户接管'] },
  { action: 'wait', ms: 1600 },

  // ── 段 1 · 三路召回 ──────────────────────────────
  { action: 'say', text: '先看别处没有的：地址栏自己会检索。长句、中文短词、全角写法，都能找。' },
  { action: 'wait', ms: 2200 },
  { action: 'type', selector: '#addrInput', value: 'react hooks' },
  { action: 'press', key: 'Enter' },
  { action: 'wait', ms: 2800 },
  { action: 'type', selector: '#addrInput', value: '热榜' },
  { action: 'press', key: 'Enter' },
  { action: 'wait', ms: 2800 },
  { action: 'type', selector: '#addrInput', value: 'ＧitＨub．com' },
  { action: 'press', key: 'Enter' },
  { action: 'wait', ms: 2800 },
  { action: 'say', text: '拼音、全文、向量三路一起召回，统一排序。权重是六份留出集标出来的，不拍脑袋。' },
  { action: 'wait', ms: 2500 },

  // ── 段 2 · 驾驶模式每步可视 ───────────────────────
  { action: 'say', text: '现在看驾驶模式。我在命令行一次提交一串动作，你看浏览器怎么一步步执行。' },
  { action: 'wait', ms: 2200 },
  { action: 'goto', url: 'http://localhost:4321/app' },
  { action: 'wait', ms: 1500 },
  { action: 'say', text: '顶栏告诉你第几步、总共几步；页面高亮圈出我点了哪里；时间线记下页面变成什么样。' },
  { action: 'wait', ms: 2500 },
  { action: 'highlight', selector: '#addrInput' },
  { action: 'wait', ms: 1800 },
  { action: 'type', selector: '#addrInput', value: 'fetch api' },
  { action: 'press', key: 'Enter' },
  { action: 'wait', ms: 2600 },

  // ── 段 3 · 收尾定格 ──────────────────────────────
  { action: 'say', text: 'Mini Browser——一个问题，两种答案。本地优先，零上传，每一步都算数。' },
  { action: 'wait', ms: 2600 },

  // ── 段 4 · 接管铺垫（真正检测在主流程，见 main） ───
  { action: 'say', text: '最后看控制权。请点地址栏下方蓝色状态条最右侧的「我来接管」——控制权始终在人手里。' },
  { action: 'highlight', selector: '#addrInput' },
  { action: 'wait', ms: 1500 },
  { action: 'say', text: '我在这里等你点。点完之后，我发的下一个动作会被挡住。' },
];

async function main() {
  let token;
  try {
    // 先读配置文件拿令牌（开桥时自动生成），再用它读实时状态
    token = JSON.parse(readFileSync(BRIDGE_FILE, 'utf8')).token;
  } catch {
    throw new Error('找不到桥令牌文件，请确认浏览器工具栏 🤖 已开启 AI 驾驶模式');
  }
  if (!token) throw new Error('桥令牌为空，请在浏览器里关闭后重开 AI 驾驶模式');

  let st;
  try {
    st = await fetch(`${BASE}/state`, {
      headers: { 'X-MB-Agent-Token': token },
    }).then((r) => r.json());
  } catch {
    throw new Error('连不上控制桥 127.0.0.1:17860，请确认浏览器工具栏 🤖 已开启');
  }
  if (!st?.enabled) throw new Error('AI 驾驶模式未开启：请在浏览器工具栏点 🤖');

  const sec = Math.round(steps.reduce((s, x) => s + (x.ms || 0), 0) / 1000);
  console.log(`[drive] 已连接 · ${steps.length} 步 · 约 ${sec} 秒；请保持录屏。`);

  const res = await fetch(`${BASE}/act`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MB-Agent-Token': token },
    body: JSON.stringify({ steps }),
  });
  const out = await res.json();
  const list = Array.isArray(out?.steps) ? out.steps : [out];
  let blocked = 0;
  for (const s of list) {
    const ok = s.ok === 1 || s.ok === true;
    if (!ok) blocked++;
    console.log(`  ${ok ? '✓' : '⊘'} ${s.t || s.a || s.action || '?'}${s.d ? ' · ' + s.d : ''}`);
  }
  console.log(`[drive] 前段演完（${blocked ? blocked + ' 步异常' : '全部通过'}）。进入接管等待…`);

  // ── 段 4 · 轮询等人点「我来接管」，最多 40 秒 ──────
  let paused = false;
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const s = await fetch(`${BASE}/state`, {
      headers: { 'X-MB-Agent-Token': token },
    }).then((r) => r.json());
    if (s.paused) { paused = true; break; }
  }

  if (!paused) {
    console.log('[drive] 40 秒内没检测到接管，本次没拍到证据；可重跑本脚本再试。');
    return;
  }
  console.log('[drive] 检测到「我来接管」已生效，发一个动作验证被挡…');
  await new Promise((r) => setTimeout(r, 1000));
  const code = await fetch(`${BASE}/act`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MB-Agent-Token': token },
    body: JSON.stringify({ steps: [{ action: 'type', selector: '#addrInput', value: '控制权在人手里' }] }),
  }).then((r) => r.status);
  console.log(code === 423
    ? '✓ 成功拍到「AI 被挡」——浏览器时间线出现暂停记录，这是控制权在人的证据'
    : `✗ 动作未被挡（HTTP ${code}），请确认是否真点了「我来接管」`);
}

main().catch((e) => {
  console.error('[drive] 失败：', e.message);
  process.exit(1);
});
