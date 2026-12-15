#!/usr/bin/env node
/**
 * Speedometer 3 基准：跑真实渲染分数，写入 perf/speedometer.json。
 *
 * 纪律：默认不跑（要联网）；没有 --online、没有网络、页面改版取不到分数，一律 SKIP（78），
 * 不写假数字。分数只与自己历史比，不跨机器比。
 *
 * 用法：
 *   npm run perf:speedometer -- --online                跑 3 次取中位数
 *   npm run perf:speedometer -- --online --runs 1       快速冒烟
 *   npm run perf:speedometer -- --online --update       同时写预算基线（分数低于基线 -10% 判 FAIL）
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'perf', 'speedometer.json');
const BUDGET = join(ROOT, 'perf', 'speedometer-budget.json');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};

const ONLINE = has('--online');
const RUNS = Math.max(1, Number(value('--runs', '3')) || 3);
const UPDATE = has('--update');
const TOLERANCE = Number(value('--tolerance', '0.1')) || 0.1;

function electronBin() {
  const p = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (existsSync(p)) return p;
  const alt = join(ROOT, 'node_modules', 'electron', 'dist', 'electron');
  return existsSync(alt) ? alt : '';
}

function runOnce() {
  return new Promise((resolvePromise, reject) => {
    const bin = electronBin();
    if (!bin) {
      reject(new Error('找不到 Electron 二进制'));
      return;
    }
    const child = spawn(bin, [join(ROOT, 'scripts', 'speedometer-child.mjs')], {
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('基准超时（10 分钟）'));
    }, 600_000);
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.stderr.on('data', (d) => {
      err += String(d);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      const m = out.match(/\[speedometer\]\s+(\{.*\})/);
      if (!m) {
        reject(
          Object.assign(new Error(err.trim() || `未取到分数（exit=${code}）`), {
            skip: code === 78,
          }),
        );
        return;
      }
      try {
        resolvePromise(JSON.parse(m[1]));
      } catch (e) {
        reject(new Error(`样本解析失败：${e?.message || e}`));
      }
    });
  });
}

const median = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
};

async function main() {
  if (!ONLINE) {
    console.log('[speedometer] 未加 --online，按纪律不跑（这是外部基准，必须联网）。');
    console.log('[speedometer] 需要时：npm run perf:speedometer -- --online');
    process.exit(78);
  }
  console.log(`[speedometer] 开始 ${RUNS} 次 · 目标 https://browserbench.org/Speedometer3.0/`);
  const samples = [];
  for (let i = 1; i <= RUNS; i++) {
    try {
      const r = await runOnce();
      samples.push(r);
      console.log(`  [${i}/${RUNS}] score=${r.score}`);
    } catch (e) {
      if (e.skip) {
        console.error(`  [SKIP ${i}/${RUNS}] ${e.message}`);
      } else {
        console.error(`  [FAIL ${i}/${RUNS}] ${e.message}`);
      }
    }
  }
  if (!samples.length) {
    console.error('[speedometer] 无有效样本 → SKIP（网络不可用或页面改版，不是通过）');
    process.exit(78);
  }
  const scores = samples.map((s) => s.score);
  const report = {
    generatedAt: new Date().toISOString(),
    benchmark: 'Speedometer 3.0',
    score: median(scores),
    samples: scores,
    runs: samples.length,
    chrome: samples[0]?.chrome || '',
    electron: samples[0]?.electron || '',
    url: samples[0]?.url || '',
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`\n[speedometer] 中位数 ${report.score} · 已写入 perf/speedometer.json`);

  if (UPDATE) {
    writeFileSync(
      BUDGET,
      `${JSON.stringify(
        {
          generatedAt: report.generatedAt,
          baseline: report.score,
          tolerance: TOLERANCE,
          floor: Math.round(report.score * (1 - TOLERANCE)),
          note: '只与自己历史比；低于 floor 判 FAIL。换机器必须同时换基线。',
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    console.log(
      `[speedometer] 已写入预算基线（floor=${Math.round(report.score * (1 - TOLERANCE))}）`,
    );
    return;
  }

  if (!existsSync(BUDGET)) {
    console.log('[speedometer] 尚无基线（先跑 --online --update）。本次仅采集。');
    return;
  }
  const budget = JSON.parse(readFileSync(BUDGET, 'utf8'));
  const bad = report.score < budget.floor;
  console.log(
    `[speedometer] 判定：${report.score} vs 地板 ${budget.floor}（基线 ${budget.baseline}）→ ${bad ? 'FAIL' : 'PASS'}`,
  );
  if (bad) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`[speedometer] 失败：${e?.message || e}`);
  process.exit(1);
});
