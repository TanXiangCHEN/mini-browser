import { describe, expect, it } from "vitest";
import {
  buildRecallPlan,
  classifyForms,
  scoreIntents,
  type Directive,
  type IntentKey,
  type LocalHit,
  type ParseConfig,
  type RecallPlan,
  type Signals,
} from "../src/queryParser";

const cfg: ParseConfig = {
  enableCalculator: true,
  intranetNames: new Set(["wiki"]),
  brandSet: new Set(["zhihu"]),
  remoteSuggestions: true,
};

const signalsOf = (q: string): Signals => classifyForms(q, cfg);

const blankSignals = (): Signals => ({
  hasScheme: false,
  isIPv4: false,
  isIPv6: false,
  isLocalhost: false,
  isDomainLike: false,
  tldKnown: false,
  isBrandOnly: false,
  isEmailLike: false,
  hasSpace: false,
  isMath: false,
  isVeryLong: false,
  dangerous: false,
  hostAscii: null,
  trailingDot: false,
});

const INTENTS: IntentKey[] = [
  "navigate",
  "search",
  "local",
  "command",
  "siteSearch",
];

const sum = (v: Record<IntentKey, number>): number =>
  INTENTS.reduce((acc, k) => acc + v[k], 0);

const NONE: Directive[] = [];

/** 复算规则 2–8 后的 navigate，用于判定是否命中竞争性兜底条件 */
const preNavigate = (s: Signals): number => {
  let nav = 0;
  if (s.hasScheme || s.isIPv4 || s.isIPv6 || s.isLocalhost) nav = 0.98;
  else if (s.isDomainLike) nav = s.tldKnown ? 0.88 : 0.55;
  if (s.isBrandOnly) nav = Math.max(nav, 0.45);
  if (s.isEmailLike) nav *= 0.3;
  if (s.trailingDot) nav = Math.max(nav, 0.7);
  return nav;
};

describe("scoreIntents 用例", () => {
  it("https://a.com：navigate 高", () => {
    const s = scoreIntents(signalsOf("https://a.com"), NONE, "https://a.com", null);
    expect(s.navigate).toBeGreaterThan(0.9);
    expect(s.search).toBeLessThan(0.01);
    expect(sum(s)).toBeCloseTo(1, 9);
  });

  it("a.b.corp：navigate 主导，search 不低于 0.25", () => {
    const s = scoreIntents(signalsOf("a.b.corp"), NONE, "a.b.corp", null);
    // 0.55（navigate） + 0.35（竞争性兜底） → 归一化
    expect(s.navigate).toBeGreaterThanOrEqual(0.55);
    expect(s.navigate).toBeLessThanOrEqual(0.75);
    expect(s.navigate).toBeGreaterThan(s.search);
    expect(s.search).toBeGreaterThanOrEqual(0.25);
    expect(s.command).toBe(0);
    expect(s.local).toBe(0);
  });

  it("https://a.com 直达路径不被兜底污染：search 为 0", () => {
    const s = scoreIntents(signalsOf("https://a.com"), NONE, "https://a.com", null);
    expect(s.navigate).toBeGreaterThan(0.95);
    expect(s.search).toBe(0);
  });

  it("zhihu：navigate 与 search 都显著非零", () => {
    const s = scoreIntents(signalsOf("zhihu"), NONE, "zhihu", null);
    expect(s.navigate).toBeGreaterThan(0.3);
    expect(s.search).toBeGreaterThan(0.3);
    expect(s.navigate).toBeLessThan(s.search); // 归一化前 0.45 vs 0.50
  });

  it("user@host.com：navigate 明显低于 search", () => {
    const s = scoreIntents(signalsOf("user@host.com"), NONE, "user@host.com", null);
    expect(s.navigate).toBeLessThan(0.5);
    expect(s.search).toBeGreaterThan(s.navigate);
  });

  it("a.com.：navigate ≥ 0.7", () => {
    const s = scoreIntents(signalsOf("a.com."), NONE, "a.com.", null);
    expect(s.navigate).toBeGreaterThanOrEqual(0.7);
  });

  it("1+1：command 独占，兜底被排除", () => {
    const s = scoreIntents(signalsOf("1+1"), NONE, "1+1", null);
    expect(s.command).toBeCloseTo(1, 12);
    expect(s.search).toBe(0);
  });

  it("command 非 0 时竞争性兜底不生效（显式构造算式信号）", () => {
    const sig = { ...blankSignals(), isMath: true };
    const s = scoreIntents(sig, NONE, "2^10", null);
    expect(s.command).toBeGreaterThan(0.99);
    expect(s.search).toBe(0);
  });

  it(">设置：command 显式高分且其余项很低", () => {
    const s = scoreIntents(
      blankSignals(),
      [{ type: "command", value: "", start: 0, end: 0 }],
      "设置",
      null,
    );
    expect(s.command).toBeGreaterThan(0.9);
    expect(s.navigate).toBeLessThan(0.02);
    expect(s.search).toBeLessThan(0.02);
    expect(s.local).toBeLessThan(0.02);
    expect(s.siteSearch).toBeLessThan(0.02);
  });

  it("@b.com 猫：siteSearch 显式高分", () => {
    const s = scoreIntents(
      blankSignals(),
      [{ type: "site", value: "b.com", start: 0, end: 6 }],
      "b.com 猫",
      null,
    );
    expect(s.siteSearch).toBeGreaterThan(0.9);
    expect(s.command).toBeLessThan(0.02);
    expect(s.navigate).toBeLessThan(0.02);
  });

  it("如何设计浏览器：search 主导", () => {
    const s = scoreIntents(
      signalsOf("如何设计浏览器"),
      NONE,
      "如何设计浏览器",
      null,
    );
    expect(s.search).toBeGreaterThan(0.9);
  });

  it("localHit 精确命中", () => {
    const s = scoreIntents(blankSignals(), NONE, "github.com", {
      exact: true,
      prefixLen: 6,
    });
    expect(s.local).toBeGreaterThan(0.9);
  });

  it("localHit 非精确命中按前缀占比", () => {
    const hit: LocalHit = { exact: false, prefixLen: 7 };
    const s = scoreIntents(blankSignals(), NONE, "abcdefgh", hit);
    // 7/8 = 0.875，归一化后接近 1
    expect(s.local).toBeGreaterThan(0.8);
  });

  it("空 normalized 不抛异常", () => {
    expect(() => scoreIntents(blankSignals(), NONE, "", null)).not.toThrow();
    const s = scoreIntents(blankSignals(), NONE, "", null);
    expect(sum(s)).toBeCloseTo(1, 9);
    expect(s.search).toBeGreaterThan(0);
  });
});

