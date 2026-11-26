/**
 * 查询侧拆子查询（P1 精度补丁）。
 *
 * 问题：正文逐块挂向量之后，召回大涨，但「标题A 标题B」这类**跨主题合取**查询
 * 会在只讲到 A 的页面上拿到 0.8+ 的分——块越短越容易「贴脸」，单块证据太弱。
 * 实测 holdout4 误召回 28.89% → 48.89%，三份旧卷同步 +14pp。
 *
 * 办法：把长查询拆成两半，要求**同一篇内容**里两半都各自有像样的证据。
 * - 「标题 + 正文细节」：标题在标题块、细节在深处块，两半都命中 → 通过；
 * - 「标题A 标题B」：A 的页面里根本没有 B 的内容，第二半找不到 → 拒绝。
 *
 * 只在查询够长时启用：短查询（「react hooks」）拆开没有意义，
 * 反而会把「一个概念的两个词」拆成两个找不齐的半句。
 */

/** 低于这个长度不拆：太短的查询拆开只剩噪声 */
export const SUBQUERY_MIN_CHARS = 32;

/**
 * 半句证据的门槛。比整查询下限（0.75–0.85）低一截是故意的：
 * 半句更短、信息更少，用同一把尺子会把真答案也筛掉。
 *
 * 0.70 是在标定集（hard#1）上比出来的：0.60 时误召回 28.00%，
 * 0.70 降到 18.00%，而召回只从 91.38% 掉到 90.52%（MAX=24 那轮）。
 * 再高会开始伤真答案，这里就停在 0.70。
 */
export const SUBQUERY_FLOOR = 0.7;

function envNumber(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  const v = Number(raw);
  return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
}

export function subQueryMinChars(): number {
  return envNumber('OMNIBOX_SUBQ_MIN_CHARS', SUBQUERY_MIN_CHARS, 8, 200);
}

export function subQueryFloor(): number {
  return envNumber('OMNIBOX_SUBQ_FLOOR', SUBQUERY_FLOOR, 0.3, 0.95);
}

const STRONG_SEPARATORS = /[。！？!?；;，,、|]/u;

/**
 * 把查询切成两半。
 *
 * 切点优先级：
 * 1. 靠近中间（30%–70%）的标点——最像「两个子句」；
 * 2. 否则按空白取靠近中间的那个词边界（英文 / 混排）；
 * 3. 都没有就按字符中点切（中文长句）。
 *
 * 任何一半短于 6 个字符就放弃拆分：拆出半截词只会制造假阴性。
 */
export function splitQueryHalves(raw: string): [string, string] | null {
  const query = typeof raw === 'string' ? raw.trim() : '';
  if (query.length < subQueryMinChars()) return null;

  const mid = query.length / 2;
  const low = query.length * 0.3;
  const high = query.length * 0.7;

  let bestCut = -1;
  let bestDist = Infinity;
  for (let i = 0; i < query.length; i += 1) {
    if (!STRONG_SEPARATORS.test(query[i])) continue;
    const dist = Math.abs(i - mid);
    if (dist < bestDist) {
      bestDist = dist;
      bestCut = i + 1;
    }
  }
  // 标点离中间太远（<30% 或 >70%）时不算切点，否则会切出「极短 + 极长」
  if (bestCut >= 0 && (bestCut < low || bestCut > high)) bestCut = -1;

  if (bestCut < 0) {
    for (let i = 0; i < query.length; i += 1) {
      if (!/\s/.test(query[i])) continue;
      const dist = Math.abs(i - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestCut = i + 1;
      }
    }
    if (bestCut >= 0 && (bestCut < low || bestCut > high)) bestCut = -1;
  }

  if (bestCut < 0) {
    // 中文长句没有空格：按字符中点切，尽量落在标点上
    bestCut = Math.round(mid);
  }

  const head = query.slice(0, bestCut).trim();
  const tail = query.slice(bestCut).trim();
  if (head.length < 6 || tail.length < 6) return null;
  if (head.length + tail.length < subQueryMinChars()) return null;
  return [head, tail];
}
