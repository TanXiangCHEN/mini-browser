/**
 * 排序融合层（纯函数）。
 *
 * 输入是各通道各自的候选（带源内分数），输出统一排序结果，
 * 并为每条候选附上可解释的特征贡献明细。
 */
import { urlKeyOf } from "./localHint";
import { stripIntentModifierText } from "./intentModifier";
import {
  canonicalUrl,
  type MatchRange,
  type RecallSource,
} from "./types";

/** 支持远程建议作为候选源（当前无通道实现，权重预留） */
export type RankerSource = RecallSource | "remote";

export interface RankerCandidate {
  id: string;
  source: RankerSource;
  url: string;
  title: string;
  score: number;
  matchRanges?: MatchRange[];
  moreAliases?: number;
  /** "pinyin" 表示来自拼音列的命中，"chunk" 表示正文分块命中，match 质量均低于字面命中 */
  matchKind?: "literal" | "pinyin" | "chunk";
  /** 同一内容的跨语言版本组（正文各自独立存储，仅用于归组与展示） */
  contentGroup?: string;
  /** 该内容还有哪些语言版本（其它语言的代表 URL） */
  langAlternates?: Array<{ lang: string; url: string }>;
  /** 访问次数；缺省按 0 处理 */
  visits?: number;
  /** 最近访问时间戳（ms）；缺省按无访问处理 */
  lastVisitMs?: number;
  /** 曝光次数（behavior 表聚合）；缺省按 0 处理 */
  impressions?: number;
  /** 点击次数（behavior 表聚合）；缺省按 0 处理 */
  clicks?: number;
}

/** 解析出的显式指令（结构上兼容 queryParser 的 Directive） */
export interface RankerDirective {
  type: "command" | "site" | "bang";
  value: string;
}

export interface FeatureWeights {
  match: number;
  ctr: number;
  time: number;
  freq: number;
}

/**
 * 源分归一化方式：
 * - "absolute"（默认）：用通道原始分做固定饱和映射，不受「本通道只返回 top-k」的截断影响；
 * - "perListMinMax"：旧行为，在通道返回列表内做 min-max（列表第一名恒为 1.0、末尾恒为 0）。
 */
export type SourceNormalization = "perListMinMax" | "absolute";

/**
 * 匹配质量的计算方式：
 * - "coverage"（默认）：连续覆盖度（查询占标题长度的比例）；
 * - "tiered"：旧的三档（1.0 / 0.55 / 0.2），仅用于消融对照。
 */
export type MatchQualityMode = "tiered" | "coverage";

export interface RankerContext {
  /** 归一化后的输入串，用于完全匹配 URL 与匹配质量判定 */
  input: string;
  now: number;
  directives?: readonly RankerDirective[];
  /** 已打开标签页的 URL（加权） */
  openTabUrls?: readonly string[];
  /**
   * 上一轮的 URL 顺序（按规范化 URL 或去协议 key）。
   * 提供后：仍存在的候选保持相对顺序，新候选按分数插入。
   */
  previousOrder?: readonly string[];
  sourceWeights?: Partial<Record<RankerSource, number>>;
  featureWeights?: Partial<FeatureWeights>;
  /** 源分归一化方式，默认 "perListMinMax" */
  sourceNormalization?: SourceNormalization;
  /** 匹配质量计算方式，默认 "coverage" */
  matchQuality?: MatchQualityMode;
  openTabBoost?: number;
  timeDecayDays?: number;
  /** CTR 平滑参数：曝光不足 minImpressions 时取 neutral */
  ctr?: { minImpressions?: number; neutral?: number };
}

export interface FeatureContribution {
  sourceWeight: number;
  sourceNormalized: number;
  /** 源归一化分 × 源权重 */
  source: number;
  match: number;
  ctr: number;
  time: number;
  freq: number;
  total: number;
  /** 人类可读的加和说明，便于回答「为什么这条排第一」 */
  explain: string;
}

export interface RankedCandidate extends RankerCandidate {
  rankScore: number;
  features: FeatureContribution;
  /** 因规范化 URL 与输入完全相等而强制置顶 */
  exactUrlMatch: boolean;
}

/**
 * 通道先验：保留多通道融合的「来源可信度」，但降到 match 之下的次要位置。
 * 旧值（hot 0.3 / trie·fts 0.25 / vec·remote 0.1）会让「在本通道截断列表里排第几」
 * 这种与查询无关的信息压过真实匹配信号，故整体减半。
 */
