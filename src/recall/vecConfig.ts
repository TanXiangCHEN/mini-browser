/**
 * 真 embedding 模型的余弦下限。store / eval / demo 三处共用，
 * 避免「标定了一个、另两处还用旧口径」。
 *
 * 现行模型：BAAI/bge-small-zh-v1.5 量化版（512 维）。
 * 标定产物：`eval/thresholds.bge-small-zh-v1.5.json`（`npm run eval:calibrate:lang`）。
 * 做法：在 hard#1（166 条）与 holdout2（202 条）上分别扫 0.60→0.85，跑的是真流水线，
 * 按语种统计 Recall@10；规则是「holdout2 一条都不许掉，hard 复核最多容忍掉 1 条，
 * 取满足条件的最高阈值，兜底 0.70」。
 *
 * 口径提醒：holdout2 参与了选点，它就是标定集的一部分，不再是「没见过的留出集」。
 * 要验证真正的泛化，需要第三份留出集。
 *
 * 为什么不是一个全局数字：不同文字的余弦分布本来就不同——
 * 韩文/俄文的同义页余弦整体偏低，中日文偏高。用一个 0.75 卡所有语种，
 * 等于对 ko/ru 过严（该召回的丢掉）、对 zh 过松（不该召回的进来）。
 *
 * 换模型、换语料后必须重跑标定并更新此值与下面的分语种表。
 */
export const MIN_VEC_SCORE = 0.75;

/** 语种识别只服务于「选哪个阈值」，不需要语言学意义上的精确 */
export type QueryLang = 'zh' | 'ja' | 'ko' | 'ru' | 'fr' | 'de' | 'es' | 'pt' | 'en' | 'other';

const HANGUL = /[\uAC00-\uD7AF\u1100-\u11FF\u3131-\u318E]/;
const KANA = /[\u3040-\u309F\u30A0-\u30FF]/;
const CYRILLIC = /[\u0400-\u04FF]/;
const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const LATIN_TOKEN = /[a-z\u00C0-\u024F]+/g;

/**
 * 拉丁语系的停用词表。短查询（3–5 个词）里靠这些虚词区分最有把握：
 * 内容词在四种语言里大量同形（information / container），虚词不会。
 */
const LATIN_STOPWORDS: Record<string, readonly string[]> = {
  fr: [
    'le',
    'la',
    'les',
    'des',
    'une',
    'et',
    'pour',
    'dans',
    'sur',
    'avec',
    'pas',
    'que',
    'qui',
    'du',
    'au',
    'aux',
    'ce',
    'cette',
    'est',
    'sont',
    'plus',
    'sans',
    'par',
    'comme',
  ],
  de: [
    'der',
    'die',
    'das',
    'und',
    'ist',
    'nicht',
    'für',
    'mit',
    'auf',
    'ein',
    'eine',
    'zu',
    'den',
    'dem',
    'im',
    'von',
    'auch',
    'werden',
    'wird',
    'durch',
    'bei',
    'aus',
    'oder',
  ],
  es: [
    'el',
    'la',
    'los',
    'las',
    'que',
    'y',
    'en',
    'un',
    'una',
    'por',
    'para',
    'con',
    'no',
    'se',
    'del',
    'es',
    'son',
    'como',
    'más',
    'pero',
    'sin',
    'desde',
    'este',
    'esta',
  ],
  pt: [
    'o',
    'a',
    'os',
    'as',
    'que',
    'e',
    'em',
    'um',
    'uma',
    'para',
    'com',
    'não',
    'do',
    'da',
    'dos',
    'das',
    'é',
    'são',
    'como',
    'mais',
    'mas',
    'sem',
    'este',
    'esta',
  ],
  en: [
    'the',
    'and',
    'of',
    'to',
    'in',
    'is',
    'for',
    'with',
    'on',
    'that',
    'this',
    'you',
    'your',
    'how',
    'what',
    'from',
    'are',
    'was',
    'not',
    'it',
    'as',
    'by',
    'or',
    'be',
  ],
};

