import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupScholar } from '../electron/scholar/main-wire.mjs';

const CARD = {
  ok: true,
  identifier: { kind: 'doi', value: '10.1038/s41586-021-03819-2' },
  title: 'Attention Is All You Need',
  authors: ['Vaswani, Ashish'],
  year: 2017,
  venue: 'NeurIPS',
  citations: 100000,
  oaUrl: '',
  source: 'crossref',
  url: 'https://doi.org/10.1038/s41586-021-03819-2',
};

function makeHarness(dir: string, opts: any = {}) {
  const handlers = new Map<string, (event: any, arg: any) => Promise<any>>();
  const ipcMain = { handle: (name: string, fn: any) => handlers.set(name, fn) };
  const app = { getPath: () => dir };
  const api = setupScholar({
    ipcMain,
    app,
    proc: { env: {} },
    fetchImpl: async () => {
      throw new Error('offline');
    },
    assertTrustedSender: opts.trusted
      ? () => ({ ok: true })
      : () => ({ ok: false, error: 'untrusted sender' }),
    dialogImpl: opts.dialog || {},
  });
  const call = (name: string, arg: any = {}, event: any = {}) => handlers.get(name)!(event, arg);
  return { api, handlers, call, close: () => api.library.close() };
}

describe('S3 library IPC wiring', () => {
  let dir: string;
  const open: Array<() => void> = [];
  const harness = (opts: any = {}) => {
    const h = makeHarness(dir, opts);
    open.push(h.close);
    return h;
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'scholar-wire-'));
  });
  afterEach(() => {
    while (open.length) open.pop()!();
    rmSync(dir, { recursive: true, force: true });
  });

  it('写操作必须带精确 confirmId，否则拒绝', async () => {
    const { call } = harness({ trusted: true });
    const added = await call('library:add', { card: CARD });
    expect(added.ok).toBe(true);
    const id = added.paper.id;

    expect((await call('library:remove', { id })).code).toBe('CONFIRM_REQUIRED');
    expect((await call('library:remove', { id, confirmId: 'other' })).code).toBe(
      'CONFIRM_REQUIRED',
    );
    expect((await call('library:remove', { id, confirmId: id })).ok).toBe(true);
    expect((await call('library:list', {})).items).toHaveLength(0);
  });

  it('非可信 sender 的读写全部拒绝', async () => {
    const { call } = harness({ trusted: false });
    for (const name of ['library:list', 'library:add', 'library:remove', 'library:export']) {
      const result = await call(name, { card: CARD });
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/untrusted/);
    }
  });

  it('BibTeX 导出经对话框选绝对路径后落盘', async () => {
    const target = join(dir, 'library.bib');
    const { call } = harness({
      trusted: true,
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: target }) },
    });
    await call('library:add', { card: CARD });
    const result = await call('library:export', { format: 'bibtex' });
    expect(result.ok).toBe(true);
    expect(result.count).toBe(1);
    expect(readFileSync(target, 'utf8')).toContain('@article{');
  });

  it('导出路径穿越被拒绝，取消导出不写文件', async () => {
    const { call } = harness({
      trusted: true,
      dialog: {
        // 用字符串拼接保留 '..'；join/normalize 会提前消解，测不到守卫。
        showSaveDialog: async () => ({ canceled: false, filePath: dir + '/../escape.bib' }),
      },
    });
    await call('library:add', { card: CARD });
    const bad = await call('library:export', { format: 'bibtex' });
    expect(bad.ok).toBe(false);
    expect(bad.code).toBe('PATH_TRAVERSAL');

    const canceled = harness({
      trusted: true,
      dialog: { showSaveDialog: async () => ({ canceled: true }) },
    });
    expect((await canceled.call('library:export', { format: 'bibtex' })).canceled).toBe(true);
  });

  it('PDF 归档：取消对话框无副作用；选择本地 PDF 记 sha256', async () => {
    const pdfPath = join(dir, 'paper.pdf');
    writeFileSync(pdfPath, '%PDF-1.7\ntest\n');

    const cancel = harness({
      trusted: true,
      dialog: { showOpenDialog: async () => ({ canceled: true }) },
    });
    const added = await cancel.call('library:add', { card: CARD });
    expect((await cancel.call('library:attach-pdf', { id: added.paper.id })).canceled).toBe(true);

    const ok = harness({
      trusted: true,
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [pdfPath] }) },
    });
    const stored = await ok.call('library:add', { card: CARD });
    const attached = await ok.call('library:attach-pdf', { id: stored.paper.id });
    expect(attached.ok).toBe(true);
    expect(attached.file.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await ok.call('library:verify-files', {})).files[0].ok).toBe(true);
  });

  it('C3 .bib 导入：解析入库，重复标识符计入 duplicate', async () => {
    const bib = join(dir, 'in.bib');
    writeFileSync(
      bib,
      '@article{a, title={One}, doi={10.1/a}, year={2020}}\n@article{b, title={Two}, year={2021}}',
    );
    const { call } = harness({
      trusted: true,
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [bib] }) },
    });
    const first = await call('library:import-bib', {});
    expect(first).toMatchObject({ ok: true, total: 2, added: 2, duplicate: 0, failed: 0 });
    const second = await call('library:import-bib', {});
    expect(second).toMatchObject({ ok: true, added: 0, duplicate: 2 });
  });

  it('C3 合并走精确确认闸，标签与笔记取并集', async () => {
    const { call } = harness({ trusted: true });
    const a = await call('library:add', { card: CARD });
    const b = await call('library:add', {
      card: { ...CARD, identifier: { kind: 'arxiv', value: '1706.03762' } },
    });
    await call('library:tag-add', { id: a.paper.id, tag: 'keep' });
    await call('library:tag-add', { id: b.paper.id, tag: 'extra' });
    await call('library:note-add', { id: b.paper.id, text: '来自副记录', anchor: 'p1-b1-s1' });
    const denied = await call('library:merge', {
      primaryId: a.paper.id,
      duplicateIds: [b.paper.id],
    });
    expect(denied.code).toBe('CONFIRM_REQUIRED');
    const ok = await call('library:merge', {
      primaryId: a.paper.id,
      duplicateIds: [b.paper.id],
      confirmId: a.paper.id,
    });
    expect(ok.ok).toBe(true);
    expect(ok.merged).toBe(1);
    expect(ok.paper.tags).toEqual(['extra', 'keep']);
    expect(ok.paper.notes[0]).toMatchObject({ text: '来自副记录', anchor: 'p1-b1-s1' });
    expect(await call('library:duplicates', {})).toMatchObject({ ok: true, groups: [] });
  });

  it('空库导出明确失败，不写占位文件', async () => {
    const { call } = harness({ trusted: true });
    expect((await call('library:export', { format: 'bibtex' })).code).toBe('EMPTY_LIBRARY');
  });
});