export const DEFAULT_SOURCE_WEIGHTS: Record<RankerSource, number> = {
  hot: 0.15,
  trie: 0.125,
  fts: 0.125,
  vec: 0.05,
  remote: 0.05,
};

/**
 * match 提到 3.0：标题覆盖率差值只有 0.03~0.15 量级（「期望标题」与
 * 「期望标题 + 讨论/后缀」的差距），旧权重 0.16 折算后仅 0.005~0.024，
 * 被源先验（最高 0.30）与合成访问噪声（time+freq ≈ 0.12）完全淹没。
 * 提到 3.0 后同样的覆盖率差折算成 0.09~0.45，匹配质量才真正压过通道排名伪影。
 *
 * 副作用：源先验 / CTR / 时间 / 频率 只在 match 完全并列时起区分作用
 * （它们仍保留在分数里，用于并列时的多通道融合与个性化）。
 */
export const DEFAULT_FEATURE_WEIGHTS: FeatureWeights = {
  match: 3,
  ctr: 0.12,
  time: 0.07,
  freq: 0.05,
};

/**
 * 各通道原始分的固定参考区间：normalized = clamp(score / hi, 0, 1)。
 *
 * 用固定的 hi 而不是「本通道返回列表的 min/max」，归一化结果就只取决于
 * 候选自身的原始分，与它在本通道截断列表里排第几无关（旧口径下「单条候选」
 * 与「列表第一名」都被记成 1.0，这正是与查询无关的排名伪影来源）。
 * hi 取各通道评估语料上的近似上界量级。
 */
const SOURCE_SCORE_CEIL: Record<RankerSource, number> = {
  hot: 4,
  trie: 1,
  fts: 34,
  vec: 0.7,
  remote: 1,
};

/** 原始分 → [0, 1] 的固定区间映射（与列表内其它候选无关） */
export function absoluteSourceValue(source: RankerSource, score: number): number {
  const s = Number.isFinite(score) ? Math.max(0, score) : 0;
  const hi = SOURCE_SCORE_CEIL[source] ?? 1;
  return Math.min(1, s / hi);
}

const DAY_MS = 86_400_000;

/** 组内 min-max；单条或全部同分时统一记 1.0，避免除零 */
export function normalizeMinMax(scores: readonly number[]): number[] {
  if (scores.length === 0) return [];
  if (scores.length === 1) return [1];
  let min = Infinity;
  let max = -Infinity;
  for (const s of scores) {
    if (s < min) min = s;
    if (s > max) max = s;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max === min) {
    return scores.map(() => 1);
  }
  const span = max - min;
  return scores.map((s) => (s - min) / span);
}

/**
 * 点击率：Laplace 平滑 (click+1)/(shown+2)；
 * 曝光少于 5 次（含 0 次）时取中性值 0.5。
 */
export function ctrValue(
  impressions: number | undefined,
  clicks: number | undefined,
  opts: { minImpressions?: number; neutral?: number } = {},
): number {
  const minImpressions = opts.minImpressions ?? 5;
  const neutral = opts.neutral ?? 0.5;
  const shown = Math.max(0, impressions ?? 0);
  const clicked = Math.max(0, clicks ?? 0);
  if (shown < minImpressions) return neutral;
  return (clicked + 1) / (shown + 2);
}

