import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mirrorKeyOf } from "../src/recall/mirrorUrl";
import { PersistentStore } from "../src/recall/persistentStore";
import { simhash64, simhashDistance } from "../src/recall/simhash";

/**
 * URL 结构镜像的三条信号（必须同时成立）：
 * 1) host 只差 www. / m. / mobile. 这类站点前缀；
 * 2) path 完全一致；
 * 3) 差异只在跟踪参数（utm_* / fbclid / ref 等）。
 *
 * 缺任意一条都不算镜像；同 host 不同 path 绝不能被跟踪参数剥离误伤。
 */

const BASE_BODY =
  "先建立可复现的基线，固定版本后只在单节点开启协商缓存，日志按十秒采样。";
const FAR_BODY =
  "浏览器握手阶段的证书链校验与加密套件协商记录，和缓存主题没有重合。";
const THIRD_BODY =
  "容量评估与灰度发布的操作记录，围绕分片迁移和回滚窗口展开，与缓存无关。";

const dirs: string[] = [];

function makeStore(): PersistentStore {
  const dir = mkdtempSync(join(tmpdir(), "mirror-url-test-"));
  dirs.push(dir);
  return new PersistentStore(join(dir, "mirror.db"), { now: () => 1_700_000_000 });
}

function page(url: string, body: string, title = "服务端渲染 · 快速入门") {
  return {
    id: url,
    url,
    title,
    body,
    lang: "zh",
    visits: 1,
    firstVisit: 1_700_000_000,
    lastVisit: 1_700_000_000,
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("mirrorKeyOf：三条信号同时成立", () => {
  it("m. 前缀 + 仅 utm 参数差异 → 同一镜像键", () => {
    expect(
      mirrorKeyOf("https://m.developer.mozilla.org/zh/performance/browser-cache?utm_source=share"),
    ).toBe(mirrorKeyOf("https://developer.mozilla.org/zh/performance/browser-cache"));
  });

  it("www. 前缀差异 → 同一镜像键", () => {
    expect(mirrorKeyOf("https://www.example.com/a/b")).toBe(
      mirrorKeyOf("https://example.com/a/b"),
    );
  });

  it("同 host 不同 path → 镜像键不同", () => {
    expect(mirrorKeyOf("https://example.com/a/b")).not.toBe(
      mirrorKeyOf("https://example.com/a/c"),
    );
  });

  it("同 host 同 path 但非跟踪参数不同 → 镜像键不同", () => {
    expect(mirrorKeyOf("https://example.com/a?page=1")).not.toBe(
      mirrorKeyOf("https://example.com/a?page=2"),
    );
  });

  it("host 差异超出站点前缀 → 镜像键不同", () => {
    expect(mirrorKeyOf("https://a.example.com/x")).not.toBe(
      mirrorKeyOf("https://b.example.com/x"),
    );
  });

  it("跟踪参数顺序无关，非跟踪参数保持一致", () => {
    expect(mirrorKeyOf("https://example.com/a?b=2&a=1&utm_medium=x")).toBe(
      mirrorKeyOf("https://example.com/a?a=1&b=2"),
    );
  });
});

describe("URL 镜像归并（存储层）", () => {
  it("移动镜像 + 正文差异很大 → 仍按 URL 结构合并，正文只存一份", () => {
    expect(
      simhashDistance(simhash64(BASE_BODY)!, simhash64(FAR_BODY)!),
    ).toBeGreaterThan(3);

    const store = makeStore();
    try {
      store.upsert([
        page("https://developer.mozilla.org/zh/performance/browser-cache", BASE_BODY),
        page(
          "https://m.developer.mozilla.org/zh/performance/browser-cache?utm_source=share",
          FAR_BODY,
        ),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(1);
      expect(store.stats().aliases).toBe(2);
      const primary = store.debugGetDocument(
        "https://developer.mozilla.org/zh/performance/browser-cache",
      )!;
      const mirror = store.debugGetDocument(
        "https://m.developer.mozilla.org/zh/performance/browser-cache?utm_source=share",
      )!;
      expect(mirror.docId).toBe(primary.docId);
      expect(mirror.body).toBe(BASE_BODY);
      expect(mirror.aliasCount).toBe(2);
    } finally {
      store.close();
    }
  });

  it("同 path、仅跟踪参数不同 → 合并", () => {
    const store = makeStore();
    try {
      store.upsert([
        page("https://example.com/docs/cache", BASE_BODY),
        page("https://example.com/docs/cache?fbclid=abc123&ref=newsletter", FAR_BODY),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(1);
      expect(store.stats().aliases).toBe(2);
    } finally {
      store.close();
    }
  });

  it("www. 前缀差异 → 合并", () => {
    const store = makeStore();
    try {
      store.upsert([
        page("https://example.com/docs/cache", BASE_BODY),
        page("https://www.example.com/docs/cache", FAR_BODY),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(1);
      expect(store.stats().aliases).toBe(2);
    } finally {
      store.close();
    }
  });

  it("同 host 不同 path → 不合并（不因跟踪参数剥离误伤）", () => {
    const store = makeStore();
    try {
      store.upsert([
        page("https://example.com/docs/cache", BASE_BODY),
        page("https://example.com/docs/cache-v2?utm_source=share", FAR_BODY),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(2);
      expect(store.stats().aliases).toBe(2);
      const a = store.debugGetDocument("https://example.com/docs/cache")!;
      const b = store.debugGetDocument("https://example.com/docs/cache-v2?utm_source=share")!;
      expect(a.docId).not.toBe(b.docId);
      expect(a.body).toBe(BASE_BODY);
      expect(b.body).toBe(FAR_BODY);
    } finally {
      store.close();
    }
  });

  it("三个条件缺一（host 差异超出前缀 / 非跟踪参数不同）→ 不合并", () => {
    const store = makeStore();
    try {
      store.upsert([
        page("https://a.example.com/docs/cache", BASE_BODY),
        page("https://b.example.com/docs/cache", FAR_BODY),
        page("https://a.example.com/docs/cache?page=2", THIRD_BODY),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(3);
      expect(store.stats().aliases).toBe(3);
    } finally {
      store.close();
    }
  });

  it("语言不同时仍不物理合并（镜像键相同也不合并正文）", () => {
    const store = makeStore();
    try {
      store.upsert([
        { ...page("https://example.com/docs/cache", BASE_BODY), lang: "zh" },
        {
          ...page("https://m.example.com/docs/cache", FAR_BODY),
          lang: "en",
          title: "Server-side rendering quickstart",
        },
      ]);
      store.flush();

      expect(store.stats().documents).toBe(2);
      expect(store.stats().aliases).toBe(2);
    } finally {
      store.close();
    }
  });
});
