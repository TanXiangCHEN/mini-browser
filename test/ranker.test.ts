import { describe, expect, it } from "vitest";
import {
  DEFAULT_FEATURE_WEIGHTS,
  ctrValue,
  normalizeMinMax,
  rankCandidates,
  titleCoverage,
  type RankerCandidate,
} from "../src/recall/ranker";

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;

function cand(
  over: Partial<RankerCandidate> & { id: string; url: string },
): RankerCandidate {
  return { source: "trie", title: "", score: 1, ...over };
}

const urlsOf = (list: readonly { url: string }[]): string[] =>
  list.map((c) => c.url);

describe("组内归一化边界", () => {
  it("空数组返回空、单条记 1.0", () => {
    expect(normalizeMinMax([])).toEqual([]);
    expect(normalizeMinMax([0.4])).toEqual([1]);
  });

  it("全部同分时全部记 1.0（不出现除零）", () => {
    expect(normalizeMinMax([3, 3, 3])).toEqual([1, 1, 1]);
    expect(normalizeMinMax([0, 0])).toEqual([1, 1]);
  });

  it("负分区间也按 min-max 归一化", () => {
    // min=-5，max=-1，span=4
    expect(normalizeMinMax([-5, -1, -3])).toEqual([0, 1, 0.5]);
  });
});

describe("硬规则优先", () => {
  it("规范化 URL 完全等于输入时置顶，即使源分更低", () => {
    const hotTop = cand({
      id: "hot",
      source: "hot",
      url: "https://github.com/",
      title: "GitHub",
      score: 9,
    });
    const exact = cand({
      id: "exact",
      source: "fts",
      url: "https://example.com/x",
      title: "Example X",
      score: 1,
    });

    const ranked = rankCandidates([hotTop, exact], {
      input: "https://example.com/x",
      now: NOW,
    });

    expect(urlsOf(ranked)[0]).toBe("https://example.com/x");
    expect(ranked[0].exactUrlMatch).toBe(true);
    // 源贡献更高的一条也被硬规则压到后面
    expect(ranked[1].id).toBe("hot");
  });

  it("bang/command 指令命中时本地候选全部被过滤", () => {
    const ranked = rankCandidates(
      [
        cand({ id: "a", url: "https://a.com/", score: 2 }),
        cand({ id: "b", url: "https://b.com/", score: 1 }),
      ],
      {
        input: "gh repo",
        now: NOW,
        directives: [{ type: "bang", value: "gh" }],
      },
    );
    expect(ranked).toEqual([]);
  });
});

describe("确定性与稳定性", () => {
  const pool = (): RankerCandidate[] => [
    cand({ id: "a", url: "https://a.com/", title: "alpha", score: 3, visits: 4 }),
    cand({ id: "b", url: "https://b.com/", title: "beta", score: 2, visits: 4 }),
    cand({
      id: "c",
      source: "trie",
      url: "https://c.com/",
      title: "gamma",
      score: 1,
      visits: 4,
    }),
  ];

  it("同输入两次结果完全相等", () => {
    const ctx = { input: "alpha", now: NOW };
    const first = rankCandidates(pool(), ctx);
    const second = rankCandidates(pool(), ctx);
    expect(second).toEqual(first);
    expect(second.map((c) => c.rankScore)).toEqual(first.map((c) => c.rankScore));
  });

  it("输入从 githu 到 github 时，已存在候选的相对顺序不变，新候选插入", () => {
    const round1 = rankCandidates(pool(), { input: "githu", now: NOW });
    const prev = urlsOf(round1);

    const round2 = rankCandidates(
      [
        ...pool(),
        cand({ id: "d", url: "https://d.com/", title: "delta", score: 5, visits: 4 }),
      ],
      { input: "github", now: NOW, previousOrder: prev },
    );
    const urls = urlsOf(round2);

    // 新候选取最高分，应当插到最前
    expect(urls[0]).toBe("https://d.com/");
    // 原有的三条保持上一轮相对顺序
    const existing = urls.filter((u) => u !== "https://d.com/");
    expect(existing).toEqual(prev);
  });
});

