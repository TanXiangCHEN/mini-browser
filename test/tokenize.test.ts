import { describe, expect, it } from "vitest";
import {
  buildVariants,
  normalizeWithMap,
  tokenize,
  type QueryVariant,
  type Token,
} from "../src/queryParser";

const cpLen = (s: string): number => Array.from(s).length;

const norm = (raw: string): string => normalizeWithMap(raw).normalized;

const tok = (raw: string, locale = "zh-CN"): Token[] => tokenize(norm(raw), locale);

const variantsFor = (raw: string, locale = "zh-CN"): QueryVariant[] => {
  const n = norm(raw);
  return buildVariants(raw, n, tokenize(n, locale), locale);
};

const kindsOf = (vs: QueryVariant[]): string[] => vs.map((v) => v.kind);

// CJK 基本区/扩展 A/兼容区
const CJK_CHAR_RE = /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]$/;

const assertTokenSliceInvariant = (normalized: string, tokens: Token[]): void => {
  for (const t of tokens) {
    expect(t.start).toBeGreaterThanOrEqual(0);
    expect(t.end).toBeGreaterThan(t.start);
    expect(t.end).toBeLessThanOrEqual(normalized.length);
    expect(normalized.slice(t.start, t.end)).toBe(t.text);
  }
};

describe("tokenize", () => {
  it("'github.com'", () => {
    const n = norm("github.com");
    const tokens = tokenize(n, "en-US");
    expect(tokens.map((t) => [t.text, t.kind, t.start, t.end, t.isTail])).toEqual([
      ["github", "latin", 0, 6, false],
      ["com", "latin", 7, 10, true],
    ]);
    assertTokenSliceInvariant(n, tokens);
  });

  it("'前端 搜索'：不得出现跨空格 bigram", () => {
    const n = norm("前端 搜索");
    const tokens = tokenize(n, "zh-CN");
    const bigrams = tokens.filter((t) => cpLen(t.text) === 2);
    expect(bigrams.map((t) => t.text)).toEqual(["前端", "搜索"]);
    expect(tokens.some((t) => t.text === "端搜")).toBe(false);
    for (const t of tokens) {
      expect(t.text).not.toContain(" ");
    }
    assertTokenSliceInvariant(n, tokens);
  });

  it("'abc中文123'：不跨文字体系产出 bigram", () => {
    const n = norm("abc中文123");
    const tokens = tokenize(n, "zh-CN");
    expect(tokens.map((t) => [t.text, t.kind])).toEqual([
      ["abc", "latin"],
      ["中", "cjk"],
      ["文", "cjk"],
      ["中文", "cjk"],
      ["123", "digit"],
    ]);
    assertTokenSliceInvariant(n, tokens);
  });

  it("空串 / 纯标点 / 纯空白返回空数组", () => {
    expect(tokenize("", "zh-CN")).toEqual([]);
    expect(tokenize("!!!", "zh-CN")).toEqual([]);
    expect(tokenize("   ", "zh-CN")).toEqual([]);
  });

  it("'iOS 18 更新'", () => {
    const n = norm("iOS 18 更新");
    expect(n).toBe("ios 18 更新");
    const tokens = tokenize(n, "zh-CN");
    expect(tokens.map((t) => [t.text, t.kind, t.start, t.end])).toEqual([
      ["ios", "latin", 0, 3],
      ["18", "digit", 4, 6],
      ["更", "cjk", 7, 8],
      ["新", "cjk", 8, 9],
      ["更新", "cjk", 7, 9],
    ]);
    expect(tokens[tokens.length - 1].isTail).toBe(true);
    assertTokenSliceInvariant(n, tokens);
  });

  it("emoji 跳过且偏移不被打乱", () => {
    const n = norm("abc😀def");
    const tokens = tokenize(n, "en-US");
    expect(tokens.map((t) => [t.text, t.start, t.end])).toEqual([
      ["abc", 0, 3],
      ["def", 5, 8],
    ]);
    assertTokenSliceInvariant(n, tokens);

    const n2 = norm("😀github.com");
    const tokens2 = tokenize(n2, "en-US");
    expect(tokens2[0].start).toBe(2);
    assertTokenSliceInvariant(n2, tokens2);
  });

  it("字母数字混合为 mixed", () => {
    const n = "abc123def";
    const tokens = tokenize(n, "en-US");
    expect(tokens).toHaveLength(1);
    expect(tokens[0].kind).toBe("mixed");
    expect(tokens[0].text).toBe("abc123def");
  });

  it("超长串（10k 字符）不抛异常", () => {
    const n = "中".repeat(10000);
    const tokens = tokenize(n, "zh-CN");
    expect(tokens).toHaveLength(10000 + 9999);
    assertTokenSliceInvariant(n, tokens);
  });
});

