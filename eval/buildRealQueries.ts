/**
 * v4 真实网页语料的查询集生成器（P1 第二步）。
 *
 * ## 这一版刻意不做什么
 * v3 的合成语料被 P0 实测证明「600 篇模板页共享同一语义空间」，真 embedding 的
 * 收益测不出来。换语料只解决了一半问题；如果查询集又用模板句式生成，等于换了个
 * 更漂亮的自建考场。所以本脚本遵守：
 *
 * 1. **查询文本逐字来自真实页面**（标题或正文），没有模板句式、没有同义词表、
 *    没有 AI 改写、没有「延长到唯一」以外的任何人工构造。
 * 2. **Ground truth 天然成立**：expectedUrl 就是该段文本所在的真实页面。
 * 3. **字面唯一性门禁**：查询（NFKC + 小写 + 空白折叠）在全部 500 页的
 *    title + body + url 里必须恰好命中 1 页且为目标页。MDN 的模板句、导航句、
 *    跨页引用会命中多页，一律丢弃，不靠延长来「救」它。
 * 4. **阈值不按本语料重调**：向量配置沿用 v3 标定值。若要检验阈值迁移性，
 *    另跑 eval:calibrate:real，不要在这里为指标好看改配置。
 *
 * ## 必须如实披露的边界
 * 查询仍然是「从文档派生」，**不是真实用户地址栏日志**。本查询集解决的是
 * 「语料分布」问题（真实噪声：导航、代码块、多语言混排、模板页、长正文），
 * **没有解决「查询分布」问题**。因为查询逐字来自其来源页，字面通道天然占优，
 * 所以本轮评估回答的是：
 *   - 四通道在真实网页噪声下是否稳健；
 *   - vec 通道的**边际贡献**（用 --min-vec 9 关掉 vec 做消融对照）；
 * 而**不是**「纯语义检索能否救自然语言长查询」——后者需要真实用户查询日志，
 * 目前仍缺数据源，不得把本轮结论外推到真实流量。
 *
 * ## 变体（统一 real 前缀，避免与 v3 同名变体被误读为可比）
 * - realTitle          标题主体（去掉站点后缀），字面最短、最接近真实搜索
 * - realTitlePrefix    标题连续前缀，逐字加长到天然唯一（记录前缀长度）
 * - realBodyFragment   正文连续片段，避开标题词
 * - realDescription    避开标题词的完整描述句（45–240 字符）
 * - realTwoSpan        同页两处相距较远的真实文本拼接，整体在语料中字面 0 命中
 *                      （literalUnreachable=true，唯一的「字面不可达」探针）
 * - negative           跨领域真实自然语言句子 + 乱码，expectedUrl=null
 *
 * 每个变体按全语料等距抽样到 --limit 条（默认 120），避免偏向语料前部站点。
 *
 * 用法：
 *   npx tsx eval/buildRealQueries.ts
 *   npx tsx eval/buildRealQueries.ts --limit 200
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvalQuery } from './buildQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.real.jsonl');
const STATS_PATH = join(EVAL_DIR, 'queries.real.stats.json');

const argv = process.argv.slice(2);
const limitIdx = argv.indexOf('--limit');
const LIMIT = Math.max(1, Number(argv[limitIdx + 1]) || 120);

interface RealPage {
  corpusVersion: string;
  url: string;
  title: string;
  body: string;
  lang: string;
  htmlLang?: string;
  hreflang?: unknown[] | null;
  sameContent?: string | null;
  subject?: string;
  category?: string;
  kind?: string;
  mirrorOf?: string | null;
  updatedAt?: string;
  archivedFrom?: string | null;
}

/** 审计字段不参与 runEval 的数据集指纹（指纹只用 query/expectedUrl/variant/ambiguous/subset） */
interface RealQuery extends EvalQuery {
  /** 派生来源：title / body / body+body / manual */
  derivedFrom: string;
  /** 查询实词与来源页标题实词的重叠率，用来证明「避开标题词」不是嘴上说说 */
  titleWordOverlap: number;
  /** 站点域名，便于按来源拆分 */
  host: string;
}

