/**
 * 性能样本的纯统计函数。
 *
 * 单独成文件是为了能被 scripts/check-perf.mjs 与 scripts/perf-baseline.mjs
 * 在纯 Node 环境里直接测，不需要起 Electron。
 *
 * 判定原则：只认「超出噪声带」的改善，不对单次耗时或小幅波动下结论。
 */
export function percentile(values, p) {
  const arr = [...values].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = (arr.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return arr[lo];
  return arr[lo] + (arr[hi] - arr[lo]) * (idx - lo);
}

export function summarize(values) {
  const arr = [...values].filter((v) => Number.isFinite(v));
  if (!arr.length) {
    return { n: 0, min: 0, max: 0, mean: 0, sigma: 0, p50: 0, p95: 0, p99: 0 };
  }
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const variance =
    arr.length > 1 ? arr.reduce((a, b) => a + (b - mean) ** 2, 0) / (arr.length - 1) : 0;
  return {
    n: arr.length,
    min: Math.min(...arr),
    max: Math.max(...arr),
    mean,
    sigma: Math.sqrt(variance),
    p50: percentile(arr, 0.5),
    p95: percentile(arr, 0.95),
    p99: percentile(arr, 0.99),
  };
}

/**
 * 判断候选组相对基线是否「真正变快」。
 *
 * 两个条件同时看：
 *   1) p50 与 p95 的改善都超过 k × 基线标准差（默认 2σ）；
 *   2) 样本量足够（默认各 ≥ 10），避免小样本误判。
 * 只满足其一或改善落在噪声带内 → significant=false。
 */
export function compareNoise(base, cand, { k = 2, minSamples = 10 } = {}) {
  const b = Array.isArray(base) ? summarize(base) : base;
  const c = Array.isArray(cand) ? summarize(cand) : cand;
  const enough = b.n >= minSamples && c.n >= minSamples;
  const threshold = k * b.sigma;
  const deltaP50 = b.p50 - c.p50;
  const deltaP95 = b.p95 - c.p95;
  return {
    base: b,
    cand: c,
    enough,
    threshold,
    deltaP50,
    deltaP95,
    significant: enough && threshold > 0 && deltaP50 > threshold && deltaP95 > threshold,
  };
}

/** 把 jsonl 文本解析成对象数组，坏行跳过（采集被中断时可能留下半行） */
export function parseJsonl(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object") out.push(v);
    } catch {
      /* 半行，忽略 */
    }
  }
  return out;
}
