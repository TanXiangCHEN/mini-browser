/**
 * 正文分块（索引侧与评估共用）。
 *
 * 规则：
 * - 标题行（Markdown `#` ~ `######`）单独作为一段，并且总是开始新的块；
 * - 没有标题时按「空行分隔的段落」切段；
 * - 单块目标 200–300 字：段落里放得下就合并，超过上限按句子（。！？；等）再切，
 *   句子仍然超长时按 300 字硬切；
 * - 块之间不重叠，且偏移来自原始正文，保证 `body.slice(start, end) === text`
 *   （仅裁掉块首尾的空白字符）。
 */

export interface BodyChunk {
  /** 等于 body.slice(start, end) */
  text: string;
  /** 块在原文中的起始偏移（含） */
  start: number;
  /** 块在原文中的结束偏移（不含） */
  end: number;
}

export interface ChunkOptions {
  /** 目标最小长度（默认 200） */
  min?: number;
  /** 单块硬上限（默认 300） */
  max?: number;
}

const DEFAULT_MIN = 200;
const DEFAULT_MAX = 300;

/**
 * 索引侧分块参数：**块长收到 120 字**。
 *
 * 为什么不是默认的 200–300：嵌入模型在 `demo/embed.ts` 里设了 `MAX_LENGTH = 128`，
 * 而中文 1 字 ≈ 1 token。200–300 字的块喂进去会被 tokenizer 截尾，
 * 块的后半段对向量不可见——「正文深处的细节搜不到」有一半是这么来的。
 * 收到 120 字，一块 = 一个完整语义单元，截断这件事就不发生了（留 8 token 给标点/代码符号）。
 *
 * 索引写入（persistentStore）与主线程算块向量（persistentIndex / eval）必须用同一份参数，
 * 否则「算的文本」和「存的块」会错位，所以这里只留一个常量。
 */
export const INDEX_CHUNK_OPTIONS: ChunkOptions = { min: 120, max: 120 };

/** 索引侧正文 → 待嵌入的块文本（顺序与 chunks 表的 ordinal 严格对应） */
export function indexChunkTexts(body: string): string[] {
  return chunkBody(body, INDEX_CHUNK_OPTIONS).map((chunk) => chunk.text);
}

interface Span {
  start: number;
  end: number;
}

interface Segment extends Span {
  /** 标题行会强制开启新块 */
  heading: boolean;
}

function isBlank(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\u3000';
}

function trimSpan(body: string, span: Span): Span {
  let { start, end } = span;
  while (start < end && isBlank(body[start])) start += 1;
  while (end > start && isBlank(body[end - 1])) end -= 1;
  return { start, end };
}

/** 标题行 / 空行分隔的段落 → 候选段（偏移始终对应原文） */
function segmentsOf(body: string): Segment[] {
  const out: Segment[] = [];
  let paragraph: Span | null = null;

  const flushParagraph = (): void => {
    if (!paragraph) return;
    const trimmed = trimSpan(body, paragraph);
    if (trimmed.end > trimmed.start) out.push({ ...trimmed, heading: false });
    paragraph = null;
  };

  let lineStart = 0;
  for (;;) {
    const nl = body.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? body.length : nl;
    const line = body.slice(lineStart, lineEnd);
    const heading = /^#{1,6}\s+\S/.test(line);

    if (heading) {
      flushParagraph();
      const trimmed = trimSpan(body, { start: lineStart, end: lineEnd });
      if (trimmed.end > trimmed.start) out.push({ ...trimmed, heading: true });
    } else if (line.trim() === '') {
      flushParagraph();
    } else if (paragraph) {
      paragraph.end = lineEnd;
    } else {
      paragraph = { start: lineStart, end: lineEnd };
    }

    if (nl === -1) break;
    lineStart = nl + 1;
  }
  flushParagraph();
  return out;
}

const SENTENCE_END = new Set(['。', '！', '？', '；', '…', '!', '?', ';', '\n']);

/** 长段按句末标点切成句子（不丢标点，偏移仍对应原文） */
function sentenceSpans(body: string, span: Span): Span[] {
  const out: Span[] = [];
  let start = span.start;
  for (let i = span.start; i < span.end; i += 1) {
    if (!SENTENCE_END.has(body[i])) continue;
    let end = i + 1;
    // 连着的句末符号 / 右引号跟随前一句
    while (
      end < span.end &&
      (SENTENCE_END.has(body[end]) ||
        body[end] === '」' ||
        body[end] === '”' ||
        body[end] === '"' ||
        body[end] === '’')
    ) {
      end += 1;
    }
    const trimmed = trimSpan(body, { start, end });
    if (trimmed.end > trimmed.start) out.push(trimmed);
    start = end;
    i = end - 1;
  }
  const tail = trimSpan(body, { start, end: span.end });
  if (tail.end > tail.start) out.push(tail);
  return out;
}

/** 把已经不超过 max 的段按顺序打包成块；标题段之前强制换块 */
function packSpans(body: string, spans: readonly Segment[], min: number, max: number): Span[] {
  const out: Span[] = [];
  let current: Span | null = null;

  const flush = (): void => {
    if (!current) return;
    const trimmed = trimSpan(body, current);
    if (trimmed.end > trimmed.start) out.push(trimmed);
    current = null;
  };

  for (const span of spans) {
    const piece = trimSpan(body, span);
    if (piece.end <= piece.start) continue;
    if (span.heading) flush();

    if (!current) {
      current = { ...piece };
      continue;
    }
    const merged: Span = { start: current.start, end: piece.end };
    if (merged.end - merged.start <= max) {
      current = merged;
      continue;
    }
    // 合并不下：当前块已达到目标长度就收尾，否则也收尾（下一块从新段开始）
    if (current.end - current.start >= min) {
      flush();
      current = { ...piece };
      continue;
    }
    flush();
    current = { ...piece };
  }
  flush();
  return out;
}

/** 超长段先按句子切，句子仍超长就按 max 硬切 */
function expandLongSegments(body: string, segments: readonly Segment[], max: number): Segment[] {
  const ready: Segment[] = [];
  for (const segment of segments) {
    if (segment.end - segment.start <= max) {
      ready.push(segment);
      continue;
    }
    const parts: Segment[] = [];
    for (const sentence of sentenceSpans(body, segment)) {
      if (sentence.end - sentence.start <= max) {
        parts.push({ ...sentence, heading: false });
        continue;
      }
      for (let start = sentence.start; start < sentence.end; start += max) {
        const piece = trimSpan(body, {
          start,
          end: Math.min(start + max, sentence.end),
        });
        if (piece.end > piece.start) {
          parts.push({ ...piece, heading: false });
        }
      }
    }
    // 标题语义只保留在拆分后的第一段
    if (parts.length > 0 && segment.heading) parts[0].heading = true;
    ready.push(...parts);
  }
  return ready;
}

/**
 * 正文 → 分块列表。空正文返回 []；
 * 每块 `text` 与 `body.slice(start, end)` 完全一致。
 */
export function chunkBody(body: string, opts: ChunkOptions = {}): BodyChunk[] {
  const text = typeof body === 'string' ? body : '';
  const min = Math.max(1, Math.floor(opts.min ?? DEFAULT_MIN));
  const max = Math.max(min, Math.floor(opts.max ?? DEFAULT_MAX));
  if (text.trim() === '') return [];

  const segments = segmentsOf(text);
  if (segments.length === 0) return [];

  const ready = expandLongSegments(text, segments, max);
  const spans = packSpans(text, ready, min, max);
  return spans.map((span) => ({
    text: text.slice(span.start, span.end),
    start: span.start,
    end: span.end,
  }));
}
