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
import { createLibraryStore } from '../../electron/scholar/store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOLDOUT2 = process.argv.includes('--holdout2');
const HOLDOUT = process.argv.includes('--holdout') && !HOLDOUT2;
const LIBRARY = process.argv.includes('--library');
const CASES = join(
  HERE,
  LIBRARY
    ? 'library-cases.jsonl'
    : HOLDOUT2
      ? 'holdout2.jsonl'
      : HOLDOUT
        ? 'holdout.jsonl'
        : 'cases.jsonl',
);
const REPORT = join(
  HERE,
  LIBRARY
    ? 'library.report.json'
    : HOLDOUT2
      ? 'holdout2.report.json'
      : HOLDOUT
        ? 'holdout.report.json'
        : 'report.json',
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
          ? `期望无结果，实际 ${items.length} 条：${items
              .slice(0, 3)
              .map((i) => i.path)
              .join(', ')}`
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

/** Task 9：本地论文 + 笔记 FTS 质量夹具（零网络、零 AI，只用真实 createLibraryStore）。 */
function runLibraryCase(c) {
  const dir = mkdtempSync(join(tmpdir(), 'mb-library-eval-'));
  let store = null;
  try {
    store = createLibraryStore({ dir: join(dir, 'userData', 'scholar') });
    const main = store.add({
      identifier: { kind: 'doi', value: '10.1000/eval-main' },
      title: '检索系统研究',
      authors: ['张三'],
      year: 2026,
      venue: '本地评测',
      note: '论文摘要包含检索系统关键词，作为主记录',
    }).paper;
    const other = store.add({
      identifier: { kind: 'doi', value: '10.1000/eval-other' },
      title: '浏览器内存治理',
      authors: ['李四'],
      year: 2025,
      venue: '本地评测',
      note: '内存治理与后台休眠无关',
    }).paper;
    const fts = store.addNote(main.id, '这篇笔记讲全文检索与锚点 p1-b2-s3', 'p1-b2-s3').note;
    const short = store.addNote(other.id, '两字查询的回退测试', 'p1-b1-s1').note;
    const refs = {
      'paper:main': 'library:' + main.id,
      'paper:other': 'library:' + other.id,
      'note:fts': 'note:' + fts.id,
      'note:short': 'note:' + short.id,
    };
    const result = store.searchLibrary({
      query: c.query,
      includeNotes: c.includeNotes === true,
      limit: 10,
    });
    const items = result.ok ? result.items : [];
    const top = items[0];
    const actual = top ? top.type + ':' + (top.noteId || top.paperId || top.refId) : null;
    const expected = c.expected ? refs[c.expected] || c.expected : null;
    const ok = result.ok && actual === expected;
    const failures = [];
    if (!result.ok) failures.push('search failed: ' + JSON.stringify(result));
    if (!ok) failures.push(`top-1 期望 ${c.expected || '(空)'}，实际 ${actual || '(空)'}`);
    if (c.includeNotes !== true && items.some((i) => i.type === 'note')) {
      failures.push('includeNotes=false 仍返回笔记');
    }
    if (items.some((i) => !Array.isArray(i.why) || !i.why.length)) {
      failures.push('结果缺命中原因');
    }
    if (top && top.type === 'note' && !top.anchor) failures.push('笔记结果缺锚点');
    const guard = store.searchLibrary({ query: '   ', includeNotes: true });
    if (guard.code !== 'EMPTY_QUERY') failures.push('空查询未 fail-closed');
    return {
      id: c.id,
      query: c.query,
      note: c.note,
      expectedTop1: c.expected,
      actualTop1: actual,
      ok,
      failures,
      total: result.total ?? items.length,
      top: items.slice(0, 5).map((i) => ({
        type: i.type,
        title: i.title,
        anchor: i.anchor || null,
        score: i.score ?? null,
        why: i.why || null,
      })),
    };
  } finally {
    try {
      store?.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

const raw = readFileSync(CASES, 'utf8').trim();
const cases = raw ? raw.split('\n').map((line) => JSON.parse(line)) : [];
const rows = cases.map(LIBRARY ? runLibraryCase : runCase);

const withTarget = rows.filter((r) => r.expectedTop1 !== null);
const top1 = withTarget.filter((r) => (LIBRARY ? r.ok : r.rank === 1)).length;
const mrr = withTarget.length
  ? LIBRARY
    ? top1 / withTarget.length
    : withTarget.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / withTarget.length
  : 0;
const allItems = rows.flatMap((r) => r.top);
const whyCoverage = allItems.length ? allItems.filter((i) => !!i.why).length / allItems.length : 0;
const emptyGuard = rows.every((r) => !r.failures.some((f) => f.includes('空查询未 fail-closed')));
const notesOptIn = LIBRARY
  ? rows.every((r) => !r.failures.some((f) => f.includes('includeNotes=false')))
  : true;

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
    notesOptIn,
  },
  rows,
};

writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(
  `[search-eval${LIBRARY ? ':library' : ''}] top-1 ${top1}/${withTarget.length} (${(report.metrics.top1Rate * 100).toFixed(2)}%)` +
    ` · MRR ${mrr.toFixed(3)} · 命中原因覆盖 ${(whyCoverage * 100).toFixed(2)}%` +
    ` · 空查询守卫 ${emptyGuard ? 'OK' : 'FAIL'}` +
    (LIBRARY ? ` · 笔记显式开关 ${notesOptIn ? 'OK' : 'FAIL'}` : ''),
);
for (const r of rows.filter((x) => !x.ok)) {
  console.log(`  MISS ${r.id} "${r.query}" → ${r.actualTop1 || '(空)'}`);
}
