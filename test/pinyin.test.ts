import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { ftsIndexText, PersistentStore, rankCandidates, type RankerCandidate } from "../src/recall";
import {
  buildPinyinMatchQuery,
  pinyinFields,
} from "../src/pinyin";

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "recall-pinyin-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop() as string;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上偶发句柄占用，不阻塞测试
    }
  }
});

const NOW = 1_700_000_000_000;

describe("汉字转拼音（唯一实现）", () => {
  it("标题转全拼与首字母", () => {
    const zhihu = pinyinFields("知乎网");
    expect(zhihu.full).toBe("zhi hu wang");
    expect(zhihu.initials).toBe("zhw");

    const render = pinyinFields("服务端渲染");
    expect(render.full).toBe("fu wu duan xuan ran");
    expect(render.initials).toBe("fwdxr");
  });

  it("多音字取上下文常用读音", () => {
    // pinyin-pro 按词组上下文取音：重庆 chong qing、银行 yin hang
    expect(pinyinFields("重庆").full).toBe("chong qing");
    expect(pinyinFields("重庆").initials).toBe("cq");
    expect(pinyinFields("银行").full).toBe("yin hang");
  });

  it("拉丁与数字片段原样保留，标点只作分隔", () => {
    expect(pinyinFields("React 服务端渲染 · 快速入门").full).toBe(
      "react fu wu duan xuan ran kuai su ru men",
    );
    expect(pinyinFields("React 服务端渲染 · 快速入门").initials).toBe(
      "react fwdxr ksrm",
    );
    expect(pinyinFields("OAuth 2.0 授权流程").initials).toBe("oauth 2.0 sqlc");
  });
});

describe("查询侧拼音形态", () => {
  it("zhw 只走首字母前缀", () => {
    const match = buildPinyinMatchQuery("zhw");
    expect(match).toBe('(pinyin_initials:"zhw"*)');
  });

  it("zhiwang 走全拼（短语 + 逐音节宽松形态）", () => {
    const match = buildPinyinMatchQuery("zhiwang") as string;
    expect(match).toContain('pinyin_full:"zhi wang"*');
    expect(match).toContain('pinyin_full:"zhi"* AND pinyin_full:"wang"*');
  });

  it("zhiw 这类不完全输入走全拼前缀", () => {
    const match = buildPinyinMatchQuery("zhiw") as string;
    expect(match).toContain('pinyin_full:"zhi w"*');
    expect(match).toContain('pinyin_full:"zhi"* AND pinyin_full:"w"*');
  });

  it("zh 同时命中首字母与全拼前缀", () => {
    const match = buildPinyinMatchQuery("zh") as string;
    expect(match).toContain('pinyin_full:"zh"*');
    expect(match).toContain('pinyin_initials:"zh"*');
  });

  it("多词按顺序短语匹配（末词前缀）", () => {
    const match = buildPinyinMatchQuery("react fu wu duan") as string;
    expect(match).toContain('pinyin_full:"react fu wu duan"*');
    expect(match).toContain('pinyin_initials:"react fu wu duan"*');
  });

  it("首字母按语义分词、标题却是连续汉字段时，枚举合并切分", () => {
    // 标题「配置参考讨论帖：浏览器缓存策略」索引首字母为 pzcktlt llqhccl
    const match = buildPinyinMatchQuery("pzck tlt llqhccl") as string;
    expect(match).toContain('pinyin_initials:"pzcktlt llqhccl"*');
    // 原样短语仍然保留（标题确实按语义分隔时也能命中）
    expect(match).toContain('pinyin_initials:"pzck tlt llqhccl"*');
  });

  it("拉丁词是首字母合并的硬边界", () => {
    const match = buildPinyinMatchQuery("ylpx tlt javascript sjxh") as string;
    expect(match).toContain('pinyin_initials:"ylpxtlt javascript sjxh"*');
    expect(match).not.toContain("ylpxtltjavascript");
  });

  it("全拼词之间不合并（每个音节都含元音，不是首字母词）", () => {
    const match = buildPinyinMatchQuery("yuan li pou xi tao lun tie") as string;
    expect(match).toContain('pinyin_full:"yuan li pou xi tao lun tie"*');
    expect(match).not.toContain("yuanlipouxi");
  });

  it("hello / github 不会被当拼音", () => {
    expect(buildPinyinMatchQuery("hello")).toBeNull();
    expect(buildPinyinMatchQuery("github")).toBeNull();
  });

  it("中文标点 / 顿号 / 空格混合的首字母串也能生成拼音查询", () => {
    expect(buildPinyinMatchQuery("bdyx，njzd")).not.toBeNull();
    expect(buildPinyinMatchQuery("bdyx、njzd")).not.toBeNull();
    expect(buildPinyinMatchQuery("bdyx, njzd")).not.toBeNull();
    expect(buildPinyinMatchQuery("bdyx　njzd")).not.toBeNull();
    // 标点去掉后仍不是纯拉丁（混入汉字）时，不生成拼音查询
    expect(buildPinyinMatchQuery("bdyx，南京知道")).toBeNull();
  });
});

