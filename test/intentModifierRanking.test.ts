import { describe, expect, it } from "vitest";
import {
  DEFAULT_FEATURE_WEIGHTS,
  rankCandidates,
  titleCoverage,
  type RankerCandidate,
} from "../src/recall/ranker";
import { stripIntentModifierText } from "../src/recall/intentModifier";

/**
 * 排序层的两个修复点（阶段③）：
 *
 * 1. **意图词污染标题覆盖度**：查询 "Árbol de api" 里，"api" 是意图修饰词，
 *    几乎不出现在目标页标题里。若用带意图词的原查询算标题覆盖度，正确页会被判成
 *    「标题不匹配」掉到 0.2 的地板质量，与靠 URL 路径含 "api" 命中的噪声页同分，
 *    只剩 BM25 的微弱差异决定胜负。修复：排序层用「实体部分」（剥掉意图词后的文本）
 *    再算一次覆盖度，取两者更高。
 *
 * 2. **子串穿透复合词**："Grid Column" 不应因为 "grid-auto-columns" 里含
 *    "column" 子串就算标题命中——那是另一个 CSS 属性。修复：**多词**查询的词级
 *    覆盖按词边界判定拉丁词。
 *
 * 注意 `features.match` 是**加权后**的值（match 权重 3.0 × 质量），
 * 地板质量 0.2 对应加权值 0.6。
 */

const NOW = 1_700_000_000_000;

function cand(
  over: Partial<RankerCandidate> & { id: string; url: string },
): RankerCandidate {
  return { source: "trie", title: "", score: 1, ...over };
}

const matchOf = (query: string, cands: RankerCandidate[]): number[] => {
  const ranked = rankCandidates(cands, { input: query, now: NOW });
  return ranked.map((c) => c.features.match);
};

/** 「标题不匹配」的地板：质量 0.2 × match 权重 3.0 */
const FLOOR = DEFAULT_FEATURE_WEIGHTS.match * 0.2;

describe("排序层意图词剥离", () => {
  it("意图词查询下，正确页拿到标题覆盖分而非地板", () => {
    // 正确页：标题含实体词，不含意图词 "api"
    const correct = cand({
      id: "correct",
      source: "fts",
      url: "https://es.example.com/docs/Arbol",
      title: "Árbol de JavaScript",
      score: 1,
    });
    // 噪声页：URL 路径含 "api"，正文里 api 是高频词
    const noise = cand({
      id: "noise",
      source: "fts",
      url: "https://es.example.com/docs/conflicting/Web/API/Document_Object_Model",
      title: "Document Object Model",
      score: 1,
      matchRanges: [{ field: "body", start: 0, end: 3 }],
    });

    const ranked = rankCandidates([noise, correct], {
      input: "Árbol de api",
      now: NOW,
    });

    expect(ranked[0].url).toBe("https://es.example.com/docs/Arbol");
    // 正确页必须脱离地板分（标题覆盖档 ≥ 0.55 质量）
    expect(ranked[0].features.match).toBeGreaterThan(
      DEFAULT_FEATURE_WEIGHTS.match * 0.55,
    );
    // 噪声页只在正文命中档（0.55 质量），标题并未匹配
    expect(ranked[1].features.match).toBe(DEFAULT_FEATURE_WEIGHTS.match * 0.55);
    // 关键：正确页严格高于噪声页
    expect(ranked[0].features.match).toBeGreaterThan(ranked[1].features.match);
  });

  it("实体部分与原查询取覆盖度更高者，不降级", () => {
    // 标题完整等于查询（含意图词）：原查询覆盖度 = 1，取最高者不变
    const ranked = rankCandidates(
      [
        cand({
          id: "a",
          source: "fts",
          url: "https://a.example.com/",
          title: "font api",
          score: 1,
        }),
      ],
      { input: "font api", now: NOW },
    );
    expect(ranked[0].features.match).toBeCloseTo(
      DEFAULT_FEATURE_WEIGHTS.match * 1,
      10,
    );
  });

  it("无意图词时行为不变（entityQuery 为 null，不走回退路径）", () => {
    const ranked = rankCandidates(
      [
        cand({
          id: "a",
          source: "fts",
          url: "https://a.example.com/",
          title: "向量检索",
          score: 1,
        }),
      ],
      { input: "向量检索", now: NOW },
    );
    expect(ranked[0].features.match).toBeCloseTo(
      DEFAULT_FEATURE_WEIGHTS.match * 1,
      10,
    );
  });

  it("只有意图词、剥不出实体时不参与判定", () => {
    // 查询只有意图词，剥完实体为空 → 不应把任意标题判成"匹配"
    expect(stripIntentModifierText("api")).toBeNull();

    const ranked = rankCandidates(
      [
        cand({
          id: "a",
          source: "fts",
          url: "https://a.example.com/api",
          title: "Web API",
          score: 1,
        }),
      ],
      { input: "api", now: NOW },
    );
    // 标题不含 "api" 整串（"Web API" 只含子串 → 覆盖度 3/7），不应拿满分
    expect(ranked[0].features.match).toBeLessThan(
      DEFAULT_FEATURE_WEIGHTS.match * 1,
    );
  });

  it("中文意图词同样在排序层生效", () => {
    const ranked = rankCandidates(
      [
        cand({
          id: "correct",
          source: "fts",
          url: "https://cn.example.com/docs/binascii",
          title: "binascii — Python 文档",
          score: 1,
        }),
      ],
      { input: "binascii 用法", now: NOW },
    );
    expect(ranked[0].features.match).toBeGreaterThan(FLOOR);
  });
});

describe("标题覆盖度的词边界判定", () => {
  it("多词查询：拉丁词要求词边界，不被复合词的子串穿透", () => {
    // "column" 只是 "columns" 的子串，且二者是不同的 CSS 属性
    expect(titleCoverage("Grid Column", "grid-auto-columns")).toBe(-1);
    expect(titleCoverage("Grid Column", "Grid Column")).toBe(1);
  });

  it("多词查询：连字符两侧是词边界，真实命中照常生效", () => {
    expect(titleCoverage("Grid Column", "grid-column")).toBeGreaterThan(0);
    expect(titleCoverage("font display", "font-display")).toBeGreaterThan(0);
  });

  it("单词查询仍走整串路径（前缀匹配语义不变）", () => {
    // 单个 token 时整串包含优先，"font" 命中 "font-display" 是既有语义
    expect(titleCoverage("font", "font-display")).toBeCloseTo(4 / 12, 10);
    expect(titleCoverage("font", "font")).toBe(1);
  });

  it("中文仍按子串判定（中文没有词边界）", () => {
    expect(titleCoverage("向量检索", "向量检索入门")).toBeCloseTo(4 / 6, 10);
    expect(titleCoverage("向量检索", "无关标题")).toBe(-1);
  });

  it("排序层同样不把子串穿透当成标题命中", () => {
    const ranked = rankCandidates(
      [
        cand({
          id: "auto",
          source: "fts",
          url: "https://css.example.com/grid-auto-columns",
          title: "grid-auto-columns",
          score: 1,
        }),
      ],
      { input: "Grid Column", now: NOW },
    );
    // 不该拿到标题档（标题匹配质量 ≥ 0.55，加权后 ≥ 1.65）
    expect(ranked[0].features.match).toBe(FLOOR);
  });
});
