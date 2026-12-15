#!/usr/bin/env node
/**
 * 检索公开评测：一条命令跑出「外部读者能复跑、能对比」的 JSON + Markdown。
 *
 * 为什么不让读的人自己拼：仓库里有 6 份留出集和一堆 latest.*.json，
 * 但「哪份、什么口径、和谁比」全靠猜。这里把公开发布用的两份数据集固定下来，
 * 并复用 runEval 的真实检索链路（不重写打分），只做搬运与汇总。
 *
 * 用法：npm run eval:public
 * 产物：eval/public-<YYYYMMDD>.json、docs/检索评测-结果-<YYYYMMDD>.md
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CORPUS = 'eval/corpus.real.jsonl';
const DATASETS = [
  {
    key: 'addressbar',
    label: '地址栏查询集',
    queries: 'eval/queries.addressbar.jsonl',
    question: '常见地址栏输入（含中文短查询）能不能一次命中',
  },
  {
    key: 'holdout6',
    label: '第六留出集（短查询排序）',
    queries: 'eval/queries.holdout6.jsonl',
    question: '短查询、歧义查询的排序是否稳',
  },
];

function runDataset(ds) {
  // runEval 的输出路径由 queries 文件名派生（queries.holdout6 → latest.holdout6.json），
  // 没有自定义输出参数；所以要按同一规则反推，并用 mtime 确认是本次生成的而不是旧文件
  const stem = ds.queries
    .split('/')
    .pop()
    .replace(/\.jsonl$/, '');
  const suffix = stem.replace(/^queries[.-]?/, '');
  const latest = join(ROOT, 'eval', suffix ? `latest.${suffix}.json` : 'latest.json');
  const startedAt = Date.now();
  const args = [
    'eval/runEval.ts',
    '--corpus-file',
    CORPUS,
    '--queries',
    ds.queries,
    '--latest-only',
  ];
  // 直接调 tsx 的 cli，避开 Windows 上 npx.cmd 需要 shell 的坑（shell:true 会触发 DEP0190）
  const tsxCli = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const r = spawnSync(process.execPath, [tsxCli, ...args], { cwd: ROOT, encoding: 'utf8' });
  if (!existsSync(latest)) {
    return { error: (r.stderr || r.stdout || '').slice(-600) || `退出码 ${r.status}` };
  }
  const mtime = statSync(latest).mtimeMs;
  if (mtime < startedAt - 2000) {
    return { error: `${latest} 是旧文件（未被本次运行刷新），拒绝使用` };
  }
  const report = JSON.parse(readFileSync(latest, 'utf8'));
  return { report, latest };
}

const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const out = { generatedAt: new Date().toISOString(), corpus: CORPUS, datasets: [] };

for (const ds of DATASETS) {
  if (!existsSync(join(ROOT, ds.queries))) {
    console.error(`[eval:public] 缺少数据集 ${ds.queries}`);
    process.exit(1);
  }
  console.log(`[eval:public] 跑 ${ds.label} …`);
  const { report, error } = runDataset(ds);
  if (!report) {
    console.error(`[eval:public] ${ds.label} 失败：${error}`);
    process.exit(1);
  }
  const m = report.metrics || {};
  out.datasets.push({
    key: ds.key,
    label: ds.label,
    question: ds.question,
    queries: ds.queries,
    queryCount: report.queryCount,
    positives: report.positiveCount,
    metrics: {
      ndcgAt10: Number((m.ndcgAt10 ?? 0).toFixed(4)),
      mrr: Number((m.mrr ?? 0).toFixed(4)),
      top1: Number((m.top1 ?? 0).toFixed(4)),
      recallAt10: Number((m.recallAt10 ?? 0).toFixed(4)),
      zeroResultRate: Number((m.zeroResultRate ?? 0).toFixed(4)),
      falseRecallRate: Number((m.falseRecallRate ?? 0).toFixed(4)),
      p95LatencyMs: Number((m.p95LatencyMs ?? 0).toFixed(2)),
    },
    config: report.config || null,
    runtime: report.runtime || null,
  });
  console.log(
    `  nDCG@10=${out.datasets.at(-1).metrics.ndcgAt10} MRR=${out.datasets.at(-1).metrics.mrr} Top1=${out.datasets.at(-1).metrics.top1}`,
  );
}

if (!out.datasets.length) {
  console.error('[eval:public] 没有任何数据集跑通 → SKIP');
  process.exit(78);
}

// 汇总：按正向样本数加权，避免大集吞掉小集
const wSum = out.datasets.reduce((s, d) => s + (d.positives || 0), 0) || 1;
const agg = (key) =>
  Number(
    (
      out.datasets.reduce((s, d) => s + (d.metrics[key] || 0) * (d.positives || 0), 0) / wSum
    ).toFixed(4),
  );
out.combined = {
  positives: wSum,
  ndcgAt10: agg('ndcgAt10'),
  mrr: agg('mrr'),
  top1: agg('top1'),
  recallAt10: agg('recallAt10'),
};
out.howToRun = 'npm run eval:public';

const jsonPath = join(ROOT, 'eval', `public-${day}.json`);
writeFileSync(jsonPath, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
console.log(`\n[eval:public] 已写入 eval/public-${day}.json`);

const md = [];
md.push(`# 检索评测结果（${new Date().toISOString().slice(0, 10)}）`);
md.push('');
md.push(
  `> 一条命令复跑：\`${out.howToRun}\` · 语料固定（\`${CORPUS}\`）· 本文件由脚本生成，禁止手改数字。`,
);
md.push('');
md.push(
  '| 数据集 | 查询数 | 正向样本 | nDCG@10 | MRR | Top1 | Recall@10 | 零结果率 | 误召回率 | p95 延迟 |',
);
md.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
const row = (label, n, pos, m) =>
  `| ${label} | ${n} | ${pos} | ${m.ndcgAt10} | ${m.mrr} | ${m.top1} | ${m.recallAt10} | ${m.zeroResultRate ?? '—'} | ${m.falseRecallRate ?? '—'} | ${m.p95LatencyMs ?? '—'}ms |`;
for (const d of out.datasets) {
  md.push(row(`${d.label}（${d.key}）`, d.queryCount, d.positives, d.metrics));
}
md.push(
  row('加权合计', '—', out.combined.positives, {
    ...out.combined,
    zeroResultRate: '—',
    falseRecallRate: '—',
    p95LatencyMs: '—',
  }),
);
md.push('');
md.push('## 每份数据集回答什么问题');
md.push('');
for (const d of out.datasets) md.push(`- **${d.label}**：${d.question}`);
md.push('');
md.push('## 口径与边界');
md.push('');
md.push('- nDCG@10：单金标口径，`1/log2(rank+1)`，未命中记 0；不是多级相关标注。');
md.push('- p95 延迟是本机进程内检索耗时，不含网络与页面渲染；跨机器不可比。');
md.push('- 与 Chrome 的对比见 `eval/vs-chrome/`（离线快照，不实时抓取）。');
md.push('');
const mdPath = join(ROOT, 'docs', `检索评测-结果-${day}.md`);
mkdirSync(dirname(mdPath), { recursive: true });
writeFileSync(mdPath, `${md.join('\n')}`, 'utf8');
console.log(`[eval:public] 已写入 docs/检索评测-结果-${day}.md`);