type Variant =
  'realTitle' | 'realTitlePrefix' | 'realBodyFragment' | 'realDescription' | 'realTwoSpan';

const VARIANTS: readonly Variant[] = [
  'realTitle',
  'realTitlePrefix',
  'realBodyFragment',
  'realDescription',
  'realTwoSpan',
];

/** 与 buildQueries.normalizeForMatch 同口径：NFKC + 小写 + 空白折叠 */
function norm(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** 去掉站点后缀，保留标题主体（真实文本的清洗，不是生成） */
function titleSubject(title: string): string {
  return title
    .replace(/\s*[|–—-]\s*(MDN|Mozilla|Python documentation|docs\.python\.org)[^|–—-]*$/i, '')
    .replace(/\s*[|–—-]\s*[^|–—-]{0,30}$/u, (tail) =>
      /\b(MDN|Mozilla|Python|docs)\b/i.test(tail) ? '' : tail,
    )
    .trim();
}

function loadPages(): RealPage[] {
  return readFileSync(CORPUS_PATH, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RealPage);
}

/**
 * 字面命中探测。haystacks 是每页 title+body+url 的规范化文本。
 * 命中 2 页即提前返回，够判定「不唯一」；不要求全量扫描。
 */
function makeHitProbe(haystacks: readonly string[]) {
  return (query: string): number[] => {
    const n = norm(query);
    if (n.length < 8) return [];
    const out: number[] = [];
    for (let i = 0; i < haystacks.length; i += 1) {
      if (haystacks[i].includes(n)) {
        out.push(i);
        if (out.length >= 2) return out;
      }
    }
    return out;
  };
}

function isUniqueTarget(hits: readonly number[], target: number): boolean {
  return hits.length === 1 && hits[0] === target;
}

function overlapRatio(query: string, titleWordSet: ReadonlySet<string>): number {
  const ws = words(query);
  if (ws.length === 0) return 0;
  const shared = ws.filter((w) => titleWordSet.has(w)).length;
  return shared / ws.length;
}

function sentencesOf(body: string): string[] {
  return body
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 45 && s.length <= 240);
}

/** 与语料主题完全无关的查询：一部分是真实自然语言句子，一部分是纯乱码 */
const NEGATIVES: readonly { query: string; derivedFrom: string }[] = [
  { query: '今天晚饭吃什么以及周末去哪里爬山比较好', derivedFrom: 'manual:off-topic' },
  { query: '购买二手钢琴需要注意哪些搬运事项', derivedFrom: 'manual:off-topic' },
  { query: '船舶锚链保养与冬季防冻措施清单', derivedFrom: 'manual:off-topic' },
  { query: '应选择哪种型号的家用净水器滤芯', derivedFrom: 'manual:off-topic' },
  { query: 'how to bake sourdough bread with a dutch oven', derivedFrom: 'manual:off-topic' },
  { query: '1998 world cup final lineups and ticket prices', derivedFrom: 'manual:off-topic' },
  { query: 'knitting patterns for alpine yaks and llamas', derivedFrom: 'manual:off-topic' },
  { query: 'pet grooming schedule for long haired rabbits', derivedFrom: 'manual:off-topic' },
  { query: 'where to renew a passport in a small coastal town', derivedFrom: 'manual:off-topic' },
  {
    query: 'best fertilizer schedule for indoor orchids in winter',
    derivedFrom: 'manual:off-topic',
  },
  { query: 'elementary school bake sale volunteer signup sheet', derivedFrom: 'manual:off-topic' },
  { query: 'how to tune a vintage carburetor on a motorcycle', derivedFrom: 'manual:off-topic' },
  { query: 'asdkjh qwezxcv poiunm lkjhgf mnbvcx', derivedFrom: 'manual:gibberish' },
  { query: 'zzq xxj vvk random gibberish tokens here', derivedFrom: 'manual:gibberish' },
  { query: 'qwerty asdf zxcv poiuy lkjhg mnbv', derivedFrom: 'manual:gibberish' },
  { query: 'lorem ipsum dolor sit amet consectetur garbage', derivedFrom: 'manual:gibberish' },
  { query: 'bxnqwl ztvm kphrds aeiou ywxz', derivedFrom: 'manual:gibberish' },
  { query: 'mnbvcxzlkjhgfdsapoiuytrewq 9981', derivedFrom: 'manual:gibberish' },
  { query: 'qqww eerr ttyy uuii oopp aass ddff', derivedFrom: 'manual:gibberish' },
  { query: 'vfr4tgbyhnujm ik9ol p0;-=]', derivedFrom: 'manual:gibberish' },
  { query: 'zxasqw12 plmokn34 bvcxz56', derivedFrom: 'manual:gibberish' },
  { query: 'the purple umbrella sang quietly on tuesday', derivedFrom: 'manual:gibberish' },
  { query: 'grapefruit elevator maintenance logbook appendix', derivedFrom: 'manual:off-topic' },
  { query: 'knitted cardigan patterns for winter festivals', derivedFrom: 'manual:off-topic' },
];

