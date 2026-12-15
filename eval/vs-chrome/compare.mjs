#!/usr/bin/env node
/**
 * Chrome 同机对比（离线快照，不实时抓取）。
 *
 * 为什么不做自动化抓取：地址栏建议是逐键交互产物，自动化注入按键会改变
 * Chrome 的排序与补全，得到的数字既不可复跑也不代表真实体验。
 * 因此这里只读两份快照：人工在 Chrome 里取的前 3 条，与我们自己的前 3 条。
 *
 * 用法：
 *   node eval/vs-chrome/compare.mjs
 * 输入：queries.jsonl（固定 200 条）· snapshot.chrome.json（人工填）· snapshot.ours.json（脚本填）
 * 输出：docs/检索评测-Chrome对比-<日期>.md
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const Q = join(HERE, 'queries.jsonl');
const CHROME = join(HERE, 'snapshot.chrome.json');
const OURS = join(HERE, 'snapshot.ours.json');

const readJsonl = (p) =>
  readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);

const queries = readJsonl(Q);
const chrome = readJson(CHROME);
const ours = readJson(OURS);

const filled = (snap) =>
  snap && Object.values(snap).filter((v) => Array.isArray(v) && v.length > 0).length;

const cFilled = filled(chrome);
const oFilled = filled(ours);
if (cFilled < queries.length || oFilled < queries.length) {
  console.log(
    `[vs-chrome] 快照不完整：Chrome ${cFilled}/${queries.length} · 我们 ${oFilled}/${queries.length} → SKIP（不是通过）`,
  );
  console.log(
    '[vs-chrome] 补齐方式：在 Chrome 地址栏逐条输入左侧 query，取前 3 条建议写入 snapshot.chrome.json',
  );
  process.exit(78);
}

const canon = (u) => {
  try {
    const x = new URL(u);
    return `${x.hostname}${x.pathname}`.replace(/\/$/, '').toLowerCase();
  } catch {
    return String(u).toLowerCase();
  }
};

function score(snap) {
  let top1 = 0;
  let top3 = 0;
  let mrr = 0;
  for (const q of queries) {
    const expect = canon(q.expectedUrl);
    const list = (snap[q.query] || []).slice(0, 3).map(canon);
    const idx = list.indexOf(expect);
    if (idx === 0) top1 += 1;
    if (idx >= 0) {
      top3 += 1;
      mrr += 1 / (idx + 1);
    }
  }
  const n = queries.length;
  return { top1: top1 / n, top3: top3 / n, mrr: mrr / n, n };
}

const c = score(chrome);
const o = score(ours);
const day = new Date().toISOString().slice(0, 10);
const pct = (v) => `${(v * 100).toFixed(1)}%`;
const lines = [
  `# Chrome 对比（${day}）`,
  '',
  `> 离线快照对比，样本 ${c.n} 条；Chrome 侧由人工采集，我们侧由脚本采集。`,
  '> 口径：只在「期望页是否出现在前 1 / 前 3」上比，不比排序细节，也不比补全交互。',
  '',
  '| 指标 | Chrome | 我们 | 差值 |',
  '| --- | --- | --- | --- |',
  `| Top1 命中 | ${pct(c.top1)} | ${pct(o.top1)} | ${((o.top1 - c.top1) * 100).toFixed(1)}pp |`,
  `| Top3 命中 | ${pct(c.top3)} | ${pct(o.top3)} | ${((o.top3 - c.top3) * 100).toFixed(1)}pp |`,
  `| MRR@3 | ${c.mrr.toFixed(4)} | ${o.mrr.toFixed(4)} | ${(o.mrr - c.mrr).toFixed(4)} |`,
  '',
  '## 边界',
  '',
  '- Chrome 侧只取前 3 条，且不含个性化历史（未登录/新 profile），我们的侧含本地历史权重，两者不完全同条件。',
  '- 不覆盖中文拼音、长句、站内检索等 Chrome 有额外能力的场景。',
  '',
];
const out = join(ROOT, 'docs', `检索评测-Chrome对比-${day}.md`);
writeFileSync(out, `${lines.join('\n')}`, 'utf8');
console.log(`[vs-chrome] 已写入 docs/检索评测-Chrome对比-${day}.md`);
