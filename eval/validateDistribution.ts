/**
 * 阶段①策略 C 的校验器：用真实查询集（T2Ranking 中文 / ORCAS 英文）做分布校验尺。
 *
 * 重要边界（必须披露）：
 *  - T2Ranking（Apache-2.0）与 ORCAS（仅非商业研究）都是**搜索引擎查询日志**，
 *    不是地址栏日志——它们几乎不含 URL、且偏短。因此：
 *      · 「含 URL 占比」只作情境对照（地址栏天然高，搜索框天然≈0），不计入 pass/fail；
 *      · 「长度」用**非 URL 部分**与真实集公平比对，避免 URL 拉偏中位数；
 *      · 「语言混合」只作情境对照（真实集单语，本集刻意双语）。
 *  - 校验目的是「别差得太离谱」，不是逐字贴合：DEVIATION_TOLERANCE = 20% 相对偏差。
 *
 * 真实集需先下载到本地（非商业/Apache，仅离线校验，绝不入产品、不入评分集）：
 *   curl -sL https://hf-mirror.com/datasets/THUIR/T2Ranking/resolve/main/data/queries.dev.tsv \
 *     -o .tmp/realqueries/t2ranking.dev.tsv
 *   curl -sL https://msmarco.z22.web.core.windows.net/msmarcoranking/orcas-doctrain-queries.tsv.gz \
 *     | gunzip -c | head -300000 > .tmp/realqueries/orcas.sample.tsv
 * 缺文件时对应维度标注「未能复算」，不阻断其余维度。
 *
 * 用法：
 *   npx tsx eval/validateDistribution.ts
 *   npx tsx eval/validateDistribution.ts --t2r <path> --orcas <path>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEVIATION_TOLERANCE } from './addressBarModel';
import type { AddressBarQuery } from './buildAddressBarQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const OURS_PATH = join(EVAL_DIR, 'queries.addressbar.jsonl');
const OUT_PATH = join(EVAL_DIR, 'addressBar.distribution.json');

const argv = process.argv.slice(2);
const t2rPath =
  argv[argv.indexOf('--t2r') + 1] ??
  join(EVAL_DIR, '..', '.tmp', 'realqueries', 't2ranking.dev.tsv');
const orcasPath =
  argv[argv.indexOf('--orcas') + 1] ??
  join(EVAL_DIR, '..', '.tmp', 'realqueries', 'orcas.sample.tsv');

interface RealRow {
  query: string;
}

function loadTsvQueries(path: string): RealRow[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => {
      const parts = l.split('\t');
      return { query: (parts[1] !== undefined ? parts[1] : parts[0]).trim() };
    })
    .filter((r) => r.query !== '');
}

function hasCJK(s: string): boolean {
  return /[一-鿿]/.test(s);
}
function hasLatin(s: string): boolean {
  return /[A-Za-z]/.test(s);
}
function looksUrl(s: string): boolean {
  return /[a-z0-9-]+\.[a-z]{2,}(\/|$)/i.test(s);
}

interface Dist {
  n: number;
  p50: number;
  p90: number;
  max: number;
  urlRatio: number;
  shortRatio: number; // ≤20 字符占比
  lang: { zh: number; en: number; mixed: number; other: number };
}

function lengthDist(lengths: number[]): { p50: number; p90: number; max: number } {
  if (lengths.length === 0) return { p50: 0, p90: 0, max: 0 };
  const s = [...lengths].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
  return { p50: at(0.5), p90: at(0.9), max: s[s.length - 1] };
}

function realDist(rows: RealRow[]): Dist {
  const lengths: number[] = [];
  let url = 0;
  let zh = 0;
  let en = 0;
  let mixed = 0;
  let other = 0;
  for (const r of rows) {
    const q = r.query;
    if (!q) continue;
    lengths.push(q.length);
    if (looksUrl(q)) url += 1;
    const c = hasCJK(q);
    const a = hasLatin(q);
    if (c && a) mixed += 1;
    else if (c) zh += 1;
    else if (a) en += 1;
    else other += 1;
  }
  const shortRatio = lengths.filter((l) => l <= 20).length / Math.max(1, lengths.length);
  const ld = lengthDist(lengths);
  return {
    n: lengths.length,
    ...ld,
    urlRatio: url / Math.max(1, lengths.length),
    shortRatio,
    lang: { zh, en, mixed, other },
  };
}

function ourDist(rows: AddressBarQuery[]): Dist {
  const positives = rows.filter((r) => r.expectedUrl !== null);
  const lengths = positives.map((r) => r.query.length);
  const url = positives.filter((r) => r.urlBearing).length;
  const lang = { zh: 0, en: 0, mixed: 0, other: 0 };
  for (const r of positives) {
    const l = r.subset?.split('.').pop() ?? '?';
    if (l === 'zh') lang.zh += 1;
    else if (l === 'en') lang.en += 1;
    else if (l === 'mixed') lang.mixed += 1;
    else lang.other += 1;
  }
  const shortRatio = lengths.filter((l) => l <= 20).length / Math.max(1, lengths.length);
  const ld = lengthDist(lengths);
  return {
    n: positives.length,
    ...ld,
    urlRatio: url / Math.max(1, positives.length),
    shortRatio,
    lang,
  };
}

/** 非 URL 查询的长度分布（公平比对：剥离地址栏特有的 URL 部分） */
function ourNonUrlDist(rows: AddressBarQuery[]): Dist {
  const positives = rows.filter((r) => r.expectedUrl !== null && !r.urlBearing);
  const lengths = positives.map((r) => r.query.length);
  const ld = lengthDist(lengths);
  return {
    n: positives.length,
    ...ld,
    urlRatio: 0,
    shortRatio: lengths.filter((l) => l <= 20).length / Math.max(1, lengths.length),
    lang: { zh: 0, en: 0, mixed: 0, other: 0 },
  };
}

