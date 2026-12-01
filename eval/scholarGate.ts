/**
 * S6-1 学术指令路由评测卷的门禁逻辑。
 *
 * ## 为什么单独一套、不复用 holdout2–6
 * holdout 系列是 URL 排序卷（query → expectedUrl），依赖本地 embedding 模型，
 * 指标是 Top1 / MRR / 误召回，跑一次要几十秒。学术工作台的可离线测面是
 * **指令路由**：`论文:` / `scholar:`（含中文冒号）是否被正确识别为 scholar
 * directive、值是否完整、负例是否零误召回、意图五键是否被污染。
 * 这是纯函数、零模型、零网络，必须进 verify:all:fast，所以独立成卷独立阈值。
 *
 * ## 指标口径
 * - route：正例命中 scholar 且 type/value 与期望完全一致
 * - falseRecall：负例误判为 scholar（必须为 0）
 * - valueExact：命中项的 value 逐字符一致（空白裁切、值延伸末尾）
 * - intentKeys：parseQuery().intents 恰好 navigate/search/local/command/siteSearch
 *   五键——scholar 只走 directive，不进意图打分（S2 红线）
 *
 * ## 两道保险
 * 1. 数据集 sha256 锁定：改卷必须 rebuild，不允许"改考卷洗绿"；
 * 2. 绝对地板 100%：这是确定性卷，不是噪声卷，任何一条退化都是真回归。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractDirectives, parseQuery, type ParseConfig } from '../src/queryParser';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const QUERIES_PATH = join(ROOT, 'eval', 'queries.scholar.jsonl');

/** 意图五键：S2 红线，scholar 不得进入 scoreIntents */
export const INTENT_KEYS = ['navigate', 'search', 'local', 'command', 'siteSearch'] as const;

/** 与 runEval.ts 一致的中性配置：不启用计算器/内网名/品牌词，只测指令路由 */
export const NEUTRAL_CONFIG: ParseConfig = {
  enableCalculator: false,
  intranetNames: new Set(),
  brandSet: new Set(),
};

/** 绝对地板：确定性卷必须全绿，无噪声容差 */
export const SCHOLAR_FLOORS = {
  route: 1,
  falseRecallMax: 0,
  valueExact: 1,
  intentKeys: 1,
} as const;

export interface ScholarCase {
  id: string;
  query: string;
  want: { type: string | null; value: string | null };
  subset: string;
  note: string;
}

export interface ScholarSubsetStat {
  total: number;
  pass: number;
}

export interface ScholarReport {
  generatedAt: string;
  dataset: {
    queries: { count: number; sha256: string };
  };
  metrics: {
    route: number;
    falseRecall: number;
    valueExact: number;
    intentKeys: number;
  };
  bySubset: Record<string, ScholarSubsetStat>;
  failures: Array<{ id: string; query: string; want: unknown; got: unknown; reason: string }>;
}

export interface GateRowS {
  label: string;
  before: number;
  after: number;
  unit: 'ratio' | 'count';
  ok: boolean;
  basis: string;
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function loadCases(path: string = QUERIES_PATH): ScholarCase[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ScholarCase);
}

