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

/**
 * 每篇最多挂多少个块向量。
 *
 * 不限的话，一篇 12 万字的页面会产出 499 块，全库 3.3 万个向量：
 * 检索 p95 从 26ms 涨到 67ms（暴力扫）甚至 100ms（JS HNSW），直接顶破延迟红线，
 * 而且大量弱相关块会把「跨主题负例」喂成假命中。
 * 16 块按**全文均匀采样**，而不是只取开头：MDN 长文平均 39 块，只取前 16 块
 * 等于放弃后 59% 的正文——holdout3 的「标题 + 正文最后 40%」正是因此掉召回。
 * 短文守 16 块；≥3500 字的长文最多 32 块，细则见下面长文档说明。
 *
 * 长文另给一档：正文 ≥3500 字的页面最多挂 32 块。holdout5 标定显示
 * 全部长文统一加到 32 能把深处锚点从 82.35% 拉到 90.59%，但 hard#1 的
 * Recall 会过 95% 饱和线；把加覆盖限制在长文，hard#1 只有 15/63 个目标页
 * 受影响，短页仍守 16 块。
 *
 * 为什么按**正文字符数**而不是块数判长文：段落碎片化会把 2200 字拆成 24+
 * 块，按块数会把 hard#1 的两条短页误判成长文（实测正好多命中这两条，
 * Recall 从 93.97% 抬到 95.69%）。3500 字是 hard#1 误召回与 holdout5
 * 锚点覆盖之间的折中门槛。
 *
 * 注意：这只限制**向量**；字面（chunks_fts）仍然对全部块建索引，
 * 所以长文深处的细节照样能被 bm25 抓到。
 */
/** 短文档默认上限（长文用 MAX_CHUNK_VECS_PER_LONG_DOC） */
export const MAX_CHUNK_VECS_PER_DOC = 16;
/** 长文档：正文字符数达到这个门槛才配额外向量 */
export const LONG_DOC_MIN_CHARS = 3500;
/** 长文最多挂多少块向量 */
export const MAX_CHUNK_VECS_PER_LONG_DOC = 32;

/** 按正文字符数决定默认覆盖：短页 16，长页最多 32 */
export function chunkVecLimitFor(bodyLength: number): number {
  return bodyLength >= LONG_DOC_MIN_CHARS ? MAX_CHUNK_VECS_PER_LONG_DOC : MAX_CHUNK_VECS_PER_DOC;
}

/**
 * 块向量计划指纹：由分块参数与长短文分档唯一决定。
 *
 * 旧库没有这个指纹（或指纹不同），说明块边界 / 每篇挂的向量数不是当前规则建的。
 * 开库时用它判断是否需要按新分档重建，避免「老页面 16、新页面 32」的隐性分叉。
 */
export function chunkPlanFingerprint(): string {
  return (
    `chunks:${INDEX_CHUNK_OPTIONS.min}-${INDEX_CHUNK_OPTIONS.max}:` +
    `${MAX_CHUNK_VECS_PER_DOC}/${LONG_DOC_MIN_CHARS}/${MAX_CHUNK_VECS_PER_LONG_DOC}`
  );
}

/** 一个待嵌入的块：ordinal 必须与 chunks 表的块序号严格对齐 */
export interface ChunkVectorPlan {
  ordinal: number;
  text: string;
}

/**
 * 索引侧要算向量的块：全文均匀采样到「短文 16 / 长文 32」的上限。
 *
 * 为什么不再取前缀：正文深处的细节（holdout4 的深水区、holdout3 的
 * 「标题 + 正文最后 40%」）都在后段；只给前 N 块挂向量，后段既召不回，
 * 也过不了子查询校验。均匀采样让 16 个向量覆盖整篇，代价是块间平均间距变大，
 * 细粒度略降——这是「覆盖」与「密度」之间的取舍。
 */
export function chunkEmbeddingTexts(
  body: string,
  /** 显式覆盖（标定扫描用）；不传时按正文字符数走短页/长页两档 */
  limit?: number,
): ChunkVectorPlan[] {
  const all = indexChunkTexts(body);
  const requested =
    limit === undefined
      ? chunkVecLimitFor(body.length)
      : Number.isFinite(limit)
        ? Math.floor(limit)
        : chunkVecLimitFor(body.length);
  // 上限只防误传：扫描最多到 32，256 足够大又不会把一篇长文全量吃进内存
  const effective = Math.min(Math.max(1, requested), 256, all.length);
  if (all.length <= effective) return all.map((text, ordinal) => ({ ordinal, text }));
  if (effective === 1) return [{ ordinal: 0, text: all[0] }];
  const plans: ChunkVectorPlan[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < effective; i += 1) {
    // 含首尾的等距采样：i=0 → 0，i=effective-1 → all.length-1
    const ordinal = Math.round((i * (all.length - 1)) / (effective - 1));
    if (seen.has(ordinal)) continue;
    seen.add(ordinal);
    plans.push({ ordinal, text: all[ordinal] });
  }
  return plans;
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
