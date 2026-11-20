import Database from "better-sqlite3";
import type {
  RecallCandidate,
  RecallChannel,
  RecallSearchContext,
} from "./types";

export interface FtsDocument {
  id: string;
  url: string;
  title: string;
  body?: string;
}

export interface FtsIndexOptions {
  dbPath?: string;
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const WORD_RE = /\p{L}|\p{N}/u;

function isCjk(ch: string): boolean {
  return CJK_RE.test(ch);
}

/**
 * 把文本切成「连续文字体系段」的 token 序列：
 * - CJK 段 -> 二元组（长度 1 时保留单字）
 * - 其他字母/数字段 -> 整段小写单词
 */
function tokenizeRuns(text: string): string[][] {
  const chars = Array.from(typeof text === "string" ? text : "");
  const runs: string[][] = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (isCjk(ch)) {
      let j = i;
      let cjk = "";
      while (j < chars.length && isCjk(chars[j])) {
        cjk += chars[j];
        j += 1;
      }
      const tokens: string[] = [];
      if (cjk.length <= 1) {
        if (cjk.length === 1) tokens.push(cjk);
      } else {
        for (let k = 0; k + 1 < cjk.length; k += 1) {
          tokens.push(cjk.slice(k, k + 2));
        }
      }
      runs.push(tokens);
      i = j;
    } else if (WORD_RE.test(ch)) {
      let j = i;
      let word = "";
      while (
        j < chars.length &&
        !isCjk(chars[j]) &&
        WORD_RE.test(chars[j])
      ) {
        word += chars[j].toLowerCase();
        j += 1;
      }
      runs.push([word]);
      i = j;
    } else {
      i += 1;
    }
  }
  return runs;
}

/** 索引侧文本：CJK 二元组 + 小写单词，空格连接 */
export function ftsIndexText(text: string): string {
  return tokenizeRuns(text)
    .flat()
    .join(" ");
}

/**
 * 意图修饰词（intent modifier）的判定与剥离，**实现在 intentModifier.ts**。
 *
 * 拆成独立纯模块的原因：排序层（ranker.ts）也需要同一份判定。召回层剥离意图词
 * 后才去检索，排序层若仍用带意图词的原始查询算标题覆盖度，两层口径就会漂移——
 * 正确页被判成「标题不匹配」而掉到 0.2 地板分，与噪声页同分。
 * intentModifier.ts 不依赖 SQLite，排序层可以直接引用。
 */
import { stripIntentModifierText } from "./intentModifier";

export interface IntentModifierStrip {
  /** 剥离后的查询文本 */
  text: string;
  /** 剥离后剩余文字体系段的 FTS 短语（用于 AND 检索） */
  phrases: string[];
}

/**
 * 剥离意图修饰词。返回 null 表示「没剥掉任何东西」（无需放宽）。
 *
 * 文本层面的判定在 intentModifier.ts（与排序层共用同一份口径），
 * 这里只负责补上 FTS 短语。
 */
export function stripIntentModifiers(query: string): IntentModifierStrip | null {
  const stripped = stripIntentModifierText(query);
  if (stripped === null) return null;
  const phrases = buildFtsTermQueries(stripped.text);
  if (phrases.length === 0) return null;
  return { text: stripped.text, phrases };
}

/**
 * 查询侧：每个文字体系段构造一个带引号的短语，
 * CJK 用二元组序列（如 "前端 端搜 搜索"）避免单字噪声。
 */
export function buildFtsMatchQuery(query: string): string {
  const runs = tokenizeRuns(query).filter((r) => r.length > 0);
  return runs.map((tokens) => `"${tokens.join(" ")}"`).join(" ");
}

/**
 * 查询侧：按文字体系段拆成独立短语，供块级 OR 聚合使用。
 * 例如「机器学习 教程」→ [`"机器学习"`, `"教程"`]，每个词各自匹配块，
 * 不再要求两个词落在同一个块里。
 */
export function buildFtsTermQueries(query: string): string[] {
  return buildFtsTermQueryParts(query).map((part) => part.phrase);
}

export interface FtsTermQueryPart {
  /** 精确短语查询，如 `"best"` / `"前端 端搜"` */
  phrase: string;
  /**
   * 单个拉丁/数字词条的前缀查询（`token*`）；CJK 二元组或多词短语为 null。
   * 只在该词条精确命中为空时作为兜底使用：用户输入被截断（如 `schem`）时，
   * CJK 二元组天然仍能在正文里找到，而拉丁整词会变成不存在的 token。
   */
  prefix: string | null;
}

/** 逐词条拆出「精确短语 + 可选前缀」，供块级/整篇的截断兜底使用 */
export function buildFtsTermQueryParts(query: string): FtsTermQueryPart[] {
  return tokenizeRuns(query)
    .filter((r) => r.length > 0)
    .map((tokens) => {
      const single = tokens.length === 1 ? tokens[0] : null;
      return {
        phrase: `"${tokens.join(" ")}"`,
        prefix: single !== null && /^[a-z0-9]+$/.test(single) ? `${single}*` : null,
      };
    });
}

/**
 * 真实 FTS5 通道（better-sqlite3，内存库）。
 * 中文以二元组入索引，BM25 权重：title 4 > url 2 > body 1。
 */
export class FtsIndex implements RecallChannel {
  readonly name = "fts" as const;
  private readonly db: Database.Database;
  private readonly insertStmt: Database.Statement;
  private readonly searchStmt: Database.Statement;

  constructor(opts: FtsIndexOptions = {}) {
    this.db = new Database(opts.dbPath ?? ":memory:");
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
        id UNINDEXED,
        url UNINDEXED,
        title,
        body,
        tokenize = 'unicode61'
      );
    `);
    this.insertStmt = this.db.prepare(
      "INSERT INTO documents_fts (id, url, title, body) VALUES (?, ?, ?, ?)",
    );
    this.searchStmt = this.db.prepare(
      `SELECT id, url, title,
              bm25(documents_fts, 0.0, 2.0, 4.0, 1.0) AS rank
       FROM documents_fts
       WHERE documents_fts MATCH ?
       ORDER BY rank ASC, url ASC
       LIMIT ?`,
    );
  }

  get size(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM documents_fts")
      .get() as { n: number };
    return row.n;
  }

  addDocuments(docs: readonly FtsDocument[]): void {
    const tx = this.db.transaction((batch: readonly FtsDocument[]) => {
      for (const doc of batch) {
        if (!doc || typeof doc.id !== "string") continue;
        this.insertStmt.run(
          doc.id,
          doc.url ?? "",
          ftsIndexText(doc.title ?? ""),
          ftsIndexText(doc.body ?? ""),
        );
      }
    });
    tx(docs);
  }

  search(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]> {
    if (ctx.signal.aborted || typeof query !== "string" || query.trim() === "") {
      return Promise.resolve([]);
    }
    const match = buildFtsMatchQuery(query);
    if (match === "") return Promise.resolve([]);

    const limit = Math.max(0, Math.min(ctx.limit, 8));
    if (limit === 0) return Promise.resolve([]);

    const rows = this.searchStmt.all(match, limit) as Array<{
      id: string;
      url: string;
      title: string;
      rank: number;
    }>;

    const candidates = rows.map((row) => ({
      id: row.id,
      source: "fts" as const,
      url: row.url,
      title: row.title,
      // SQLite bm25 越负越相关，转成正分
      score: -row.rank,
    }));
    return Promise.resolve(candidates);
  }

  close(): void {
    this.db.close();
  }
}