describe("scoreIntents 不变量", () => {
  const randBool = (): boolean => Math.random() < 0.5;

  const randomSignals = (): Signals => ({
    hasScheme: randBool(),
    isIPv4: randBool(),
    isIPv6: randBool(),
    isLocalhost: randBool(),
    isDomainLike: randBool(),
    tldKnown: randBool(),
    isBrandOnly: randBool(),
    isEmailLike: randBool(),
    hasSpace: randBool(),
    isMath: randBool(),
    isVeryLong: randBool(),
    dangerous: randBool(),
    hostAscii: randBool() ? "host.com" : null,
    trailingDot: randBool(),
  });

  it("分量 ≥ 0、和为 1、可重复；兜底条件下 search > 0", () => {
    for (let i = 0; i < 300; i += 1) {
      const signals = randomSignals();
      const normalized = Math.random() < 0.5 ? "" : "abc.com";

      const s1 = scoreIntents(signals, NONE, normalized, null);
      const s2 = scoreIntents(signals, NONE, normalized, null);

      for (const k of INTENTS) {
        expect(Number.isFinite(s1[k])).toBe(true);
        expect(s1[k]).toBeGreaterThanOrEqual(0);
      }
      expect(sum(s1)).toBeCloseTo(1, 9);
      expect(s1).toEqual(s2);

      // 无指令、无 localHit、navigate < 0.7 且 command 仍为 0 → 归一化后 search > 0
      if (preNavigate(signals) < 0.7 && !signals.isMath) {
        expect(s1.search).toBeGreaterThan(0);
      }
    }
  });

  it("不修改入参数组/对象", () => {
    const dirs: Directive[] = [{ type: "command", value: "", start: 0, end: 0 }];
    const snapshot = JSON.parse(JSON.stringify(dirs));
    const signals = blankSignals();
    const signalsSnapshot = JSON.parse(JSON.stringify(signals));
    scoreIntents(signals, dirs, "x", null);
    expect(JSON.parse(JSON.stringify(dirs))).toEqual(snapshot);
    expect(JSON.parse(JSON.stringify(signals))).toEqual(signalsSnapshot);
    expect(dirs).toHaveLength(1);
  });
});

describe("buildRecallPlan 用例", () => {
  const planFor = (normalized: string, isVeryLong = false): RecallPlan => {
    const intents = scoreIntents(blankSignals(), NONE, normalized, null);
    return buildRecallPlan(normalized, intents, cfg, isVeryLong);
  };

  it("'a'：无远程、无 fts", () => {
    const plan = planFor("a");
    expect(plan.localChannels).toContain("hot");
    expect(plan.localChannels).toContain("trie");
    expect(plan.localChannels).not.toContain("fts");
    expect(plan.remote.enabled).toBe(false);
  });

  it("'ab'：有 fts、有远程", () => {
    const plan = planFor("ab");
    expect(plan.localChannels).toContain("fts");
    expect(plan.remote.enabled).toBe(true);
    expect(plan.remote.timeoutMs).toBe(120);
    expect(plan.remote.appendOnly).toBe(true);
    expect(plan.budgetMs).toEqual({ local: 30, remote: 120 });
    expect(plan.maxCandidatesPerSource).toBe(8);
  });

  it("'how to build a browser'：有 vec", () => {
    expect(planFor("how to build a browser").localChannels).toContain("vec");
  });

  it("github.com（navigate 高）无 vec", () => {
    const intents = scoreIntents(
      signalsOf("github.com"),
      NONE,
      "github.com",
      null,
    );
    const plan = buildRecallPlan("github.com", intents, cfg, false);
    expect(intents.navigate).toBeGreaterThanOrEqual(0.9);
    expect(plan.localChannels).not.toContain("vec");
  });

  it("超长输入无远程", () => {
    const plan = planFor("a".repeat(300), true);
    expect(plan.remote.enabled).toBe(false);
  });

  it("所有情况下 hot/trie 都在，且 localChannels 无重复", () => {
    const samples = ["", "a", "ab", "abc", "github.com", "how to build a browser"];
    for (const n of samples) {
      const plan = planFor(n);
      expect(plan.localChannels).toContain("hot");
      expect(plan.localChannels).toContain("trie");
      expect(new Set(plan.localChannels).size).toBe(plan.localChannels.length);
      expect(plan.localChannels.length).toBeGreaterThan(0);
    }
  });

  it("remote 关闭时 localChannels 仍非空（含 cfg 不允许远程）", () => {
    const noRemoteCfg: ParseConfig = { ...cfg, remoteSuggestions: false };
    const intents = scoreIntents(blankSignals(), NONE, "ab", null);
    const plan = buildRecallPlan("ab", intents, noRemoteCfg, false);
    expect(plan.remote.enabled).toBe(false);
    expect(plan.localChannels.length).toBeGreaterThan(0);
  });
});
