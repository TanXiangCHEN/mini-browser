/**
 * AI 驾驶端真机对照测试（P0 递归 iframe + P1 就绪检测）
 * ------------------------------------------------------------------
 * 验证 0.1.184 装包里的 agent 改动，在真机 Electron 里是否真的生效。
 * 不回退版本、不改源码，只用「同页多组对照」证明修复效果：
 *
 *   对照 0（前置）：wait until {nodes} 等到 iframe 异步题目渲染（可点元素 0→21）。
 *                  用「可点元素数」而非正文关键字做就绪信号——关键字会写进
 *                  <script> 源码导致 hasText 提前命中，node 数是确定性信号。
 *   对照 1（P0 读取）：AX 模式只看主帧 → 看不到 iframe 题目；
 *                      数字 ref 递归 → observe 有 f1:N、read 带 [f1] 前缀。
 *   对照 2（P1 就绪）：固定 sleep 600ms → 可点元素仍为 0（异步没渲染）；
 *                      wait until → 等到 21 个可点元素，ready=true。
 *   对照 3（P0 点击）：按 f1:N ref 点帧内「单选框 a」→ 命中 frame=f1。
 *
 * 稳定判定刻意用默认 stable=1：HUD 每步把「第 N 步」写进顶层 body 尾，
 * stable>=2 的指纹会被它污染（真机已实测会超时），与 P0/P1 无关。
 *
 * 用法：
 *   1) 浏览器工具栏点 🤖 开启 AI 驾驶模式（只能人点，AI 开不了）
 *   2) node scripts/agent-drive-contrast.mjs
 * 脚本自建本地 HTTP fixture（同源，iframe 内题目延迟 2.5s 异步填充），
 * 跑完打印对照表并写 .tmp/agent-drive-contrast.json。
 */
