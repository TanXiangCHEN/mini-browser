/**
 * 启动性能预算判定（U3）。
 *
 * 补齐 main.mjs:3673 注释引用、但便携包缺失的 `startup-budget` 环节：
 *   「超过 1.5s 就记 timeout，并标 degraded，由 startup-budget 丢弃这类样本」
 * 以及 main.mjs:327 引用的 `scripts/perf-baseline.mjs` 噪声带对照职责。
 *
 * 输入是 electron/perf/startup.mjs 在 OMNIBOX_PERF=1 时写出的 startup.jsonl。
 * 三段定义与 startup.mjs 一致（均为相对进程起点的墙钟毫秒）：
 *   toReady      进程起点 → app ready
 *   toWindow     app ready → 窗口创建（whenReady 里串行 await 的启动工作量）
 *   toFirstPaint 窗口创建 → UI 首帧（前人实测主瓶颈 ~1497ms）
 *   total        进程起点 → 首帧（安装态红线针对它）
 *
 * 职责（全部纯函数，CLI 才读文件/打印）：
 *   1. 样本卫生：丢弃 degraded / 缺段 / 非有限值 / 明显脏的样本；
 *   2. 三段分解：各段 P50/P95 + 占总时长占比，定位瓶颈段；
 *   3. 红线判定：安装态 total P50<2000（目标 ≤1800）、P95<2100；
 *   4. 前后对照：baseline vs after，复用 compareNoise + 最小样本数门槛。
 *
 * 纪律：不对单次耗时下结论；样本不足或噪声带内一律 INCONCLUSIVE。
 * 真正「有前后对照的优化」须在完整仓库 + 真实桌面会话用本工具跑 ≥3 次。
 */
import { percentile, summarize, compareNoise, parseJsonl } from "./stats.mjs";

/** 任务表 U3 验收口径（安装态，单位 ms） */
export const STARTUP_BUDGET = Object.freeze({
  total: Object.freeze({
    p50Hard: 2000, // 红线：超过即 FAIL
    p50Target: 1800, // 目标：达到即「目标达成」
    p95Hard: 2100, // 红线：超过即 FAIL
  }),
  /** 首帧细分参考预算；实际值须由渲染层埋点提供（R3 红线，完整仓库内做） */
  segmentHints: Object.freeze({
    toReady: Object.freeze({ typical: 260, note: "Electron 自身初始化" }),
    toWindow: Object.freeze({ typical: 320, note: "翻译端点/中继/DNS/会话/隐私 ready 串行 await" }),
    toFirstPaint: Object.freeze({
      typical: 1497,
      note: "窗口→首帧；含 app.js 解析、主题、首屏模板",
    }),
  }),
  segments: Object.freeze(["toReady", "toWindow", "toFirstPaint"]),
  minSamples: 3, // 任务表：同机同夹具 ≥3 次
});

const FINITE = (v) => typeof v === "number" && Number.isFinite(v);

/**
 * 样本卫生：只保留可信样本。
 * 规则与 main.mjs 注释对齐：degraded（rAF 超时/异常）必丢；三段与 total 缺一不可。
 */
export function cleanSamples(rows, opts = {}) {
  const { includeDegraded = false } = opts;
  const kept = [];
  const dropped = { degraded: 0, incomplete: 0, invalid: 0 };
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") {
      dropped.invalid += 1;
      continue;
    }
    if (!includeDegraded && row.degraded === true) {
      dropped.degraded += 1;
      continue;
    }
    const segs = STARTUP_BUDGET.segments.map((s) => row[s]);
    if (!FINITE(row.total) || segs.some((v) => !FINITE(v))) {
      dropped.incomplete += 1;
      continue;
    }
    // 脏样本：负值、或三段之和与 total 偏差过大（埋点被打乱/时钟跳变）
    if (row.total < 0 || segs.some((v) => v < 0)) {
      dropped.invalid += 1;
      continue;
    }
    const sum = segs.reduce((a, b) => a + b, 0);
    if (sum > 0 && Math.abs(sum - row.total) > Math.max(50, row.total * 0.15)) {
      dropped.invalid += 1;
      continue;
    }
    kept.push(row);
  }
  return { samples: kept, dropped, total: (Array.isArray(rows) ? rows : []).length };
}

