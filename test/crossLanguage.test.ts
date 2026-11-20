import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCorpusPages } from "../eval/buildCorpus";
import { PersistentStore } from "../src/recall/persistentStore";

/**
 * 跨语言别名：真实网页语言信号（html lang / hreflang）的解析与使用边界。
 *
 * 约束（与需求一致）：
 * - 不同语言的正文绝不合并成一份，各自独立存储；
 * - hreflang 只用于两件事：检索结果按内容组归组、跳过跨语言的物理去重；
 * - 检索返回能看出该内容还有哪些语言版本（langAlternates）。
 */

const NOW = 1_700_000_000;

const EN_URL = "https://en.example.com/guide/alpha";
const ZH_URL = "https://zh.example.com/guide/alpha";
const HREFLANG = [
  { hreflang: "en", href: EN_URL },
  { hreflang: "zh-CN", href: ZH_URL },
];

const dirs: string[] = [];

function makeStore(): PersistentStore {
  const dir = mkdtempSync(join(tmpdir(), "cross-lang-test-"));
  dirs.push(dir);
  return new PersistentStore(join(dir, "cross-lang.db"), { now: () => NOW });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("语料自带语言信号", () => {
  it("同内容的 en / zh 版本互相声明 hreflang，且 html lang 与语言一致", () => {
    const pages = buildCorpusPages();
    const translated = pages.find((p) => p.kind === "translated")!;
    expect(translated).toBeDefined();
    expect(translated.hreflang).toHaveLength(2);
    const hrefs = translated.hreflang.map((a) => a.href);
    expect(hrefs).toContain(translated.url);
    const siblingLang = translated.lang === "en" ? "zh" : "en";
    const sibling = pages.find(
      (p) =>
        p.sameContent === translated.sameContent &&
        p.lang === siblingLang &&
        p.kind === "primary",
    )!;
    expect(sibling).toBeDefined();
    expect(hrefs).toContain(sibling.url);
    // 互指：兄弟页声明的是同一组 URL，因此存储层会算出同一个内容组键
    expect(sibling.hreflang.map((a) => a.href).sort()).toEqual([...hrefs].sort());
    expect(translated.htmlLang).toBe(
      translated.lang === "zh" ? "zh-CN" : "en",
    );
    expect(sibling.htmlLang).toBe(sibling.lang === "zh" ? "zh-CN" : "en");
  });

  it("镜像页是移动端副本而非语言版本，不声明 hreflang", () => {
    const mirror = buildCorpusPages().find((p) => p.kind === "mirror")!;
    expect(mirror).toBeDefined();
    expect(mirror.hreflang).toHaveLength(0);
    expect(mirror.htmlLang).toBe("zh-CN");
  });
});

describe("入库：语言关系是正文之外的独立信号", () => {
  it("跨语言版本即使正文完全一致也不物理合并，两份正文都保留", () => {
    const store = makeStore();
    try {
      const body = "Alpha guide about server rendering and cache warmup.";
      store.upsert([
        {
          id: "en",
          url: EN_URL,
          title: "Alpha Guide",
          body,
          lang: "en",
          htmlLang: "en",
          hreflang: HREFLANG,
          visits: 1,
          firstVisit: NOW,
          lastVisit: NOW,
        },
        {
          id: "zh",
          url: ZH_URL,
          title: "阿尔法指南",
          body,
          lang: "zh",
          htmlLang: "zh-CN",
          hreflang: HREFLANG,
          visits: 1,
          firstVisit: NOW,
          lastVisit: NOW,
        },
      ]);
      store.flush();

      expect(store.stats().documents).toBe(2);
      const en = store.debugGetDocument(EN_URL)!;
      const zh = store.debugGetDocument(ZH_URL)!;
      expect(en.docId).not.toBe(zh.docId);
      expect(en.body).toBe(body);
      expect(zh.body).toBe(body);
      // 同一内容组（组键 = 组内最小 canonical URL），但正文各存各的
      expect(en.langGroup).not.toBe("");
      expect(en.langGroup).toBe(zh.langGroup);
      expect(en.htmlLang).toBe("en");
      expect(zh.htmlLang).toBe("zh-CN");
    } finally {
      store.close();
    }
  });

  it("检索结果能看出该内容还有另一种语言版本", () => {
    const store = makeStore();
    try {
      store.upsert([
        {
          id: "en",
          url: EN_URL,
          title: "Alpha Guide",
          body: "alpha marker appears in the english body only",
          lang: "en",
          htmlLang: "en",
          hreflang: HREFLANG,
          visits: 3,
          firstVisit: NOW,
          lastVisit: NOW,
        },
        {
          id: "zh",
          url: ZH_URL,
          title: "阿尔法指南",
          body: "中文正文里也有 alpha 这个标记词",
          lang: "zh",
          htmlLang: "zh-CN",
          hreflang: HREFLANG,
          visits: 1,
          firstVisit: NOW,
          lastVisit: NOW,
        },
      ]);
      store.flush();

      const hits = store.searchFts("alpha", 8, "en");
      expect(hits.length).toBeGreaterThan(0);
      const enHit = hits.find((c) => c.url === EN_URL)!;
      expect(enHit).toBeDefined();
      expect(enHit.langAlternates).toEqual([{ lang: "zh", url: ZH_URL }]);
      expect(enHit.contentGroup).toBe(store.debugGetDocument(EN_URL)!.langGroup);
      // 正文没有被合并：搜索结果仍能按各自 URL 分别返回
      expect(hits.some((c) => c.url === ZH_URL)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("没有 hreflang 的普通结果不冒充内容组（contentGroup 退回 docId）", () => {
    const store = makeStore();
    try {
      store.upsert([
        {
          id: "solo",
          url: "https://solo.example.com/page",
          title: "Solo Page",
          body: "unique alpha content without language alternates",
          lang: "en",
          htmlLang: "en",
          visits: 1,
          firstVisit: NOW,
          lastVisit: NOW,
        },
      ]);
      store.flush();
      const hit = store.searchFts("alpha", 8)[0];
      expect(hit.contentGroup).toBe(store.debugGetDocument(hit.url)!.docId);
      expect(hit.langAlternates).toBeUndefined();
    } finally {
      store.close();
    }
  });
});