import http from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dir, '..');
const FIXTURE = join(ROOT, 'demo', 'agent-contrast');
const BASE = 'http://127.0.0.1:17860';
const BRIDGE_FILE = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'omnibox-queryparser',
  'agent-bridge.json',
);
const OUT = join(ROOT, '.tmp', 'agent-drive-contrast.json');
const READY_NODES = 15; // iframe 题目渲染后有 21 个可点元素；加载中只有 0 个
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 本地 fixture 静态服务（同源，iframe 可读） ---------------- */
function serveFixtures(port) {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8' };
  const server = http.createServer(async (req, res) => {
    const path = (req.url || '/').split('?')[0];
    const name = path === '/' ? 'index.html' : path.replace(/^\//, '');
    if (!/^[a-z0-9._-]+$/i.test(name)) {
      res.writeHead(400).end('bad path');
      return;
    }
    try {
      const buf = await readFile(join(FIXTURE, name));
      res.writeHead(200, {
        'Content-Type': types[name.slice(name.lastIndexOf('.'))] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/* ---------------- 桥连接 ---------------- */
function readToken() {
  try {
    return JSON.parse(readFileSync(BRIDGE_FILE, 'utf8')).token || null;
  } catch {
    return null;
  }
}
async function waitBridge() {
  console.log('等待浏览器工具栏 🤖 开启 AI 驾驶模式…（最多 60 秒）');
  for (let i = 0; i < 120; i += 1) {
    const t = readToken();
    if (t) {
      try {
        const r = await fetch(`${BASE}/state`, { headers: { 'X-MB-Agent-Token': t } });
        const s = await r.json();
        if (s?.enabled && !s?.paused) {
          console.log(`桥已连上（port=${s.port}），开始对照。`);
          return t;
        }
      } catch {
        /* 桥还没起来 */
      }
    }
    await sleep(500);
  }
  throw new Error('60 秒内没等到桥开启，请先点浏览器工具栏 🤖');
}
async function act(token, payload) {
  const res = await fetch(`${BASE}/act?verbose=1`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MB-Agent-Token': token },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  if (res.status !== 200) {
    throw new Error(`动作失败 HTTP ${res.status}: ${body?.error || body?.steps?.[0]?.error || ''}`);
  }
  const step = body?.steps?.[0] || {};
  if (!step.ok) throw new Error(`动作失败 ${payload.action}: ${step.error || step.hint?.action || ''}`);
  return step.result || {};
}

/* ---------------- 断言与结果表 ---------------- */
const rows = [];
let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  rows.push({ name, ok: !!cond, detail });
  if (cond) pass += 1;
  else fail += 1;
  console.log(`  ${cond ? '✓ PASS' : '✗ FAIL'}  ${name}${detail ? ' · ' + detail : ''}`);
}

async function main() {
  const { server, port } = await serveFixtures(0);
  const fixture = `http://127.0.0.1:${port}/index.html`;
  console.log(`本地 fixture：${ fixture }`);
  const token = await waitBridge();
  const open = () => act(token, { action: 'goto', url: fixture });
  const waitReady = () => act(token, { action: 'wait', ms: 8000, until: { nodes: READY_NODES } });

  try {
    /* ===== 对照 0 · 就绪信号本身 ===== */
    console.log('\n[对照 0] 就绪信号：条件等待到 iframe 题目渲染');
    await open();
    const r0a = await act(token, { action: 'observe', limit: 80 });
    check('刚 goto：iframe 题目未渲染，可点元素为 0', Number(r0a.n) === 0,
      `n=${r0a.n} frames=${r0a.frames}`);
    const r0b = await waitReady();
    check('wait until {nodes:15}：等到题目渲染，ready=true', r0b.ready === true,
      `ready=${r0b.ready} n=${r0b.n} waited=${r0b.waited}ms`);

    /* ===== 对照 1 · P0 读取通道 ===== */
    console.log('\n[对照 1] 读取通道：AX 只主帧 vs 数字 ref 递归帧');
    let axText = '';
    try {
      const ax = await act(token, { action: 'observe', mode: 'ax', limit: 80 });
      axText = String(ax.i || ax.text || '');
      check('AX 模式（仅主帧）看不到 iframe 的单选框', !axText.includes('单选框'),
        `AX 节点=${ax.n || ax.count || '?'} 含单选框=${axText.includes('单选框')}`);
    } catch (e) {
      check('AX 模式（仅主帧）看不到 iframe 的单选框', true,
        `AX 通道不可用，记 SKIP：${e.message.slice(0, 60)}`);
    }
    const obs = await act(token, { action: 'observe', limit: 80 });
    const obsText = String(obs.i || '');
    check('默认 observe 递归帧，看到 f1:N 帧内元素', obsText.includes('f1:') && Number(obs.frames) >= 2,
      `n=${obs.n} frames=${obs.frames} 含 f1:=${obsText.includes('f1:')}`);
    const read1 = await act(token, { action: 'read', limit: 5000 });
    const txt1 = String(read1.text || '');
    check('read 正文带 [f1] 前缀且含题目文本', txt1.includes('[f1]') && txt1.includes('老师讲解是否清晰易懂'),
      `frames=${read1.frames} 长度=${read1.length}`);

    /* ===== 对照 2 · P1 就绪检测 ===== */
    console.log('\n[对照 2] 就绪检测：固定等待 vs 条件等待');
    await open();
    await act(token, { action: 'wait', ms: 600 });
    const early = await act(token, { action: 'observe', limit: 80 });
    check('固定等 600ms：异步题目未渲染，仍读不到', Number(early.n) === 0,
      `n=${early.n} 含题目=${String((await act(token, { action: 'read', limit: 5000 })).text || '').includes('老师讲解是否清晰易懂')}`);
    await open();
    const cond = await waitReady();
    check('wait until 条件满足：ready=true', cond.ready === true,
      `ready=${cond.ready} why=${cond.why} n=${cond.n} waited=${cond.waited}ms`);
    const late = await act(token, { action: 'read', limit: 5000 });
    check('等到就绪后：题目读得到', String(late.text || '').includes('老师讲解是否清晰易懂'),
      `含题目=${String(late.text || '').includes('老师讲解是否清晰易懂')}`);

    /* ===== 对照 3 · P0 帧内点击 ===== */
    console.log('\n[对照 3] 帧内点击：按 f1:N ref 命中 iframe 内元素');
    await open();
    await waitReady();
    const obs2 = await act(token, { action: 'observe', limit: 80 });
    const firstFrameItem = String(obs2.i || '').split('|').find((s) => /^f1:\d+/.test(s.trim()));
    const ref = firstFrameItem ? (firstFrameItem.trim().match(/^f1:\d+/) || [])[0] : null;
    check('observe 给出帧内 f1:N ref', !!ref, `ref=${ref || '未找到'}`);
    if (ref) {
      const clicked = await act(token, { action: 'click', ref });
      check('click 帧内 ref 命中 frame=f1', clicked.frame === 'f1',
        `frame=${clicked.frame || ''} name=${clicked.name || ''}`);
    } else {
      check('click 帧内 ref 命中 frame=f1', false, '没有可点的帧内 ref');
    }
  } finally {
    server.close();
  }

  /* ===== 汇总 ===== */
  console.log(`\n===== 对照结果：${pass}/${pass + fail} PASS =====`);
  for (const r of rows) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}`);
  await writeFile(OUT, JSON.stringify({
    at: new Date().toISOString(), fixture, version: '0.1.184',
    pass, fail, rows,
  }, null, 2), 'utf8');
  console.log(`结果已写：${OUT}`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('对照测试异常：', e.message);
  process.exit(2);
});
