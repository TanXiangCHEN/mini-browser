#!/usr/bin/env node
/**
 * 通过 AI 驾驶模式的 CDP press 动作，向阿里云 Workbench 网页终端发送 shell 命令并回读输出。
 *
 * 原理：xterm.js 只认真实键盘事件；驾驶模式 type 走渲染层填值（对 xterm 无效），
 *       press 走 CDP sendInputEvent（char/keyDown/keyUp），逐字符发送才能被终端接收。
 *
 * 用法：
 *   node scripts/wb-shell.mjs "<shell 命令>"
 *   node scripts/wb-shell.mjs --read        # 只回读终端当前正文（不发命令）
 *
 * 只读安全：本脚本不判断命令性质，调用者需自行保证发的是只读/已授权命令。
 */
import { spawnSync } from 'node:child_process';

const CLI = 'electron/agent/cli.mjs';
const args = process.argv.slice(2);

function cli(cmd, payload) {
  const r = spawnSync(process.execPath, [CLI, cmd, ...(payload === undefined ? [] : [payload])], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`cli ${cmd} 失败: ${r.stderr || r.stdout}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { raw: r.stdout };
  }
}

function readTail(n = 4000) {
  const d = cli('read', '--compact');
  const text = d?.r?.text || '';
  return text.slice(-n);
}

// 组合键映射：\n→Enter，制表符等普通字符逐字符发
function actionsFor(cmd) {
  const acts = [];
  for (const ch of cmd) {
    if (ch === '\n') {
      acts.push({ action: 'press', key: 'Enter' });
      continue;
    }
    acts.push({ action: 'press', key: ch });
  }
  acts.push({ action: 'press', key: 'Enter' });
  return acts;
}

if (args[0] === '--read') {
  console.log(readTail(Number(args[1]) || 4000));
  process.exit(0);
}

if (!args[0]) {
  console.error('用法: node scripts/wb-shell.mjs "<命令>"  |  --read [字节数]');
  process.exit(2);
}

const cmd = args[0];
const acts = actionsFor(cmd);
// xterm 处理 CDP char 事件是异步的，一批发太多会丢字符：分批 + 批间延迟。
const BATCH = 6;
let failed = false;
for (let i = 0; i < acts.length; i += BATCH) {
  const batch = acts.slice(i, i + BATCH);
  const run = cli('run', JSON.stringify(batch));
  if (!run?.ok) {
    console.error('发送失败（批次 ' + i + '）:', JSON.stringify(run));
    failed = true;
    break;
  }
  // 每批之间留 180ms 给 xterm 消化事件；最后一批（含 Enter）留长一点
  const last = i + BATCH >= acts.length;
  spawnSync(process.execPath, ['-e', `setTimeout(()=>{},${last ? 1500 : 180})`]);
}
if (failed) process.exit(1);
console.log(readTail(Number(args[1]) || 6000));
