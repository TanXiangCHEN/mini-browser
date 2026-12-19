import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLibraryStore } from '../electron/scholar/store.mjs';

const dirs: string[] = [];
const closers: Array<() => void> = [];
function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'mb-library-search-'));
  dirs.push(dir);
  const store = createLibraryStore({ dir });
  closers.push(() => store.close());
  const added = store.add({
    identifier: { kind: 'doi', value: '10.1000/task9' },
    title: '本地检索系统研究',
    authors: ['张三'],
    year: 2026,
    venue: '测试会议',
    note: '论文摘要里也有检索关键词',
  });
  if (!added?.paper?.id) throw new Error('seed paper failed');
  store.addNote(added.paper.id, '这条笔记讲全文检索与锚点 p1-b2-s3', 'p1-b2-s3');
  return { store, paperId: String(added.paper.id) };
}

afterEach(() => {
  while (closers.length) closers.pop()?.();
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('本地资料全文检索（Task 9）', () => {
  it('默认只搜论文，显式 includeNotes 才返回笔记正文与锚点', () => {
    const { store } = makeStore();
    const papers = store.searchLibrary({ query: '检索' });
    expect(papers.ok).toBe(true);
    expect(papers.items.every((item: { type: string }) => item.type === 'library')).toBe(true);

    const all = store.searchLibrary({ query: '检索', includeNotes: true });
    const note = all.items.find((item: { type: string }) => item.type === 'note');
    expect(note!).toMatchObject({ paperId: expect.any(String), anchor: 'p1-b2-s3' });
    expect(String(note!.snippet)).toContain('全文检索');
    expect(note!.why).toContain('正文/元数据命中：检索');
    expect(note!.sourceScore).toBeLessThan(1);
  });

  it('两字中文不走 FTS 前缀也能命中，命中原因可解释', () => {
    const { store } = makeStore();
    const result = store.searchLibrary({ query: '全文检索', includeNotes: true });
    const note = result.items.find((item: { type: string }) => item.type === 'note');
    expect(note).toBeTruthy();
    expect(note!.why.some((value: string) => value.includes('全文检索'))).toBe(true);
  });

  it('删除笔记后索引不再返回该笔记', () => {
    const { store, paperId } = makeStore();
    const before = store.searchLibrary({ query: '检索', includeNotes: true });
    const note = before.items.find((item: { type: string }) => item.type === 'note');
    expect(note).toBeTruthy();
    store.removeNote(paperId, note!.noteId);
    const after = store.searchLibrary({ query: '检索', includeNotes: true });
    expect(after.items.some((item: { type: string }) => item.type === 'note')).toBe(false);
  });

  it('空查询 fail-closed，limit 被限制在白名单范围', () => {
    const { store } = makeStore();
    const empty = store.searchLibrary({ query: '   ' });
    expect(empty).toMatchObject({ ok: false, code: 'EMPTY_QUERY' });
    const limited = store.searchLibrary({ query: '检索', limit: 9999 });
    expect(limited.items.length).toBeLessThanOrEqual(50);
  });

  it('论文元数据仍可检索，不依赖笔记开关', () => {
    const { store } = makeStore();
    const result = store.searchLibrary({ query: '10.1000/task9' });
    expect(result.items[0].title).toBe('本地检索系统研究');
  });
});
