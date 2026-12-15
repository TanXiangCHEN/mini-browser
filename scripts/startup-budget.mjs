#!/usr/bin/env node
/**
 * 启动耗时采集与预算判定。
 *
 * 为什么需要这个：启动性能的退化是无声的。每加一个 await 就慢一点，
 * 没人会察觉，直到用户开始抱怨「打开要等一下」。0.1.48 只做过
 * 「6 秒进程存活」的冒烟——那只证明能起，不证明起得快。
 *
 * 用法：
 *   npm run startup:baseline           连测 N 次（默认 5）建立/更新基线
 *   npm run startup:check              只判定当前是否超预算（不写基线）
 *   node scripts/startup-budget.mjs --runs 5 --label baseline
 *   node scripts/startup-budget.mjs --update   把本次样本写为预算基线
 *
 * 判定原则（沿用 perf/stats.mjs 的噪声观）：
 *   1) 样本不足 N 次不写基线（避免把偶然波动当成基线）；
 *   2) 预算 = 基线中位数 × (1 + 20%)，而不是拍脑袋的绝对值；
 *   3) 判定用「中位数」而非均值：启动偶发抖动（杀毒扫描、磁盘抖动）会拉高均值，
 *      中位数对这种离群更稳健。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { percentile } from '../electron/perf/stats.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};

const RUNS = Math.max(1, Number(value('--runs', '5')) || 5);
const LABEL = value('--label', 'run');
const UPDATE = has('--update');
/** 预热次数：第一次启动常因文件缓存为空而明显偏慢，默认丢弃 */
const WARMUP = Math.max(0, Number(value('--warmup', '1')) || 0);
const TOLERANCE = Number(value('--tolerance', '0.2')) || 0.2;
/** --installed：测打包安装后的 exe（冷启动），而不是仓库里的 electron + 源码 */
const INSTALLED = has('--installed');
/** 绝对红线（毫秒）：安装版默认 2000ms，对应「双击到能用 ≤ 2 秒」的承诺 */
const MAX_MS = Math.max(0, Number(value('--max', INSTALLED ? '2000' : '0')) || 0);
const BUDGET_FILE = join(
  ROOT,
  'perf',
  INSTALLED ? 'startup-budget.installed.json' : 'startup-budget.json',
);

function installedExe() {
  const override = process.env.OMNIBOX_INSTALLED_EXE;
  if (override && existsSync(override)) return override;
  const base = process.env.LOCALAPPDATA || '';
  const p = base ? join(base, 'Programs', 'omnibox-queryparser', 'omnibox-queryparser.exe') : '';
  return p && existsSync(p) ? p : '';
}

function electronBin() {
  if (INSTALLED) return installedExe();
  const p = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (existsSync(p)) return p;
  const alt = join(ROOT, 'node_modules', 'electron', 'dist', 'electron');
  return existsSync(alt) ? alt : '';
}

/**
 * 跑一次启动探针：拉起 → 量到首帧 → 自行退出。
 * 隔离 userData + 每次用独立 perf 目录，避免上一次的磁盘缓存与配置串味。
 */
