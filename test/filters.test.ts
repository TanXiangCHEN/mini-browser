import { afterEach, describe, expect, it } from "vitest";
import {
  MetadataFilterIndex,
  RoaringBitmap,
  type DocMetaRow,
} from "../src/recall/filters";
import { PersistentIndex, type StoreDocument } from "../src/recall";

// ---------------------------------------------------------------------------
// RoaringBitmap：属性测试（对 Set 参考实现）
// ---------------------------------------------------------------------------

/** 确定性伪随机（LCG） */
function lcgSeq(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe("RoaringBitmap 对 Set 参考实现", () => {
  it("随机 add/remove/has 与 Set 零偏差（含容器转换）", () => {
    const rng = lcgSeq(2026);
    const bm = new RoaringBitmap();
    const ref = new Set<number>();
    for (let step = 0; step < 20000; step += 1) {
      const x = Math.floor(rng() * 200000);
      if (rng() < 0.6) {
        bm.add(x);
        ref.add(x);
      } else {
        bm.remove(x);
        ref.delete(x);
      }
      if (step % 997 === 0) {
        expect(bm.has(x)).toBe(ref.has(x));
        expect(bm.cardinality).toBe(ref.size);
      }
    }
    expect(bm.cardinality).toBe(ref.size);
    expect(bm.toArray()).toEqual([...ref].sort((a, b) => a - b));
    // 容器转换覆盖：插入 5000 个连续值触发数组 → 位图容器转换
    const big = new RoaringBitmap();
    for (let i = 0; i < 5000; i += 1) big.add(i);
    expect(big.cardinality).toBe(5000);
    for (let i = 0; i < 5000; i += 1) expect(big.has(i)).toBe(true);
    expect(big.has(5000)).toBe(false);
  });

  it("and / or / andNot 与集合运算一致", () => {
    const rng = lcgSeq(42);
    for (let round = 0; round < 50; round += 1) {
      const a = new RoaringBitmap();
      const b = new RoaringBitmap();
      const sa = new Set<number>();
      const sb = new Set<number>();
      for (let i = 0; i < 3000; i += 1) {
        const x = Math.floor(rng() * 100000);
        a.add(x);
        sa.add(x);
        const y = Math.floor(rng() * 100000);
        b.add(y);
        sb.add(y);
      }
      const andRef = [...sa].filter((x) => sb.has(x)).sort((p, q) => p - q);
      const orRef = [...new Set([...sa, ...sb])].sort((p, q) => p - q);
      const andNotRef = [...sa].filter((x) => !sb.has(x)).sort((p, q) => p - q);
      expect(a.and(b).toArray()).toEqual(andRef);
      expect(a.or(b).toArray()).toEqual(orRef);
      expect(a.andNot(b).toArray()).toEqual(andNotRef);
    }
  });

  it("非法取值：add 抛错、has 返回 false", () => {
    const bm = new RoaringBitmap();
    expect(() => bm.add(-1)).toThrow();
    expect(() => bm.add(1.5)).toThrow();
    expect(bm.has(-1)).toBe(false);
    expect(bm.has(NaN)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// MetadataFilterIndex：过滤语义
// ---------------------------------------------------------------------------

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function row(
  id: string,
  over: Partial<DocMetaRow> = {},
): DocMetaRow {
  return {
    id,
    lastSeen: NOW,
    visits: 1,
    lang: "zh",
    hosts: [`site-${id}.example.com`],
    ...over,
  };
}

describe("MetadataFilterIndex", () => {
  it("时间窗：滚动窗口互斥桶组合（today ⊂ week ⊂ month）", () => {
    const idx = new MetadataFilterIndex();
    idx.addDoc(row("today"));
    idx.addDoc(row("yesterday", { lastSeen: NOW - 2 * DAY }));
    idx.addDoc(row("lastWeek", { lastSeen: NOW - 5 * DAY }));
    idx.addDoc(row("lastMonth", { lastSeen: NOW - 20 * DAY }));
    idx.addDoc(row("ancient", { lastSeen: NOW - 90 * DAY }));

    const today = idx.composeMask({ timeWindow: "today" }, NOW)!;
    const week = idx.composeMask({ timeWindow: "week" }, NOW)!;
    const month = idx.composeMask({ timeWindow: "month" }, NOW)!;
    expect(today.hasDoc("today")).toBe(true);
    expect(today.hasDoc("yesterday")).toBe(false);
    expect(week.hasDoc("yesterday")).toBe(true);
    expect(week.hasDoc("lastMonth")).toBe(false);
    expect(month.hasDoc("lastMonth")).toBe(true);
    expect(month.hasDoc("ancient")).toBe(false);
    expect(month.cardinality()).toBe(4);
  });

  it("次数档 / 域名 / 语言：多值域名成员与空命中", () => {
    const idx = new MetadataFilterIndex();
    idx.addDoc(row("multi", { visits: 5, hosts: ["a.com", "b.com"] }));
    idx.addDoc(row("en-only", { lang: "en", visits: 1 }));

    const v5 = idx.composeMask({ minVisits: 5 }, NOW)!;
    expect(v5.hasDoc("multi")).toBe(true);
    expect(v5.hasDoc("en-only")).toBe(false);

    const hostA = idx.composeMask({ host: "a.com" }, NOW)!;
    const hostB = idx.composeMask({ host: "b.com" }, NOW)!;
    expect(hostA.hasDoc("multi")).toBe(true);
    expect(hostB.hasDoc("multi")).toBe(true); // 多值域名：每个 host 位图都含该 doc

    const langEn = idx.composeMask({ lang: "en" }, NOW)!;
    expect(langEn.hasDoc("en-only")).toBe(true);
    expect(langEn.hasDoc("multi")).toBe(false);

    // 未知域名 → 空掩码（全排除）；无条件 → null（不过滤）
    expect(idx.composeMask({ host: "nope.com" }, NOW)!.cardinality()).toBe(0);
    expect(idx.composeMask({}, NOW)).toBeNull();
  });

  it("维度间 AND：时间窗 AND 次数档 AND 域名", () => {
    const idx = new MetadataFilterIndex();
    idx.addDoc(row("hit", { visits: 5 }));
    idx.addDoc(row("old", { visits: 5, lastSeen: NOW - 10 * DAY }));
    idx.addDoc(row("rare", { visits: 1 }));
    const m = idx.composeMask(
      { timeWindow: "week", minVisits: 3, host: "site-hit.example.com" },
      NOW,
    )!;
    expect(m.hasDoc("hit")).toBe(true);
    expect(m.hasDoc("old")).toBe(false);
    expect(m.hasDoc("rare")).toBe(false);
  });

  it("标脏后掩码反映元数据变化；时间漂移超过 TTL 后重建", () => {
    const idx = new MetadataFilterIndex();
    idx.addDoc(row("a", { visits: 1 }));
    expect(idx.composeMask({ minVisits: 3 }, NOW)!.cardinality()).toBe(0);
    idx.addDoc(row("b", { visits: 9 }));
    // 同一 now：dirty 触发重建，新文档进入掩码
    expect(idx.composeMask({ minVisits: 3 }, NOW)!.hasDoc("b")).toBe(true);
    // removeDoc 后不再命中
    idx.removeDoc("b");
    expect(idx.composeMask({ minVisits: 3 }, NOW)!.hasDoc("b")).toBe(false);
    // 时间漂移：无写入也会因 TTL 重建，滚动窗口前移
    idx.addDoc(row("c", { lastSeen: NOW - 2 * DAY }));
    const later = NOW + 2 * DAY;
    const week = idx.composeMask({ timeWindow: "week" }, later)!;
    expect(week.hasDoc("c")).toBe(true); // 40 天前写入的 c 在 later-2d 视角仍是 4 天前
  });
});

// ---------------------------------------------------------------------------
// PersistentStore 集成：fts/vec 通道 fill-k 过滤
// ---------------------------------------------------------------------------

const dirs: string[] = [];
const tempDir = (): string => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const { join } = require("node:path") as typeof import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "filter-store-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  const { rmSync } = require("node:fs") as typeof import("node:fs");
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 句柄偶发占用，不阻塞
    }
  }
});

describe("PersistentStore 元数据过滤集成", () => {
  it("fts 通道：minVisits / timeWindow / host / lang 收窄候选", async () => {
    const index = new PersistentIndex({
      dbPath: `${tempDir()}/index.db`,
      embed: (t) => Array.from({ length: 8 }, (_, i) => (t.length % 7 + i) / 16),
    });
    await index.ready();
    const NOW2 = Date.now();
    const docs: StoreDocument[] = [];
    for (let i = 0; i < 12; i += 1) {
      docs.push({
        id: `d${i}`,
        url: `https://site${i}.example.com/p/${i}`,
        title: `文档 ${i} 关于主题${i}`,
        body: `第 ${i} 篇文档的正文内容，包含主题${i}的说明`,
        visits: i,
        lastVisit: i < 6 ? NOW2 - 40 * DAY : NOW2,
        lang: i < 3 ? "en" : "zh",
      });
    }
    await index.upsertDocuments(docs);
    await index.flush();
    const ctx = (filter?: Record<string, unknown>) => ({
      signal: new AbortController().signal,
      limit: 8,
      filter: filter as never,
    });
    const urlsOf = (r: Array<{ url: string }>) => r.map((c) => c.url);

    // 无过滤：8 条混合
    const base = await index.fts.search("文档", ctx());
    expect(base.length).toBe(8);

    // minVisits: 5 → 只剩 d5..d11（7 个可命中），全部满足 visits ≥ 5
    const v5 = await index.fts.search("文档", ctx({ minVisits: 5 }));
    expect(v5.length).toBe(7);
    for (const url of urlsOf(v5)) {
      const i = Number(url.match(/site(\d+)\./)![1] ?? "-1");
      expect(i).toBeGreaterThanOrEqual(5);
    }

    // timeWindow: week → 只剩最近 6 篇（d6..d11）
    const week = await index.fts.search("文档", ctx({ timeWindow: "week" }));
    expect(week.length).toBe(6);
    for (const url of urlsOf(week)) {
      const i = Number(url.match(/site(\d+)\./)![1] ?? "-1");
      expect(i).toBeGreaterThanOrEqual(6);
    }

    // host 定向：只剩该域名的别名
    const host = await index.fts.search("文档", ctx({ host: "site3.example.com" }));
    expect(urlsOf(host)).toEqual(["https://site3.example.com/p/3"]);

    // lang: en → 只剩 d0..d2
    const en = await index.fts.search("文档", ctx({ lang: "en" }));
    expect(en.length).toBe(3);
    for (const url of urlsOf(en)) {
      const i = Number(url.match(/site(\d+)\./)![1] ?? "-1");
      expect(i).toBeLessThan(3);
    }

    // 维度叠加：week AND lang=zh → d6..d11
    const combo = await index.fts.search(
      "文档",
      ctx({ timeWindow: "week", lang: "zh" }),
    );
    expect(combo.length).toBe(6);

    await index.close();
  }, 60_000);

  it("vec 通道：过滤后 top 候选满足条件且与无过滤口径同源", async () => {
    const dim = 16;
    const embed = (t: string): number[] => {
      let h = 0;
      for (let i = 0; i < t.length; i += 1) {
        h = (Math.imul(h, 31) + t.charCodeAt(i)) >>> 0;
      }
      const v = Array.from({ length: dim }, (_, i) => Math.sin((h + i * 97) * 0.1));
      const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
      return v.map((x) => x / n);
    };
    const index = new PersistentIndex({
      dbPath: `${tempDir()}/index.db`,
      embed,
    });
    await index.ready();
    const docs: StoreDocument[] = [];
    for (let i = 0; i < 12; i += 1) {
      docs.push({
        id: `d${i}`,
        url: `https://example.com/${i}`,
        title: `文档 ${i}`,
        body: `第 ${i} 篇验证文档`,
        visits: i < 6 ? 1 : 9,
      });
    }
    await index.upsertDocuments(docs.map((d) => ({ ...d, embedding: embed(d.title ?? "") })));
    await index.flush();
    const q = "文档 5";
    const raw = await index.vec.search(q, {
      signal: new AbortController().signal,
      limit: 8,
    });
    const filtered = await index.vec.search(q, {
      signal: new AbortController().signal,
      limit: 8,
      filter: { minVisits: 5 },
    });
    // 无过滤的 top-1 若满足条件，过滤后 top-1 不变（同一分数口径）
    if (raw.length > 0 && filtered.length > 0) {
      const topRaw = Number(raw[0].url.match(/(\d+)$/)![1] ?? "-1");
      if (topRaw >= 6) {
        expect(filtered[0].url).toBe(raw[0].url);
        expect(Math.abs(filtered[0].score - raw[0].score)).toBeLessThan(1e-9);
      }
    }
    for (const c of filtered) {
      const i = Number(c.url.match(/(\d+)$/)![1] ?? "-1");
      expect(i).toBeGreaterThanOrEqual(6);
    }
    await index.close();
  }, 60_000);
});