describe("tokenize 不变量", () => {
  const corpus = [
    "",
    "github.com",
    "前端 搜索",
    "abc中文123",
    "ios 18 更新",
    "abc😀def",
    "中文",
    "a1b2 中",
    "hello-world",
  ];

  it("切片一致、区间合法、last 为唯一 isTail", () => {
    for (const raw of corpus) {
      const n = norm(raw);
      const tokens = tokenize(n, "zh-CN");
      assertTokenSliceInvariant(n, tokens);
      tokens.forEach((t, idx) => {
        expect(t.start).toBeLessThan(t.end);
        expect(t.isTail).toBe(idx === tokens.length - 1);
      });
    }
  });

  it("bigram 的两字必须相邻且同属 CJK", () => {
    for (const raw of corpus) {
      const n = norm(raw);
      const tokens = tokenize(n, "zh-CN");
      for (const t of tokens) {
        if (t.kind !== "cjk") continue;
        const chars = Array.from(t.text);
        if (chars.length !== 2) continue;
        expect(chars.every((c) => CJK_CHAR_RE.test(c))).toBe(true);
        // slice === text 已保证两字在 normalized 中无缝相邻
        expect(n.slice(t.start, t.end)).toBe(chars[0] + chars[1]);
      }
    }
  });
});

describe("buildVariants", () => {
  it("'zhw' 只出 init，不出 full", () => {
    const vs = variantsFor("zhw");
    expect(kindsOf(vs)).toEqual(["norm", "pinyinInit"]);
    const init = vs.find((v) => v.kind === "pinyinInit")!;
    expect(init.text).toBe("zhw");
    expect(init.weight).toBe(0.8);
    expect(init.from).toBe(0);
    expect(init.to).toBe(3);
  });

  it("'zhiwang' 出 full，不出 init", () => {
    const vs = variantsFor("zhiwang");
    expect(kindsOf(vs)).toEqual(["norm", "pinyinFull"]);
    const full = vs.find((v) => v.kind === "pinyinFull")!;
    expect(full.text).toBe("zhiwang");
    expect(full.weight).toBe(0.9);
  });

  it("'hello' 不出任何拼音变体", () => {
    expect(kindsOf(variantsFor("hello"))).toEqual(["norm"]);
  });

  it("'github.com' 点号导致无拼音变体", () => {
    expect(kindsOf(variantsFor("github.com"))).toEqual(["norm"]);
  });

  it("'ＧitＨub．com' norm 与 raw 并存", () => {
    const vs = variantsFor("ＧitＨub．com");
    expect(kindsOf(vs)).toEqual(["norm", "raw"]);
    const n = vs.find((v) => v.kind === "norm")!;
    const r = vs.find((v) => v.kind === "raw")!;
    expect(n.text).toBe("github.com");
    expect(n.weight).toBe(1);
    expect(r.text).toBe("ＧitＨub．com");
    expect(r.weight).toBe(0.6);
    expect(n.text).not.toBe(r.text);
  });

  it("'前端 搜索' 有 despaced，无拼音", () => {
    const vs = variantsFor("前端 搜索");
    expect(kindsOf(vs)).toEqual(["norm", "despaced"]);
    const d = vs.find((v) => v.kind === "despaced")!;
    expect(d.text).toBe("前端搜索");
    expect(d.weight).toBe(0.7);
    expect(vs.some((v) => v.kind.startsWith("pinyin"))).toBe(false);
  });

  it("locale=en-US 不产生拼音变体", () => {
    expect(kindsOf(variantsFor("zhw", "en-US"))).toEqual(["norm"]);
  });
});

describe("buildVariants 不变量", () => {
  const corpus = [
    "zhw",
    "zhiwang",
    "hello",
    "github.com",
    "ＧitＨub．com",
    "前端 搜索",
    "abc 123",
    "中国 移动",
  ];

  it("text 非空、weight ∈ (0,1]、同 kind 同 text 无重复、区间合法", () => {
    for (const raw of corpus) {
      const n = norm(raw);
      const vs = buildVariants(raw, n, tokenize(n, "zh-CN"), "zh-CN");

      expect(vs.length).toBeGreaterThan(0);
      expect(vs.some((v) => v.kind === "norm" && v.text === n)).toBe(true);

      const keys = new Set<string>();
      for (const v of vs) {
        expect(v.text.length).toBeGreaterThan(0);
        expect(v.weight).toBeGreaterThan(0);
        expect(v.weight).toBeLessThanOrEqual(1);
        expect(v.from).toBeGreaterThanOrEqual(0);
        expect(v.to).toBeLessThanOrEqual(n.length);
        expect(v.from).toBeLessThanOrEqual(v.to);
        const key = `${v.kind}:${v.text}`;
        expect(keys.has(key)).toBe(false);
        keys.add(key);
      }
    }
  });

  it("despaced 只在 normalized 含空格时出现", () => {
    expect(variantsFor("前端 搜索").some((v) => v.kind === "despaced")).toBe(true);
    expect(variantsFor("前端搜索").some((v) => v.kind === "despaced")).toBe(false);
  });

  it("不满足 locale / 字符集前置条件时绝不产生拼音变体", () => {
    // 非 zh locale
    expect(variantsFor("zhw", "en-US").some((v) => v.kind.startsWith("pinyin"))).toBe(false);
    // 含数字、点号、空格、大写（归一化后仍非纯小写字母）的输入
    expect(variantsFor("abc123", "zh-CN").some((v) => v.kind.startsWith("pinyin"))).toBe(false);
    expect(variantsFor("a.b", "zh-CN").some((v) => v.kind.startsWith("pinyin"))).toBe(false);
    expect(variantsFor("前端 搜索", "zh-CN").some((v) => v.kind.startsWith("pinyin"))).toBe(false);
    // 纯小写拉丁字母是必要条件，但 hello 切不出合法音节，也不应产生拼音变体
    expect(variantsFor("hello", "zh-CN").some((v) => v.kind.startsWith("pinyin"))).toBe(false);
  });
});
