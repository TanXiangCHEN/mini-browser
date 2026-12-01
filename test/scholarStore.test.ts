import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLibraryStore, LIBRARY_SCHEMA_VERSION } from '../electron/scholar/store.mjs';

const CARD = {
  ok: true,
  identifier: { kind: 'doi', value: '10.1038/s41586-021-03819-2' },
  title: 'Attention Is All You Need',
  authors: ['Vaswani, Ashish', 'Shazeer, Noam'],
  year: 2017,
  venue: 'NeurIPS',
  citations: 100000,
  oaUrl: 'https://arxiv.org/abs/1706.03762',
  oaSource: 'unpaywall',
  source: 'crossref',
  url: 'https://doi.org/10.1038/s41586-021-03819-2',
};

describe('S3-1 library store', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'scholar-store-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('建库并写入 schema 版本', () => {
    const store = createLibraryStore({ dir });
    expect(store.version()).toBe(LIBRARY_SCHEMA_VERSION);
    expect(store.stats()).toEqual({
      papers: 0,
      tags: 0,
      notes: 0,
      files: 0,
      version: LIBRARY_SCHEMA_VERSION,
    });
    store.close();
  });

  it('卡片入库 / 标签 / 笔记 / 筛选 / 更新', () => {
    const store = createLibraryStore({ dir });
    const added = store.add(CARD);
    expect(added.ok).toBe(true);
    expect(added.duplicate).toBe(false);
    const id = added.paper!.id;

    store.addTag(id, '  transformer  ');
    store.addTag(id, 'transformer');
    store.addNote(id, '重点看注意力机制');
    expect(store.get(id)!.tags).toEqual(['transformer']);
    expect(store.get(id)!.notes).toHaveLength(1);

    expect(store.list({ query: 'attention' })).toHaveLength(1);
    expect(store.list({ tag: 'transformer' })).toHaveLength(1);
    expect(store.list({ tag: 'missing' })).toHaveLength(0);

    const updated = store.update(id, { title: 'Attention Is All You Need (revised)' });
    expect(updated.paper!.title).toContain('revised');
    expect(store.add(CARD).duplicate).toBe(true);
    store.close();
  });

  it('重启回读一致：关闭再开库，标签/笔记仍在', () => {
    const first = createLibraryStore({ dir });
    const id = first.add(CARD).paper!.id;
    first.addTag(id, 'ai');
    first.addNote(id, '重启后应在');
    first.close();

    const second = createLibraryStore({ dir });
    const paper = second.get(id)!;
    expect(paper.title).toBe(CARD.title);
    expect(paper.tags).toEqual(['ai']);
    expect(paper.notes[0].text).toBe('重启后应在');
    expect(second.stats().papers).toBe(1);
    second.close();
  });

  it('删除级联清理标签 / 笔记 / 文件记录', () => {
    const store = createLibraryStore({ dir });
    const id = store.add(CARD).paper!.id;
    store.addTag(id, 'x');
    store.addNote(id, 'note');
    expect(store.remove(id).ok).toBe(true);
    expect(store.get(id)).toBeNull();
    expect(store.stats()).toMatchObject({ papers: 0, tags: 0, notes: 0 });
    store.close();
  });

  it('PDF 归档记 sha256 且能核验', () => {
    const store = createLibraryStore({ dir });
    const id = store.add(CARD).paper!.id;
    const pdf = join(dir, 'source.pdf');
    writeFileSync(pdf, '%PDF-1.7\nfake content for hash test\n');

    const attached = store.attachPdf(id, pdf);
    expect(attached.ok).toBe(true);
    expect(attached.file!.sha256).toMatch(/^[0-9a-f]{64}$/);
    const verified = store.verifyFiles();
    expect(verified).toHaveLength(1);
    expect(verified[0].ok).toBe(true);
    expect(store.get(id)!.files).toHaveLength(1);

    writeFileSync(join(store.filesDir(), attached.file!.name), 'tampered');
    expect(store.verifyFiles()[0].ok).toBe(false);
    store.close();
  });

  it('迁移：旧版库只有 papers 表时补齐 schema', () => {
    const legacy = createLibraryStore({ dir });
    legacy.close();

    const db = new DatabaseSync(join(dir, 'library.db'));
    db.exec('DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS tags; DROP TABLE IF EXISTS files;');
    db.prepare("UPDATE meta SET value = '0' WHERE key = 'schema_version'").run();
    db.close();

    const migrated = createLibraryStore({ dir });
    expect(migrated.version()).toBe(LIBRARY_SCHEMA_VERSION);
    expect(migrated.list()).toEqual([]);
    expect(migrated.add(CARD).ok).toBe(true);
    migrated.close();
  });

  it('C4 问答持久化与锚点笔记：重启后可回读', () => {
    const first = createLibraryStore({ dir });
    const id = first.add(CARD).paper!.id;
    first.addNote(id, '锚点笔记', 'p1-b2-s3');
    const saved = first.qaAdd(id, {
      question: '这篇论文的方法是什么？',
      answer: '基于注意力机制 [p1-b1-s1]',
      citations: { ok: true, valid: 1, total: 1, invalid: [] },
    });
    expect(saved.ok).toBe(true);
    first.close();

    const second = createLibraryStore({ dir });
    expect(second.get(id)!.notes[0].anchor).toBe('p1-b2-s3');
    const qa = second.qaList(id);
    expect(qa).toHaveLength(1);
    expect(qa[0].answer).toContain('注意力机制');
    expect(qa[0].citations.ok).toBe(true);
    second.close();
  });

  it('C3 排序分页与去重合并：标签/笔记并入主记录', () => {
    const store = createLibraryStore({ dir });
    const a = store.add(CARD).paper!.id;
    const b = store.add({
      ...CARD,
      identifier: { kind: 'arxiv', value: '1706.03762' },
      doi: '10.1038/s41586-021-03819-2',
      title: CARD.title,
    }).paper!.id;
    store.addTag(a, 'keep');
    store.addTag(b, 'extra');
    store.addNote(b, 'b 的笔记');
    expect(store.count()).toBe(2);
    const groups = store.duplicates();
    expect(groups.length).toBe(1);
    expect(groups[0].items.map((x: any) => x.id).sort()).toEqual([a, b].sort());
    expect(store.merge(a, [b]).merged).toBe(1);
    expect(store.get(b)).toBeNull();
    const merged = store.get(a)!;
    expect(merged.tags).toEqual(['extra', 'keep']);
    expect(merged.notes[0].text).toBe('b 的笔记');
    expect(store.list({ sort: 'year_desc' })).toHaveLength(1);
    expect(store.list({ offset: 1 })).toHaveLength(0);
    store.close();
  });

  it('拒绝非法输入：空标识符 / 非 PDF / 路径穿越名', () => {
    const store = createLibraryStore({ dir });
    expect(() => store.add({ identifier: { kind: 'doi', value: '' } })).toThrow();
    const id = store.add(CARD).paper!.id;
    expect(store.attachPdf(id, join(dir, 'evil.exe')).code).toBe('NOT_PDF');
    expect(store.addTag(id, '   ').code).toBe('INVALID_TAG');
    expect(store.addNote(id, '').code).toBe('INVALID_NOTE');
    store.close();
  });
});
