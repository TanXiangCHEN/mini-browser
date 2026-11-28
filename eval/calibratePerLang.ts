#!/usr/bin/env tsx
/**
 * 分语种向量阈值标定（npm run eval:calibrate:lang）。
 *
 * 为什么要分开标：同一个余弦下限对不同的文字并不等价。韩文/俄文的同义页余弦
 * 整体偏低，中日文偏高；用一个 0.75 卡所有语种，对 ko 过严、对 zh 过松。
 *
 * 做法（不走近似，直接跑真流水线）：
 * 1. 对 `--min-vec` 的网格（0.60→0.85）分别跑 **hard#1** 与 **holdout2**，
 *    每次都是完整检索 + 排序，指标来自真实 Top-10；
 * 2. 按语种汇总 Recall@10（同一语种的 3 个变体合并统计，避免单变体样本太小）；
 * 3. 选点规则（写死在这里，避免人肉挑数）：
 *    - 主判据 holdout2（每语种 13–23 条正例，比 hard 的单变体样本大）：
 *      召回不许低于起点 0.70 的水平，一条都不许掉；
 *    - 复核 hard#1：允许掉 1 条（n=5–26 的集合，1 条属于噪声），掉 2 条以上就停；
 *    - 同时满足两条的最高阈值才采用；起点即兜底 0.70（实测 0.60–0.70 召回完全重合）。
 *    - 0.72 是 0.70 与 0.75 之间的半步：ko/en 在 0.72 上召回不掉、
 *      误召回比 0.70 少一条（hard 24%→22%、holdout2 31.25%→29.17%），所以留在网格里。
 *
 * 为什么不用 Youden J：近义负例（hardNearMiss）的最佳页余弦天然很高，
 * 用「正例期望页余弦 vs 负例最佳余弦」选点会把 zh 推到 0.79、TPR 只剩 12.5%。
 * 那是规则选错了目标，不是模型不行——所以改成直接看端到端召回。
 *
 * 输出：eval/thresholds.<模型名>.json（含两套集合的完整曲线，供复核）
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIN_VEC_SCORE, type QueryLang } from '../src/recall/vecConfig';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVAL = join(ROOT, 'eval');
const TMP = join(ROOT, '.tmp', 'calibrate-lang');

const GRID = [0.6, 0.65, 0.7, 0.72, 0.75, 0.8, 0.85];
const BASE = 0.7;

/** hard#1 允许掉 1 条，掉 2 条以上视为真信号 */
const HARD_TOLERANCE = 1;

const LANGS = ['zh', 'ja', 'ko', 'ru', 'fr', 'de', 'es', 'pt', 'en'] as const;

interface SetResult {
  /** lang → t → { positives, hits } */
  curve: Record<string, Record<string, { positives: number; hits: number }>>;
}