/** 时间衰减：exp(-Δdays/30) */
export function timeDecay(
  lastVisitMs: number | undefined,
  now: number,
  days = 30,
): number {
  if (lastVisitMs === undefined || !Number.isFinite(lastVisitMs)) return 0;
  const deltaDays = Math.max(0, now - lastVisitMs) / DAY_MS;
  return Math.exp(-deltaDays / days);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function hostPathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

/**
 * 与查询侧同口径的文本归一化：NFKC + 小写。
 *
 * 查询串进入 ranker 前已经过 parseQuery 的 NFKC 归一化，标题若只做小写，
 * 标题里的全角标点（例如中文讨论帖的「：」）会让「标题包含查询」整体判假，
 * 匹配质量被错误地压到「无匹配」档。
 */
function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

/**
 * 标题覆盖度：查询串占标题长度的比例，∈ (0, 1]；标题不含查询（或为空）时返回 -1。
 *
 * 这是「匹配质量」的核心量：同样包含查询串，「期望标题 + 讨论/后缀」的覆盖率
 * 明显低于期望标题本身，因此会被排到后面。位置无关（开头 / 中间一视同仁），
 * 保证覆盖率越高得分越高这一单调性。
 *
 * 多词查询单独处理：标题常用「 · 」/「 — 」分隔，整串并不连续出现
 * （例如查询「服务端渲染 原理剖析」 vs 标题「React 服务端渲染 · 原理剖析」），
 * 此时退化为词级覆盖——所有词都出现时，按被查询解释的字符数占标题长度的比例给分。
 * 否则这类标题只能拿到「无匹配」档，反而输给正文命中的兄弟页。
 *
 * 词级覆盖要求**词边界**：拉丁词按「非字母数字分隔」判定，"Grid Column" 不会
 * 因为 "grid-auto-columns" 里含 "column" 子串就算命中——那是一个不同的 CSS 属性。
 * 中文没有词边界，仍按子串判定。
 */
export function titleCoverage(query: string, title: string): number {
  const q = normalizeText(query).trim();
  const t = normalizeText(title).trim();
  if (q === "" || t === "") return -1;
  if (t.includes(q)) return Math.min(1, q.length / t.length);
  const tokens = q.split(/[\s\u3000]+/).filter(Boolean);
  if (tokens.length < 2) return -1;
  if (!tokens.every((token) => titleContainsToken(t, token))) return -1;
  // 「+ 词数 - 1」把词间省略掉的分隔符算作覆盖，与整串匹配的口径对齐
  const covered = tokens.reduce((sum, token) => sum + token.length, 0) + (tokens.length - 1);
  return Math.min(1, covered / t.length);
}

/**
 * 词级覆盖下的「标题是否含该词」。
 *
 * - 中文（CJK）没有词边界概念，按子串判定，与既有口径一致；
 * - 拉丁 / 数字词要求**词边界**：左右两侧都不能紧邻字母或数字。
 *   这样 "Grid Column" 不会命中 "grid-auto-columns"（"column" 只是 "columns"
 *   的子串，且二者是不同的 CSS 属性），"font" 也不会命中 "font-display"。
 */
function titleContainsToken(title: string, token: string): boolean {
  if (CJK_TOKEN_RE.test(token)) return title.includes(token);
  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}])${escapeRegExp(token)}([^\\p{L}\\p{N}]|$)`,
    "u",
  );
  return pattern.test(title);
}

const CJK_TOKEN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 旧的三档匹配质量，仅用于消融对照 */
function tieredMatchQualityOf(
  candidate: RankerCandidate,
  ranges: readonly MatchRange[] | undefined,
  query: string,
): number {
  const title = normalizeText(candidate.title);
  if (query !== "") {
    const prefixRange = (ranges ?? []).some(
      (r) => r.field === "title" && r.start === 0,
    );
    if (prefixRange) return 1;
    if (title.startsWith(query)) return 1;
  }
  if (ranges && ranges.length > 0) return 0.55;
  if (query !== "") {
    if (title.includes(query)) return 1;
    if (candidate.url.toLowerCase().includes(query)) return 0.55;
  }
  return 0.2;
}

/**
 * 匹配质量（连续）：
 * - 标题含查询：0.55 + 0.45 × 覆盖率（越完整越高，标题完全等于查询时为 1.0）；
 * - 正文分块命中：0.55（与旧的正文档位一致，避免影响正文类变体）；
 * - URL 命中：0.5；
 * - 其余（纯向量 / 无匹配）：0.2。
 * 档位关系仍是：标题命中 ≥ 正文命中 > URL 命中 > 拼音 0.4 > 分块 0.35 > 纯向量 0.2。
 *
 * 注意：不再用「ranges 里有 title 就算 0.55」抢先返回——那会让
 * `title.includes(query)` 的完整匹配永远拿不到应有的分数。
 *
 * **意图词的剥离**：查询里的意图修饰词（api / docs / 用法 / 怎么用）几乎不出现在
 * 目标页标题里。若用带意图词的原查询算覆盖度，正确页会直接被判成「标题不匹配」
 * 而掉到 0.2 地板——与靠 URL 路径里的 "api" 命中的噪声页同分，只剩 BM25 的
 * 微弱差异决定胜负。实测（地址栏集）：含意图词的 91 条正向查询里，69 条的正确页
 * 覆盖度为 -1，用实体部分重算后 69 条全部可救回。
 * 因此这里同时用「实体部分」算一次覆盖度，取两者更高。
 */
function matchQualityOf(
  candidate: RankerCandidate,
  ranges: readonly MatchRange[] | undefined,
  query: string,
  mode: MatchQualityMode,
  entityQuery: string | null,
): number {
  // 拼音 / 分块命中即使标题里恰好带同一串字符，也按各自档位，低于任何字面命中
  if (candidate.matchKind === "pinyin") return 0.4;
  if (candidate.matchKind === "chunk") return 0.35;
  if (query === "") return 0.2;
  if (mode === "tiered") return tieredMatchQualityOf(candidate, ranges, query);

  const cov = titleCoverageOf(query, entityQuery, candidate.title);
  if (cov >= 0) return 0.55 + 0.45 * cov;
  if ((ranges ?? []).some((r) => r.field === "body")) return 0.55;
  if (candidate.url.toLowerCase().includes(query)) return 0.5;
  return 0.2;
}

/**
 * 取「原查询」与「实体部分（剥掉意图修饰词）」中更高的标题覆盖度。
 *
 * 两者都不含查询时返回 -1（表示标题不匹配）。
 */
function titleCoverageOf(
  query: string,
  entityQuery: string | null,
  title: string,
): number {
  const covFull = titleCoverage(query, title);
  if (entityQuery === null || entityQuery === query) return covFull;
  const covEntity = titleCoverage(entityQuery, title);
  return Math.max(covFull, covEntity);
}

/** 显式指令命中：command/bang 走远程或命令，本地候选全部让位；site 只保留站点命中 */
function applyDirectives(
  candidates: readonly RankerCandidate[],
  directives: readonly RankerDirective[] | undefined,
): RankerCandidate[] {
  if (!directives || directives.length === 0) return [...candidates];
  if (directives.some((d) => d.type === "command" || d.type === "bang")) {
    return [];
  }
  const site = directives.find((d) => d.type === "site");
  if (!site) return [...candidates];
  const value = site.value.trim().toLowerCase();
  if (value === "") return [...candidates];
  return candidates.filter((c) => {
    const host = hostOf(c.url);
    const hostPath = hostPathOf(c.url);
    return (
      host.includes(value) ||
      hostPath.includes(value) ||
      urlKeyOf(c.url).includes(value)
    );
  });
}

interface MergedCandidate {
  candidate: RankerCandidate;
  /** 规范化 URL（跨源去重键），算一次复用 */
  urlKey: string;
  sourceWeight: number;
  sourceNormalized: number;
  matchRanges?: MatchRange[];
}

interface Scored {
  merged: MergedCandidate;
  rankScore: number;
  features: FeatureContribution;
  exactUrlMatch: boolean;
}

function mergeRanges(
  a: MatchRange[] | undefined,
  b: MatchRange[] | undefined,
): MatchRange[] | undefined {
  if (!a && !b) return undefined;
  const out: MatchRange[] = [];
  const seen = new Set<string>();
  for (const r of [...(a ?? []), ...(b ?? [])]) {
    const key = `${r.field}:${r.start}:${r.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...r });
  }
  return out;
}

