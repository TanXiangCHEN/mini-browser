#!/usr/bin/env node
/**
 * 内存探针：按标签数量（默认 10 / 50 / 100）量整进程组工作集，产出可复跑的数字。
 *
 * 为什么不用「看一眼任务管理器」：那样既不可复跑也不可比较。
 * 这里固定夹具（perf/memory-fixture.html）、固定标签模型（WebContentsView）、
 * 固定等待（渲染稳定后再采样），只让「标签数量」这一个变量变化。
 *
 * 用法：
 *   npm run perf:memory                    量 10/50/100，与预算比对（无预算则只记录）
 *   npm run perf:memory -- --tabs 10,50    指定档位
 *   npm run perf:memory -- --runs 1 --tabs 5  快速冒烟
 *   npm run perf:memory -- --update        把本次中位数写为预算基线（+20% 红线）
 *
 * 判定：每档 p50 超出红线即 FAIL；缺少样本记 SKIP（退出码 78），不假装通过。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'perf', 'memory.json');
const BUDGET = join(ROOT, 'perf', 'memory-budget.json');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};

const TABS = String(value('--tabs', '10,50,100'))
  .split(',')
  .map((v) => Number(v))
  .filter((n) => Number.isSafeInteger(n) && n > 0);
const RUNS = Math.max(1, Number(value('--runs', '2')) || 2);
const TOLERANCE = Number(value('--tolerance', '0.2')) || 0.2;
const UPDATE = has('--update');

function electronBin() {
  const p = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (existsSync(p)) return p;
  const alt = join(ROOT, 'node_modules', 'electron', 'dist', 'electron');
  return existsSync(alt) ? alt : '';
}

function childRun(tabs) {
  return new Promise((resolvePromise, reject) => {
    const bin = electronBin();
    if (!bin) {
      reject(new Error('找不到 Electron 二进制：先 npm i'));
      return;
    }
    // 宿主环境若残留 ELECTRON_RUN_AS_NODE=1，electron.exe 会以纯 Node 身份运行，
    // 探针里的 `import { app } from 'electron'` 会直接报「不提供命名导出」。
    const env = {
      ...process.env,
      MB_MEMORY_TABS: String(tabs),
      MB_MEMORY_ROOT: ROOT,
      ELECTRON_ENABLE_LOGGING: '0',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(bin, [join(ROOT, 'scripts', 'memory-child.mjs')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${tabs} 标签超时（120s）未取到样本：${err.slice(-300)}`));
    }, 120_000);
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.stderr.on('data', (d) => {
      err += String(d);
    });
    child.on('exit', () => {
      clearTimeout(timer);
      const m = out.match(/\[memory\]\s+(\{.*\})/);
      if (!m) {
        reject(
          new Error(
            `${tabs} 标签未取到样本（exit）\nstdout: ${out.slice(-400)}\nstderr: ${err.slice(-400)}`,
          ),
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

const p50 = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a.length % 2
    ? a[(a.length - 1) / 2]
    : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) / 2);
};

function readBudget() {
  if (!existsSync(BUDGET)) return null;
  try {
    return JSON.parse(readFileSync(BUDGET, 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  console.log(`[memory] 档位 ${TABS.join('/')} 标签 · 每档 ${RUNS} 次`);
  const samples = [];
  for (const tabs of TABS) {
    const totals = [];
    for (let i = 1; i <= RUNS; i++) {
      try {
        const r = await childRun(tabs);
        totals.push(r.totalMB);
        samples.push(r);
        console.log(
          `  [${tabs} 标签 ${i}/${RUNS}] 总计 ${r.totalMB}MB · 进程 ${r.processes} · ${Object.entries(
            r.byTypeMB,
          )
            .map(([k, v]) => `${k}:${v}`)
            .join(' ')}`,
        );
      } catch (e) {
        console.error(`  [FAIL ${tabs} 标签 ${i}/${RUNS}] ${e.message}`);
      }
    }
    if (!totals.length) {
      console.error(`[memory] ${tabs} 标签无有效样本`);
    }
  }

  if (!samples.length) {
    console.error('[memory] 没有任何样本 → SKIP（不是通过）');
    process.exit(78);
  }

  const tiers = {};
  for (const tabs of TABS) {
    const totals = samples.filter((s) => s.tabs === tabs).map((s) => s.totalMB);
    if (totals.length) tiers[tabs] = { p50MB: p50(totals), samples: totals, n: totals.length };
  }

  const report = {
    generatedAt: new Date().toISOString(),
    electron: samples[0]?.electron || '',
    fixture: 'perf/memory-fixture.html',
    runsPerTier: RUNS,
    tiers,
    raw: samples,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`\n[memory] 证据已写入 perf/memory.json`);

  if (UPDATE) {
    const budget = {
      generatedAt: report.generatedAt,
      tolerance: TOLERANCE,
      note: '红线 = 基线 p50 × (1+容差)；只升不降会造成「越改越慢也没人发现」',
      tiers: Object.fromEntries(
        Object.entries(tiers).map(([tabs, t]) => [
          tabs,
          { baselineMB: t.p50MB, redlineMB: Math.round(t.p50MB * (1 + TOLERANCE)) },
        ]),
      ),
    };
    writeFileSync(BUDGET, `${JSON.stringify(budget, null, 2)}\n`, 'utf8');
    console.log(
      `[memory] 已写入预算基线 perf/memory-budget.json：${Object.entries(budget.tiers)
        .map(([k, v]) => `${k}标签 ${v.baselineMB}MB→红线 ${v.redlineMB}MB`)
        .join(' · ')}`,
    );
    return;
  }

  const budget = readBudget();
  if (!budget) {
    console.log(
      '[memory] 尚无预算基线（先跑 npm run perf:memory -- --update）。本次仅采集，不判定。',
    );
    return;
  }
  let over = 0;
  for (const [tabs, tier] of Object.entries(budget.tiers)) {
    const now = tiers[tabs];
    if (!now) continue;
    const bad = now.p50MB > tier.redlineMB;
    if (bad) over += 1;
    console.log(
      `[memory] ${tabs} 标签：p50 ${now.p50MB}MB vs 红线 ${tier.redlineMB}MB（基线 ${tier.baselineMB}MB）→ ${bad ? 'FAIL' : 'PASS'}`,
    );
  }
  // Task 7：休眠后的绝对目标与原「相对基线 +20%」红线并行，不能互相替代。
  const t7 = budget.task7;
  if (t7 && tiers['100']) {
    const p50 = tiers['100'].p50MB;
    const reduction = (t7.baseline100MB - p50) / t7.baseline100MB;
    const wakeP95 = Math.max(
      0,
      ...samples.filter((s) => s.tabs === 100).map((s) => Number(s.wakeP95Ms) || 0),
    );
    const memOk = p50 <= t7.memoryTargetMB && reduction >= t7.reductionTarget;
    const wakeOk = wakeP95 > 0 && wakeP95 <= t7.wakeP95TargetMs;
    console.log(
      `[task7] 100 标签：p50 ${p50}MB（目标 ≤${t7.memoryTargetMB}MB，降幅 ${(reduction * 100).toFixed(1)}%）· 唤醒 P95 ${wakeP95}ms（目标 ≤${t7.wakeP95TargetMs}ms）→ ${memOk && wakeOk ? 'PASS' : 'FAIL'}`,
    );
    if (!memOk || !wakeOk) over += 1;
  }

  if (over) {
    console.error(`[memory] ${over} 个档位超出预算`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(`[memory] 失败：${e?.message || e}`);
  process.exit(1);
});
