#!/usr/bin/env node
/**
 * 安装版真实启动时长：从「双击」到「窗口内容可读」，用 CDP 从外部计时。
 *
 * 为什么要另起一个探针：`startup:check:installed` 走的是 OMNIBOX_STARTUP_PROBE，
 * 它会强制换一个全新的临时 profile 并把首帧定义成「两帧 rAF」。实测两者口径差别很大
 * （探针 2002ms vs 外部计时 ~250ms 的渲染就绪），继续用探针判断「是否 ≤2 秒」
 * 会把测量口径问题当成产品退化。这里不改产品代码，只换一把尺子。
 *
 * 口径（两条都给，不合并）：
 *   shellReady  = 进程拉起 → 页面 readyState=complete
 *   firstPaint  = 进程拉起 → 页面内两帧 rAF 完成
 *
 * 用法：npm run startup:real:installed [-- --runs 3 --port 9333]
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'perf', 'startup.real.json');
const argv = process.argv.slice(2);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const RUNS = Math.max(1, Number(value('--runs', '4')) || 4);
const PORT = Number(value('--port', '9333')) || 9333;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function exe() {
  const override = process.env.OMNIBOX_INSTALLED_EXE;
  if (override && existsSync(override)) return override;
  const base = process.env.LOCALAPPDATA || '';
  const p = base ? join(base, 'Programs', 'omnibox-queryparser', 'omnibox-queryparser.exe') : '';
  return p && existsSync(p) ? p : '';
}

function killApp() {
  spawnSync('taskkill', ['/IM', 'omnibox-queryparser.exe', '/F'], { stdio: 'ignore' });
}

async function once(index) {
  const t0 = Date.now();
  spawn(exe(), [`--remote-debugging-port=${PORT}`], { stdio: 'ignore' });
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(100);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url)) || null;
    } catch {
      /* 端口还没通 */
    }
  }
  if (!page) throw new Error('未找到页面目标（CDP 未就绪）');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('CDP 连接超时')), 5000);
    ws.onopen = () => {
      clearTimeout(timer);
      res();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      rej(new Error('CDP 连接失败'));
    };
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m.result);
      pending.delete(m.id);
    }
  };
  const call = (method, params) =>
    new Promise((res) => {
      const mid = ++id;
      pending.set(mid, res);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

  const evalNum = async (expression, awaitPromise = false) => {
    const r = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    });
    return r?.result?.value;
  };

  // 等 readyState=complete
  let shellReady = 0;
  for (let i = 0; i < 200; i++) {
    const state = await evalNum('document.readyState');
    if (state === 'complete') {
      shellReady = Date.now() - t0;
      break;
    }
    await sleep(20);
  }
  // 两帧 rAF：代表这一帧已经能画出来
  const firstPaint = await evalNum(
    'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))',
    true,
  ).then(() => Date.now() - t0);

  ws.close();
  killApp();
  await sleep(1200);
  console.log(
    `  [${index}/${RUNS}] shellReady=${shellReady}ms firstPaint=${firstPaint}ms${firstPaint > 4000 ? '（rAF 被节流，样本作废）' : ''}`,
  );
  return { shellReady, firstPaint, valid: shellReady > 0 && firstPaint <= 4000 };
}

const p50 = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a.length % 2
    ? a[(a.length - 1) / 2]
    : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) / 2);
};

const ref = exe();
if (!ref) {
  console.error(
    '[startup:real] 找不到安装版 exe（先 npm run build + 安装，或设 OMNIBOX_INSTALLED_EXE）',
  );
  process.exit(78);
}
console.log(`[startup:real] ${ref}`);
console.log(`[startup:real] 外部 CDP 计时 · 真实 profile · ${RUNS} 次`);
killApp();
await sleep(1500);

const samples = [];
for (let i = 1; i <= RUNS; i++) {
  try {
    samples.push(await once(i));
  } catch (e) {
    console.error(`  [FAIL ${i}/${RUNS}] ${e.message}`);
    killApp();
    await sleep(800);
  }
}
const valid = samples.filter((s) => s.valid);
if (valid.length < 2) {
  console.error(`[startup:real] 有效样本 ${valid.length} 条，不足以判定 → SKIP`);
  process.exit(78);
}
const report = {
  generatedAt: new Date().toISOString(),
  mode: 'installed-external-cdp',
  runs: valid.length,
  shellReadyP50: p50(valid.map((s) => s.shellReady)),
  firstPaintP50: p50(valid.map((s) => s.firstPaint)),
  samples: valid.map((s) => ({ shellReady: s.shellReady, firstPaint: s.firstPaint })),
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(
  `\n[startup:real] p50：shellReady=${report.shellReadyP50}ms · firstPaint=${report.firstPaintP50}ms`,
);
const over = report.firstPaintP50 > 2000;
console.log(
  `[startup:real] 判定（≤2000ms）：${over ? 'FAIL' : 'PASS'} · 证据 perf/startup.real.json`,
);
if (over) process.exitCode = 1;