/** 按语种拆分的非 URL 长度分布：zh/en/mixed 分别比对各自的真实参照（公平） */
function ourNonUrlByLang(rows: AddressBarQuery[]): Record<'zh' | 'en' | 'mixed', Dist> {
  const positives = rows.filter((r) => r.expectedUrl !== null && !r.urlBearing);
  const buckets: Record<'zh' | 'en' | 'mixed', AddressBarQuery[]> = { zh: [], en: [], mixed: [] };
  for (const r of positives) {
    const l = r.subset?.split('.').pop() ?? '?';
    if (l === 'zh') buckets.zh.push(r);
    else if (l === 'en') buckets.en.push(r);
    else if (l === 'mixed') buckets.mixed.push(r);
  }
  const toDist = (arr: AddressBarQuery[]): Dist => {
    const lengths = arr.map((r) => r.query.length);
    return {
      ...lengthDist(lengths),
      n: arr.length,
      urlRatio: 0,
      shortRatio: 0,
      lang: { zh: 0, en: 0, mixed: 0, other: 0 },
    };
  };
  return { zh: toDist(buckets.zh), en: toDist(buckets.en), mixed: toDist(buckets.mixed) };
}

function relDev(a: number, b: number): number {
  if (b === 0) return a === 0 ? 0 : 1;
  return Math.abs(a - b) / b;
}

function verdict(dev: number): string {
  return dev <= DEVIATION_TOLERANCE
    ? 'OK（≤容差）'
    : `偏离超容差（+${((dev - DEVIATION_TOLERANCE) * 100).toFixed(0)}pp）`;
}