function readJson(path: string): {
  metrics?: { recallAt10?: number; falseRecallRate?: number; zeroResultRate?: number };
  bySubset?: Record<string, { positives?: number; hits?: number; recallAt10?: number }>;
} {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** 把同一语种的所有变体合并：hits / positives 才是该语种的召回率 */
function pool(bySubset: Record<string, { positives?: number; hits?: number }>): {
  [lang: string]: { positives: number; hits: number };
} {
  const out: Record<string, { positives: number; hits: number }> = {};
  for (const [key, v] of Object.entries(bySubset)) {
    const lang = key.split('.').pop() as string;
    if (!(LANGS as readonly string[]).includes(lang)) continue;
    const positives = Number(v.positives) || 0;
    if (positives === 0) continue;
    out[lang] ??= { positives: 0, hits: 0 };
    out[lang].positives += positives;
    out[lang].hits += Number(v.hits) || 0;
  }
  return out;
}

function runSweep(setName: string, sourceFile: string): SetResult {
  const queryPath = join(EVAL, `queries.calib-${setName}.jsonl`);
  copyFileSync(sourceFile, queryPath);
  const latestPath = join(EVAL, `latest.calib-${setName}.json`);
  const tsxCli = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const curve: SetResult['curve'] = {};

  for (const t of GRID) {
    const r = spawnSync(
      process.execPath,
      [
        tsxCli,
        'eval/runEval.ts',
        '--corpus-file',
        join(EVAL, 'corpus.real.jsonl'),
        '--queries',
        queryPath,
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
    const report = readJson(latestPath);
    const pooled = pool(report.bySubset ?? {});
    for (const [lang, v] of Object.entries(pooled)) {
      curve[lang] ??= {};
      curve[lang][String(t)] = v;
    }
    const m = report.metrics ?? {};
    console.log(
      `  [${setName}] t=${t.toFixed(2)}  R@10=${((m.recallAt10 ?? 0) * 100).toFixed(2)}%` +
        `  零结果=${((m.zeroResultRate ?? 0) * 100).toFixed(2)}%` +
        `  误召回=${((m.falseRecallRate ?? 0) * 100).toFixed(2)}%`,
    );
  }
  rmSync(queryPath, { force: true });
  return { curve };
}

function recallAt(set: SetResult, lang: string, t: number): number | null {
  const cell = set.curve[lang]?.[String(t)];
  if (!cell || cell.positives === 0) return null;
  return cell.hits / cell.positives;
}

function main(): number {
  if (!existsSync(join(EVAL, 'corpus.real.jsonl'))) {
    console.log('[SKIP] 缺 eval/corpus.real.jsonl（真实语料不入库，需先 npm run corpus:real）');
    return 78;
  }
  mkdirSync(TMP, { recursive: true });
  console.log('[校准] 先跑 hard#1（标定集）…');
  const hard = runSweep('hard', join(EVAL, 'queries.hard.jsonl'));
  console.log('[校准] 再跑 holdout2（主判据）…');
  const holdout = runSweep('holdout2', join(EVAL, 'queries.holdout2.jsonl'));

  console.log('\n== 分语种召回曲线（Recall@10） ==');
  console.log(
    `语种   集合      n  ${GRID.map((t) => `t=${t.toFixed(2)}`)
      .map((s) => s.padStart(9))
      .join('')}`,
  );
  for (const lang of LANGS) {
    for (const [name, set] of [
      ['hard', hard],
      ['hold2', holdout],
    ] as const) {
      const cells = GRID.map((t) => {
        const r = recallAt(set, lang, t);
        return r === null ? '—' : `${(r * 100).toFixed(1)}%`;
      });
      const n = set.curve[lang]?.[String(BASE)]?.positives ?? 0;
      if (n === 0) continue;
      console.log(
        `${lang.padEnd(6)} ${name.padEnd(6)} ${String(n).padStart(3)}  ${cells.map((c) => c.padStart(9)).join('')}`,
      );
    }
  }

  const map: Partial<Record<QueryLang, number>> = {};
  const decisions: Array<Record<string, unknown>> = [];
  for (const lang of LANGS) {
    const baseHold = recallAt(holdout, lang, BASE);
    const baseHard = recallAt(hard, lang, BASE);
    if (baseHold === null) {
      map[lang] = MIN_VEC_SCORE;
      decisions.push({ lang, chosen: MIN_VEC_SCORE, reason: 'holdout2 无正例，回落全局' });
      continue;
    }
    const holdN = holdout.curve[lang][String(BASE)].positives;
    const hardN = hard.curve[lang]?.[String(BASE)]?.positives ?? 0;
    let chosen = BASE;
    for (const t of [...GRID].filter((x) => x > BASE).sort((a, b) => a - b)) {
      const h = recallAt(holdout, lang, t);
      if (h === null || h < baseHold - 1e-9) break; // holdout2 掉一条都不让
      const hr = recallAt(hard, lang, t);
      const hardLoss = hr === null ? 0 : Math.round((baseHard ?? 0) * hardN - hr * hardN);
      if (hardLoss > HARD_TOLERANCE) break; // hard 复核：掉 2 条以上就停
      chosen = t;
    }
    map[lang] = Number(chosen.toFixed(2));
    decisions.push({
      lang,
      positives: { hard: hardN, holdout2: holdN },
      chosen,
      baseRecall: { hard: baseHard, holdout2: baseHold },
    });
  }

  console.log('\n== 选点结果 ==');
  for (const d of decisions) {
    const dr = d as { lang: string; chosen: number; reason?: string };
    console.log(
      `  ${dr.lang.padEnd(4)} → ${Number(dr.chosen).toFixed(2)}${dr.reason ? `  （${dr.reason}）` : ''}`,
    );
  }

  const modelName = process.env.OMNIBOX_MODEL_DIR
    ? basename(process.env.OMNIBOX_MODEL_DIR)
    : 'bge-small-zh-v1.5';
  const out = {
    generatedAt: new Date().toISOString(),
    model: modelName,
    calibrationSet: 'eval/queries.hard.jsonl',
    primarySet: 'eval/queries.holdout2.jsonl',
    corpus: 'eval/corpus.real.jsonl',
    grid: GRID,
    rule: 'holdout2 零损失优先；hard#1 允许掉 1 条；取两集合都满足的最高阈值；兜底 0.70',
    globalFallback: MIN_VEC_SCORE,
    map,
    decisions,
    curve: { hard: hard.curve, holdout2: holdout.curve },
  };
  const outPath = join(EVAL, `thresholds.${modelName}.json`);
  writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`\n已写入 ${outPath}`);
  console.log('判读提醒：holdout2 参与了选点，它就**不再是**「没见过的留出集」。');
  console.log('接下来的门禁基线必须用最终阈值重立，不能拿旧基线判绿。');
  return 0;
}

process.exitCode = main();
