import { describe, expect, it } from "vitest";
import { normalizeWithMap } from "../src/queryParser";

const cpLen = (s: string): number => Array.from(s).length;
const mapOf = (raw: string, cfg?: Parameters<typeof normalizeWithMap>[1]): number[] =>
  Array.from(normalizeWithMap(raw, cfg).offsetMap);

describe("normalizeWithMap 必须覆盖用例", () => {
  it("'  Hello   World '", () => {
    const r = normalizeWithMap("  Hello   World ");
    expect(r.normalized).toBe(" hello world ");
    expect(Array.from(r.offsetMap)).toEqual([
      0, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14, 15, 16,
    ]);
    expect(r.offsetMap[cpLen(r.normalized)]).toBe(16);

    // 每个输出位置都能反查回原串对应字符（大小写已归一小写）
    for (let i = 0; i < cpLen(r.normalized); i += 1) {
      const src = "  Hello   World ".slice(r.offsetMap[i], r.offsetMap[i] + 1);
      expect(src.toLowerCase()).toBe(r.normalized[i]);
    }
  });

  it("'ＷＩＤＥ　ＴＥＸＴ' → 'wide text'", () => {
    const r = normalizeWithMap("ＷＩＤＥ　ＴＥＸＴ");
    expect(r.normalized).toBe("wide text");
    expect(Array.from(r.offsetMap)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("'㍿' → '株式会社'，4 个输出共享原始下标 0", () => {
    const r = normalizeWithMap("㍿");
    expect(r.normalized).toBe("株式会社");
    expect(Array.from(r.offsetMap)).toEqual([0, 0, 0, 0, 1]);
  });

  it("'e\\u0301' → 'é'，2 个输入码点合成 1 个输出", () => {
    const r = normalizeWithMap("e\u0301");
    expect(r.normalized).toBe("é");
    expect(Array.from(r.offsetMap)).toEqual([0, 2]);
  });

  it("'😀a' 代理对不被切断", () => {
    const r = normalizeWithMap("😀a");
    expect(r.normalized).toBe("😀a");
    expect(Array.from(r.offsetMap)).toEqual([0, 2, 3]);
  });

  it("'a\\u200bb' 零宽字符删除且不占位", () => {
    const r = normalizeWithMap("a\u200bb");
    expect(r.normalized).toBe("ab");
    expect(Array.from(r.offsetMap)).toEqual([0, 2, 3]);
  });

  it("'a\\u0000b' 控制字符删除", () => {
    const r = normalizeWithMap("a\u0000b");
    expect(r.normalized).toBe("ab");
    expect(Array.from(r.offsetMap)).toEqual([0, 2, 3]);
  });

  it(">10k 字符大段文本不抛异常且映射单调不减", () => {
    const raw = "中文ＧitＨub．com 😀\t".repeat(1500);
    expect(raw.length).toBeGreaterThan(10000);

    expect(() => normalizeWithMap(raw)).not.toThrow();

    const r = normalizeWithMap(raw);
    const map = r.offsetMap;
    expect(map.length).toBe(cpLen(r.normalized) + 1);
    expect(map[map.length - 1]).toBe(raw.length);
    for (let i = 0; i < map.length - 1; i += 1) {
      expect(map[i]).toBeGreaterThanOrEqual(0);
      expect(map[i]).toBeLessThanOrEqual(raw.length);
      expect(map[i + 1]).toBeGreaterThanOrEqual(map[i]);
    }
  });
});

describe("offsetMap 不变量", () => {
  const samples = [
    "",
    "abc",
    "  Hello   World ",
    "ＷＩＤＥ　ＴＥＸＴ",
    "㍿",
    "e\u0301",
    "😀a",
    "a\u200bb",
    "a\u0000b",
    "a\tb\nc\rd",
    "ＧitＨub．com",
    "中".repeat(50),
  ];

  it("长度、哨兵与取值范围", () => {
    for (const raw of samples) {
      const r = normalizeWithMap(raw);
      const n = cpLen(r.normalized);
      expect(r.offsetMap.length).toBe(n + 1);
      expect(r.offsetMap[n]).toBe(raw.length);
      for (let i = 0; i < r.offsetMap.length; i += 1) {
        expect(r.offsetMap[i]).toBeGreaterThanOrEqual(0);
        expect(r.offsetMap[i]).toBeLessThanOrEqual(raw.length);
      }
    }
  });

  it("offsetMap 单调不减", () => {
    for (const raw of samples) {
      const map = normalizeWithMap(raw).offsetMap;
      for (let i = 0; i + 1 < map.length; i += 1) {
        expect(map[i + 1]).toBeGreaterThanOrEqual(map[i]);
      }
    }
  });

  it("合法区间反查：raw.slice(offsetMap[s], offsetMap[e]) 非空", () => {
    // 注意：1→N 的 NFKC 展开（如 ㍿ → 株式会社）会让相邻输出共享同一原始下标，
    // 此时 [s,e) 若不跨过下一个不同的原始下标，反查切片就是空串。
    // 因此这里断言「映射到不同原始起点」的区间非空。
    for (const raw of samples) {
      const { normalized, offsetMap } = normalizeWithMap(raw);
      const n = cpLen(normalized);
      for (let s = 0; s < n; s += 1) {
        for (let e = s + 1; e <= n; e += 1) {
          if (offsetMap[e] > offsetMap[s]) {
            expect(raw.slice(offsetMap[s], offsetMap[e])).not.toBe("");
          }
        }
      }
    }
  });

  it("规范化后的 ASCII 输入是恒等变换", () => {
    for (const a of ["", "abc", "github.com", "hello world 123", "a-b_c/d?e=1"]) {
      expect(normalizeWithMap(a).normalized).toBe(a);
    }
  });
});

describe("端到端：用 offsetMap 反查高亮区间", () => {
  it("normalizeWithMap('ＧitＨub．com') 中 github 映射回 'ＧitＨub'", () => {
    const raw = "ＧitＨub．com";
    const { normalized, offsetMap } = normalizeWithMap(raw);
    expect(normalized).toBe("github.com");

    const s = normalized.indexOf("github");
    expect(s).toBe(0);
    const e = s + "github".length;
    expect(normalized.slice(s, e)).toBe("github");
    expect(raw.slice(offsetMap[s], offsetMap[e])).toBe("ＧitＨub");
  });
});

describe("配置开关", () => {
  it("lowerCase=false 保留大小写", () => {
    expect(normalizeWithMap("Hello", { lowerCase: false }).normalized).toBe("Hello");
  });

  it("collapseWhitespace=false 保留连续空白", () => {
    const r = normalizeWithMap("a  b", { collapseWhitespace: false });
    expect(r.normalized).toBe("a  b");
    expect(Array.from(r.offsetMap)).toEqual([0, 1, 2, 3, 4]);
  });

  it("stripControl=false 保留控制字符", () => {
    const r = normalizeWithMap("a\u0000b", { stripControl: false });
    expect(r.normalized).toBe("a\u0000b");
    expect(Array.from(r.offsetMap)).toEqual([0, 1, 2, 3]);
  });

  it("unifyTrad + 注入 tradToSimp 生效", () => {
    const r = normalizeWithMap("中國", {
      unifyTrad: true,
      tradToSimp: (ch) => (ch === "國" ? "国" : ch),
    });
    expect(r.normalized).toBe("中国");
    expect(Array.from(r.offsetMap)).toEqual([0, 1, 2]);
  });

  it("unifyTrad 默认关闭且注入为空时不失效", () => {
    expect(normalizeWithMap("中國").normalized).toBe("中國");
    expect(mapOf("中國", { unifyTrad: false }).length).toBe(3);
  });
});