function q(
  page: RealPage,
  target: number,
  variant: Variant | 'negative',
  query: string,
  derivedFrom: string,
  titleWordSet: ReadonlySet<string>,
  extra: Partial<RealQuery> = {},
): RealQuery {
  return {
    query,
    expectedUrl: variant === 'negative' ? null : page.url,
    variant,
    ambiguous: false,
    subset: variant === 'negative' ? undefined : `${variant}.${page.lang || 'unknown'}`,
    derivedFrom,
    titleWordOverlap: variant === 'negative' ? 0 : overlapRatio(query, titleWordSet),
    host: variant === 'negative' ? '' : hostOf(page.url),
    ...extra,
  };
}

function main(): void {
  const t0 = performance.now();
  const pages = loadPages();
  console.log(`真实语料 ${pages.length} 篇  ${CORPUS_PATH}`);

  // 唯一性探测的语料视图：与评估实际灌库的文本一致（title + body + url）
  const haystacks = pages.map((p) => norm([p.title, p.body, p.url].join('\n')));
  const hits = makeHitProbe(haystacks);
  const titleWordSets = pages.map(
    (p) => new Set(words(titleSubject(p.title)).filter((w) => w.length > 2)),
  );

  const buckets = Object.fromEntries(VARIANTS.map((v) => [v, [] as RealQuery[]])) as Record<
    Variant,
    RealQuery[]
  >;
  const dropped: Record<string, number> = Object.fromEntries(VARIANTS.map((v) => [v, 0]));
  const prefixLengths: number[] = [];

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    const tw = titleWordSets[i];
    const subject = titleSubject(page.title);

    // --- realTitle：标题主体，天然唯一才保留 ---
    if (subject.length >= 10) {
      if (isUniqueTarget(hits(subject), i)) {
        buckets.realTitle.push(q(page, i, 'realTitle', subject, 'title', tw));
      } else dropped.realTitle += 1;
    } else dropped.realTitle += 1;

    // --- realTitlePrefix：真实标题的连续前缀，逐字加长到天然唯一 ---
    let prefix = '';
    for (let n = 10; n <= Math.min(60, subject.length); n += 1) {
      const candidate = subject.slice(0, n);
      if (isUniqueTarget(hits(candidate), i)) {
        prefix = candidate;
        break;
      }
    }
    if (prefix) {
      prefixLengths.push(prefix.length);
      buckets.realTitlePrefix.push(
        q(page, i, 'realTitlePrefix', prefix, 'title', tw, {
          extraChars: prefix.length,
          candidateCount: 1,
          uniquenessProbe: subject,
        }),
      );
    } else dropped.realTitlePrefix += 1;

    const sentences = sentencesOf(page.body);

    // --- realBodyFragment：正文连续片段（从句中偏移开始、允许跨句），避开标题词 ---
    // 刻意不与 realDescription 用同一段：短句时 s.slice(0,140) 会等于整句，
    // 造成同一查询在两个变体里被算两次、扭曲变体权重。
    let fragment = '';
    for (const s of sentences) {
      const at = page.body.indexOf(s);
      if (at < 0) continue;
      const start = at + Math.min(18, Math.max(1, Math.floor(s.length / 5)));
      const window = page.body
        .slice(start, start + 150)
        .replace(/\s+/g, ' ')
        .trim();
      if (window.length < 60 || window === s) continue;
      const fresh = words(window).filter((w) => !tw.has(w) && w.length > 3);
      if (fresh.length < 5) continue;
      if (isUniqueTarget(hits(window), i)) {
        fragment = window;
        break;
      }
    }
    if (fragment) {
      buckets.realBodyFragment.push(
        q(page, i, 'realBodyFragment', fragment, 'body', tw, { candidateCount: 1 }),
      );
    } else dropped.realBodyFragment += 1;

    // --- realDescription：完整描述句（不截断），避开标题词 ---
    let description = '';
    for (const s of sentences) {
      const fresh = words(s).filter((w) => !tw.has(w) && w.length > 3);
      if (fresh.length < 5) continue;
      if (isUniqueTarget(hits(s), i)) {
        description = s;
        break;
      }
    }
    if (description) {
      buckets.realDescription.push(
        q(page, i, 'realDescription', description, 'body', tw, { candidateCount: 1 }),
      );
    } else dropped.realDescription += 1;

    // --- realTwoSpan：同页两处相距较远的真实文本拼接，整体字面 0 命中 ---
    let twoSpan = '';
    const first = sentences.find(
      (s) => s.length >= 50 && words(s).filter((w) => !tw.has(w) && w.length > 3).length >= 4,
    );
    if (first) {
      const at = page.body.indexOf(first);
      // split 时会 trim，个别句子无法在原文中定位；找不到就跳过，别从错误位置取第二段
      const later = at < 0 ? '' : page.body.slice(at + first.length + 800);
      const second = later === '' ? undefined : sentencesOf(later).find((s) => s.length >= 50);
      if (second) {
        const joined = `${first.slice(0, 90)} ${second.slice(0, 90)}`.trim();
        // 整体不允许在任何页面逐字出现，才是真正的「字面不可达」探针
        if (hits(joined).length === 0) twoSpan = joined;
      }
    }
    if (twoSpan) {
      buckets.realTwoSpan.push(
        q(page, i, 'realTwoSpan', twoSpan, 'body+body', tw, {
          literalUnreachable: true,
          candidateCount: 0,
          uniquenessProbe: '同页两段真实正文拼接，整体在语料中字面 0 命中',
        }),
      );
    } else dropped.realTwoSpan += 1;
  }

  // 等距抽样：让每个变体覆盖全语料的站点与语言，而不是只取前 N 页
  const sampled: RealQuery[] = [];
  const sampleStats: Record<string, { candidates: number; kept: number }> = {};
  for (const variant of VARIANTS) {
    const all = buckets[variant];
    const step = Math.max(1, Math.floor(all.length / LIMIT));
    const picked: RealQuery[] = [];
    for (let i = 0; i < all.length && picked.length < LIMIT; i += step) picked.push(all[i]);
    sampled.push(...picked);
    sampleStats[variant] = { candidates: all.length, kept: picked.length };
  }

  // 负例也必须真的与语料无字面重合
  const negatives: RealQuery[] = [];
  let droppedNegatives = 0;
  for (const n of NEGATIVES) {
    if (hits(n.query).length !== 0) {
      droppedNegatives += 1;
      continue;
    }
    negatives.push({
      query: n.query,
      expectedUrl: null,
      variant: 'negative',
      ambiguous: false,
      derivedFrom: n.derivedFrom,
      titleWordOverlap: 0,
      host: '',
      candidateCount: 0,
    });
  }

  // 全局去重：真实网页自带重复模板句，不同页可能派生出完全相同的查询文本
  const allRaw = [...sampled, ...negatives];
  const seen = new Set<string>();
  const all: RealQuery[] = [];
  let duplicatesRemoved = 0;
  for (const item of allRaw) {
    if (seen.has(item.query)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(item.query);
    all.push(item);
  }
  const positives = all.filter((x) => x.expectedUrl !== null);
  writeFileSync(OUT_PATH, `${all.map((x) => JSON.stringify(x)).join('\n')}\n`, 'utf8');

  // --- 质量报告：替代合成语料那套 sameContent / 镜像 / 归档指标 ---
  const lengths = positives.map((x) => x.query.length).sort((a, b) => a - b);
  const at = (p: number): number =>
    lengths.length === 0
      ? 0
      : lengths[Math.min(lengths.length - 1, Math.ceil(p * lengths.length) - 1)];
  const byVariant: Record<string, { count: number; avgOverlap: number; avgLen: number }> = {};
  for (const variant of VARIANTS) {
    const group = all.filter((x) => x.variant === variant);
    byVariant[variant] = {
      count: group.length,
      avgOverlap:
        group.length === 0 ? 0 : group.reduce((s, x) => s + x.titleWordOverlap, 0) / group.length,
      avgLen: group.length === 0 ? 0 : group.reduce((s, x) => s + x.query.length, 0) / group.length,
    };
  }
  const langs = [...new Set(positives.map((x) => x.subset?.split('.').pop() ?? '?'))];
  const hosts = Object.entries(
    positives.reduce<Record<string, number>>((acc, x) => {
      acc[x.host] = (acc[x.host] ?? 0) + 1;
      return acc;
    }, {}),
  ).sort((a, b) => b[1] - a[1]);

  const stats = {
    generatedAt: new Date().toISOString(),
    corpus: CORPUS_PATH,
    corpusPages: pages.length,
    queryCount: all.length,
    positiveCount: positives.length,
    negativeCount: all.length - positives.length,
    /** 误召回率按负例条数计算，粒度必须明示 */
    negativeGranularity:
      all.length - positives.length === 0 ? 0 : 1 / (all.length - positives.length),
    /** 真实网页自带重复模板句，全局去重写前会撞车；这里如实报告去掉了多少 */
    duplicatesRemoved,
    limitPerVariant: LIMIT,
    byVariant,
    droppedByUniquenessGate: dropped,
    droppedNegatives,
    sampled: sampleStats,
    titlePrefixLength: {
      p50: (() => {
        const s = [...prefixLengths].sort((a, b) => a - b);
        return s.length === 0 ? 0 : s[Math.floor(s.length / 2)];
      })(),
      max: prefixLengths.length === 0 ? 0 : Math.max(...prefixLengths),
    },
    queryLength: { p50: at(0.5), p90: at(0.9), max: at(1) },
    languages: langs,
    hosts,
    notes: [
      '查询文本逐字来自真实页面（标题/正文），无模板句式、无同义词表、无 AI 改写。',
      'expectedUrl 即查询文本所在的真实页面；每条正向查询都通过字面唯一性门禁。',
      'realTwoSpan 是唯一字面 0 命中的变体；其余变体逐字可达，字面通道天然占优。',
      '查询仍是文档派生，不是真实用户地址栏日志：本集解决语料分布，未解决查询分布。',
      '向量阈值沿用 v3 标定值，未按本语料重调；语义净收益须用 --min-vec 9 消融对照量化。',
      '与 v3 合成语料的指标跨语料不可比；审计字段不进入 runEval 的数据集指纹。',
    ],
  };
  writeFileSync(STATS_PATH, `${JSON.stringify(stats, null, 2)}\n`, 'utf8');

  console.log(`\n== v4 查询集 ==`);
  for (const variant of VARIANTS) {
    const s = stats.byVariant[variant];
    console.log(
      `${variant.padEnd(18)} 候选 ${String(sampleStats[variant].candidates).padStart(4)} → 取 ${String(s.count).padStart(4)}  平均长度 ${s.avgLen.toFixed(0)}  标题词重叠 ${(s.avgOverlap * 100).toFixed(1)}%  (唯一性门禁丢弃 ${dropped[variant]})`,
    );
  }
  console.log(
    `negative          取 ${all.length - positives.length} 条（丢弃 ${droppedNegatives}），误召回率粒度 ${(stats.negativeGranularity * 100).toFixed(2)}%`,
  );
  console.log(
    `全局去重移除 ${duplicatesRemoved} 条；合计 ${all.length} 条；语言 ${langs.length} 种；站点 ${JSON.stringify(hosts)}`,
  );
  console.log(`耗时 ${(performance.now() - t0).toFixed(0)}ms`);
  console.log(`输出 ${OUT_PATH}\n     ${STATS_PATH}`);
}

main();
