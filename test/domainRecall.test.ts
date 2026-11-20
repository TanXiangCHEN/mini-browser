import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PersistentStore } from "../src/recall/persistentStore";
import { TrieIndex } from "../src/recall/trie";

/**
 * 域名变体改造：
 * - 按 host 定向召回要覆盖该站全部页面、不受全局 k 截断，且入口页优先；
 * - Trie 对域名形态按 label 拆词，不再因 `.` 不在入库词里而结构性返回 0；
 * - 普通文本前缀查询行为不变。
 */

const NOW = 1_700_000_000;
const dirs: string[] = [];

function makeStore(): PersistentStore {
  const dir = mkdtempSync(join(tmpdir(), "domain-recall-test-"));
  dirs.push(dir);
  return new PersistentStore(join(dir, "domain.db"), { now: () => NOW });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("按 host 定向召回", () => {
  it("枚举该 host 全部页面、排除跨站同名路径，入口页排第一", () => {
    const store = makeStore();
    try {
      store.upsert([
        {
          id: "root",
          url: "https://site.example.com/",
          title: "Site Home",
          body: "welcome home page body",
          visits: 1,
          firstVisit: NOW,
          lastVisit: NOW,
        },
        {
          id: "guide",
          url: "https://site.example.com/guide/a",
          title: "Site Guide A",
          body: "guide a unique body",
          visits: 1,
          firstVisit: NOW,
          lastVisit: NOW,
        },
        {
          id: "deep",
          url: "https://site.example.com/deep/b/c",
          title: "Site Deep B",
          body: "deep b unique body",
          visits: 1,
          firstVisit: NOW,
          lastVisit: NOW,
        },
        {
          id: "other",
          url: "https://other.example.com/guide/a",
          title: "Other Guide A",
          body: "other guide unique body",
          visits: 99,
          firstVisit: NOW,
          lastVisit: NOW,
        },
      ]);
      store.flush();

      const hits = store.searchHost("site.example.com", 1000);
      expect(hits.map((c) => c.url).sort()).toEqual([
        "https://site.example.com/",
        "https://site.example.com/deep/b/c",
        "https://site.example.com/guide/a",
      ]);
      // 入口页优先于深链（即使深链访问量更大）
      expect(hits[0].url).toBe("https://site.example.com/");
      // 跨站同名路径不进来
      expect(hits.some((c) => c.url.includes("other.example.com"))).toBe(false);
      // 带 scheme / 路径的输入也能归一到 host
      expect(store.searchHost("https://site.example.com/deep/b", 1000)).toHaveLength(3);
    } finally {
      store.close();
    }
  });

  it("没有页面命中 host 时返回空，不退化成全库检索", () => {
    const store = makeStore();
    try {
      store.upsert([
        {
          id: "x",
          url: "https://x.example.com/p",
          title: "X",
          body: "x body unique",
          visits: 1,
          firstVisit: NOW,
          lastVisit: NOW,
        },
      ]);
      store.flush();
      expect(store.searchHost("nope.example.com", 100)).toEqual([]);
    } finally {
      store.close();
    }
  });
});

describe("Trie 域名按 label 拆词", () => {
  it("域名查询不再因点号断链而返回空", async () => {
    const trie = new TrieIndex();
    trie.addDocuments([
      { id: "home", url: "https://site.example.com/", title: "Site Home", lastVisitMs: 1 },
      { id: "guide", url: "https://site.example.com/guide", title: "Site Guide", lastVisitMs: 2 },
      { id: "py", url: "https://docs.python.org/", title: "Python Docs", lastVisitMs: 9 },
    ]);

    const hits = await trie.search("site.example.com", {
      signal: new AbortController().signal,
      limit: 8,
    });
    expect(hits.map((c) => c.id).sort()).toEqual(["guide", "home"]);
    expect(hits.every((c) => c.score === 1)).toBe(true);
  });

  it("跨站同名词不会排在本站前面", async () => {
    const trie = new TrieIndex();
    trie.addDocuments([
      { id: "py", url: "https://docs.python.org/", title: "Python Docs", lastVisitMs: 99 },
      { id: "docs", url: "https://docs.other.org/", title: "Other Docs", lastVisitMs: 99 },
      { id: "mine", url: "https://docs.python.org/3/", title: "My Docs", lastVisitMs: 1 },
    ]);
    const hits = await trie.search("docs.python.org", {
      signal: new AbortController().signal,
      limit: 8,
    });
    expect(hits[0].id).toBe("py");
    const docsIndex = hits.findIndex((c) => c.id === "docs");
    const mineIndex = hits.findIndex((c) => c.id === "mine");
    expect(mineIndex).toBeLessThan(docsIndex);
    expect(hits[docsIndex].score).toBeLessThan(hits[mineIndex].score);
  });

  it("普通文本前缀查询行为不变", async () => {
    const trie = new TrieIndex();
    trie.addDocuments([
      { id: "a", url: "https://z.com/", title: "github", lastVisitMs: 10 },
      { id: "b", url: "https://a.com/", title: "gitlab", lastVisitMs: 10 },
      { id: "c", url: "https://c.com/", title: "gitter", lastVisitMs: 20 },
    ]);
    const hits = await trie.search("git", {
      signal: new AbortController().signal,
      limit: 8,
    });
    expect(hits.map((c) => c.id)).toEqual(["c", "b", "a"]);
    expect(trie.prefixHit("githu")).toEqual({ exact: false, prefixLen: 5 });
    expect(trie.prefixHit("qqq")).toBeNull();
    // 域名形态仍能返回 exact 前缀信息（供 parser 的 local hint 使用）
    expect(trie.prefixHit("github.com")).toEqual({ exact: true, prefixLen: 9 });
  });
});
