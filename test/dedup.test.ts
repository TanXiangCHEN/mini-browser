import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PersistentStore } from "../src/recall/persistentStore";
import { simhash64, simhashDistance } from "../src/recall/simhash";

/**
 * 去重（SimHash 近似合并）的判据测试。
 *
 * 标注语义（与 eval/dedupEval.ts 一致）：
 * - 同一内容的镜像 / 多语言版本应当合并；
 * - 同模板但不同类目的文章不能因为正文高度相似被并成一篇；
 * - 正文完全一致时保留原有「同正文不同 URL → 别名」语义。
 */

const SENTENCES = [
  "服务端渲染的快速入门流程先准备环境再配置参数。",
  "采样日志时固定时间窗口，避免把噪声当成回归。",
  "回滚方案要提前写好，灰度节点只承接一小部分流量。",
  "验证输出结果时关注首屏时间与错误率的同步变化。",
  "全部步骤都在同一台机器上完成，不依赖额外的服务。",
  "出现异常先对照基线快照，再决定是否继续扩大范围。",
  "每一步都记录输入与输出，方便事后复盘与对照。",
  "容量评估放在最后，先用小流量确认稳定再扩容。",
  "监控面板保留关键指标，避免被无关的曲线干扰。",
  "文档里写清楚假设，后续维护的人才知道边界。",
];

const BASE_BODY = SENTENCES.join("");
/** 镜像页：正文只多插入一条唯一标记，标题一致 */
const MIRROR_BODY = BASE_BODY.replace(
  SENTENCES[3],
  `${SENTENCES[3]}本页样例编号第八号。`,
);
/** 同类目不同文章：只改类目词，正文仍然近似 */
const CROSS_CATEGORY_BODY = BASE_BODY.replace("快速入门", "深入指南");
/** 真正无关的正文 */
const FAR_BODY =
  "浏览器缓存策略的配置记录勘误与迁移手册，内容围绕证书、加密套件与握手细节展开，和上文的主题没有重合。";

const MIRROR_TITLE = "服务端渲染 · 快速入门";
const OTHER_CATEGORY_TITLE = "服务端渲染 · 深入指南";
const OTHER_TOPIC_TITLE = "浏览器缓存策略 · 配置参考";

const dirs: string[] = [];

function makeStore(): PersistentStore {
  const dir = mkdtempSync(join(tmpdir(), "dedup-test-"));
  dirs.push(dir);
  return new PersistentStore(join(dir, "dedup.db"), { now: () => 1_700_000_000 });
}

function page(url: string, title: string, body: string) {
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

describe("去重判据：SimHash + 标题重合", () => {
  it("近似正文 + 标题一致（镜像）→ 合并为一条内容、两条别名", () => {
    const distance = simhashDistance(
      simhash64(BASE_BODY)!,
      simhash64(MIRROR_BODY)!,
    );
    expect(distance).toBeLessThanOrEqual(3);

    const store = makeStore();
    try {
      store.upsert([
        page("https://site.example.com/react-ssr/quickstart", MIRROR_TITLE, BASE_BODY),
        page("https://m.site.example.com/react-ssr/quickstart", MIRROR_TITLE, MIRROR_BODY),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(1);
      expect(store.stats().aliases).toBe(2);
      const first = store.debugGetDocument("https://site.example.com/react-ssr/quickstart")!;
      const mirror = store.debugGetDocument("https://m.site.example.com/react-ssr/quickstart")!;
      expect(first.docId).toBe(mirror.docId);
      expect(mirror.aliasCount).toBe(2);
    } finally {
      store.close();
    }
  });

  it("近似正文但标题不重合（同主题不同类目）→ 不合并", () => {
    const distance = simhashDistance(
      simhash64(BASE_BODY)!,
      simhash64(CROSS_CATEGORY_BODY)!,
    );
    expect(distance).toBeLessThanOrEqual(3);

    const store = makeStore();
    try {
      store.upsert([
        page("https://site.example.com/react-ssr/quickstart", MIRROR_TITLE, BASE_BODY),
        page("https://site.example.com/react-ssr/deep-dive", OTHER_CATEGORY_TITLE, CROSS_CATEGORY_BODY),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(2);
      expect(store.stats().aliases).toBe(2);
      const a = store.debugGetDocument("https://site.example.com/react-ssr/quickstart")!;
      const b = store.debugGetDocument("https://site.example.com/react-ssr/deep-dive")!;
      expect(a.docId).not.toBe(b.docId);
      expect(a.aliasCount).toBe(1);
      expect(b.aliasCount).toBe(1);
      expect(a.body).toBe(BASE_BODY);
      expect(b.body).toBe(CROSS_CATEGORY_BODY);
    } finally {
      store.close();
    }
  });

  it("正文完全一致但标题不同 → 仍合并（保留「同正文不同 URL」语义）", () => {
    const store = makeStore();
    try {
      store.upsert([
        page("https://a.example.com/p", MIRROR_TITLE, BASE_BODY),
        page("https://b.example.com/p", OTHER_TOPIC_TITLE, BASE_BODY),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(1);
      expect(store.stats().aliases).toBe(2);
      const a = store.debugGetDocument("https://a.example.com/p")!;
      const b = store.debugGetDocument("https://b.example.com/p")!;
      expect(a.docId).toBe(b.docId);
    } finally {
      store.close();
    }
  });

  it("距离超过阈值时，即使标题一致也不合并", () => {
    const distance = simhashDistance(
      simhash64(BASE_BODY)!,
      simhash64(FAR_BODY)!,
    );
    expect(distance).toBeGreaterThan(3);

    const store = makeStore();
    try {
      store.upsert([
        page("https://site.example.com/react-ssr/quickstart", MIRROR_TITLE, BASE_BODY),
        page("https://site.example.com/browser-cache/config", MIRROR_TITLE, FAR_BODY),
      ]);
      store.flush();

      expect(store.stats().documents).toBe(2);
      const a = store.debugGetDocument("https://site.example.com/react-ssr/quickstart")!;
      const b = store.debugGetDocument("https://site.example.com/browser-cache/config")!;
      expect(a.docId).not.toBe(b.docId);
    } finally {
      store.close();
    }
  });
});