/** 带重音的正字法特征；只在停用词打平时作为加权，不做决定性判断 */
const LATIN_DIACRITICS: Array<[QueryLang, RegExp, number]> = [
  ['de', /[äöüß]/i, 2],
  ['es', /[ñ¿¡]/i, 2],
  ['pt', /[ãõ]/i, 2],
  ['fr', /[œæ]/i, 2],
  ['fr', /[àâçéèêëîïôùûÿ]/i, 1],
];

/**
 * 查询语种判定：先看文字，再看拉丁虚词。
 *
 * 已知局限：全汉字的日文短查询（如「東京 天気」）会被判成 zh。
 * 两者的阈值差距很小，误判的代价是 ±0.03 的余弦下限；
 * 真正不可接受的是「把 ko/ru 当成拉丁语」这种跨文字误判，已由正则顺序排除。
 */
export function detectQueryLang(text: string): QueryLang {
  const s = typeof text === 'string' ? text : '';
  if (HANGUL.test(s)) return 'ko';
  if (KANA.test(s)) return 'ja';
  if (CYRILLIC.test(s)) return 'ru';
  if (HAN.test(s)) return 'zh';
  const tokens = s.toLowerCase().match(LATIN_TOKEN) ?? [];
  if (tokens.length === 0) return 'other';
  const counts: Array<[QueryLang, number]> = [];
  const set = new Set(tokens);
  for (const [lang, words] of Object.entries(LATIN_STOPWORDS)) {
    let hits = 0;
    for (const w of words) if (set.has(w)) hits += 1;
    if (hits > 0) counts.push([lang as QueryLang, hits]);
  }
  for (const [lang, re, weight] of LATIN_DIACRITICS) {
    if (!re.test(s)) continue;
    const found = counts.find(([l]) => l === lang);
    if (found) found[1] += weight;
    else counts.push([lang, weight]);
  }
  if (counts.length === 0) return 'en';
  counts.sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : 1));
  return counts[0][0];
}

/**
 * 分语种余弦下限。
 *
 * 选点过程（`docs` 里的执行报告有完整表）：在 hard#1（166 条）与 holdout2（202 条）
 * 上分别扫 0.60→0.85，按「两个集合都不能掉召回」取每个语种能承受的最高阈值；
 * 两个集合结论冲突时**不抬**，回到全局值。
 *
 * 实测（holdout2 / hard#1，完整曲线在 eval/thresholds.bge-small-zh-v1.5.json）：
 * - 全局 0.75：         68.18% / 82.76%，误召回 31.25%，零结果 11.69%
 * - 本表（分语种）：     69.48% / 83.62%，误召回 29.17%，零结果 11.04%
 *   即：召回 +1.3pp、零结果 −0.65pp、误召回 −2pp。
 * - ko / en 取 0.72（0.70 与 0.75 的半步）：相对 0.70 召回一条不掉，
 *   误召回各少一条（hard 24%→22%、holdout2 31.25%→29.17%）；
 *   到 0.75 就开始掉召回（ko 在 holdout2 掉 1 条，en 两边各掉 1 条）。
 * - ru / pt 抬到 0.85、de / es 抬到 0.80：holdout2 召回不动，只是挡掉近义负例
 *   （pt 在 hard 上掉 1 条，仍在容忍内）。
 *
 * 没选更激进的「zh/fr 也降到 0.70」：两个语种在这两个集合上召回都不会涨，
 * 只会让 holdout2 误召回涨回去——用噪声换 0 召回，不划算。
 */
export const MIN_VEC_SCORE_BY_LANG: Record<QueryLang, number> = {
  zh: 0.75,
  ja: 0.75,
  ko: 0.72,
  ru: 0.85,
  fr: 0.75,
  de: 0.8,
  es: 0.8,
  pt: 0.85,
  en: 0.72,
  other: MIN_VEC_SCORE,
};