describe("CTR 平滑", () => {
  it("曝光为 0（或不足 5 次）取中性值 0.5", () => {
    expect(ctrValue(0, 0)).toBe(0.5);
    expect(ctrValue(undefined, undefined)).toBe(0.5);
    expect(ctrValue(4, 4)).toBe(0.5);
  });

  it("曝光足够时用 Laplace 平滑 (click+1)/(shown+2)", () => {
    expect(ctrValue(10, 0)).toBe(1 / 12);
    expect(ctrValue(10, 10)).toBe(11 / 12);
  });
});

describe("单调性", () => {
  it("其它特征相同、visits 更高的候选不能排更低", () => {
    const base = {
      source: "trie" as const,
      title: "github",
      score: 5,
      lastVisitMs: NOW - DAY_MS,
      matchRanges: [{ field: "title" as const, start: 0, end: 6 }],
    };
    const less = cand({ ...base, id: "less", url: "https://less.com/", visits: 1 });
    const more = cand({ ...base, id: "more", url: "https://more.com/", visits: 12 });

    const forward = rankCandidates([less, more], { input: "github", now: NOW });
    const backward = rankCandidates([more, less], { input: "github", now: NOW });

    expect(urlsOf(forward)[0]).toBe("https://more.com/");
    expect(urlsOf(backward)).toEqual(urlsOf(forward));
  });
});

describe("matchRanges 保留", () => {
  it("排序后单条候选的 matchRanges 不丢", () => {
    const ranges = [{ field: "title" as const, start: 0, end: 4 }];
    const ranked = rankCandidates(
      [cand({ id: "a", url: "https://a.com/", title: "github", score: 2, matchRanges: ranges })],
      { input: "gith", now: NOW },
    );
    expect(ranked[0].matchRanges).toEqual(ranges);
  });

  it("跨源同 URL 去重后合并各自的 matchRanges", () => {
    const ranked = rankCandidates(
      [
        cand({
          id: "trie",
          source: "trie",
          url: "https://a.com/",
          title: "github",
          score: 2,
          matchRanges: [{ field: "title", start: 0, end: 3 }],
        }),
        cand({
          id: "hot",
          source: "hot",
          url: "https://a.com/",
          title: "github",
          score: 3,
          matchRanges: [{ field: "url", start: 8, end: 14 }],
        }),
      ],
      { input: "githu", now: NOW },
    );

    expect(ranked).toHaveLength(1);
    expect(ranked[0].matchRanges).toEqual([
      { field: "title", start: 0, end: 3 },
      { field: "url", start: 8, end: 14 },
    ]);
  });
});

