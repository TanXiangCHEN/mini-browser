import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const SEARCH = require('../app/search-model.cjs') as {
  buildLocalSearchIndex: (input: {
    history?: Array<{ url?: string; title?: string; time?: number }>;
    bookmarks?: Array<{ url?: string; title?: string; time?: number }>;
  }) => unknown;
  searchLocalIndex: (
    index: unknown,
    options: { query?: string; scope?: string; kind?: string; limit?: number },
  ) => {
    items: Array<{
      kind: 'bookmark' | 'history';
      url: string;
      title: string;
      host: string;
      time: number;
      score: number;
      hitStart: number;
      hitEnd: number;
    }>;
    truncated: boolean;
  };
  rankCrossSource: (
    items: Array<Record<string, unknown>>,
    options: { query?: string },
  ) => Array<Record<string, any>>;
  mapLibrarySearchItems: (result: unknown) => Array<Record<string, any>>;
  SOURCE_SCORES: Record<string, number>;
};

describe('本地搜索模型', () => {
  it('书签优先、URL 去重、结果稳定', () => {
    const index = SEARCH.buildLocalSearchIndex({
      bookmarks: [{ url: 'https://a.test', title: '检索指南', time: 10 }],
      history: [
        { url: 'https://a.test', title: '重复站点', time: 20 },
        { url: 'https://b.test', title: '检索记录', time: 5 },
      ],
    });
    const result = SEARCH.searchLocalIndex(index, { query: '检索', scope: 'web', limit: 8 });
    expect(result.items.map((x) => x.url)).toEqual(['https://a.test', 'https://b.test']);
    expect(result.items[0].kind).toBe('bookmark');
  });

  it('多词查询按 AND 匹配，标题命中排在仅 URL 命中之前', () => {
    const index = SEARCH.buildLocalSearchIndex({
      history: [
        { url: 'https://docs.test/retrieval', title: '检索指南', time: 1 },
        { url: 'https://other.test/检索/guide', title: '普通页面', time: 2 },
      ],
    });
    const result = SEARCH.searchLocalIndex(index, { query: '检索 指南', scope: 'all', limit: 8 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].title).toBe('检索指南');
    expect(result.items[0].hitStart).toBe(0);
  });

  it('kind 过滤和 limit 同时生效，超出时标记 truncated', () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      url: `https://${i}.test`,
      title: `检索 ${i}`,
      time: i,
    }));
    const index = SEARCH.buildLocalSearchIndex({ history, bookmarks: [] });
    const result = SEARCH.searchLocalIndex(index, {
      query: '检索',
      scope: 'web',
      kind: 'history',
      limit: 8,
    });
    expect(result.items).toHaveLength(8);
    expect(result.items.every((x) => x.kind === 'history')).toBe(true);
    expect(result.truncated).toBe(true);
  });

  it('空查询按时间和书签优先排序，非 web scope 返回空结果', () => {
    const index = SEARCH.buildLocalSearchIndex({
      bookmarks: [{ url: 'https://bm.test', title: '书签', time: 1 }],
      history: [{ url: 'https://old.test', title: '旧记录', time: 2 }],
    });
    const web = SEARCH.searchLocalIndex(index, { query: '', scope: 'web', limit: 8 });
    expect(web.items[0].kind).toBe('bookmark');
    expect(
      SEARCH.searchLocalIndex(index, { query: '书签', scope: 'library', limit: 8 }).items,
    ).toEqual([]);
  });

  it('索引构建后查询不再读取原始对象字段', () => {
    let titleReads = 0;
    const entry = {
      url: 'https://once.test',
      get title() {
        titleReads += 1;
        return '只读取一次';
      },
      time: 1,
    };
    const index = SEARCH.buildLocalSearchIndex({ history: [entry], bookmarks: [] });
    expect(titleReads).toBe(1);
    for (let i = 0; i < 100; i += 1) {
      SEARCH.searchLocalIndex(index, { query: '只读取', scope: 'web', limit: 8 });
    }
    expect(titleReads).toBe(1);
  });

  it('5000 条历史的单次查询 P95 不高于 16ms', () => {
    const history = Array.from({ length: 5000 }, (_, i) => ({
      url: `https://site-${i}.test/page/${i}`,
      title: i % 10 === 0 ? `检索评估 ${i}` : `普通页面 ${i}`,
      time: i,
    }));
    const index = SEARCH.buildLocalSearchIndex({ history, bookmarks: [] });
    for (let i = 0; i < 10; i += 1) {
      SEARCH.searchLocalIndex(index, { query: '检索 评估', scope: 'web', limit: 8 });
    }
    const samples = [];
    for (let i = 0; i < 200; i += 1) {
      const start = performance.now();
      SEARCH.searchLocalIndex(index, { query: '检索 评估', scope: 'web', limit: 8 });
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    expect(samples[Math.floor(samples.length * 0.95)]).toBeLessThanOrEqual(16);
  });

  it('脏数据被忽略，不抛异常', () => {
    const index = SEARCH.buildLocalSearchIndex({
      history: [null as never, { title: '没有 URL' }],
      bookmarks: [{}],
    });
    expect(SEARCH.searchLocalIndex(index, { query: '', scope: 'web', limit: 8 }).items).toEqual([]);
  });
});

describe('跨源可解释排序', () => {
  it('相关度优先，但保留来源标签、来源分和命中原因', () => {
    const rows = SEARCH.rankCrossSource(
      [
        { type: 'bookmark', title: '无关书签', snippet: '', time: 1 },
        { type: 'conv', title: 'AI 里的检索任务', snippet: '会话正文', time: 2 },
        { type: 'library', title: '检索指南', snippet: '本地文献', time: 3 },
      ],
      { query: '检索' },
    );
    expect(rows.map((row) => row.type)).toEqual(['library', 'conv']);
    expect(rows[0].sourceScore).toBe(SEARCH.SOURCE_SCORES.library);
    expect(rows[0].why).toContain('标题相关');
    expect(rows[0].rankScore).toBeGreaterThan(rows[1].rankScore);
  });

  it('两字中文可在内容里命中，标题高亮位置缺省为 -1', () => {
    const rows = SEARCH.rankCrossSource(
      [{ type: 'note', title: '读书笔记', snippet: '讲全文检索', time: 1 }],
      { query: '检索' },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].why).toContain('内容相关');
    expect(rows[0].hitStart).toBe(-1);
  });

  it('不匹配项被丢弃，空查询保留最近条目', () => {
    expect(
      SEARCH.rankCrossSource([{ type: 'library', title: '无关', snippet: '' }], { query: '检索' }),
    ).toEqual([]);
    const empty = SEARCH.rankCrossSource(
      [{ type: 'conv', title: '上次任务', snippet: '', time: 1 }],
      { query: '' },
    );
    expect(empty).toHaveLength(1);
    expect(empty[0].why).toContain('来源：conv');
  });

  it('本地检索结果映射为统一 UI 行（含笔记锚点）', () => {
    const rows = SEARCH.mapLibrarySearchItems({
      ok: true,
      items: [
        {
          type: 'note',
          paperId: 'p1',
          noteId: 'n1',
          anchor: 'p1-b2-s3',
          title: '论文 A',
          snippet: '命中片段',
          why: ['正文/元数据命中：检索'],
          sourceScore: 0.85,
          at: 123,
        },
      ],
    });
    expect(rows[0]).toMatchObject({
      type: 'note',
      paperId: 'p1',
      noteId: 'n1',
      anchor: 'p1-b2-s3',
      time: 123,
    });
    expect(SEARCH.mapLibrarySearchItems({ ok: false })).toEqual([]);
  });
});