/** 标定/排障用覆盖：`OMNIBOX_VEC_MIN_MAP='{"ko":0.7,"ru":0.72}'`，只影响本次进程 */
function envOverrides(): Partial<Record<QueryLang, number>> {
  const raw = process.env.OMNIBOX_VEC_MIN_MAP;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<Record<QueryLang, number>> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1) {
        out[k as QueryLang] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** 按查询文本给出向量下限；生产路径的唯一入口 */
export function minVecScoreForQuery(text: string): number {
  const lang = detectQueryLang(text);
  const override = envOverrides();
  const o = override[lang];
  if (typeof o === 'number') return o;
  const v = MIN_VEC_SCORE_BY_LANG[lang];
  const base = typeof v === 'number' && Number.isFinite(v) ? v : MIN_VEC_SCORE;
  /**
   * 长查询的余弦天然更低：它把「标题 + 一段正文」揉成一个向量，
   * 主题被平均、峰值被抹平，用同一个语种阈值等于系统性偏严。
   * 按长度折减 0.05，但不低于 0.65——这是「长查询」这个形态的修正，
   * 与具体考卷无关；短查询（地址栏常见形态）口径完全不变。
   */
  if (typeof text === 'string' && text.length >= 64) return Math.max(0.65, base - 0.05);
  return base;
}

/** 只保留贴近最佳命中的一小簇，避免 8 个弱相关候选挤占 top-k */
export const VEC_RELATIVE_MARGIN = 0.12;

/**
 * 融合前对向量候选做门控：只保留贴近最佳命中的一小簇，其它通道原样保留。
 *
 * 有效门槛 = store 的分语种 `MIN_VEC_SCORE_BY_LANG`（0.72–0.85，块再 +0.06）
 *          + 这里的 0.12 相对窗口。
 *
 * 历史注意：这里曾有一条 `VEC_QUERY_FLOOR = 0.65` 的「查询级绝对下限」。
 * 它低于所有生产 store 下限（0.72–0.85），因此 store 放行的候选必然满足
 * `best >= 0.65`，该分支永远为真——等于死条件，只会误导排障（看起来像 gate 在丢，
 * 实际是 store 的绝对下限在丢）。已删除；单候选时也不再拿 `MIN_VEC_SCORE=0.75`
 * 当虚构的「次高」，避免把与查询无关的常数混进领先幅度。
 */
export function gateVecCandidates<T extends { source: string; score: number }>(
  candidates: readonly T[],
): T[] {
  let best = -1;
  let hasVec = false;
  for (const c of candidates) {
    if (c.source !== 'vec') continue;
    hasVec = true;
    if (c.score > best) best = c.score;
  }
  if (!hasVec) return [...candidates];
  const floor = best - VEC_RELATIVE_MARGIN;
  return candidates.filter((c) => c.source !== 'vec' || c.score >= floor);
}

/**
 * 块级证据的额外门槛（加在分语种下限之上）。
 *
 * 为什么需要：块比整篇短得多，余弦天然更容易「贴脸」——同一句泛泛的
 * 技术描述能同时贴上一个查询，而整篇向量因为掺了标题和上下文，分数会被拉低。
 * 实测把正文逐块挂向量之后，holdout4 的深处档召回 59.63% → 91.74%，
 * 但跨主题负例的误召回同时从 28.89% 涨到 68.89%：短块的「像」不等于「是」。
 *
 * 取值在 hard#1 + holdout2（标定集）上扫出来，holdout3 / holdout4 只用于判红绿。
 */
export const VEC_CHUNK_MARGIN = 0.06;

/** 允许用环境变量做当次进程的临时覆盖（与 OMNIBOX_VEC_MIN_MAP 同一套做法） */
export function chunkVecMargin(): number {
  const raw = process.env.OMNIBOX_VEC_CHUNK_MARGIN;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0 && v <= 0.3) return v;
  }
  return VEC_CHUNK_MARGIN;
}
