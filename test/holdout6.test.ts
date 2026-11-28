import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluateHoldout6Gate, type Report6Like } from '../eval/holdout6Gate';
import type { BaselineFile } from '../eval/gate';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const EVAL_DIR = join(TEST_DIR, '..', 'eval');
// 门禁区分度测试用固定 fixture，不读 eval/latest.*.json：
// 那类文件被 .gitignore 排除，CI 干净 clone 上没有，会让测试在 CI 必然 ENOENT。
const FIXTURES_DIR = join(TEST_DIR, 'fixtures');

interface Page {
  url: string;
  title: string;
  body: string;
  lang: string;
}
interface Query {
  query: string;
  expectedUrl: string | null;
  variant: string;
  ambiguous: boolean;
  subset: string;
  derivedFrom: string;
  partialMatches?: number;
}

function loadJsonl<T>(name: string): T[] {
  return readFileSync(join(EVAL_DIR, name), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}
function norm(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}
function titleHead(title: string): string {
  const cut = title.search(/\s+[|–—]\s+|\s+-\s+/);
  return (cut > 0 ? title.slice(0, cut) : title).trim();
}
function andHitCount(haystacks: readonly string[], terms: readonly string[]): number {
  return haystacks.filter((h) => terms.every((t) => h.includes(t))).length;
}

describe('holdout6 短查询排序卷约束', () => {
  const pages = loadJsonl<Page>('corpus.real.jsonl');
  const queries = loadJsonl<Query>('queries.holdout6.jsonl');
  const haystacks = pages.map((p) => norm(`${p.title}\n${p.body}\n${p.url}`));
  const titles = pages.map((p) => norm(titleHead(p.title)));
  const pageByUrl = new Map(pages.map((p) => [p.url, p]));

  it('总量与分档符合短查询卷定义', () => {
    expect(queries).toHaveLength(160);
    const positives = queries.filter((q) => q.expectedUrl !== null);
    expect(positives.length).toBeGreaterThanOrEqual(120);
    expect(queries.filter((q) => q.variant === 'hold6Short').length).toBe(80);
    expect(queries.filter((q) => q.variant === 'hold6Ambiguous').length).toBe(48);
    expect(queries.filter((q) => q.variant === 'hold6NearMiss').length).toBe(32);
    expect(new Set(queries.map((q) => norm(q.query))).size).toBe(queries.length);
  });

  it('正例：目标页存在，目标标题主语在全语料标题中唯一', () => {
    for (const q of queries) {
      if (q.expectedUrl === null) continue;
      const target = pageByUrl.get(q.expectedUrl);
      expect(target, `缺目标页：${q.expectedUrl}`).toBeDefined();
      const subj = titles[pages.indexOf(target!)];
      expect(subj.length, `目标标题过短：${subj}`).toBeGreaterThanOrEqual(4);
      const hits = titles.filter((t) => t === subj).length;
      expect(hits, `标题主语不唯一：${subj}`).toBe(1);
    }
  });

  it('负例：没有任何页面同时命中全部实词', () => {
    for (const q of queries) {
      if (q.expectedUrl !== null) continue;
      const terms = norm(q.query)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length >= 3);
      expect(terms.length).toBeGreaterThanOrEqual(3);
      expect(andHitCount(haystacks, terms)).toBe(0);
    }
  });

  it('与全部旧卷查询零重叠、与 holdout5 目标页零复用', () => {
    const prior = [
      'queries.real.jsonl',
      'queries.addressbar.jsonl',
      'queries.hard.jsonl',
      'queries.holdout2.jsonl',
      'queries.holdout3.jsonl',
      'queries.holdout4.jsonl',
      'queries.holdout5.jsonl',
    ];
    for (const name of prior) {
      const oldQueries = new Set(loadJsonl<Query>(name).map((q) => norm(q.query)));
      for (const q of queries)
        expect(oldQueries.has(norm(q.query)), `${name} 复用了查询：${q.query}`).toBe(false);
    }
    const h5Pages = new Set(
      loadJsonl<Query>('queries.holdout5.jsonl')
        .filter((q) => q.expectedUrl !== null)
        .map((q) => q.expectedUrl as string),
    );
    for (const q of queries)
      if (q.expectedUrl !== null) expect(h5Pages.has(q.expectedUrl)).toBe(false);
  });
});

describe('holdout6 门禁区分度', () => {
  const baseline = JSON.parse(
    readFileSync(join(EVAL_DIR, 'baseline.holdout6.json'), 'utf8'),
  ) as BaselineFile;
  const latest = JSON.parse(
    readFileSync(join(FIXTURES_DIR, 'holdout6-latest.json'), 'utf8'),
  ) as Report6Like;

  it('正常结果应全绿', () => {
    const { failed } = evaluateHoldout6Gate(baseline, latest);
    expect(failed).toBe(false);
  });

  it('Top1 掉到红线以下应判红（门禁不是摆设）', () => {
    const degraded: Report6Like = {
      ...latest,
      metrics: { ...latest.metrics, top1: 0.9, mrr: 0.9 },
      bySubset: {
        ...latest.bySubset,
        'hold6Ambiguous.zh': { ...latest.bySubset?.['hold6Ambiguous.zh'], top1: 0.85, mrr: 0.85 },
      },
    };
    const { rows, failed } = evaluateHoldout6Gate(baseline, degraded);
    expect(failed).toBe(true);
    expect(rows.some((r) => r.label.startsWith('绝对 · Top1') && !r.ok)).toBe(true);
    expect(rows.some((r) => r.label.startsWith('歧义档') && !r.ok)).toBe(true);
  });

  it('误召回飙升应判红', () => {
    const degraded: Report6Like = {
      ...latest,
      metrics: { ...latest.metrics, falseRecallRate: 0.3 },
    };
    const { failed } = evaluateHoldout6Gate(baseline, degraded);
    expect(failed).toBe(true);
  });
});