/** 三段分解：各段统计 + 占总时长比例，并指出占比最高的瓶颈段。 */
export function analyzeSegments(rows) {
  const samples = Array.isArray(rows) ? rows : [];
  const totals = samples.map((r) => r.total);
  const totalStat = summarize(totals);
  const segments = {};
  for (const key of STARTUP_BUDGET.segments) {
    const stat = summarize(samples.map((r) => r[key]));
    segments[key] = {
      ...stat,
      shareP50: totalStat.p50 > 0 ? stat.p50 / totalStat.p50 : 0,
      hint: STARTUP_BUDGET.segmentHints[key],
    };
  }
  let bottleneck = null;
  let best = -1;
  for (const key of STARTUP_BUDGET.segments) {
    if (segments[key].p50 > best) {
      best = segments[key].p50;
      bottleneck = key;
    }
  }
  return { n: samples.length, total: totalStat, segments, bottleneck };
}

/**
 * 红线判定（针对 total = 进程起点→首帧）。
 * 返回三态：PASS（达目标）/ PASS_WITHIN_REDLINE（红线内未达目标）/ FAIL / INCONCLUSIVE。
 */
export function checkBudget(rows, budget = STARTUP_BUDGET.total, opts = {}) {
  const { minSamples = STARTUP_BUDGET.minSamples, precleaned = false } = opts;
  const clean = precleaned ? { samples: rows, dropped: null } : cleanSamples(rows);
  const samples = clean.samples;
  const stat = summarize(samples.map((r) => r.total));
  const notes = [];
  if (clean.dropped) {
    const d = clean.dropped;
    notes.push(`丢弃样本：degraded=${d.degraded} incomplete=${d.incomplete} invalid=${d.invalid}`);
  }
  if (stat.n < minSamples) {
    return {
      status: "INCONCLUSIVE",
      reason: `有效样本 ${stat.n} < ${minSamples}，不足以判定`,
      stat,
      dropped: clean.dropped,
      notes,
    };
  }
  const p50Over = stat.p50 >= budget.p50Hard;
  const p95Over = stat.p95 >= budget.p95Hard;
  const targetHit = stat.p50 <= budget.p50Target;
  let status;
  if (p50Over || p95Over) status = "FAIL";
  else if (targetHit) status = "PASS";
  else status = "PASS_WITHIN_REDLINE";
  if (p50Over) notes.push(`P50 ${Math.round(stat.p50)}ms ≥ 红线 ${budget.p50Hard}ms`);
  if (p95Over) notes.push(`P95 ${Math.round(stat.p95)}ms ≥ 红线 ${budget.p95Hard}ms`);
  if (status === "PASS") notes.push(`P50 ≤ 目标 ${budget.p50Target}ms`);
  return { status, stat, dropped: clean.dropped, notes, budget };
}

/**
 * 前后对照：baseline vs after。复用 stats.compareNoise，但样本门槛按 U3（≥3）。
 * significant 才允许说「确实变快」；否则一律 INCONCLUSIVE。
 */
export function compareRuns(baselineRows, afterRows, opts = {}) {
  const { k = 2, minSamples = STARTUP_BUDGET.minSamples } = opts;
  const b = cleanSamples(baselineRows).samples;
  const a = cleanSamples(afterRows).samples;
  const cmp = compareNoise(
    b.map((r) => r.total),
    a.map((r) => r.total),
    { k, minSamples },
  );
  // compareNoise 默认 minSamples=10，这里用 U3 门槛重算 enough
  const enough = b.length >= minSamples && a.length >= minSamples;
  const threshold = k * cmp.base.sigma;
  const deltaP50 = cmp.base.p50 - cmp.cand.p50;
  const deltaP95 = cmp.base.p95 - cmp.cand.p95;
  const significant = enough && threshold > 0 && deltaP50 > threshold && deltaP95 > threshold;
  return {
    status: significant ? "IMPROVED" : "INCONCLUSIVE",
    enough,
    threshold: Math.round(threshold),
    deltaP50: Math.round(deltaP50),
    deltaP95: Math.round(deltaP95),
    baseline: {
      n: b.length,
      p50: Math.round(cmp.base.p50),
      p95: Math.round(cmp.base.p95),
      sigma: Math.round(cmp.base.sigma),
    },
    after: { n: a.length, p50: Math.round(cmp.cand.p50), p95: Math.round(cmp.cand.p95) },
    reason: significant
      ? `P50/P95 改善均 > ${k}σ（阈值 ${Math.round(threshold)}ms）`
      : enough
        ? "改善落在噪声带内或方向不成立，不能判定为变快"
        : `样本不足（baseline ${b.length} / after ${a.length}，各需 ≥${minSamples}）`,
  };
}