/** 实测整卷：纯函数，不写文件，门禁与 rebuild 共用同一口径 */
export function runScholarEval(path: string = QUERIES_PATH): ScholarReport {
  const cases = loadCases(path);
  let route = 0;
  let falseRecall = 0;
  let valueExact = 0;
  let intentKeys = 0;
  let positives = 0;
  let negatives = 0;
  const bySubset: Record<string, ScholarSubsetStat> = {};
  const failures: ScholarReport['failures'] = [];

  for (const c of cases) {
    const dirs = extractDirectives(c.query).directives;
    const got = dirs[0]
      ? { type: dirs[0].type, value: dirs[0].value }
      : { type: null, value: null };
    const isPositive = c.want.type === 'scholar';
    if (isPositive) positives += 1;
    else negatives += 1;

    const typeOk = got.type === c.want.type;
    const valueOk = got.value === c.want.value;
    const matched = typeOk && valueOk;
    if (matched) route += 1;
    if (!isPositive && got.type === 'scholar') falseRecall += 1;
    if (matched && isPositive) valueExact += 1;

    const r = parseQuery({ raw: c.query, now: 0, locale: 'zh-CN', config: NEUTRAL_CONFIG });
    const keys = Object.keys(r.intents).sort();
    if (keys.join(',') === [...INTENT_KEYS].sort().join(',')) intentKeys += 1;

    const stat = (bySubset[c.subset] ??= { total: 0, pass: 0 });
    stat.total += 1;
    if (matched) stat.pass += 1;

    if (!matched || keys.join(',') !== [...INTENT_KEYS].sort().join(',')) {
      failures.push({
        id: c.id,
        query: c.query,
        want: c.want,
        got: { ...got, intentKeys: keys },
        reason: !typeOk ? 'type 不符' : !valueOk ? 'value 不符' : '意图键泄漏',
      });
    }
  }

  const n = cases.length || 1;
  return {
    generatedAt: new Date().toISOString(),
    dataset: { queries: { count: cases.length, sha256: sha256File(path) } },
    metrics: {
      route: route / n,
      falseRecall: falseRecall / n,
      valueExact: valueExact / positives,
      intentKeys: intentKeys / n,
    },
    bySubset,
    failures,
  };
}

/**
 * 相对基线 + 绝对地板双判定。
 * baseline 只提供"考卷哈希 + 上次指标"，地板才是红线；
 * 两者都过才算绿，避免重立基线把退化洗白。
 */
export function evaluateScholarGate(
  baseline: ScholarReport,
  latest: ScholarReport,
): { rows: GateRowS[]; failed: boolean } {
  const rows: GateRowS[] = [];
  const sameDataset =
    baseline.dataset.queries.sha256 === latest.dataset.queries.sha256 &&
    baseline.dataset.queries.count === latest.dataset.queries.count;

  rows.push({
    label: '数据集指纹',
    before: baseline.dataset.queries.count,
    after: latest.dataset.queries.count,
    unit: 'count',
    ok: sameDataset,
    basis: 'queries.scholar.jsonl sha256 必须与基线一致；改卷需 rebuild',
  });

  const checks: Array<[string, keyof ScholarReport['metrics'], number, 'ratio' | 'count', string]> =
    [
      ['路由准确率', 'route', SCHOLAR_FLOORS.route, 'ratio', '正例命中 scholar 且 type/value 一致'],
      ['误召回率', 'falseRecall', SCHOLAR_FLOORS.falseRecallMax, 'ratio', '负例不得误判为 scholar'],
      ['值完整性', 'valueExact', SCHOLAR_FLOORS.valueExact, 'ratio', '命中项 value 逐字符一致'],
      ['意图五键', 'intentKeys', SCHOLAR_FLOORS.intentKeys, 'ratio', 'scholar 不进 scoreIntents'],
    ];
  const floorByName: Record<string, number> = {
    route: SCHOLAR_FLOORS.route,
    falseRecall: SCHOLAR_FLOORS.falseRecallMax,
    valueExact: SCHOLAR_FLOORS.valueExact,
    intentKeys: SCHOLAR_FLOORS.intentKeys,
  };
  for (const [label, key, floor, unit, basis] of checks) {
    const after = latest.metrics[key];
    const before = baseline.metrics[key];
    const floorOk = floorByName[key] === 0 ? after <= 0 : after >= floor;
    const noRegress = floorByName[key] === 0 ? after <= before : after >= before;
    rows.push({
      label,
      before,
      after,
      unit,
      ok: floorOk && noRegress,
      basis: `${basis}；地板 ${floor}`,
    });
  }

  return { rows, failed: rows.some((r) => !r.ok) };
}
