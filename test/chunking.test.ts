import { describe, expect, it } from 'vitest';
import {
  chunkBody,
  chunkEmbeddingTexts,
  indexChunkTexts,
  LONG_DOC_MIN_CHARS,
  MAX_CHUNK_VECS_PER_DOC,
  MAX_CHUNK_VECS_PER_LONG_DOC,
} from '../src/recall/chunking';

function assertSlices(body: string, chunks: ReturnType<typeof chunkBody>): void {
  for (const chunk of chunks) {
    expect(body.slice(chunk.start, chunk.end)).toBe(chunk.text);
    expect(chunk.text.length).toBeGreaterThan(0);
    expect(chunk.end).toBeGreaterThan(chunk.start);
  }
  for (let i = 1; i < chunks.length; i += 1) {
    // 块间不重叠，且块间空隙只允许是空白字符
    expect(chunks[i].start).toBeGreaterThanOrEqual(chunks[i - 1].end);
    expect(chunks[i].start).toBeGreaterThan(chunks[i - 1].start);
    const gap = body.slice(chunks[i - 1].end, chunks[i].start);
    expect(gap.trim()).toBe('');
  }
}

const sentence = (i: number): string => `第${i}句用来验证分块长度与偏移是否正确。`;

describe('正文分块', () => {
  it('无标题时按段落合并，块长落在 200–300 字', () => {
    const body = Array.from({ length: 24 }, (_, i) => sentence(i)).join('');
    const chunks = chunkBody(body, { min: 200, max: 300 });

    assertSlices(body, chunks);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(300);
    }
    // 除最后一块外，其余块都应达到目标下限
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.text.length).toBeGreaterThanOrEqual(200);
    }
  });

  it('标题行强制开启新块，且标题本身保留在块内', () => {
    const p1 = Array.from({ length: 10 }, (_, i) => sentence(i)).join('');
    const p2 = Array.from({ length: 10 }, (_, i) => sentence(i + 10)).join('');
    const heading1 = '# 第一章';
    const heading2 = '## 第二章';
    const body = `${heading1}\n\n${p1}\n\n${heading2}\n\n${p2}`;
    const chunks = chunkBody(body, { min: 200, max: 300 });

    assertSlices(body, chunks);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const startOf = (text: string): number => body.indexOf(text);
    for (const heading of [heading1, heading2]) {
      const offset = startOf(heading);
      expect(chunks.some((c) => c.start === offset)).toBe(true);
      expect(chunks.some((c) => c.text.startsWith(heading))).toBe(true);
    }
  });

  it('超长无标点段落按 300 字硬切，且不重叠', () => {
    const body = '甲'.repeat(900);
    const chunks = chunkBody(body, { min: 200, max: 300 });

    assertSlices(body, chunks);
    expect(chunks.map((c) => c.text.length)).toEqual([300, 300, 300]);
    expect(chunks.map((c) => c.start)).toEqual([0, 300, 600]);
  });

  it('超长段落优先按句末标点切分，右引号跟随前一句', () => {
    const long = `${'乙'.repeat(288)}。”` + `第${0}句补充说明。`.repeat(6);
    const body = long;
    const chunks = chunkBody(body, { min: 200, max: 300 });

    assertSlices(body, chunks);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(300);
    }
    expect(chunks[0].text).toContain('。”');
  });

  it('空正文 / 纯空白正文返回空数组', () => {
    expect(chunkBody('')).toEqual([]);
    expect(chunkBody('   \n\t\u3000 ')).toEqual([]);
  });
});

describe('块向量采样', () => {
  it('短正文全量返回，ordinal 与块序号严格对齐', () => {
    const body = Array.from({ length: 6 }, (_, i) => sentence(i)).join('');
    const chunks = indexChunkTexts(body);
    const plan = chunkEmbeddingTexts(body);
    expect(plan.length).toBe(chunks.length);
    for (let i = 0; i < plan.length; i += 1) {
      expect(plan[i].ordinal).toBe(i);
      expect(plan[i].text).toBe(chunks[i]);
    }
  });

  it('长正文均匀采样，含首尾且不超过上限', () => {
    // 120 句 ≈ 21 块（120 字块长），超过 16 块上限
    const body = Array.from({ length: 120 }, (_, i) => sentence(i)).join('');
    const chunks = indexChunkTexts(body);
    expect(chunks.length).toBeGreaterThan(MAX_CHUNK_VECS_PER_DOC);

    const plan = chunkEmbeddingTexts(body);
    expect(plan.length).toBe(MAX_CHUNK_VECS_PER_DOC);
    expect(plan[0].ordinal).toBe(0);
    expect(plan[plan.length - 1].ordinal).toBe(chunks.length - 1);
    // 覆盖全文：第一个采样之后的最后一个采样必须落在后半段
    expect(plan[plan.length - 1].ordinal).toBeGreaterThan(chunks.length / 2);
    // ordinal 严格递增，且每个都对应真实块
    for (let i = 1; i < plan.length; i += 1) {
      expect(plan[i].ordinal).toBeGreaterThan(plan[i - 1].ordinal);
    }
    for (const item of plan) {
      expect(item.text).toBe(chunks[item.ordinal]);
    }
  });

  it('长文自动升到长文档位，短文仍守 16 块', () => {
    const shortBody = Array.from({ length: 120 }, (_, i) => sentence(i)).join('');
    expect(shortBody.length).toBeLessThan(LONG_DOC_MIN_CHARS);
    expect(chunkEmbeddingTexts(shortBody)).toHaveLength(MAX_CHUNK_VECS_PER_DOC);

    const longBody = Array.from({ length: 300 }, (_, i) => sentence(i)).join('');
    const longChunks = indexChunkTexts(longBody);
    expect(longChunks.length).toBeGreaterThanOrEqual(MAX_CHUNK_VECS_PER_LONG_DOC);
    const plan = chunkEmbeddingTexts(longBody);
    expect(plan).toHaveLength(MAX_CHUNK_VECS_PER_LONG_DOC);
    expect(plan[0].ordinal).toBe(0);
    expect(plan[plan.length - 1].ordinal).toBe(longChunks.length - 1);
    for (let i = 1; i < plan.length; i += 1) {
      expect(plan[i].ordinal).toBeGreaterThan(plan[i - 1].ordinal);
    }
    for (const item of plan) {
      expect(item.text).toBe(longChunks[item.ordinal]);
    }
  });

  it('显式 limit 覆盖长短文分档（标定扫描用）', () => {
    const body = Array.from({ length: 300 }, (_, i) => sentence(i)).join('');
    const chunks = indexChunkTexts(body);
    const plan = chunkEmbeddingTexts(body, 20);
    expect(plan).toHaveLength(20);
    expect(plan[0].ordinal).toBe(0);
    expect(plan[plan.length - 1].ordinal).toBe(chunks.length - 1);
  });
});
