#!/usr/bin/env node
/**
 * 模型 A/B（npm run eval:ab）。
 *
 * 为什么不直接改 models/ 再跑一次：
 * 1. `eval/latest.<stem>.json` 是单文件，两次跑会互相覆盖——第二组数字会把第一组冲掉，
 *    而人往往只记住「最后那次是绿的」；
 * 2. 换模型会重写 `latest`，如果忘了跑回来，下一次 `eval:hard:gate` 会拿候选模型的
 *    结果去比正式基线，红/绿都不再有意义。
 *
 * 本脚本的做法：
 * - 逐个模型用 `OMNIBOX_MODEL_DIR` 起一个独立评估进程（每次都是新库，不复用向量）；
 * - 每次结果另存 `eval/ab/<model>.<queries>.json`；
 * - 结束时把 `latest` 原样恢复，保证正式门禁读到的永远是正式模型的结果。
 *
 * 用法：
 *   node scripts/eval-model-ab.mjs                    # 正式模型 + models/ab/ 下全部候选
 *   node scripts/eval-model-ab.mjs --queries addressbar
 *   node scripts/eval-model-ab.mjs --models models/multilingual-minilm,models/ab/bge-small-zh-v1.5
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVAL = join(ROOT, 'eval');
const argv = process.argv.slice(2);
const argOf = (flag, fallback) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const QUERIES = argOf('--queries', 'hard');
const QUERIES_FILE = join(EVAL, `queries.${QUERIES}.jsonl`);
const LATEST = join(EVAL, `latest.${QUERIES}.json`);
const OUT_DIR = join(EVAL, 'ab');

function listModels() {
  const explicit = argOf('--models', '');
  if (explicit)
    return explicit
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
  const models = [join(ROOT, 'models', 'multilingual-minilm')];
  const abDir = join(ROOT, 'models', 'ab');
  if (existsSync(abDir)) {
    for (const name of readdirSync(abDir)) {
      const dir = join(abDir, name);
      if (statSync(dir).isDirectory()) models.push(dir);
    }
  }
  return models;
}

function dirSize(dir) {
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) bytes += dirSize(full);
    else bytes += statSync(full).size;
  }
  return bytes;
}

function validate(dir) {
  const required = ['config.json', 'tokenizer.json', 'onnx/model_quantized.onnx'];
  const missing = required.filter((f) => !existsSync(join(dir, f)));
  return missing;
}

function runModel(dir) {
  const env = { ...process.env, OMNIBOX_MODEL_DIR: dir };
  // 用 node 直接跑 tsx 的 CLI 入口：Windows 上 spawnSync('npx.cmd') 在部分 Node 版本
  // 会返回 status=null（EINVAL），错误信息还是空的，排障成本比省下的两行高得多。
  const tsxCli = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const args = [
    tsxCli,
    'eval/runEval.ts',
    '--corpus-file',
    join(EVAL, 'corpus.real.jsonl'),
    '--queries',
    QUERIES_FILE,
    '--latest-only',
  ];
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    const detail = (r.stderr || r.stdout || r.error?.message || '').trim();
    return {
      ok: false,
      error: `${detail.split(/\r?\n/).slice(-6).join('\n')}${r.error ? `\n[spawn] ${r.error.message}` : ''}`,
    };
  }
  return { ok: true, report: JSON.parse(readFileSync(LATEST, 'utf8')) };
}

function pct(value) {
  return `${(value * 100).toFixed(2)}%`;
}

function main() {
  if (!existsSync(QUERIES_FILE)) {
    console.error(`缺查询集：${QUERIES_FILE}`);
    return 1;
  }
  const models = listModels();
  const usable = [];
  for (const dir of models) {
    const missing = validate(dir);
    if (missing.length > 0) {
      console.log(`[SKIP] ${dir} 缺 ${missing.join(' / ')}`);
      continue;
    }
    usable.push(dir);
  }
  if (usable.length < 2) {
    console.log(
      `[SKIP] 至少需要两个可用模型；当前 ${usable.length} 个（候选模型放 models/ab/ 下）`,
    );
    return 0;
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const latestBackup = existsSync(LATEST) ? readFileSync(LATEST) : null;
  const rows = [];

  for (const dir of usable) {
    const name = basename(dir);
    process.stdout.write(`[ab] ${name} … `);
    const started = Date.now();
    const result = runModel(dir);
    if (!result.ok) {
      console.log(`FAIL\n${result.error}`);
      rows.push({ name, failed: true });
      continue;
    }
    console.log(`ok (${((Date.now() - started) / 1000).toFixed(0)}s)`);
    const report = result.report;
    writeFileSync(join(OUT_DIR, `${name}.${QUERIES}.json`), `${JSON.stringify(report, null, 2)}\n`);
    rows.push({
      name,
      sizeMB: dirSize(dir) / 1024 / 1024,
      dim: JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).hidden_size,
      metrics: report.metrics,
      spanPair: report.byVariant?.hardSpanPair?.recallAt10,
      zh: report.bySubset?.['hardSpanPair.zh']?.recallAt10,
      en: report.bySubset?.['hardSpanPair.en']?.recallAt10,
    });
  }

  if (latestBackup) writeFileSync(LATEST, latestBackup);

  const ok = rows.filter((r) => !r.failed);
  const base = ok[0];
  const header = [
    '模型',
    '体积',
    '维度',
    'MRR',
    'R@10',
    'Top1',
    '零结果',
    '误召回',
    'spanPair',
    'ΔR@10',
  ];
  console.log('');
  console.log(
    `${header[0].padEnd(22)}${header[1].padStart(9)}${header[2].padStart(6)}${header[3].padStart(8)}${header[4].padStart(9)}${header[5].padStart(9)}${header[6].padStart(8)}${header[7].padStart(9)}${header[8].padStart(10)}${header[9].padStart(9)}`,
  );
  for (const row of rows) {
    if (row.failed) {
      console.log(`${row.name.padEnd(22)}${'FAIL'.padStart(9)}`);
      continue;
    }
    const d = base && row !== base ? (row.metrics.recallAt10 - base.metrics.recallAt10) * 100 : 0;
    const delta = row === base ? '—' : `${d >= 0 ? '+' : ''}${d.toFixed(2)}pp`;
    console.log(
      `${row.name.padEnd(22)}${`${row.sizeMB.toFixed(1)}MB`.padStart(9)}${String(row.dim).padStart(6)}` +
        `${row.metrics.mrr.toFixed(4).padStart(8)}${pct(row.metrics.recallAt10).padStart(9)}` +
        `${pct(row.metrics.top1).padStart(9)}${pct(row.metrics.zeroResultRate).padStart(8)}` +
        `${pct(row.metrics.falseRecallRate).padStart(9)}` +
        `${(typeof row.spanPair === 'number' ? pct(row.spanPair) : '—').padStart(10)}${delta.padStart(9)}`,
    );
  }

  console.log(`\n逐模型报告：eval/ab/<模型>.<${QUERIES}>.json`);
  console.log(
    '判读提醒：spanPair 是语义通道的主战场；误召回是「说得像但页面不存在」时的过度召回。',
  );
  console.log('两条一起看——只提高召回不看误召回，等于用噪声换覆盖率。');
  return 0;
}

process.exitCode = main();
