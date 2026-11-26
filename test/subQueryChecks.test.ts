import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PersistentStore } from '../src/recall/persistentStore';

const dirs: string[] = [];

function makeStore(): PersistentStore {
  const dir = mkdtempSync(join(tmpdir(), 'subquery-checks-'));
  dirs.push(dir);
  const store = new PersistentStore(join(dir, 'index.db'));
  store.upsert([
    {
      id: 'a',
      url: 'https://a.example.com/',
      title: 'alpha beta',
      body: 'alpha beta gamma',
      embedding: [1, 0],
    },
    {
      id: 'b',
      url: 'https://b.example.com/',
      title: 'delta epsilon',
      body: 'delta epsilon zeta',
      embedding: [0, 1],
    },
  ]);
  store.flush();
  return store;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop() as string;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 句柄占用时不阻塞测试
    }
  }
});

describe('子查询校验（checks）', () => {
  it('不带 checks 时按余弦返回候选', () => {
    const store = makeStore();
    const hits = store.searchVec([1, 0], 8, undefined, 0.1);
    expect(hits.map((h) => h.id)).toEqual(['https://a.example.com/']);
  });

  it('两半证据都在同一篇时才保留：A 页只有半句时被挡掉', () => {
    const store = makeStore();
    // 查询接近 A（余弦 1），但第二半只匹配 B → A 不满足合取
    const hits = store.searchVec([1, 0], 8, undefined, 0.1, [
      { vector: [1, 0], minScore: 0.9 },
      { vector: [0, 1], minScore: 0.9 },
    ]);
    expect(hits).toEqual([]);
  });

  it('两半都匹配同一篇时保留', () => {
    const store = makeStore();
    const hits = store.searchVec([1, 0], 8, undefined, 0.1, [
      { vector: [1, 0], minScore: 0.9 },
      { vector: [1, 0], minScore: 0.9 },
    ]);
    expect(hits.map((h) => h.id)).toEqual(['https://a.example.com/']);
  });

  it('短半句向量不够时，标题字面可作证据（holdout3 标题 + 正文深处）', () => {
    const store = makeStore();
    // 向量完全不匹配 A，但半句 "alpha beta" 正是 A 的标题
    const hits = store.searchVec([1, 0], 8, undefined, 0.1, [
      { vector: [0, 1], minScore: 0.9, text: 'alpha beta' },
    ]);
    expect(hits.map((h) => h.id)).toEqual(['https://a.example.com/']);
  });

  it('长半句不走标题字面兜底：避免正文通用词放松合取', () => {
    const store = makeStore();
    const longText = 'alpha beta gamma and a much longer tail that is not the title';
    const hits = store.searchVec([1, 0], 8, undefined, 0.1, [
      { vector: [0, 1], minScore: 0.9, text: longText },
    ]);
    expect(hits).toEqual([]);
  });
});
