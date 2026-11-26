import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const EVAL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'eval');

interface Page {
  url: string;
  title: string;
  body: string;
}

interface Query {
  query: string;
  expectedUrl: string | null;
  variant: string;
  subset: string;
  literalUnreachable?: boolean;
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

function termsOf(text: string): string[] {
  return norm(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
}

function haystacksOf(pages: readonly Page[]): string[] {
  return pages.map((p) => norm(`${p.title}\n${p.body}\n${p.url}`));
}

function literalPages(index: readonly string[], query: string): number {
  const n = norm(query);
  if (n.length < 8) return 0;
  return index.filter((h) => h.includes(n)).length;
}

function andHitCount(index: readonly string[], terms: readonly string[]): number {
  return index.filter((h) => terms.every((t) => h.includes(t))).length;
}

describe('holdout5 标定卷约束', () => {
  const pages = loadJsonl<Page>('corpus.real.jsonl');
  const queries = loadJsonl<Query>('queries.holdout5.jsonl');
  const index = haystacksOf(pages);
  const pageByUrl = new Map(pages.map((p, i) => [p.url, { page: p, i }]));

  it('总量与分档符合标定卷定义', () => {
    expect(queries).toHaveLength(183);
    const positives = queries.filter((q) => q.expectedUrl !== null);
    expect(positives).toHaveLength(152);
    expect(queries.filter((q) => q.expectedUrl === null)).toHaveLength(31);
    expect(queries.filter((q) => q.variant === 'hold5DeepAnchor')).toHaveLength(85);
    expect(queries.filter((q) => q.variant === 'hold5DeepRecall')).toHaveLength(38);
    expect(queries.filter((q) => q.variant === 'hold5DeepPair5')).toHaveLength(29);
    expect(queries.filter((q) => q.variant === 'hold5NearMiss5')).toHaveLength(31);
    expect(new Set(queries.map((q) => norm(q.query))).size).toBe(queries.length);
  });

  it('正例：目标页存在、整串字面不可达、词面 AND 全语料唯一', () => {
    for (const q of queries) {
      if (q.expectedUrl === null) continue;
      const target = pageByUrl.get(q.expectedUrl);
      expect(target, `缺目标页：${q.expectedUrl}`).toBeDefined();
      expect(q.literalUnreachable).toBe(true);
      expect(literalPages(index, q.query)).toBe(0);

      const terms = termsOf(q.query);
      expect(terms.length).toBeGreaterThan(0);
      expect(andHitCount(index, terms)).toBe(1);
      expect(terms.every((t) => index[target!.i].includes(t))).toBe(true);
    }
  });

  it('负例：没有任何页面同时命中全部实词', () => {
    for (const q of queries) {
      if (q.expectedUrl !== null) continue;
      const terms = termsOf(q.query);
      expect(terms.length).toBeGreaterThanOrEqual(3);
      expect(andHitCount(index, terms)).toBe(0);
    }
  });

  it('与全部旧卷查询零重叠、与 holdout4 正例页面级零复用', () => {
    const prior = [
      'queries.real.jsonl',
      'queries.addressbar.jsonl',
      'queries.hard.jsonl',
      'queries.holdout2.jsonl',
      'queries.holdout3.jsonl',
      'queries.holdout4.jsonl',
    ];
    for (const name of prior) {
      const old = loadJsonl<Query>(name);
      const oldQueries = new Set(old.map((q) => norm(q.query)));
      for (const q of queries) {
        expect(oldQueries.has(norm(q.query)), `${name} 复用了查询：${q.query}`).toBe(false);
      }
    }

    const h4 = loadJsonl<Query>('queries.holdout4.jsonl');
    const h4Pages = new Set(
      h4.filter((q) => q.expectedUrl !== null).map((q) => q.expectedUrl as string),
    );
    for (const q of queries) {
      if (q.expectedUrl !== null) {
        expect(h4Pages.has(q.expectedUrl)).toBe(false);
      }
    }
  });

  it('stats 文件与卷子一致，并记录页面级零复用', () => {
    const stats = JSON.parse(
      readFileSync(join(EVAL_DIR, 'queries.holdout5.stats.json'), 'utf8'),
    ) as {
      total: number;
      positives: number;
      negatives: number;
      byVariant: Record<string, { total: number; positives: number }>;
      constraints: string[];
    };
    expect(stats.total).toBe(queries.length);
    expect(stats.positives).toBe(152);
    expect(stats.negatives).toBe(31);
    expect(stats.byVariant.hold5DeepAnchor).toEqual({ total: 85, positives: 85 });
    expect(stats.constraints.join('\n')).toContain('页面级零复用');
  });
});