/**
 * 融合排序。
 *
 * 硬规则优先于普通分数：
 * 1. 规范化 URL 完全等于输入 -> 强制置顶；
 * 2. 已打开标签页 -> 加权；
 * 3. 显式指令命中 -> 其余源直接过滤。
 */
export function rankCandidates(
  candidates: readonly RankerCandidate[],
  ctx: RankerContext,
): RankedCandidate[] {
  const sourceWeights = { ...DEFAULT_SOURCE_WEIGHTS, ...ctx.sourceWeights };
  const featureWeights = { ...DEFAULT_FEATURE_WEIGHTS, ...ctx.featureWeights };
  const sourceNormalization = ctx.sourceNormalization ?? "perListMinMax";
  const matchQualityMode = ctx.matchQuality ?? "coverage";
  const openTabBoost = ctx.openTabBoost ?? 0.2;
  const days = ctx.timeDecayDays ?? 30;

  const filtered = applyDirectives(candidates, ctx.directives);

  // ---- 源分归一化（正文分块单独成组，避免影响既有字面候选的归一化） ----
  const groupKeyOf = (c: RankerCandidate): string =>
    c.matchKind === "chunk" ? `${c.source}:chunk` : c.source;
  const bySource = new Map<string, RankerCandidate[]>();
  for (const c of filtered) {
    const key = groupKeyOf(c);
    const list = bySource.get(key);
    if (list) list.push(c);
    else bySource.set(key, [c]);
  }
  const normalized = new Map<RankerCandidate, number>();
  for (const list of bySource.values()) {
    if (sourceNormalization === "perListMinMax") {
      const values = normalizeMinMax(list.map((c) => c.score));
      list.forEach((c, i) => normalized.set(c, values[i]));
    } else {
      // 只依赖候选自身的原始分：不再「列表第一名恒为 1、被截断的最后一名恒为 0」
      for (const c of list) normalized.set(c, absoluteSourceValue(c.source, c.score));
    }
  }

  // ---- 跨源按 URL 去重（同 URL 保留命中方式优先级更高 / 源贡献更高的一条，matchRanges 合并） ----
  const byUrl = new Map<string, MergedCandidate>();
  for (const [source, list] of bySource) {
    for (const c of list) {
      const key = canonicalUrl(c.url) || c.url;
      const sourceNormalized = normalized.get(c) ?? 1;
      const weight = sourceWeights[c.source] ?? 0;
      const incoming: MergedCandidate = {
        candidate: c,
        urlKey: key,
        sourceWeight: weight,
        sourceNormalized,
        matchRanges: c.matchRanges ? mergeRanges(undefined, c.matchRanges) : undefined,
      };
      const prev = byUrl.get(key);
      if (!prev) {
        byUrl.set(key, incoming);
        continue;
      }
      const ranges = mergeRanges(prev.matchRanges, incoming.matchRanges);
      const prevKind = prev.candidate.matchKind;
      const incKind = incoming.candidate.matchKind;
      let winner: MergedCandidate;
      if (prevKind === "chunk" && incKind !== "chunk") {
        // 分块命中不压过字面 / 拼音；但优先于未标记的纯向量候选
        winner = incKind === undefined ? prev : incoming;
      } else if (incKind === "chunk" && prevKind !== "chunk") {
        winner = prevKind === undefined ? incoming : prev;
      } else {
        // 原有规则：同一 URL 上拼音命中总是让位给其他命中；
        // 否则按源贡献（权重 × 组内归一化分）比较
        const prevPinyin = prevKind === "pinyin";
        const incPinyin = incKind === "pinyin";
        winner =
          incPinyin && !prevPinyin
            ? prev
            : prevPinyin && !incPinyin
              ? incoming
              : incoming.sourceWeight * incoming.sourceNormalized >
                  prev.sourceWeight * prev.sourceNormalized
                ? incoming
                : prev;
      }
      byUrl.set(key, { ...winner, matchRanges: ranges });
    }
  }

  const merged = [...byUrl.values()];
  let maxVisits = 0;
  for (const m of merged) {
    const v = Math.max(0, m.candidate.visits ?? 0);
    if (v > maxVisits) maxVisits = v;
  }
  const maxFreq = maxVisits > 0 ? Math.log1p(maxVisits) : 0;

  const inputKeys = new Set<string>();
  const rawInput = ctx.input.trim();
  if (rawInput !== "") {
    inputKeys.add(canonicalUrl(rawInput));
    inputKeys.add(urlKeyOf(rawInput));
  }
  const openTabKeys = new Set<string>();
  for (const url of ctx.openTabUrls ?? []) {
    openTabKeys.add(canonicalUrl(url));
    openTabKeys.add(urlKeyOf(url));
  }

  const q = ctx.input.trim().toLowerCase();

  // 实体部分：剥掉意图修饰词（api / docs / 用法 / 怎么用…）后的查询。
  // 与召回层共用 intentModifier.ts 的判定，保证两层口径一致。
  const entityStrip = stripIntentModifierText(ctx.input);
  const entityQuery =
    entityStrip === null ? null : entityStrip.text.trim().toLowerCase();

  const scored: Scored[] = merged.map((m) => {
    const c = m.candidate;
    const canon = m.urlKey;
    const rawKey = urlKeyOf(c.url);
    const sourceContribution = m.sourceWeight * m.sourceNormalized;
    const match = matchQualityOf(c, m.matchRanges, q, matchQualityMode, entityQuery);
    const ctr = ctrValue(c.impressions, c.clicks, ctx.ctr);
    const time = timeDecay(c.lastVisitMs, ctx.now, days);
    const visits = Math.max(0, c.visits ?? 0);
    const freq = maxFreq > 0 ? Math.log1p(visits) / maxFreq : 0;

    const exactUrlMatch =
      inputKeys.size > 0 && (inputKeys.has(canon) || inputKeys.has(rawKey));
    const openTab =
      openTabKeys.size > 0 && (openTabKeys.has(canon) || openTabKeys.has(rawKey));
    const boost = openTab ? openTabBoost : 0;

    const matchPart = featureWeights.match * match;
    const ctrPart = featureWeights.ctr * ctr;
    const timePart = featureWeights.time * time;
    const freqPart = featureWeights.freq * freq;
    const rankScore =
      sourceContribution + matchPart + ctrPart + timePart + freqPart + boost;

    const explainParts = [
      `src ${m.sourceWeight.toFixed(2)}×${m.sourceNormalized.toFixed(2)}=${sourceContribution.toFixed(3)}`,
      `match ${featureWeights.match.toFixed(2)}×${match.toFixed(2)}=${matchPart.toFixed(3)}`,
      `ctr ${featureWeights.ctr.toFixed(2)}×${ctr.toFixed(2)}=${ctrPart.toFixed(3)}`,
      `time ${featureWeights.time.toFixed(2)}×${time.toFixed(2)}=${timePart.toFixed(3)}`,
      `freq ${featureWeights.freq.toFixed(2)}×${freq.toFixed(2)}=${freqPart.toFixed(3)}`,
    ];
    if (boost > 0) explainParts.push(`openTab +${boost.toFixed(2)}`);
    if (exactUrlMatch) explainParts.push("exactUrl");

    const features: FeatureContribution = {
      sourceWeight: m.sourceWeight,
      sourceNormalized: m.sourceNormalized,
      source: sourceContribution,
      match: matchPart,
      ctr: ctrPart,
      time: timePart,
      freq: freqPart,
      total: rankScore,
      explain: explainParts.join(" + "),
    };

    return {
      merged: { ...m, matchRanges: m.matchRanges },
      rankScore,
      features,
      exactUrlMatch,
    };
  });

  scored.sort((a, b) => {
    if (a.exactUrlMatch !== b.exactUrlMatch) return a.exactUrlMatch ? -1 : 1;
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    const av = a.merged.candidate.lastVisitMs ?? 0;
    const bv = b.merged.candidate.lastVisitMs ?? 0;
    if (bv !== av) return bv - av;
    const au = a.merged.candidate.url;
    const bu = b.merged.candidate.url;
    return au < bu ? -1 : au > bu ? 1 : 0;
  });

  // ---- 稳定性：已有候选保持上一轮相对顺序，新候选按分数插入 ----
  const ordered = ctx.previousOrder ? applyPreviousOrder(scored, ctx.previousOrder) : scored;

  return ordered.map((s) => {
    const c = s.merged.candidate;
    return {
      ...c,
      matchRanges: s.merged.matchRanges,
      rankScore: s.rankScore,
      features: s.features,
      exactUrlMatch: s.exactUrlMatch,
    };
  });
}

