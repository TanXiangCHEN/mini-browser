/**
 * S3-1 本地文献库存储层（local-first）。
 *
 * 纪律：
 * - 纯模块，库路径 / fs / 时间 / 打开方式全注入，不 import electron；
 * - 复用 roundtable/sqlite.mjs 的 openDatabase 适配（node:sqlite 优先、better-sqlite3 兜底）；
 * - schema 版本写在 meta 表，首次建库与后续迁移都走同一个 migrate()；
 * - 所有 SQL 用占位符，标签/笔记长度受限，禁止外部传 id；
 * - 文件路径只记库内相对名，绝不把绝对路径写进库（换机/换 userData 可搬）。
 *
 * 数据全部留在本机 userData/scholar/library.db；本模块不联网、不读页面正文。
 */

import {
  existsSync as nodeExistsSync,
  mkdirSync as nodeMkdirSync,
  copyFileSync as nodeCopyFileSync,
  rmSync as nodeRmSync,
  readFileSync as nodeReadFileSync,
  statSync as nodeStatSync,
  readdirSync as nodeReaddirSync,
} from "node:fs";
import { createHash as nodeCreateHash, randomBytes as nodeRandomBytes } from "node:crypto";
import { basename, extname, join } from "node:path";
import { openDatabase as defaultOpenDatabase } from "../roundtable/sqlite.mjs";

export const LIBRARY_SCHEMA_VERSION = 2;
export const DB_FILE = "library.db";
const MAX_TAG = 48;
const MAX_NOTE = 2000;
const MAX_TITLE = 500;
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const ID = (prefix) =>
  prefix + "-" + Date.now().toString(36) + "-" + nodeRandomBytes(4).toString("hex");

const DEFAULT_FS = {
  existsSync: nodeExistsSync,
  mkdirSync: nodeMkdirSync,
  copyFileSync: nodeCopyFileSync,
  rmSync: nodeRmSync,
  readFileSync: nodeReadFileSync,
  statSync: nodeStatSync,
  readdirSync: nodeReaddirSync,
};

function clean(value, max, fallback = "") {
  if (typeof value !== "string" && typeof value !== "number") return fallback;
  return String(value)
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, max);
}

function parseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function sha256Of(buffer, createHash = nodeCreateHash) {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * @param {object} deps
 * @param {string} deps.dir 库目录（userData/scholar）
 * @param {object} [deps.fs] fs 注入（测试用内存实现）
 * @param {Function} [deps.openDatabase] 打开 SQLite 的工厂
 * @param {Function} [deps.now] 时间注入
 */
export function createLibraryStore({
  dir,
  fs = DEFAULT_FS,
  openDatabase = defaultOpenDatabase,
  now = () => Date.now(),
} = {}) {
  if (!dir) throw new Error("library store 需要 dir");
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, DB_FILE);
  const filesDir = join(dir, "files");
  fs.mkdirSync(filesDir, { recursive: true });

  const db = openDatabase(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");

  const metaGet = (key) => db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value;
  const metaSet = (key, value) =>
    db
      .prepare(
        "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, String(value));

  function migrate() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS papers (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        identifier TEXT NOT NULL,
        title TEXT NOT NULL,
        authors TEXT NOT NULL,
        year INTEGER,
        venue TEXT NOT NULL,
        citations INTEGER,
        doi TEXT NOT NULL,
        oa_url TEXT NOT NULL,
        oa_source TEXT NOT NULL,
        source TEXT NOT NULL,
        url TEXT NOT NULL,
        note TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(kind, identifier)
      );
      CREATE INDEX IF NOT EXISTS papers_added ON papers(added_at DESC);
      CREATE INDEX IF NOT EXISTS papers_doi ON papers(doi);
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size INTEGER NOT NULL,
        at INTEGER NOT NULL,
        UNIQUE(paper_id, name)
      );
      CREATE TABLE IF NOT EXISTS tags (
        paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        PRIMARY KEY(paper_id, tag)
      );
      CREATE INDEX IF NOT EXISTS tags_tag ON tags(tag);
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        anchor TEXT NOT NULL DEFAULT '',
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS notes_paper ON notes(paper_id, at DESC);
      -- C4 阅读问答持久化：答案与锚点一起落库，重开阅读视图可回填
      CREATE TABLE IF NOT EXISTS paper_qa (
        id TEXT PRIMARY KEY,
        paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        citations_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS paper_qa_paper ON paper_qa(paper_id, created_at ASC);
      -- S4-3 个人术语表：纯本地，翻译时优先套用；不改变 schema 版本（无数据迁移）
      CREATE TABLE IF NOT EXISTS glossary (
        term TEXT PRIMARY KEY,
        translation TEXT NOT NULL,
        at INTEGER NOT NULL
      );
    `);
    // v1 老库的 notes 表没有 anchor 列：CREATE TABLE IF NOT EXISTS 不会补列，这里补一次
    const noteColumns = db
      .prepare("PRAGMA table_info(notes)")
      .all()
      .map((c) => c.name);
    if (!noteColumns.includes("anchor"))
      db.exec("ALTER TABLE notes ADD COLUMN anchor TEXT NOT NULL DEFAULT ''");
    const current = Number(metaGet("schema_version") || 0);
    if (current < LIBRARY_SCHEMA_VERSION) metaSet("schema_version", LIBRARY_SCHEMA_VERSION);
    return Number(metaGet("schema_version"));
  }

  const version = migrate();

  /**
   * Task 9：本地全文检索索引。FTS5 只存检索副本，权威数据仍在 papers/notes；
   * 任何写操作后都整表重建（库体量是个人文献级，避免增量同步漏掉合并/回滚）。
   * 老运行环境没有 FTS5 时退化为 LIKE，不影响原有文献库功能。
   */
  let searchIndexReady = false;
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(
        kind UNINDEXED, paper_id UNINDEXED, ref_id UNINDEXED,
        title, body, anchor UNINDEXED, at UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );
    `);
    searchIndexReady = true;
  } catch {
    searchIndexReady = false;
  }

  function rebuildSearchIndex() {
    if (!searchIndexReady) return;
    db.exec("DELETE FROM library_fts");
    const insert = db.prepare(
      "INSERT INTO library_fts(kind, paper_id, ref_id, title, body, anchor, at) VALUES(?, ?, ?, ?, ?, ?, ?)",
    );
    for (const paper of db.prepare("SELECT * FROM papers").all()) {
      const authors = parseJson(paper.authors, []).join(" ");
      const body = [paper.doi, paper.identifier, authors, paper.year, paper.venue, paper.note]
        .filter((v) => v !== null && v !== undefined && String(v) !== "")
        .join(" ");
      insert.run("paper", paper.id, paper.id, paper.title, body, "", paper.added_at);
    }
    for (const note of db
      .prepare("SELECT n.*, p.title AS paper_title FROM notes n JOIN papers p ON p.id = n.paper_id")
      .all()) {
      insert.run("note", note.paper_id, note.id, note.paper_title, note.text, note.anchor, note.at);
    }
  }

  const syncSearchIndex = () => {
    try {
      rebuildSearchIndex();
    } catch {
      searchIndexReady = false;
    }
  };
  syncSearchIndex();

  function hydrate(row) {
    if (!row) return null;
    const id = row.id;
    return {
      ...row,
      authors: parseJson(row.authors, []),
      tags: db
        .prepare("SELECT tag FROM tags WHERE paper_id = ? ORDER BY tag")
        .all(id)
        .map((r) => r.tag),
      notes: db
        .prepare("SELECT id, text, anchor, at FROM notes WHERE paper_id = ? ORDER BY at DESC")
        .all(id),
      files: db
        .prepare("SELECT id, name, sha256, size, at FROM files WHERE paper_id = ? ORDER BY at DESC")
        .all(id),
    };
  }

  function get(id) {
    return hydrate(db.prepare("SELECT * FROM papers WHERE id = ?").get(String(id || "")));
  }

  function buildWhere(query, tag) {
    const clauses = [];
    const args = [];
    const q = clean(query, 200).toLowerCase();
    if (q) {
      clauses.push("(lower(p.title) LIKE ? OR lower(p.doi) LIKE ? OR lower(p.identifier) LIKE ?)");
      const needle = `%${q}%`;
      args.push(needle, needle, needle);
    }
    if (tag) {
      clauses.push("EXISTS (SELECT 1 FROM tags t WHERE t.paper_id = p.id AND t.tag = ?)");
      args.push(clean(tag, MAX_TAG));
    }
    return { where: clauses.length ? "WHERE " + clauses.join(" AND ") : "", args };
  }

  /**
   * Task 9：本地资料全文检索。默认只搜论文元数据；includeNotes=true 才读笔记正文。
   * 零网络、零 AI 调用，返回命中片段、所属论文、锚点、来源分与命中原因。
   */
  function searchLibrary({ query = "", includeNotes = false, limit = 20 } = {}) {
    const q = clean(query, 120).toLowerCase();
    if (!q) return { ok: false, code: "EMPTY_QUERY", query: "", items: [], total: 0 };
    const terms = q
      .split(/\s+/)
      .map((t) => t.replace(/[%_*"']/g, "").trim())
      .filter(Boolean)
      .slice(0, 6);
    if (!terms.length) return { ok: false, code: "EMPTY_QUERY", query: q, items: [], total: 0 };
    const cap = Math.max(1, Math.min(50, Number(limit) || 20));
    const seen = new Set();
    const rows = [];

    const hitReasons = (title, body) => {
      const a = String(title || "").toLowerCase();
      const b = String(body || "").toLowerCase();
      const out = [];
      for (const term of terms) {
        if (a.includes(term)) out.push("标题命中：" + term);
        if (b.includes(term)) out.push("正文/元数据命中：" + term);
      }
      return [...new Set(out)].slice(0, 3);
    };
    const snippetOf = (text) => {
      const raw = String(text || "");
      const low = raw.toLowerCase();
      let at = -1;
      for (const term of terms) {
        at = low.indexOf(term);
        if (at >= 0) break;
      }
      if (at < 0) return raw.slice(0, 120);
      const start = Math.max(0, at - 30);
      return (
        (start ? "… " : "") + raw.slice(start, start + 120) + (start + 120 < raw.length ? " …" : "")
      );
    };
    const push = (row, sourceScore) => {
      const key = `${row.kind}:${row.refId}`;
      if (seen.has(key)) return;
      seen.add(key);
      const why = hitReasons(row.title, row.body);
      if (!why.length) return;
      rows.push({
        ...row,
        sourceScore,
        why,
        snippet: row.snippet || snippetOf(row.body),
      });
    };

    if (searchIndexReady) {
      const match = terms.map((term) => `"${term.replace(/"/g, '""')}*"`).join(" AND ");
      try {
        const sql =
          "SELECT kind, paper_id, ref_id, title, body, anchor, at, " +
          "snippet(library_fts, 4, '', '', ' … ', 10) AS snippet, " +
          "bm25(library_fts, 0.0, 0.0, 0.0, 6.0, 2.0, 0.0, 0.0) AS relevance " +
          "FROM library_fts WHERE library_fts MATCH ? " +
          (includeNotes ? "" : "AND kind = 'paper' ") +
          "ORDER BY relevance LIMIT ?";
        for (const row of db.prepare(sql).all(match, cap * 2)) {
          const isNote = row.kind === "note";
          push(
            {
              type: isNote ? "note" : "library",
              kind: isNote ? "note" : "library",
              paperId: String(row.paper_id || ""),
              noteId: isNote ? String(row.ref_id || "") : "",
              refId: String(row.ref_id || ""),
              title: String(row.title || ""),
              body: String(row.body || ""),
              anchor: String(row.anchor || ""),
              at: Number(row.at) || 0,
              snippet: String(row.snippet || ""),
              score: Number.isFinite(Number(row.relevance))
                ? Number(((1 / (1 + Math.max(0, -Number(row.relevance)))) * 10).toFixed(3))
                : 1,
            },
            isNote ? 0.85 : 1,
          );
        }
      } catch {
        // 索引查询异常不影响 LIKE 兜底；不把 SQL 细节抛给渲染层
      }
    }

    // FTS 的 unicode61 对两字中文短语无法做子串匹配，这里补一层有界的 LIKE 回退。
    const paperFields = ["lower(p.title)", "lower(p.note)", "lower(p.authors)", "lower(p.doi)"];
    const and = terms
      .map(() => "(" + paperFields.map((f) => `${f} LIKE ?`).join(" OR ") + ")")
      .join(" AND ");
    const args = terms.flatMap((term) => Array(paperFields.length).fill(`%${term}%`));
    let sql =
      "SELECT 'paper' AS kind, p.id AS paper_id, p.id AS ref_id, p.title AS title, " +
      "p.note AS body, '' AS anchor, p.added_at AS at FROM papers p WHERE " +
      and +
      " ORDER BY p.added_at DESC LIMIT ?";
    for (const row of db.prepare(sql).all(...args, cap * 2)) {
      push(
        {
          type: "library",
          kind: "library",
          paperId: String(row.paper_id || ""),
          noteId: "",
          refId: String(row.ref_id || ""),
          title: String(row.title || ""),
          body: String(row.body || ""),
          anchor: "",
          at: Number(row.at) || 0,
          snippet: "",
          score: terms.length * 2,
        },
        1,
      );
    }
    if (includeNotes) {
      sql =
        "SELECT 'note' AS kind, n.paper_id, n.id AS ref_id, p.title AS title, n.text AS body, " +
        "n.anchor, n.at FROM notes n JOIN papers p ON p.id = n.paper_id WHERE " +
        terms.map(() => "(lower(n.text) LIKE ? OR lower(p.title) LIKE ?)").join(" AND ") +
        " ORDER BY n.at DESC LIMIT ?";
      const noteArgs = terms.flatMap((term) => [`%${term}%`, `%${term}%`]);
      for (const row of db.prepare(sql).all(...noteArgs, cap * 2)) {
        push(
          {
            type: "note",
            kind: "note",
            paperId: String(row.paper_id || ""),
            noteId: String(row.ref_id || ""),
            refId: String(row.ref_id || ""),
            title: String(row.title || ""),
            body: String(row.body || ""),
            anchor: String(row.anchor || ""),
            at: Number(row.at) || 0,
            snippet: "",
            score: terms.length * 2,
          },
          0.85,
        );
      }
    }

    rows.sort((a, b) => b.score - a.score || b.at - a.at);
    const items = rows.slice(0, cap).map(({ body, ...item }) => item);
    return {
      ok: true,
      query: q,
      includeNotes: includeNotes === true,
      items,
      total: rows.length,
      engine: searchIndexReady ? "fts5+like" : "like",
    };
  }

  /** C3：总数用于分页；筛选口径与 list 完全一致。 */
  function count({ query = "", tag = "" } = {}) {
    const { where, args } = buildWhere(query, tag);
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM papers p ${where}`).get(...args)?.n || 0);
  }

  /** C3：排序只允许固定白名单，绝不拼接外部字符串。 */
  const SORT_SQL = Object.freeze({
    added: "p.added_at DESC",
    year_desc: "CASE WHEN p.year IS NULL THEN 1 ELSE 0 END, p.year DESC, p.added_at DESC",
    year_asc: "CASE WHEN p.year IS NULL THEN 1 ELSE 0 END, p.year ASC, p.added_at DESC",
    title: "lower(p.title) ASC",
    citations: "CASE WHEN p.citations IS NULL THEN 1 ELSE 0 END, p.citations DESC, p.added_at DESC",
  });

  function list({ query = "", tag = "", limit = 200, offset = 0, sort = "added" } = {}) {
    const { where, args } = buildWhere(query, tag);
    const n = Math.max(1, Math.min(500, Number(limit) || 200));
    const skip = Math.max(0, Math.min(1000000, Number(offset) || 0));
    const order = SORT_SQL[sort] || SORT_SQL.added;
    const rows = db
      .prepare(`SELECT p.* FROM papers p ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, n, skip);
    return rows.map((row) => ({
      ...row,
      authors: parseJson(row.authors, []),
      tags: db
        .prepare("SELECT tag FROM tags WHERE paper_id = ? ORDER BY tag")
        .all(row.id)
        .map((r) => r.tag),
      noteCount: Number(
        db.prepare("SELECT COUNT(*) AS n FROM notes WHERE paper_id = ?").get(row.id)?.n || 0,
      ),
      fileCount: Number(
        db.prepare("SELECT COUNT(*) AS n FROM files WHERE paper_id = ?").get(row.id)?.n || 0,
      ),
    }));
  }

  /** 从 S1 卡片入库；重复标识符返回已有记录（不覆盖用户笔记/标签）。 */
  function add(card = {}) {
    const kind = clean(card?.identifier?.kind || "doi", 16, "doi").toLowerCase();
    const identifier = clean(card?.identifier?.value || "", 256);
    if (!identifier) throw new Error("library.add 缺少标识符");
    const existing = db
      .prepare("SELECT id FROM papers WHERE kind = ? AND identifier = ?")
      .get(kind, identifier.toLowerCase());
    if (existing) return { ok: true, duplicate: true, paper: get(existing.id) };

    const id = ID("p");
    const at = Number(now()) || Date.now();
    const doi = clean(card.doi || (kind === "doi" ? identifier : ""), 256).toLowerCase();
    db.prepare(
      `INSERT INTO papers(id, kind, identifier, title, authors, year, venue, citations, doi,
        oa_url, oa_source, source, url, note, added_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      kind,
      identifier.toLowerCase(),
      clean(card.title, MAX_TITLE),
      JSON.stringify(Array.isArray(card.authors) ? card.authors.slice(0, 30) : []),
      Number.isFinite(Number(card.year)) && card.year ? Number(card.year) : null,
      clean(card.venue, 300),
      Number.isFinite(Number(card.citations)) && card.citations !== null
        ? Number(card.citations)
        : null,
      doi,
      clean(card.oaUrl, 1000),
      clean(card.oaSource, 80),
      clean(card.source, 80),
      clean(card.url, 1000),
      clean(card.note, MAX_NOTE),
      at,
      at,
    );
    for (const tag of Array.isArray(card.tags) ? card.tags.slice(0, 20) : []) addTag(id, tag);
    syncSearchIndex();
    return { ok: true, duplicate: false, paper: get(id) };
  }

  function update(id, patch = {}) {
    const row = db.prepare("SELECT id FROM papers WHERE id = ?").get(String(id || ""));
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const fields = [];
    const args = [];
    if (patch.title !== undefined) {
      fields.push("title = ?");
      args.push(clean(patch.title, MAX_TITLE));
    }
    if (patch.venue !== undefined) {
      fields.push("venue = ?");
      args.push(clean(patch.venue, 300));
    }
    if (patch.year !== undefined) {
      fields.push("year = ?");
      args.push(patch.year === null ? null : Number(patch.year) || null);
    }
    if (patch.note !== undefined) {
      fields.push("note = ?");
      args.push(clean(patch.note, MAX_NOTE));
    }
    if (!fields.length) return { ok: true, unchanged: true, paper: get(row.id) };
    fields.push("updated_at = ?");
    args.push(Number(now()) || Date.now(), row.id);
    db.prepare(`UPDATE papers SET ${fields.join(", ")} WHERE id = ?`).run(...args);
    syncSearchIndex();
    return { ok: true, paper: get(row.id) };
  }

  function remove(id) {
    const result = db.prepare("DELETE FROM papers WHERE id = ?").run(String(id || ""));
    if (!result.changes) return { ok: false, code: "NOT_FOUND" };
    for (const name of listOrphanFiles()) {
      try {
        fs.rmSync(join(filesDir, name), { force: true });
      } catch {}
    }
    syncSearchIndex();
    return { ok: true };
  }

  function listOrphanFiles() {
    const names = new Set(
      db
        .prepare("SELECT name FROM files")
        .all()
        .map((r) => r.name),
    );
    return fs.existsSync(filesDir)
      ? fs.readdirSync(filesDir).filter((name) => name.endsWith(".pdf") && !names.has(name))
      : [];
  }

  function addTag(id, tag) {
    const value = clean(tag, MAX_TAG);
    if (!value) return { ok: false, code: "INVALID_TAG" };
    db.prepare("INSERT OR IGNORE INTO tags(paper_id, tag) VALUES(?, ?)").run(
      String(id || ""),
      value,
    );
    return { ok: true };
  }

  function removeTag(id, tag) {
    db.prepare("DELETE FROM tags WHERE paper_id = ? AND tag = ?").run(
      String(id || ""),
      clean(tag, MAX_TAG),
    );
    return { ok: true };
  }

  function addNote(id, text, anchor = "") {
    const value = clean(text, MAX_NOTE);
    if (!value) return { ok: false, code: "INVALID_NOTE" };
    const noteId = ID("n");
    const at = Number(now()) || Date.now();
    // C4：anchor 是可选的原文锚点（如 p1-b2-s3），空串表示挂在文献而非句子
    const anchorValue = clean(anchor, 80);
    db.prepare("INSERT INTO notes(id, paper_id, text, anchor, at) VALUES(?, ?, ?, ?, ?)").run(
      noteId,
      String(id || ""),
      value,
      anchorValue,
      at,
    );
    syncSearchIndex();
    return { ok: true, note: { id: noteId, text: value, anchor: anchorValue, at } };
  }

  function removeNote(id, noteId) {
    db.prepare("DELETE FROM notes WHERE id = ? AND paper_id = ?").run(
      String(noteId || ""),
      String(id || ""),
    );
    syncSearchIndex();
    return { ok: true };
  }

  /**
   * S3-4：把用户手动选择的本地 PDF 复制入库并记 sha256。
   * 只接受 .pdf、≥1 字节、≤100MB；绝不访问网络，也不绕过付费墙。
   */
  function attachPdf(id, sourcePath) {
    const paper = db.prepare("SELECT id FROM papers WHERE id = ?").get(String(id || ""));
    if (!paper) return { ok: false, code: "NOT_FOUND" };
    const src = clean(sourcePath, 1000);
    if (!src || extname(src).toLowerCase() !== ".pdf") return { ok: false, code: "NOT_PDF" };
    const stat = fs.statSync(src);
    if (!stat?.isFile?.() || stat.size <= 0 || stat.size > MAX_PDF_BYTES)
      return { ok: false, code: "INVALID_PDF" };
    const name = ID("f") + ".pdf";
    fs.copyFileSync(src, join(filesDir, name));
    const buffer = fs.readFileSync(join(filesDir, name));
    const digest = sha256Of(buffer);
    if (digest !== sha256Of(fs.readFileSync(src))) {
      try {
        fs.rmSync(join(filesDir, name), { force: true });
      } catch {}
      return { ok: false, code: "HASH_MISMATCH" };
    }
    const fileId = ID("file");
    db.prepare(
      "INSERT INTO files(id, paper_id, name, sha256, size, at) VALUES(?, ?, ?, ?, ?, ?)",
    ).run(fileId, paper.id, name, digest, stat.size, Number(now()) || Date.now());
    return { ok: true, file: { id: fileId, name, sha256: digest, size: stat.size } };
  }

  /** 核验库内文件：返回每条记录 sha256 是否仍与记账一致。 */
  function verifyFiles() {
    return db
      .prepare("SELECT id, name, sha256, size FROM files")
      .all()
      .map((row) => {
        let ok = false;
        try {
          const buffer = fs.readFileSync(join(filesDir, basename(row.name)));
          ok = sha256Of(buffer) === row.sha256 && buffer.length === row.size;
        } catch {}
        return { id: row.id, name: row.name, ok };
      });
  }

  // --- S4-3 个人术语表 ------------------------------------------------------
  function glossaryList() {
    return db
      .prepare("SELECT term, translation, at FROM glossary ORDER BY length(term) DESC, term")
      .all()
      .map((r) => ({ term: r.term, translation: r.translation, at: r.at }));
  }

  function glossaryAdd(term, translation) {
    const t = clean(term, 80).trim();
    const v = clean(translation, 200).trim();
    if (!t || !v) return { ok: false, code: "INVALID_TERM" };
    db.prepare(
      "INSERT INTO glossary(term, translation, at) VALUES(?, ?, ?) " +
        "ON CONFLICT(term) DO UPDATE SET translation = excluded.translation, at = excluded.at",
    ).run(t, v, Number(now()) || Date.now());
    return { ok: true, term: t, translation: v };
  }

  function glossaryRemove(term) {
    const t = clean(term, 80).trim();
    if (!t) return { ok: false, code: "INVALID_TERM" };
    db.prepare("DELETE FROM glossary WHERE term = ?").run(t);
    return { ok: true };
  }

  // --- C4 阅读问答持久化 ----------------------------------------------------
  const cleanMulti = (value, max) =>
    String(value ?? "")
      .trim()
      .slice(0, max);

  function qaList(paperId) {
    return db
      .prepare(
        "SELECT id, question, answer, citations_json, created_at FROM paper_qa WHERE paper_id = ? ORDER BY created_at ASC",
      )
      .all(String(paperId || ""))
      .map((r) => ({
        id: r.id,
        question: r.question,
        answer: r.answer,
        citations: parseJson(r.citations_json, {}),
        at: r.created_at,
      }));
  }

  function qaAdd(paperId, { question, answer, citations } = {}) {
    const q = cleanMulti(question, 1000);
    const a = cleanMulti(answer, 8000);
    if (!q || !a) return { ok: false, code: "INVALID_QA" };
    const id = ID("qa");
    const at = Number(now()) || Date.now();
    const safeCitations =
      citations && typeof citations === "object" && !Array.isArray(citations) ? citations : {};
    db.prepare(
      "INSERT INTO paper_qa(id, paper_id, question, answer, citations_json, created_at) VALUES(?, ?, ?, ?, ?, ?)",
    ).run(id, String(paperId || ""), q, a, JSON.stringify(safeCitations), at);
    return { ok: true, item: { id, question: q, answer: a, citations: safeCitations, at } };
  }

  // --- C3 去重与合并 --------------------------------------------------------
  function normalizeKey(value) {
    return String(value || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\/(dx\.)?doi\.org\//, "")
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
      .trim();
  }

  /** 只做只读分组：DOI 优先；无 DOI 才按「标题 + 年份」兜底。 */
  function duplicates() {
    const rows = db.prepare("SELECT * FROM papers ORDER BY added_at ASC").all();
    const groups = new Map();
    const push = (key, row) => {
      if (!key) return;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    };
    for (const row of rows) {
      const doi = normalizeKey(row.doi);
      if (doi) push("doi:" + doi, row);
      else push("title:" + normalizeKey(row.title) + "|" + (row.year || ""), row);
    }
    return [...groups.values()]
      .filter((items) => items.length > 1)
      .map((items) => ({
        key: normalizeKey(items[0].doi) ? "doi" : "title",
        items: items.map((r) => ({
          id: r.id,
          title: r.title,
          year: r.year,
          venue: r.venue,
          doi: r.doi,
          addedAt: r.added_at,
        })),
      }));
  }

  /** 合并：标签取并集、笔记/PDF/问答迁到主记录，再删除重复条目。 */
  function merge(primaryId, duplicateIds = []) {
    const primary = db.prepare("SELECT id FROM papers WHERE id = ?").get(String(primaryId || ""));
    if (!primary) return { ok: false, code: "NOT_FOUND" };
    const ids = (Array.isArray(duplicateIds) ? duplicateIds : [])
      .map((x) => String(x || ""))
      .filter((x) => x && x !== primary.id);
    let merged = 0;
    for (const id of ids) {
      if (!db.prepare("SELECT id FROM papers WHERE id = ?").get(id)) continue;
      for (const t of db.prepare("SELECT tag FROM tags WHERE paper_id = ?").all(id))
        db.prepare("INSERT OR IGNORE INTO tags(paper_id, tag) VALUES(?, ?)").run(primary.id, t.tag);
      db.prepare("UPDATE notes SET paper_id = ? WHERE paper_id = ?").run(primary.id, id);
      db.prepare("UPDATE files SET paper_id = ? WHERE paper_id = ?").run(primary.id, id);
      db.prepare("UPDATE paper_qa SET paper_id = ? WHERE paper_id = ?").run(primary.id, id);
      db.prepare("DELETE FROM papers WHERE id = ?").run(id);
      merged += 1;
    }
    syncSearchIndex();
    return { ok: true, merged, paper: get(primary.id) };
  }

  /**
   * 把个人术语优先套用到文本（最长条目优先，ASCII 词加边界避免误改子串）。
   * 这是纯本地替换，不翻译、不联网、不调用模型；术语表为空时原样返回。
   */
  function applyGlossary(text) {
    let out = String(text ?? "");
    if (!out) return out;
    for (const { term, translation } of glossaryList()) {
      if (!out.toLowerCase().includes(term.toLowerCase())) continue;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const ascii = /^[\x20-\x7e]+$/.test(term);
      const re = new RegExp(ascii ? `(?<![A-Za-z])${escaped}(?![A-Za-z])` : escaped, "gi");
      out = out.replace(re, translation);
    }
    return out;
  }

  function fileInfo(name) {
    const row = db
      .prepare("SELECT name, sha256, size FROM files WHERE name = ?")
      .get(basename(clean(name, 300)));
    if (!row) return null;
    return { ...row, path: join(filesDir, row.name) };
  }

  return {
    version: () => version,
    dbPath: () => dbPath,
    filesDir: () => filesDir,
    list,
    count,
    get,
    searchLibrary,
    add,
    update,
    remove,
    addTag,
    removeTag,
    addNote,
    removeNote,
    qaList,
    qaAdd,
    duplicates,
    merge,
    attachPdf,
    verifyFiles,
    fileInfo,
    glossaryList,
    glossaryAdd,
    glossaryRemove,
    applyGlossary,
    stats: () => ({
      papers: Number(db.prepare("SELECT COUNT(*) AS n FROM papers").get()?.n || 0),
      tags: Number(db.prepare("SELECT COUNT(*) AS n FROM tags").get()?.n || 0),
      notes: Number(db.prepare("SELECT COUNT(*) AS n FROM notes").get()?.n || 0),
      files: Number(db.prepare("SELECT COUNT(*) AS n FROM files").get()?.n || 0),
      version,
    }),
    close: () => db.close(),
  };
}
