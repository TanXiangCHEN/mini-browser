import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPdfExtractor, humanizePdfError } from '../electron/scholar/pdfExtract.mjs';

const FIXTURE = join(process.cwd(), 'test/fixtures/s4-paper.pdf');
const loadPdfjs = () => import('../electron/scholar/vendor/pdf.mjs');

describe('S4-0 PDF 文本抽取（vendor pdf.js 真跑）', () => {
  it('两页 PDF 抽出带页码锚点的文本', async () => {
    const x = createPdfExtractor({ loadPdfjs });
    const r = await x.extract(FIXTURE);
    expect(r.ok).toBe(true);
    expect(r.stats?.pages).toBe(2);
    expect(r.anchors!.length).toBeGreaterThanOrEqual(4);
    expect(r.anchors!.every((a) => /^p\d+-b\d+-s\d+$/.test(a.id))).toBe(true);
    expect(r.text).toContain('[p1-b1-s1]');
    expect(r.text).toContain('Transformer');
    expect(r.text).toContain('[p2-b1-s1]');
  });

  it('同一 PDF 两次抽取锚点一致（稳定引用）', async () => {
    const x = createPdfExtractor({ loadPdfjs });
    const a = await x.extract(FIXTURE);
    const b = await x.extract(FIXTURE);
    expect(a.anchors!.map((v) => v.id + v.text)).toEqual(b.anchors!.map((v) => v.id + v.text));
  });

  it('分块保留全部锚点，不改写句子', async () => {
    const x = createPdfExtractor({ loadPdfjs });
    const r = await x.extract(FIXTURE);
    const chunks = x.chunk(r, { maxChars: 120 });
    expect(chunks.length).toBeGreaterThan(1);
    const joined = chunks.map((c) => c.text).join('');
    for (const a of r.anchors!) {
      expect(joined).toContain(`[${a.id}] ${a.text}`);
    }
  });

  it('无文本 / 损坏 / 超大文件三态明确失败，不硬造', async () => {
    const dir = mkdtempSync(join(tmpdir(), 's4-pdf-'));
    try {
      const blank = join(dir, 'blank.pdf');
      writeFileSync(blank, '%PDF-1.4\n%%EOF\n');
      const x = createPdfExtractor({ loadPdfjs });
      const r0 = await x.extract(blank);
      expect(r0.ok).toBe(false);
      expect(['no-text', 'invalid']).toContain(r0.reason);
      expect(r0.message).toBeTruthy();
      expect(humanizePdfError('no-text')).toContain('扫描件');

      const missing = join(dir, 'none.pdf');
      const r1 = await x.extract(missing);
      expect(r1.reason).toBe('not-found');

      const r2 = await x.extract(FIXTURE, { maxPages: 0 });
      expect(r2.ok).toBe(true);
      expect(r2.stats!.pages).toBe(2);

      const fake = {
        statSync: () => ({ isFile: () => true, size: 70 * 1024 * 1024 }),
        readFileSync: () => readFileSync(FIXTURE),
      };
      const r3 = createPdfExtractor({ loadPdfjs, fs: fake }).extract(FIXTURE);
      expect((await r3).reason).toBe('too-large');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('pdf.js 加载失败返回 engine-missing（不把错误抛给 UI）', async () => {
    const x = createPdfExtractor({
      loadPdfjs: async () => {
        throw new Error('boom');
      },
    });
    const r = await x.extract(FIXTURE);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('engine-missing');
  });
});