function runOnce(index) {
  return new Promise((resolvePromise, reject) => {
    const bin = electronBin();
    if (!bin) {
      reject(new Error('找不到 Electron 二进制：先 npm i -D electron 或运行 install.js'));
      return;
    }
    const perfDir = join(ROOT, 'perf', 'startup-runs', `${LABEL}-${index}`);
    mkdirSync(perfDir, { recursive: true });
    const child = spawn(bin, INSTALLED ? [] : [join(ROOT, 'electron', 'main.mjs')], {
      env: {
        ...process.env,
        OMNIBOX_PERF: '1',
        OMNIBOX_PERF_LABEL: LABEL,
        OMNIBOX_PERF_DIR: perfDir,
        OMNIBOX_STARTUP_PROBE: '1',
        // 启动探针不加载模板页/网络内容，把变量降到最小
        OMNIBOX_HEADLESS: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`第 ${index} 次超时（30s）未完成：${err.slice(-300)}`));
    }, 30000);
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.stderr.on('data', (d) => {
      err += String(d);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      const jsonl = join(perfDir, 'perf', 'startup.jsonl');
      let row = null;
      if (existsSync(jsonl)) {
        const lines = readFileSync(jsonl, 'utf8').trim().split('\n').filter(Boolean);
        if (lines.length) {
          try {
            row = JSON.parse(lines[lines.length - 1]);
          } catch {
            row = null;
          }
        }
      }
      if (!row) {
        const m = out.match(/\[startup\]\s+(\{.*\})/);
        if (m) {
          try {
            row = JSON.parse(m[1]);
          } catch {
            /* 留空 */
          }
        }
      }
      if (!row) {
        reject(
          new Error(
            `第 ${index} 次未取到样本（exit=${code}）\nstdout: ${out.slice(-500)}\nstderr: ${err.slice(-500)}`,
          ),
        );
        return;
      }
      resolvePromise(row);
    });
  });
}