describe("连续匹配质量（标题覆盖率）", () => {
  const matchOf = (query: string, cands: RankerCandidate[]): number[] => {
    const ranked = rankCandidates(cands, { input: query, now: NOW });
    return ranked.map((c) => c.features.match);
  };

  it("覆盖率随标题变长而下降，得分单调不增", () => {
    expect(titleCoverage("向量检索", "向量检索")).toBe(1);
    expect(titleCoverage("向量检索", "向量检索入门")).toBeCloseTo(4 / 6, 10);
    expect(titleCoverage("向量检索", "无关标题")).toBe(-1);

    const titles = [
      "向量检索",
      "向量检索入门",
      "向量检索入门教程",
      "向量检索入门教程与实战案例",
    ];
    const cands = titles.map((title, i) =>
      cand({ id: `t${i}`, url: `https://t${i}.com/`, title, score: 1, visits: 1 }),
    );
    const scores = matchOf("向量检索", cands);
    for (let i = 1; i < scores.length; i += 1) {
      expect(scores[i]).toBeLessThanOrEqual(scores[i - 1] + 1e-12);
    }
    // 允许更高的覆盖率带来更高的分：完全匹配拿满 match 分
    expect(scores[0]).toBeCloseTo(DEFAULT_FEATURE_WEIGHTS.match * 1, 10);
  });

  it("更完整的匹配不再输给更差的匹配", () => {
    const exact = cand({
      id: "exact",
      url: "https://a.com/",
      title: "量子计算",
      score: 1,
      visits: 3,
    });
    const verbose = cand({
      id: "verbose",
      url: "https://b.com/",
      title: "量子计算入门指南与常见问题讨论",
      score: 1,
      visits: 3,
    });
    // 打乱输入顺序，结果必须一致
    for (const pool of [[exact, verbose], [verbose, exact]]) {
      const ranked = rankCandidates(pool, { input: "量子计算", now: NOW });
      expect(urlsOf(ranked)[0]).toBe("https://a.com/");
    }
  });

  it("非标题开头但完整包含查询的标题拿到覆盖度分值（不再被 0.55 抢先）", () => {
    const title = "深入理解服务端渲染原理";
    const ranked = rankCandidates(
      [
        cand({
          id: "mid",
          url: "https://a.com/",
          title,
          score: 1,
          matchRanges: [{ field: "title", start: 4, end: 9 }],
        }),
      ],
      { input: "服务端渲染", now: NOW },
    );
    const expected = DEFAULT_FEATURE_WEIGHTS.match * (0.55 + 0.45 * (5 / title.length));
    expect(ranked[0].features.match).toBeCloseTo(expected, 10);
    expect(ranked[0].features.match).toBeGreaterThan(
      DEFAULT_FEATURE_WEIGHTS.match * 0.55,
    );
  });

  it("标题全角标点与查询半角标点按同一字符计算覆盖度", () => {
    // 查询侧已 NFKC 归一化（「：」→「:」），标题若不归一化会被判成「不包含」
    const title = "原理剖析讨论帖：JavaScript 事件循环";
    expect(titleCoverage("原理剖析讨论帖:javasc", title)).toBeCloseTo(
      14 / title.length,
      10,
    );
    expect(titleCoverage("原理剖析讨论帖:python", title)).toBe(-1);
  });

  it("source 降权后，满档 match 优势压过通道先验差", () => {
    // hot 侧：源先验最高（归一化后接近 1），但标题只是「查询 + 长后缀」
    const hot = cand({
      id: "hot",
      source: "hot",
      url: "https://hot.com/",
      title: "服务端渲染与浏览器渲染流程的对比分析",
      score: 10,
      lastVisitMs: NOW,
      visits: 9,
    });
    // vec 侧：源先验最低（原始分为 0），但标题与查询完全一致
    const vec = cand({
      id: "vec",
      source: "vec",
      url: "https://vec.com/",
      title: "服务端渲染",
      score: 0,
      lastVisitMs: NOW,
      visits: 9,
    });

    const ranked = rankCandidates([hot, vec], { input: "服务端渲染", now: NOW });
    const hotRanked = ranked.find((c) => c.id === "hot")!;
    const vecRanked = ranked.find((c) => c.id === "vec")!;

    // 通道先验仍然保留：hot 的源贡献高于 vec
    expect(hotRanked.features.source).toBeGreaterThan(vecRanked.features.source);
    // 但匹配质量压过了它
    expect(vecRanked.features.match).toBeGreaterThan(hotRanked.features.match);
    expect(urlsOf(ranked)[0]).toBe("https://vec.com/");
  });
});

describe("可解释性", () => {
  it("每条候选都带特征贡献明细，说明里包含各分量", () => {
    const ranked = rankCandidates(
      [cand({ id: "a", url: "https://a.com/", title: "github", score: 1, visits: 5 })],
      { input: "gith", now: NOW },
    );
    const f = ranked[0].features;
    expect(f.total).toBe(ranked[0].rankScore);
    expect(f.source).toBeCloseTo(f.sourceWeight * f.sourceNormalized, 10);
    expect(f.explain).toContain("src ");
    expect(f.explain).toContain("match ");
    expect(f.explain).toContain("ctr ");
    expect(f.explain).toContain("time ");
    expect(f.explain).toContain("freq ");
  });
});