/** 稳定化：exact URL 仍置顶；其余仍存在项保持 previousOrder 的相对顺序，新项按分数插入 */
function applyPreviousOrder(
  scored: readonly Scored[],
  previousOrder: readonly string[],
): Scored[] {
  const prevIndex = new Map<string, number>();
  previousOrder.forEach((url, i) => {
    const canon = canonicalUrl(url);
    const key = urlKeyOf(url);
    if (!prevIndex.has(canon)) prevIndex.set(canon, i);
    if (!prevIndex.has(key)) prevIndex.set(key, i);
    if (url !== canon && !prevIndex.has(url)) prevIndex.set(url, i);
  });

  const indexOf = (c: RankerCandidate): number | undefined => {
    const canon = canonicalUrl(c.url);
    const key = urlKeyOf(c.url);
    return prevIndex.get(canon) ?? prevIndex.get(key) ?? prevIndex.get(c.url);
  };

  const exact: Scored[] = [];
  const rest: Scored[] = [];
  for (const s of scored) {
    if (s.exactUrlMatch) exact.push(s);
    else rest.push(s);
  }

  const existing = rest
    .filter((s) => indexOf(s.merged.candidate) !== undefined)
    .sort((a, b) => {
      const ai = indexOf(a.merged.candidate) ?? 0;
      const bi = indexOf(b.merged.candidate) ?? 0;
      return ai - bi;
    });
  const fresh = rest.filter((s) => indexOf(s.merged.candidate) === undefined);

  const result = [...existing];
  for (const item of fresh) {
    let pos = result.length;
    for (let i = 0; i < result.length; i += 1) {
      if (result[i].rankScore < item.rankScore) {
        pos = i;
        break;
      }
    }
    result.splice(pos, 0, item);
  }

  return [...exact, ...result];
}
