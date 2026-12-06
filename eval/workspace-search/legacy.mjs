#!/usr/bin/env node
/**
 * 只读对照：用 S10 之前的字面子串算法跑同一批卷，给出可比较的旧基线。
 * 不改动 workspace.mjs，也不产出门禁文件。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** S10 之前 workspace.mjs 的打分：严格 AND + 前缀 3 / 文件名 2 / 仅路径 1 */
function legacySearch(files, query) {
  const terms = String(query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
  const hits = [];
  for (const f of files) {
    const path = f.toLowerCase();
    const name = path.slice(path.lastIndexOf('/') + 1);
    let score = 0;
    for (const term of terms) {
      if (!path.includes(term)) {
        score = 0;
        break;
      }
      score += name.startsWith(term) ? 3 : name.includes(term) ? 2 : 1;
    }
    if (score) hits.push({ path: f, score });
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return hits;
}

const legacy = {};
for (const name of ['cases', 'holdout', 'holdout2']) {
  const raw = readFileSync(join(HERE, name + '.jsonl'), 'utf8').trim();
  const cases = raw.split('\n').map((l) => JSON.parse(l));
  const targets = cases.filter((c) => c.top1 !== null);
  let hit = 0;
  let reciprocal = 0;
  for (const c of targets) {
    const items = legacySearch(c.files, c.query);
    const rank = items.findIndex((i) => i.path === c.top1) + 1;
    if (rank === 1) hit += 1;
    reciprocal += rank ? 1 / rank : 0;
    if (rank !== 1) console.log(`  LEGACY MISS ${c.id} "${c.query}" → ${items[0]?.path || '(空)'}`);
  }
  legacy[name] = {
    top1Rate: hit / targets.length,
    mrr: reciprocal / targets.length,
  };
  console.log(
    `[legacy/${name}] top-1 ${hit}/${targets.length} (${(legacy[name].top1Rate * 100).toFixed(2)}%)` +
      ` · MRR ${legacy[name].mrr.toFixed(3)}`,
  );
}
writeFileSync(join(HERE, 'legacy.report.json'), JSON.stringify(legacy, null, 2) + '\n', 'utf8');
