/**
 * 第二份留出集（queries.holdout2.jsonl）的考卷契约。
 *
 * 与 hardEvalSet.test.ts 同一思路：这里不测检索效果，只测**考卷本身是否还成立**。
 * 留出集一旦被人"顺手调简单"（删几条难的、补几条语义雷同的），
 * 后面所有模型对比都会变成自欺，而且看不出来。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

interface QueryRow {
  query: string;
  expectedUrl: string | null;
  variant: string;
  subset?: string;
  literalUnreachable?: boolean;
}

interface PageRow {
  url: string;
  title: string;
  body: string;
  lang: string;
}

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, 'utf8')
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

const queries = readJsonl<QueryRow>(join(ROOT, 'eval', 'queries.holdout2.jsonl'));
const pages = new Map(
  readJsonl<PageRow>(join(ROOT, 'eval', 'corpus.real.jsonl')).map((p) => [p.url, p]),
);

describe('holdout2 考卷', () => {
  it('规模与正负例比例稳定（202 条：154 正 / 48 负）', () => {
    expect(queries.length).toBe(202);
    expect(queries.filter((q) => q.expectedUrl !== null).length).toBe(154);
    expect(queries.filter((q) => q.expectedUrl === null).length).toBe(48);
  });

  it('与 real / addressbar / hard 三份集合零重叠', () => {
    for (const name of ['real', 'addressbar', 'hard']) {
      const other = readJsonl<QueryRow>(join(ROOT, 'eval', `queries.${name}.jsonl`));
      const otherSet = new Set(other.map((q) => norm(q.query)));
      const overlap = queries.filter((q) => otherSet.has(norm(q.query)));
      expect(
        overlap,
        `${name} 重叠：${overlap.map((q) => q.query.slice(0, 40)).join(' | ')}`,
      ).toEqual([]);
    }
  });

  it('每条正例的每个词都真的在目标页里（ground truth 天然成立）', () => {
    const bad: string[] = [];
    for (const q of queries) {
      if (!q.expectedUrl) continue;
      const page = pages.get(q.expectedUrl);
      if (!page) {
        bad.push(`缺页 ${q.expectedUrl}`);
        continue;
      }
      const hay = norm(`${page.title}\n${page.body}\n${page.url}`);
      const missing = termsOf(q.query).filter((t) => !hay.includes(t));
      if (missing.length > 0) bad.push(`${q.query.slice(0, 30)} 缺 ${missing.join(',')}`);
    }
    expect(bad).toEqual([]);
  });

  it('正例全部是字面不可达（考的是跨块/语义，不是整串匹配）', () => {
    for (const q of queries) {
      if (q.expectedUrl === null) continue;
      expect(q.literalUnreachable, q.query.slice(0, 40)).toBe(true);
    }
  });

  it('回退语种配额不被悄悄削掉（ko/ru/fr 各 ≥ 25 条）', () => {
    for (const lang of ['ko', 'ru', 'fr']) {
      const n = queries.filter((q) => q.subset?.endsWith(`.${lang}`)).length;
      expect(n, `${lang} 只有 ${n} 条`).toBeGreaterThanOrEqual(25);
    }
  });
});