function readBudget() {
  if (!existsSync(BUDGET_FILE)) return null;
  try {
    return JSON.parse(readFileSync(BUDGET_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function fmt(n) {
  return typeof n === 'number' ? `${Math.round(n)}` : '—';
}

async function main() {
  const rows = [];
  const degraded = [];
  const total = RUNS + WARMUP;
  if (INSTALLED) {
    // 单实例锁：已有实例在跑时新进程会立刻退出，量不到任何东西
    spawnSync('taskkill', ['/IM', 'omnibox-queryparser.exe'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 1500));
    console.log('[startup] 安装版模式：已关闭现有实例，测的是打包后的 exe');
  }
  console.log(`[startup] 连测 ${total} 次（前 ${WARMUP} 次作为预热丢弃）· label=${LABEL}`);
  for (let i = 1; i <= total; i++) {
    const t = Date.now();
    try {
      const row = await runOnce(i);
      const ms = Date.now() - t;
      const tag = i <= WARMUP ? 'WARMUP' : 'SAMPLE';
      console.log(
        `  [${tag} ${i}/${total}] ready=${fmt(row.toReady)} window=${fmt(row.toWindow)} paint=${fmt(row.toFirstPaint)} total=${fmt(row.total)} source=${row.paintSource || 'raf'} (${ms}ms 实耗)`,
      );
      // degraded = 首帧来自超时兜底（桌面不合成）：total 是超时值，不是启动耗时
      if (i > WARMUP && !row.degraded) rows.push(row);
      else if (i > WARMUP) degraded.push(row);
    } catch (e) {
      console.error(`  [FAIL ${i}/${total}] ${e.message}`);
    }
  }

  if (degraded.length > 0) {
    console.error(
      `[startup] ${degraded.length} 条样本的首帧来自超时兜底（桌面不可见/未合成，rAF 不回调）。` +
        '这些样本不代表启动耗时，已丢弃；请在屏幕点亮、未锁屏的桌面上复测。',
    );
  }
  if (degraded.length > 0 && rows.length < RUNS) {
    console.error(
      `[startup] 可用样本 ${rows.length}/${RUNS} 条，不足以判定——本次记为 SKIP（不是通过，也不是失败）。`,
    );
    process.exit(78);
  }
  if (rows.length < 2) {
    console.error(`[startup] 有效样本不足（${rows.length} 条），不建立基线也不判定。`);
    process.exit(2);
  }

  const totals = rows.map((r) => r.total).filter((v) => typeof v === 'number');
  const toReady = rows.map((r) => r.toReady).filter((v) => typeof v === 'number');
  const toWindow = rows.map((r) => r.toWindow).filter((v) => typeof v === 'number');
  const toPaint = rows.map((r) => r.toFirstPaint).filter((v) => typeof v === 'number');

  console.log('');
  console.log(`[startup] 样本 n=${totals.length}`);
  console.log(
    `  总启动   p50=${fmt(percentile(totals, 0.5))}  p95=${fmt(percentile(totals, 0.95))}  min=${fmt(Math.min(...totals))}  max=${fmt(Math.max(...totals))}`,
  );
  console.log(`  app ready→             p50=${fmt(percentile(toReady, 0.5))}`);
  console.log(`  本进程启动工作量             p50=${fmt(percentile(toWindow, 0.5))}`);
  console.log(`  窗口→首帧             p50=${fmt(percentile(toPaint, 0.5))}`);

  const p50 = percentile(totals, 0.5);
  const p95 = percentile(totals, 0.95);

  if (UPDATE) {
    const budget = {
      generatedAt: new Date().toISOString(),
      label: LABEL,
      runs: totals.length,
      /** 预算口径：p50 × (1+20%)。用中位数而非均值，抗偶发离群 */
      tolerance: TOLERANCE,
      baselineP50: Math.round(p50),
      baselineP95: Math.round(p95),
      /** 红线：中位数超出该值即视为启动退化 */
      redlineP50: Math.round(p50 * (1 + TOLERANCE)),
      samples: totals.map((v) => Math.round(v)),
      segments: {
        toReadyP50: Math.round(percentile(toReady, 0.5)),
        toWindowP50: Math.round(percentile(toWindow, 0.5)),
        toFirstPaintP50: Math.round(percentile(toPaint, 0.5)),
      },
    };
    mkdirSync(dirname(BUDGET_FILE), { recursive: true });
    writeFileSync(BUDGET_FILE, JSON.stringify(budget, null, 2) + '\n', 'utf8');
    console.log('');
    console.log(`[startup] 已写入预算基线：${BUDGET_FILE.replace(ROOT, '').replace(/^[\\/]/, '')}`);
    console.log(
      `  基线 p50=${budget.baselineP50}ms · 红线 p50=${budget.redlineP50}ms（+${Math.round(TOLERANCE * 100)}%）`,
    );
    return;
  }

  const artifact = join(ROOT, 'perf', INSTALLED ? 'startup.installed.json' : 'startup.json');
  mkdirSync(dirname(artifact), { recursive: true });
  writeFileSync(
    artifact,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        mode: INSTALLED ? 'installed' : 'source',
        label: LABEL,
        n: totals.length,
        p50: Math.round(p50),
        p95: Math.round(p95),
        maxMs: MAX_MS || 0,
        samples: totals.map((v) => Math.round(v)),
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  let failed = false;
  const budget = readBudget();
  if (budget) {
    const red = budget.redlineP50;
    const over = p50 > red;
    console.log('');
    console.log(
      `[startup] 预算判定：p50=${Math.round(p50)}ms vs 红线 ${red}ms（基线 ${budget.baselineP50}ms +${Math.round(budget.tolerance * 100)}%）→ ${over ? 'FAIL 超出预算' : 'PASS'}`,
    );
    if (over) {
      console.error(
        `[startup] 启动 p50 ${Math.round(p50)}ms 超出红线 ${red}ms（基线 ${budget.baselineP50}ms，n=${budget.runs}）`,
      );
      failed = true;
    }
  } else {
    console.log('');
    console.log(
      '[startup] 尚无预算基线（先跑 npm run startup:baseline -- --update）。本次仅采集，不做相对判定。',
    );
  }

  if (MAX_MS > 0) {
    const overMax = p50 > MAX_MS;
    console.log(
      `[startup] 绝对红线：p50=${Math.round(p50)}ms vs ${MAX_MS}ms → ${overMax ? 'FAIL' : 'PASS'}`,
    );
    if (overMax) failed = true;
  }
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`[startup] 失败：${e?.message || e}`);
  process.exit(1);
});
