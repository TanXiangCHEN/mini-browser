#!/usr/bin/env tsx
/**
 * vec 分语种下限的细扫标定（0.60–0.65，0.01 一档）。
 *
 * 与 eval:calibrate:lang 的区别：那个按语种分别选点并写 thresholds.<model>.json；
 * 这里只关心「把统一下限压到 0.60–0.65 会怎样」，直接跑真流水线（hard#1 + holdout2），
 * 输出逐档的 Recall@10 / 零结果率 / 误召回率 / p95，供拐点判读。
 *
 * 注意：`--min-vec` 是统一覆盖（所有语种同一个下限、块再 +chunkMargin），
 * 不是生产的分语种表；本脚本只写 eval/calibration.vec-floor.json，不改默认值。
 *
 * 用法：
 *   npx tsx eval/calibrateVecFloor.ts
 *   npx tsx eval/calibrateVecFloor.ts --grid 0.60,0.62,0.65
 *   npx tsx eval/calibrateVecFloor.ts --sets hard,holdout2,holdout5
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVAL = join(ROOT, 'eval');
const TMP = join(ROOT, '.tmp', 'calibrate-vec-floor');

const argv = process.argv.slice(2);
const arg = (flag: string): string | undefined => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

const grid = (arg('--grid') ?? '0.60,0.61,0.62,0.63,0.64,0.65')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0 && n <= 1);
const setNames = (arg('--sets') ?? 'hard,holdout2').split(',').map((s) => s.trim());

interface Metrics {
  recallAt10?: number;
  zeroResultRate?: number;
  falseRecallRate?: number;
  p95LatencyMs?: number;
  mrr?: number;
  top1?: number;
}
interface Report {
  metrics?: Metrics;
  queryCount?: number;
  positiveCount?: number;
  negativeCount?: number;
}

function runOne(setName: string, t: number): Report {
  const queries = join(EVAL, `queries.${setName}.jsonl`);
  const tsxCli = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const r = spawnSync(
    process.execPath,
    [
      tsxCli,
      'eval/runEval.ts',
      '--corpus-file',
      join(EVAL, 'corpus.real.jsonl'),
      '--queries',
      queries,
      '--latest-only',
      '--min-vec',
      String(t),
    ],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0) {
    throw new Error(
      `[${setName}] t=${t} 失败：${(r.stderr || r.stdout || '').split(/\r?\n/).slice(-4).join(' ')}`,
    );
  }
  const latest = join(EVAL, `latest.${setName}.json`);
  return JSON.parse(readFileSync(latest, 'utf8')) as Report;
}

function pct(v: number | undefined): string {
  return `${((v ?? 0) * 100).toFixed(2)}%`;
}

function main(): void {
  if (!existsSync(join(EVAL, 'corpus.real.jsonl'))) {
    console.log('[SKIP] 缺 eval/corpus.real.jsonl（真实语料不入库，需先 npm run corpus:real）');
    process.exitCode = 78;
    return;
  }
  mkdirSync(TMP, { recursive: true });
  const rows: Array<Record<string, unknown>> = [];
  for (const setName of setNames) {
    console.log(`\n== ${setName} ==`);
    for (const t of grid) {
      const started = Date.now();
      const report = runOne(setName, t);
      const m = report.metrics ?? {};
      const row = {
        set: setName,
        minVec: t,
        queries: report.queryCount ?? 0,
        positives: report.positiveCount ?? 0,
        negatives: report.negativeCount ?? 0,
        recallAt10: m.recallAt10 ?? 0,
        zeroResultRate: m.zeroResultRate ?? 0,
        falseRecallRate: m.falseRecallRate ?? 0,
        p95LatencyMs: m.p95LatencyMs ?? 0,
        mrr: m.mrr ?? 0,
        top1: m.top1 ?? 0,
      };
      rows.push(row);
      console.log(
        `  minVec=${t.toFixed(2)}  R@10=${pct(row.recallAt10)}  零结果=${pct(row.zeroResultRate)}` +
          `  误召回=${pct(row.falseRecallRate)}  p95=${row.p95LatencyMs.toFixed(1)}ms` +
          `  MRR=${row.mrr.toFixed(4)}  (${((Date.now() - started) / 1000).toFixed(0)}s)`,
      );
    }
  }

  const out = {
    generatedAt: new Date().toISOString(),
    corpus: 'eval/corpus.real.jsonl',
    sets: setNames,
    grid,
    note:
      '统一下限（所有语种同值，块 +chunkMargin）。仅供拐点判读，不等于生产分语种表；未改默认值。',
    rows,
  };
  const outPath = join(EVAL, 'calibration.vec-floor.json');
  writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`\n已写入 ${outPath}`);
}

main();