/** 人类可读报告。 */
export function formatReport({ budget, segments, compare }) {
  const lines = [];
  lines.push("=== 启动性能预算报告 (U3) ===");
  if (budget) {
    lines.push(`判定: ${budget.status}  (n=${budget.stat.n})`);
    lines.push(
      `  total  P50=${Math.round(budget.stat.p50)}ms  P95=${Math.round(budget.stat.p95)}ms`,
    );
    lines.push(
      `  红线  P50<${budget.budget.p50Hard}ms (目标≤${budget.budget.p50Target})  P95<${budget.budget.p95Hard}ms`,
    );
    for (const n of budget.notes || []) lines.push(`  - ${n}`);
  }
  if (segments) {
    lines.push(`三段分解 (n=${segments.n}, 瓶颈=${segments.bottleneck}):`);
    for (const key of STARTUP_BUDGET.segments) {
      const s = segments.segments[key];
      lines.push(
        `  ${key.padEnd(12)} P50=${String(Math.round(s.p50)).padStart(5)}ms  P95=${String(Math.round(s.p95)).padStart(5)}ms  占比=${(s.shareP50 * 100).toFixed(1)}%`,
      );
    }
  }
  if (compare) {
    lines.push(`前后对照: ${compare.status}`);
    lines.push(
      `  baseline P50=${compare.baseline.p50}ms P95=${compare.baseline.p95}ms (n=${compare.baseline.n})`,
    );
    lines.push(
      `  after    P50=${compare.after.p50}ms P95=${compare.after.p95}ms (n=${compare.after.n})`,
    );
    lines.push(
      `  ΔP50=${compare.deltaP50}ms ΔP95=${compare.deltaP95}ms 噪声阈值=${compare.threshold}ms`,
    );
    lines.push(`  ${compare.reason}`);
  }
  return lines.join("\n");
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--input" || a === "--baseline" || a === "--after") out[a.slice(2)] = argv[++i];
    else if (a === "--include-degraded") out.includeDegraded = true;
    else out._.push(a);
  }
  return out;
}

export function main(argv = [], { readFileSync, print = console.log } = {}) {
  if (typeof readFileSync !== "function") {
    return {
      ok: false,
      error:
        "用法: startup-budget.mjs --input <startup.jsonl> [--baseline <a.jsonl> --after <b.jsonl>] [--json]",
    };
  }
  const args = parseArgs(argv);
  const load = (p) => parseJsonl(readFileSync(p));
  try {
    const result = { ok: true };
    if (args.input) {
      const clean = cleanSamples(load(args.input), { includeDegraded: !!args.includeDegraded });
      result.budget = checkBudget(clean.samples, STARTUP_BUDGET.total, { precleaned: true });
      result.segments = analyzeSegments(clean.samples);
      result.clean = clean.dropped;
    }
    if (args.baseline && args.after) {
      result.compare = compareRuns(load(args.baseline), load(args.after));
    }
    if (!args.input && !(args.baseline && args.after)) {
      return {
        ok: false,
        error:
          "用法: startup-budget.mjs --input <startup.jsonl> [--baseline <a.jsonl> --after <b.jsonl>] [--json]",
      };
    }
    if (result.budget?.status === "FAIL") result.ok = false;
    if (args.json) print(JSON.stringify(result, null, 2));
    else print(formatReport(result));
    return result;
  } catch (err) {
    const msg = String(err?.message || err);
    console.error("[startup-budget] " + msg);
    return { ok: false, error: msg };
  }
}

// CLI 入口：仅在直接执行时读文件（import 时零副作用）
if (
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  /startup-budget\.mjs$/.test(process.argv[1] || "")
) {
  const fs = await import("node:fs");
  const r = main(process.argv.slice(2), { readFileSync: (p) => fs.readFileSync(p, "utf8") });
  if (r?.ok === false) process.exitCode = 1;
}
