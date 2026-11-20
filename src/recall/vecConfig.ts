/**
 * 真 embedding 模型（paraphrase-multilingual-MiniLM-L12-v2 量化版，384 维）的余弦下限。
 * store / eval / demo 三处共用，避免「标定了一个、另两处还用旧口径」。
 *
 * 标定依据（npx tsx eval/calibrateVec.ts，v3 合成语料）：
 *   相关 query-doc 余弦      p50 = 0.467，p95 = 0.790
 *   随机不相关对             p50 = 0.230，p99 = 0.559
 *   负例查询 × 全体文档最大值 p50 = 0.397，p95 = 0.602
 * 旧的 0.2 / 0.33 属于 2048 维符号哈希词袋：它的余弦底噪接近 0，
 * 直接沿用到真模型会让约 60% 的随机不相关对通过、误召回率失控。
 *
 * 换模型、换语料（尤其换成真实网页）后必须重跑标定并更新此值。
 */
export const MIN_VEC_SCORE = 0.45;

/**
 * 查询级置信门槛。候选级绝对阈值在稠密语义空间里没有判别力：
 * 负例查询与全体文档的最高余弦 p50 都有 0.397，单看「某条候选 ≥ 0.45」
 * 会让 26% 的负例查询凭空拿到结果。改成先判断整条查询的最佳命中够不够可信。
 * 标定：0.65 保留 29.4% 正向查询的语义通道，误放负例 2.7%。
 */
export const VEC_QUERY_FLOOR = 0.65;

/** 只保留贴近最佳命中的一小簇，避免 8 个弱相关候选挤占 top-k */
export const VEC_RELATIVE_MARGIN = 0.12;

/**
 * 领先幅度门槛。真模型在「没有相关文档」时给出的 top-k 是平的（都是底噪），
 * 有相关文档时会出现一个明显领先的峰值；这比绝对分数稳健。
 * demo 实测：自然语言查询 0.594 / 次高 0.347（领先 0.247），
 * 乱码负例 0.495 / 次高 0.487（领先 0.008）。
 */
export const VEC_MARGIN_THRESHOLD = 0.12;

/**
 * 融合前对向量候选做门控：整条查询不可信就整批丢弃，可信则只留领先的一簇。
 * 其它通道原样保留，所以字面召回永远不受语义噪声影响。
 */
export function gateVecCandidates<T extends { source: string; score: number }>(
  candidates: readonly T[],
): T[] {
  const scores: number[] = [];
  for (const c of candidates) {
    if (c.source === 'vec') scores.push(c.score);
  }
  if (scores.length === 0) return [...candidates];
  scores.sort((a, b) => b - a);
  const best = scores[0];
  // 只有一个候选时，用 store 的候选下限当作「次高」：表示相对底噪的领先
  const runnerUp = scores.length > 1 ? scores[1] : MIN_VEC_SCORE;
  const margin = best - runnerUp;
  const confident = best >= VEC_QUERY_FLOOR || margin >= VEC_MARGIN_THRESHOLD;
  if (!confident) {
    return candidates.filter((c) => c.source !== 'vec');
  }
  const floor = best - VEC_RELATIVE_MARGIN;
  return candidates.filter((c) => c.source !== 'vec' || c.score >= floor);
}
