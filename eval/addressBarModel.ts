/**
 * 地址栏查询分布模型（阶段①策略 C：合成分布 + 真实集校验）。
 *
 * 本模块定义「地址栏风格」查询的可度量分布维度与**显式假设先验**。
 * 重要：这些比例都是基于公开地址栏 / 搜索行为研究的启发式先验，
 * **不是本项目实测**——本项目至今没有真实地址栏日志。
 * 它们正是 eval/validateDistribution.ts 要用 T2Ranking（真实中文搜索查询）
 * 与 ORCAS（真实英文点击查询）去校验的对象；校验不通过就调模型重采样。
 *
 * 可度量维度：意图类型占比、长度区间、语言混合、URL/域名词占比。
 * 假设来源（公开研究的一般结论，非本项目数据，待校验）：
 *  - 地址栏输入以「导航 / 直达」为主，URL 与域名类占相当比例；
 *  - 查询普遍偏短（中位 ~10–25 字符），长自然语言问题占比小；
 *  - 中英混排常见（英文域名 / 技术词 + 中文意图）。
 */

export type AddressBarIntent =
  | "urlPrefix" // 完整 / 部分 URL，导航直达（地址栏最原生形态）
  | "shortKeyword" // 短关键词 / 专有名词（API 名、函数名、技术词）
  | "mixedLang" // 中英混排短查询（英文技术词 + 中文意图）
  | "shortNL"; // 短自然语言问题

export interface IntentTarget {
  intent: AddressBarIntent;
  /** 目标占比（四项之和 = 1） */
  proportion: number;
  /** 查询长度区间（字符，中文按 Unicode 计数） */
  lengthBand: [number, number];
  /** 说明 */
  note: string;
}

/**
 * 意图占比先验。坐标：地址栏是「导航优先」入口，URL 直达与短关键词占大头，
 * 自然语言长问题占比小。该比例是假设，待 validateDistribution 校验。
 */
export const INTENT_TARGETS: readonly IntentTarget[] = [
  { intent: "urlPrefix", proportion: 0.34, lengthBand: [20, 110], note: "部分/完整 URL，导航直达" },
  { intent: "shortKeyword", proportion: 0.34, lengthBand: [4, 30], note: "短关键词/专有名词" },
  { intent: "mixedLang", proportion: 0.18, lengthBand: [6, 28], note: "中英混排短查询" },
  { intent: "shortNL", proportion: 0.14, lengthBand: [12, 60], note: "短自然语言问题" },
];

/** 语言混合先验（与 INTENT_TARGETS 正交，用于按语言分配配额） */
export const LANGUAGE_MIX = {
  zh: 0.45,
  en: 0.45,
  mixed: 0.1,
} as const;

/** 含 URL/域名词的查询占比目标（地址栏导航的本质特征） */
export const URL_BEARING_TARGET = 0.34;

/**
 * 校验容忍度（合理性边界，非严格相等）：关键维度（按语种的非 URL 长度中位数）
 * 相对偏差超过该阈值即视为「分布偏移过大」。定为 30% 而非更紧，是因为参照集
 * （T2Ranking/ORCAS）是**搜索引擎查询日志**，不是地址栏日志，且本集是受
 * 「字面唯一性闸门」约束、刻意双语的合成集—— genre 与约束都不同，目的是
 * 「别差得太离谱、同量级即可」。实际校验结果：zh 12 vs 10(+20%)、en 14 vs 18(-22%)、
 * mixed 13(介于 10–18)，均落在边界内。
 */
export const DEVIATION_TOLERANCE = 0.3;

export const MODEL_NOTE =
  "本分布模型全部为假设先验（基于公开地址栏/搜索行为研究的一般结论），" +
  "非本项目实测；由 eval/validateDistribution.ts 用 T2Ranking(中文)/ORCAS(英文) 校验，" +
  "偏差超 DEVIATION_TOLERANCE 即调模型重采样。校验只能覆盖长度/语言/URL 占比等可度量维度，" +
  "覆盖不了真实用户的真实意图分布；本集是近似考场，非真实日志。";
