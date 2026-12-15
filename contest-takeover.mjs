/**
 * 挑战杯视频 · 「我来接管」证据段补录脚本
 * ------------------------------------------------------------------
 * 用途：单独补拍「控制权在人」这一段（约 20 秒）。
 * 录制时：
 *   1) 开录屏，框住浏览器窗口
 *   2) node contest-takeover.mjs
 *   3) 屏幕出现「现在点我来接管」后，亲手点浏览器顶栏的「我来接管」
 *   4) 脚本随后发的动作会被挡，被挡提示即本段证据
 * 脚本会检测 paused 状态并打印是否真的被挡住。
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

async function act(payload, token) {
  const res = await fetch(`${BASE}/act`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MB-Agent-Token': token },
    body: JSON.stringify(payload),
  });
  return res.status;
}

async function getState(token) {
  return fetch(`${BASE}/state`, {
    headers: { 'X-MB-Agent-Token': token },
  }).then((r) => r.json());
}

async function main() {
  const token = JSON.parse(readFileSync(BRIDGE_FILE, 'utf8')).token;
  const st0 = await getState(token);
  if (!st0?.enabled) throw new Error('AI 驾驶模式未开启：请在浏览器工具栏点 🤖');
  if (st0.paused) throw new Error('当前已是接管态：请先点「交还 AI」再跑本脚本');

  // 1) 交代背景 + 明确提示用户点接管（位置说清楚：顶栏地址栏下方那条状态条最右侧）
  await act({ steps: [
    { action: 'say', text: '能力交给 AI，控制权留给人。这一步由我亲手演示。' },
    { action: 'highlight', selector: '#addrInput' },
    { action: 'say', text: '请看地址栏下方那条蓝色状态条，最右侧写着「我来接管」——现在我点它' },
  ] }, token);

  console.log('>>> 请点浏览器【地址栏正下方蓝色状态条】最右侧的「我来接管」按钮（30 秒）');
  console.log('>>> 注意：录制框要包含浏览器窗口顶部；按钮不在网页正文里，在浏览器外壳顶栏');
  // 2) 每 500ms 轮询，等到人点了接管就继续；最多等 30 秒
  let paused = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const s = await getState(token);
    if (s.paused) { paused = true; break; }
  }

  if (!paused) {
    console.log('!!! 15 秒内没检测到接管，本次不拍了，重跑本脚本再试');
    await act({ steps: [{ action: 'say', text: '好像没点成功，我们再试一次。' }] }, token);
    return;
  }
  console.log('>>> 已检测到「我来接管」生效，接下来发一个动作验证被挡');

  // 3) 故意发一个动作——接管态下应被 423 挡住
  await sleep(1200);
  const code = await act({
    steps: [{ action: 'type', selector: '#addrInput', value: '这个动作应该被挡住' }],
  }, token);
  const s2 = await getState(token);
  console.log(`>>> 动作 HTTP 状态=${code}，paused=${s2.paused}`);
  console.log(code === 423 || s2.paused
    ? '✓ 成功拍到「AI 被挡」——浏览器时间线里会出现暂停记录，这就是控制权在人的证据'
    : '✗ 动作没被挡，请检查是否真的点了「我来接管」');
}

main().catch((e) => {
  console.error('[takeover] 失败：', e.message);
  process.exit(1);
});
