/**
 * 意图修饰词（intent modifier）：用户表达「这个实体怎么用 / 是什么 / 文档在哪」
 * 时附加在实体后面的词。
 *
 * 它们几乎不出现在目标文档里，却会让整篇级 FTS 的 AND 判定归零——
 * "binascii api"、"500 Internal 用法"、"cancelBubble 怎么用" 这类查询在地址栏里
 * 非常常见，但只要意图词不在文档里，实体词命中再多也整条查询返回空。
 *
 * 因此在**严格档全空**的放宽档里剥离它们：实体词仍然要求全部命中，精度不降。
 * 只收「能干净地整体去掉」的词；疑问词（how / what / why）不收——去掉后残留的
 * 介词与助词反而会污染 AND 判定。
 *
 * 本模块是**纯文本**逻辑，不依赖 SQLite：召回层（fts.ts / persistentStore.ts）
 * 与排序层（ranker.ts）都要用同一份判定，否则两层口径会漂移——
 * 排序层若仍用带意图词的原始查询算标题覆盖度，正确页会被判成
 * 「标题不匹配」而掉到 0.2 的地板分，与噪声页同分，只剩 BM25 微弱差异决定胜负。
 */

/** 拉丁修饰词：整段命中才算（避免误伤 "apiserver" 这类更长词） */
export const INTENT_MODIFIER_LATIN: ReadonlySet<string> = new Set([
  "api",
  "apis",
  "doc",
  "docs",
  "documentation",
  "usage",
  "example",
  "examples",
  "reference",
  "guide",
  "guides",
  "tutorial",
]);

/** 中文修饰词：段内子串命中即算（中文没有词边界） */
export const INTENT_MODIFIER_CJK: readonly string[] = [
  "怎么用",
  "如何使用",
  "怎么配置",
  "怎么读",
  "是什么",
  "什么意思",
  "用法",
  "文档",
  "示例",
  "教程",
];

export interface IntentModifierStrip {
  /** 剥离后的查询文本 */
  text: string;
}

/**
 * 中文虚词残尾：意图修饰词被剥掉后，段里可能只剩下这些词。
 * 它们既不属于实体、也不在文档里，留着会让放宽档的 AND 判定归零。
 * 例："原理剖析讨论帖：JavaSc 到底怎么配置" 剥掉 "怎么配置" 后剩 "到底"，
 * 它不是实体的一部分，整段应当丢弃。
 */
const CJK_FILLER_RE =
  /^(到底|究竟|究竟如何|如何|怎样|怎么|咋|何以|呢|啊|呀|吧|吗|的|了|吗|呢)+$/u;

/**
 * 剥离意图修饰词，返回剩余的**实体部分**。返回 null 表示「没剥掉任何东西」。
 *
 * 拉丁修饰词按**族**（单复数变体归一）只剥最后一次出现：
 * 意图修饰词是附加在实体后面的，而实体本身可能含有同形的词——
 * "CssRule - API api"（实体 CssRule - API）、"Animation - APIs api"（实体
 * Animation - APIs）。若把查询里所有意图词段都删掉，这两条会把实体里的
 * API / APIs 一起删掉，实体被削成 "CssRule -" / "Animation -"，反而召不回目标页。
 * 按「同族只剥最后一次」处理，两条都正确：
 *   · "CssRule - API api"    → 剥掉末尾的 api，保留实体里的 API → "CssRule - API"
 *   · "Animation - APIs api" → 剥掉末尾的 api，保留实体里的 APIs → "Animation - APIs"
 *   · "binascii api"         → api 只出现一次，剥掉 → "binascii"
 *   · "api python list"      → 剥掉 api → "python list"
 *
 * 中文修饰词按子串剥（中文没有词边界，"Document：hidden用法" 必须靠子串），
 * 但若剥完只剩虚词残尾（"到底"），说明这一整段都是修饰语，**整段丢弃**，
 * 不能把虚词留在查询里——否则放宽档的 AND 判定照样归零。
 *   · "原理剖析讨论帖：JavaSc 到底怎么配置" → 丢整段 → "原理剖析讨论帖：JavaSc"
 *   · "Document：hidden用法"                → 保留实体 → "Document：hidden"
 */
export function stripIntentModifierText(query: string): IntentModifierStrip | null {
  if (typeof query !== "string" || query.trim() === "") return null;
  const segments = query.split(/(\s+)/);

  // ---- 拉丁意图词段：按「族」分组，同族只剥最后一次出现 ----
  const familyLastIndex = new Map<string, number>();
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg.trim() === "") continue;
    if (!INTENT_MODIFIER_LATIN.has(seg.toLowerCase())) continue;
    familyLastIndex.set(intentFamilyKey(seg), i);
  }

  const kept: string[] = [];
  let removed = false;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg.trim() === "") {
      kept.push(seg);
      continue;
    }
    const lower = seg.toLowerCase();
    if (INTENT_MODIFIER_LATIN.has(lower)) {
      removed = true;
      // 同族只有最后一次出现才是意图词；更早的出现属于实体（如 "CssRule - API api"）
      if (familyLastIndex.get(intentFamilyKey(seg)) !== i) {
        kept.push(seg);
      }
      continue;
    }
    // 中文修饰词：段内子串剥离
    let s = seg;
    let hit = false;
    for (const mod of INTENT_MODIFIER_CJK) {
      if (s.includes(mod)) {
        s = s.split(mod).join(" ");
        hit = true;
      }
    }
    if (hit) {
      removed = true;
      // 剥完只剩虚词残尾 → 整段都是修饰语，整段丢弃
      if (CJK_FILLER_RE.test(s.trim())) continue;
    }
    kept.push(s);
  }
  if (!removed) return null;
  const text = kept.join("").replace(/\s+/g, " ").trim();
  return text === "" ? null : { text };
}

/**
 * 意图词「族」键：把单复数变体归到同一族。
 * apis→api、docs→doc、examples→example、guides→guide；
 * usage / tutorial / documentation 各自成族。
 */
function intentFamilyKey(word: string): string {
  const w = word.toLowerCase();
  return w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w;
}
