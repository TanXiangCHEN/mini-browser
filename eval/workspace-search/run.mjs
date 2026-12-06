#!/usr/bin/env node
/**
 * S10 工作空间检索质量运行器（零模型、零网络）。
 * 用真实 registerWorkspace().search() 跑 cases.jsonl，产出 report.json。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerWorkspace } from '../../electron/aichat/workspace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOLDOUT2 = process.argv.includes('--holdout2');
const HOLDOUT = process.argv.includes('--holdout') && !HOLDOUT2;
const CASES = join(HERE, HOLDOUT2 ? 'holdout2.jsonl' : HOLDOUT ? 'holdout.jsonl' : 'cases.jsonl');
const REPORT = join(
  HERE,
  HOLDOUT2 ? 'holdout2.report.json' : HOLDOUT ? 'holdout.report.json' : 'report.json',
);

function materialize(root, files) {
  for (const rel of files) {
    const abs = join(root, ...rel.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, '# ' + rel + '\n', 'utf8');
  }
}

function runCase(c) {
  const dir = mkdtempSync(join(tmpdir(), 'mb-search-eval-'));
  try {
    const root = join(dir, 'project');
    mkdirSync(root, { recursive: true });
    materialize(root, c.files);

    const ws = registerWorkspace({
      registerUiHandler: () => {},
      dialog: {},
      getWin: () => null,
      userDataDir: () => join(dir, 'userData'),
      log: () => {},
    });
    const setup = ws.setPathForTest(root);
    if (!setup.ok) throw new Error('setPathForTest: ' + JSON.stringify(setup));

    const result = ws.search({ query: c.query });
    const items = result.ok ? result.items : [];
    const rank = c.top1 ? items.findIndex((i) => i.path === c.top1) + 1 : 0;
    const expectEmpty = c.top1 === null;
    const ok = expectEmpty ? items.length === 0 : rank === 1;
    const failures = [];
    if (!result.ok) failures.push('search failed: ' + JSON.stringify(result));
    if (!ok) {
      failures.push(
        expectEmpty
          ? `期望无结果，实际 ${items.length} 条：${items.slice(0, 3).map((i) => i.path).join(', ')}`
          : `top-1 期望 ${c.top1}，实际 ${items[0]?.path || '(空)'}；目标排名 ${rank || '未命中'}`,
      );
    }

    const guard = ws.search({ query: '   ' });
    if (guard.code !== 'EMPTY_QUERY') failures.push('空查询未 fail-closed');

    return {
      id: c.id,
      query: c.query,
      note: c.note,
      expectedTop1: c.top1,
      actualTop1: items[0]?.path || null,
      rank,
      ok,
      failures,
      total: result.total ?? items.length,
      top: items.slice(0, 5).map((i) => ({
        path: i.path,
        score: i.score ?? null,
        why: i.why || null,
      })),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const raw = readFileSync(CASES, 'utf8').trim();
const cases = raw ? raw.split('\n').map((line) => JSON.parse(line)) : [];
const rows = cases.map(runCase);

const withTarget = rows.filter((r) => r.expectedTop1 !== null);
const top1 = withTarget.filter((r) => r.rank === 1).length;
const mrr = withTarget.length
  ? withTarget.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / withTarget.length
  : 0;
const allItems = rows.flatMap((r) => r.top);
const whyCoverage = allItems.length ? allItems.filter((i) => !!i.why).length / allItems.length : 0;
const emptyGuard = rows.every((r) => !r.failures.some((f) => f.includes('空查询未 fail-closed')));

const report = {
  generatedAt: new Date().toISOString(),
  casesSha256: createHash('sha256').update(raw).digest('hex'),
  total: rows.length,
  pass: rows.filter((r) => r.ok).length,
  metrics: {
    top1Rate: withTarget.length ? top1 / withTarget.length : 0,
    mrr,
    whyCoverage,
    emptyGuard,
  },
  rows,
};

writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(
  `[search-eval] top-1 ${top1}/${withTarget.length} (${(report.metrics.top1Rate * 100).toFixed(2)}%)` +
    ` · MRR ${mrr.toFixed(3)} · 命中原因覆盖 ${(whyCoverage * 100).toFixed(2)}%` +
    ` · 空查询守卫 ${emptyGuard ? 'OK' : 'FAIL'}`,
);
for (const r of rows.filter((x) => !x.ok)) {
  console.log(`  MISS ${r.id} "${r.query}" → ${r.actualTop1 || '(空)'}`);
}