function makeStore(docs: Parameters<PersistentStore["upsert"]>[0]) {
  const dir = makeDir();
  const store = new PersistentStore(join(dir, "index.db"));
  store.upsert(docs);
  store.flush();
  return store;
}

const BASE_DOCS = [
  {
    id: "zhihu",
    url: "https://www.zhihu.com/",
    title: "知乎网",
    body: "知乎 知识 社区 问答",
    visits: 3,
  },
  {
    id: "zhiwang",
    url: "https://zhiwang.example.com/",
    title: "志望",
    body: "志望 愿望 期许",
    visits: 1,
  },
  {
    id: "hello",
    url: "https://hello.example.com/",
    title: "Hello GitHub",
    body: "hello github world",
    visits: 1,
  },
];

describe("落盘索引上的拼音召回", () => {
  it("zhw / zhiw 命中知乎网，zhiwang 命中志望", () => {
    const store = makeStore(BASE_DOCS);
    try {
      const urls = (q: string) =>
        store.searchFts(q, 8, "zh-CN").map((c) => c.url);

      expect(urls("zhw")).toContain("https://www.zhihu.com/");
      expect(urls("zhw")).not.toContain("https://zhiwang.example.com/");

      expect(urls("zhiw")).toContain("https://www.zhihu.com/");
      expect(urls("zhiwang")).toContain("https://zhiwang.example.com/");
      expect(urls("zh")).toContain("https://www.zhihu.com/");
    } finally {
      store.close();
    }
  });

  it("拼音命中的候选带 matchKind=pinyin", () => {
    const store = makeStore(BASE_DOCS);
    try {
      const hit = store
        .searchFts("zhw", 8, "zh-CN")
        .find((c) => c.url === "https://www.zhihu.com/");
      expect(hit?.matchKind).toBe("pinyin");
    } finally {
      store.close();
    }
  });

  it("hello / github 只按字面命中，不会误召回中文标题", () => {
    const store = makeStore(BASE_DOCS);
    try {
      const hello = store.searchFts("hello", 8, "zh-CN");
      expect(hello.map((c) => c.url)).toEqual(["https://hello.example.com/"]);
      const github = store.searchFts("github", 8, "zh-CN");
      expect(github.map((c) => c.url)).toEqual(["https://hello.example.com/"]);
    } finally {
      store.close();
    }
  });

  it("locale 非 zh 时不启用拼音召回", () => {
    const store = makeStore(BASE_DOCS);
    try {
      expect(store.searchFts("zhw", 8, "en-US")).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("带中文标点的首字母查询能命中同一标题", () => {
    const docs = [
      ...BASE_DOCS,
      {
        id: "baidu",
        url: "https://baidu.example.com/",
        title: "百度一下 你就知道",
        body: "百度 搜索 问答",
        visits: 1,
      },
    ];
    const store = makeStore(docs);
    try {
      const urls = (q: string): string[] =>
        store.searchFts(q, 8, "zh-CN").map((c) => c.url);
      expect(urls("bdyx，njzd")).toContain("https://baidu.example.com/");
      expect(urls("bdyx、njzd")).toContain("https://baidu.example.com/");
      expect(urls("bdyx njzd")).toContain("https://baidu.example.com/");
    } finally {
      store.close();
    }
  });
});

describe("v3 → v4 迁移", () => {
  it("老库补齐拼音列后，旧数据仍可字面检索且新增拼音可检索", () => {
    const dir = makeDir();
    const dbPath = join(dir, "legacy.db");

    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE documents (
        id TEXT PRIMARY KEY,
        body TEXT NOT NULL DEFAULT '',
        lang TEXT NOT NULL DEFAULT '',
        simhash TEXT,
        first_seen INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL DEFAULT 0,
        visits_total INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER
      );
      CREATE TABLE aliases (
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        url_canonical TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL DEFAULT '',
        visits INTEGER NOT NULL DEFAULT 0,
        first_visit INTEGER NOT NULL DEFAULT 0,
        last_visit INTEGER NOT NULL DEFAULT 0
      );
      CREATE VIRTUAL TABLE documents_fts USING fts5(
        body, content = 'documents', content_rowid = 'rowid', tokenize = 'unicode61'
      );
      CREATE VIRTUAL TABLE aliases_fts USING fts5(
        title, url_canonical, content = 'aliases', content_rowid = 'rowid', tokenize = 'unicode61'
      );
    `);
    const doc = db
      .prepare(
        `INSERT INTO documents (id, body, lang, first_seen, last_seen, visits_total)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("legacy-zhihu", "知乎 知识 社区 问答", "zh", 0, 0, 2);
    db.prepare(
      "INSERT INTO documents_fts (rowid, body) VALUES (?, ?)",
    ).run(doc.lastInsertRowid, ftsIndexText("知乎 知识 社区 问答"));
    const alias = db
      .prepare(
        `INSERT INTO aliases (doc_id, url_canonical, title, visits, first_visit, last_visit)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("legacy-zhihu", "https://www.zhihu.com/", "知乎网", 2, 0, 0);
    db.prepare(
      "INSERT INTO aliases_fts (rowid, title, url_canonical) VALUES (?, ?, ?)",
    ).run(
      alias.lastInsertRowid,
      ftsIndexText("知乎网"),
      ftsIndexText("https://www.zhihu.com/"),
    );
    db.pragma("user_version = 3");
    db.close();

    const store = new PersistentStore(dbPath);
    try {
      // 迁移后用户版本已升级
      const counts = store.stats();
      expect(counts.documents).toBe(1);
      expect(counts.aliases).toBe(1);

      // 旧数据仍可按字面检索
      expect(store.searchFts("知乎", 8, "zh-CN").map((c) => c.url)).toContain(
        "https://www.zhihu.com/",
      );
      // 回填后拼音可检索
      expect(store.searchFts("zhw", 8, "zh-CN").map((c) => c.url)).toContain(
        "https://www.zhihu.com/",
      );
    } finally {
      store.close();
    }

    const check = new Database(dbPath, { readonly: true });
    try {
      expect(check.pragma("user_version", { simple: true })).toBe(8);
      const row = check
        .prepare("SELECT pinyin_full, pinyin_initials FROM aliases LIMIT 1")
        .get() as { pinyin_full: string; pinyin_initials: string };
      expect(row.pinyin_full).toBe("zhi hu wang");
      expect(row.pinyin_initials).toBe("zhw");
      // 迁移会为老文档重建正文分块；v6 只存 offset，块文本从 body 切片还原
      const chunk = check
        .prepare("SELECT start_offset, end_offset FROM chunks LIMIT 1")
        .get() as {
        start_offset: number;
        end_offset: number;
      };
      const body = check
        .prepare("SELECT body FROM documents LIMIT 1")
        .get() as { body: string };
      expect(chunk.start_offset).toBe(0);
      expect(body.body.slice(chunk.start_offset, chunk.end_offset)).toBe(
        "知乎 知识 社区 问答",
      );
    } finally {
      check.close();
    }
  });
});

describe("排序：拼音命中低于字面命中", () => {
  it("同源同分时字面命中的 match 质量更高", () => {
    const literal: RankerCandidate = {
      id: "literal",
      source: "fts",
      url: "https://a.example.com/zhihu",
      title: "zhihu 知乎网",
      score: 1,
      matchKind: "literal",
    };
    const pinyin: RankerCandidate = {
      id: "pinyin",
      source: "fts",
      url: "https://b.example.com/zhihu",
      title: "知乎网",
      score: 1,
      matchKind: "pinyin",
    };

    const ranked = rankCandidates([pinyin, literal], { input: "zhihu", now: NOW });
    expect(ranked[0].id).toBe("literal");

    const literalFeature = ranked.find((c) => c.id === "literal")?.features.match ?? 0;
    const pinyinFeature = ranked.find((c) => c.id === "pinyin")?.features.match ?? 0;
    expect(pinyinFeature).toBeLessThan(literalFeature);
  });
});

describe("排序：正文分块命中的匹配质量", () => {
  it("同源同分时 字面 > 分块 > 纯向量", () => {
    const mk = (
      id: string,
      over: Partial<RankerCandidate>,
    ): RankerCandidate => ({
      id,
      source: "vec",
      url: `https://${id}.example.com/`,
      title: "",
      score: 1,
      ...over,
    });
    const literal = mk("literal", {
      title: "chunkquery",
      matchKind: "literal",
      matchRanges: [{ field: "title", start: 0, end: 10 }],
    });
    const chunk = mk("chunk", {
      matchKind: "chunk",
      matchRanges: [{ field: "body", start: 0, end: 20 }],
    });
    const plain = mk("plain", { matchKind: undefined });

    const ranked = rankCandidates([plain, chunk, literal], {
      input: "chunkquery",
      now: NOW,
    });
    expect(ranked.map((c) => c.id)).toEqual(["literal", "chunk", "plain"]);
    // 只有匹配质量不同：字面 > 分块 > 纯向量
    expect(ranked[1].features.match).toBeGreaterThan(ranked[2].features.match);
  });
});
