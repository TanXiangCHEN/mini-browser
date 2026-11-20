import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PersistentStore } from "../src/recall/persistentStore";
import { stripIntentModifiers } from "../src/recall/fts";

/**
 * 放宽档：意图修饰词（api / docs / 用法 / 怎么用…）不在目标文档里时，
 * 整篇级 FTS 的 AND 判定会把「实体词 + 意图词」的地址栏查询打成零结果
 * （"binascii api"、"500 Internal 用法"）。放宽档剥离意图词后重试，
 * 实体词仍要求全部命中。
 *
 * 2026-11-10（阶段③）修正触发条件：原来是「严格档**全空**才兜底」，
 * 但意图词不在期望页里时严格档往往**不空**——语料里恰好含「实体 + 意图词」
 * 的噪声文档会顶上来，把期望页挤出候选池。现在改成**并行取候选、合并后统一排序**。
 */

const NOW = 1_700_000_000;
const dirs: string[] = [];

function makeStore(): PersistentStore {
  const dir = mkdtempSync(join(tmpdir(), "intent-modifier-test-"));
  dirs.push(dir);
  return new PersistentStore(join(dir, "store.db"), { now: () => NOW });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 目标页：标题里有实体词，但通篇没有 "api"；另一页把 "api" 撑成高频词 */
function seed(store: PersistentStore): void {
  store.upsert([
    {
      id: "binascii",
      url: "https://docs.example.com/library/binascii.html",
      title: "binascii — Python documentation",
      body: "The binascii module contains low-level binary data manipulation primitives.",
      visits: 5,
      firstVisit: NOW,
      lastVisit: NOW,
    },
    {
      id: "api",
      url: "https://docs.example.com/dev/api.html",
      title: "Web API guide",
      body: "api api api api api api api api api api api api api api api",
      visits: 3,
      firstVisit: NOW,
      lastVisit: NOW,
    },
  ]);
  store.flush();
}

/**
 * 「噪声顶掉期望页」的种子：
 * 目标页标题含实体词但没有 "api"；噪声页正文同时含实体词与 "api"，
 * 于是严格档（实体 AND 意图词）**非空**、但命中的是噪声页。
 */
function seedWithNoise(store: PersistentStore): void {
  store.upsert([
    {
      id: "target",
      url: "https://docs.example.com/library/binascii.html",
      title: "binascii — Python documentation",
      body: "The binascii module contains low-level binary data manipulation primitives.",
      visits: 5,
      firstVisit: NOW,
      lastVisit: NOW,
    },
    {
      id: "noise",
      url: "https://docs.example.com/dev/api.html",
      title: "Web API guide",
      body: "binascii api api api api api api api api api api api api api api api",
      visits: 3,
      firstVisit: NOW,
      lastVisit: NOW,
    },
  ]);
  store.flush();
}

describe("意图修饰词剥离", () => {
  it("剥掉拉丁与中文意图词，保留实体词", () => {
    expect(stripIntentModifiers("binascii api")?.text).toBe("binascii");
    expect(stripIntentModifiers("500 Internal 用法")?.text).toBe("500 Internal");
    expect(stripIntentModifiers("cancelBubble 怎么用")?.text).toBe("cancelBubble");
    expect(stripIntentModifiers("web api 用法")?.text).toBe("web");
  });

  it("没有意图词时返回 null（不触发放宽）", () => {
    expect(stripIntentModifiers("binascii")).toBeNull();
    expect(stripIntentModifiers("web 指南")).toBeNull(); // 指南 不在修饰词表
    expect(stripIntentModifiers("")).toBeNull();
  });

  it("不误伤更长的词（apiserver 不是 api）", () => {
    expect(stripIntentModifiers("apiserver")).toBeNull();
    expect(stripIntentModifiers("apiserver api")?.text).toBe("apiserver");
  });

  it("优先只剥末尾的意图词：实体里的同形词不能被一起剥掉", () => {
    // 实体是 "CssRule - API"，末尾的 "api" 才是意图词
    expect(stripIntentModifiers("CssRule - API api")?.text).toBe("CssRule - API");
    // 实体是 "Animation - APIs"（复数），末尾的 "api" 才是意图词
    expect(stripIntentModifiers("Animation - APIs api")?.text).toBe("Animation - APIs");
    expect(stripIntentModifiers("CSP - Glossary api")?.text).toBe("CSP - Glossary");
  });

  it("末尾剥不到意图词时回退到「删掉全部独立意图词段」", () => {
    // 意图词写在前面，末尾是普通词
    expect(stripIntentModifiers("api python list")?.text).toBe("python list");
  });
});

describe("放宽档召回", () => {
  it("严格档能召回时行为不变", () => {
    const store = makeStore();
    try {
      seed(store);
      const hits = store.searchFts("binascii", 8);
      expect(hits.map((c) => c.url)).toContain(
        "https://docs.example.com/library/binascii.html",
      );
    } finally {
      store.close();
    }
  });

  it("实体词 + 意图词（意图词不在文档里）也能召回目标页", () => {
    const store = makeStore();
    try {
      seed(store);
      const hits = store.searchFts("binascii api", 8);
      expect(hits.map((c) => c.url)).toContain(
        "https://docs.example.com/library/binascii.html",
      );
      // 目标页排在最前（实体词在标题里，别名命中优先）
      expect(hits[0].url).toBe("https://docs.example.com/library/binascii.html");
    } finally {
      store.close();
    }
  });

  it("严格档有噪声命中时也救回目标页（阶段③的核心修复）", () => {
    const store = makeStore();
    try {
      seedWithNoise(store);
      const hits = store.searchFts("binascii api", 8);
      const urls = hits.map((c) => c.url);
      // 噪声页确实被严格档召回了（否则这条测试测不到修复点）
      expect(urls).toContain("https://docs.example.com/dev/api.html");
      // 期望页仍必须被救回来，并且排在最前
      expect(urls).toContain("https://docs.example.com/library/binascii.html");
      expect(hits[0].url).toBe("https://docs.example.com/library/binascii.html");
    } finally {
      store.close();
    }
  });

  it("放宽带度不制造误召回：实体词本身不存在的查询仍然返回空", () => {
    const store = makeStore();
    try {
      seed(store);
      expect(store.searchFts("nonexistentterm api", 8)).toEqual([]);
      expect(store.searchFts("nonexistentterm 用法", 8)).toEqual([]);
    } finally {
      store.close();
    }
  });
});