function main(): void {
  const ourRows: AddressBarQuery[] = existsSync(OURS_PATH)
    ? readFileSync(OURS_PATH, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim() !== '')
        .map((l) => JSON.parse(l) as AddressBarQuery)
    : [];

  const t2r = loadTsvQueries(t2rPath);
  const orcas = loadTsvQueries(orcasPath);

  const our = ourDist(ourRows);
  const ourNonUrl = ourNonUrlDist(ourRows);
  const byLang = ourNonUrlByLang(ourRows);
  const t2rDist = realDist(t2r);
  const orcasDist = realDist(orcas);

  const report = {
    generatedAt: new Date().toISOString(),
    strategy: 'C: 合成地址栏风格分布 + 真实集校验',
    deviationTolerance: DEVIATION_TOLERANCE,
    note: 'T2Ranking/ORCAS 是搜索引擎查询日志（非地址栏日志），故 URL 占比与语言混合仅作情境对照；长度用非 URL 部分公平比对。',
    our: { overall: our, nonUrl: ourNonUrl },
    real: {
      t2ranking: {
        ...t2rDist,
        source: 'THUIR/T2Ranking (Apache-2.0), queries.dev.tsv, 中文搜索查询',
      },
      orcas: {
        ...orcasDist,
        source: 'MS MARCO ORCAS (非商业研究), orcas-doctrain-queries 采样, 英文点击查询',
      },
    },
    fairnessCheck: {
      method:
        '按语种分别比对（zh→T2Ranking 中文参照，en→ORCAS 英文参照），避免中英混算一个中位数再对两个单语参照的苹果对橘子问题。',
      perLanguage: {
        zh: {
          oursP50: byLang.zh.p50,
          refT2R: t2rDist.p50,
          dev: relDev(byLang.zh.p50, t2rDist.p50),
          verdict: verdict(relDev(byLang.zh.p50, t2rDist.p50)),
        },
        en: {
          oursP50: byLang.en.p50,
          refOrcas: orcasDist.p50,
          dev: relDev(byLang.en.p50, orcasDist.p50),
          verdict: verdict(relDev(byLang.en.p50, orcasDist.p50)),
        },
        mixed: {
          oursP50: byLang.mixed.p50,
          refT2R: t2rDist.p50,
          refOrcas: orcasDist.p50,
          devVsT2R: relDev(byLang.mixed.p50, t2rDist.p50),
          devVsOrcas: relDev(byLang.mixed.p50, orcasDist.p50),
          note: '中英混排无直接单语参照，对两个参照各报偏差',
        },
      },
      overallNonUrlP50: {
        ours: ourNonUrl.p50,
        t2r: t2rDist.p50,
        orcas: orcasDist.p50,
        note: '仅作总览，不作为 pass/fail（混算中位数对单语参照不公平）',
      },
    },
    contextOnly: {
      urlBearing: {
        ours: our.urlRatio,
        t2ranking: t2rDist.urlRatio,
        orcas: orcasDist.urlRatio,
        note: '地址栏天然高、搜索框天然≈0，情境对照不计入 pass/fail',
      },
      languageMix: {
        ours: our.lang,
        t2ranking: t2rDist.lang,
        orcas: orcasDist.lang,
        note: '真实集单语，本集刻意双语，情境对照',
      },
      shortQueryRatio: {
        ours: our.shortRatio,
        t2ranking: t2rDist.shortRatio,
        orcas: orcasDist.shortRatio,
      },
    },
  };

  writeFileSync(OUT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log(`\n== 分布校验（策略 C）==`);
  console.log(
    `我们的集：整体 p50=${our.p50} / 非URL p50=${ourNonUrl.p50} / URL占比=${(our.urlRatio * 100).toFixed(1)}% / ≤20字符=${(our.shortRatio * 100).toFixed(1)}%`,
  );
  console.log(
    `T2Ranking(zh搜索)：p50=${t2rDist.p50} / URL占比≈0 / ≤20字符=${(t2rDist.shortRatio * 100).toFixed(1)}%  (n=${t2rDist.n})`,
  );
  console.log(
    `ORCAS(en搜索)：    p50=${orcasDist.p50} / URL占比≈${(orcasDist.urlRatio * 100).toFixed(1)}% / ≤20字符=${(orcasDist.shortRatio * 100).toFixed(1)}%  (n=${orcasDist.n})`,
  );
  console.log(`\n公平比对（按语种，非URL p50）：`);
  console.log(
    `  zh：本集 ${byLang.zh.p50} vs T2R ${t2rDist.p50} → 偏离 ${(relDev(byLang.zh.p50, t2rDist.p50) * 100).toFixed(0)}%  ${verdict(relDev(byLang.zh.p50, t2rDist.p50))}  (n=${byLang.zh.n})`,
  );
  console.log(
    `  en：本集 ${byLang.en.p50} vs ORCAS ${orcasDist.p50} → 偏离 ${(relDev(byLang.en.p50, orcasDist.p50) * 100).toFixed(0)}%  ${verdict(relDev(byLang.en.p50, orcasDist.p50))}  (n=${byLang.en.n})`,
  );
  console.log(
    `  mixed：本集 ${byLang.mixed.p50} vs T2R ${t2rDist.p50}/ORCAS ${orcasDist.p50} → 偏离 ${(relDev(byLang.mixed.p50, t2rDist.p50) * 100).toFixed(0)}%/${(relDev(byLang.mixed.p50, orcasDist.p50) * 100).toFixed(0)}%  (n=${byLang.mixed.n})`,
  );
  console.log(`输出 ${OUT_PATH}`);
}

main();
