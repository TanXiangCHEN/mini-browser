/**
 * 阶段①策略 C：地址栏风格查询集生成器。
 *
 * ## 与 v4（query 逐字来自真实页面）的关系
 * 复用 v4 的「查询文本逐字来自真实页面、expectedUrl 即来源页、过字面唯一性门禁」
 * 这套 ground-truth 保障，但**改变查询的分布形态**以贴合地址栏：
 *  - v4 偏长（p50≈106 字符，多来自正文片段/描述句，信息类长查询占大头）；
 *  - 本集按 eval/addressBarModel.ts 的意图占比，重采样为「短 URL 直达 / 短关键词 /
 *    中英混排 / 短自然语言」，长度中位数目标降到 ~30 字符、URL 占比 ~34%。
 *
 * ## 诚实边界（必须披露）
 * 查询仍是**从文档派生**，不是真实地址栏日志。本集解决的是「查询分布」的近似闭合并
 * 用真实集校验（见 eval/validateDistribution.ts），**不是**拿到真实日志。
 * 裸域名级导航（github.com 这类）是多页歧义的，当前 eval 要求唯一命中 1 页，故不计入
 * 评分集——这是已知局限，记录在 stats.notes 与 overview。
 *
 * 用法：
 *   npx tsx eval/buildAddressBarQueries.ts
 *   npx tsx eval/buildAddressBarQueries.ts --limit 600
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvalQuery } from './buildQueries';
import { INTENT_TARGETS, LANGUAGE_MIX, URL_BEARING_TARGET, MODEL_NOTE } from './addressBarModel';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.addressbar.jsonl');
const STATS_PATH = join(EVAL_DIR, 'queries.addressbar.stats.json');

const argv = process.argv.slice(2);
const limitIdx = argv.indexOf('--limit');
/** 正向查询目标总数（默认 600，与 v4 规模相近便于对照） */
const TOTAL = Math.max(50, Number(argv[limitIdx + 1]) || 600);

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

export interface AddressBarQuery extends EvalQuery {
  /** 派生来源：url / title-token / title-prefix / cjk-phrase / mixed / nl / manual */
  derivedFrom: string;
  /** 站点域名 */
  host: string;
  /** 查询是否含 URL/域名词（地址栏导航的本质特征） */
  urlBearing: boolean;
  /**
   * 语义锚点（shortNL / mixedLang 专用）：查询里"实体"部分，
   * 意图词（api / docs / 用法 / 怎么用）是合成上去的。记录锚点是为了能做
   * 「去掉意图词」的消融——用来区分「系统召不回」与「意图词拖垮 AND 语义」。
   */
  anchor?: string;
}

type Intent = 'urlPrefix' | 'shortKeyword' | 'mixedLang' | 'shortNL';

// ---------------------------------------------------------------------------
// 复用 v4 的文本工具
// ---------------------------------------------------------------------------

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
    return new URL(url).hostname.toLowerCase();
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

/** 字面命中探测：与评估实际灌库的文本一致（title + body + url） */
function makeHitProbe(haystacks: readonly string[]) {
  return (query: string): number[] => {
    const n = norm(query);
    if (n.length < 2) return [];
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

// ---------------------------------------------------------------------------
// 候选生成：每个意图从一页派生 0..N 条候选
// ---------------------------------------------------------------------------

function mk(
  variant: Intent | 'negative',
  query: string,
  lang: string,
  urlBearing: boolean,
  page: RealPage,
  derivedFrom: string,
  literalUnreachable = false,
  anchor = '',
): AddressBarQuery {
  const positive = variant !== 'negative';
  return {
    query,
    expectedUrl: positive ? page.url : null,
    variant,
    ambiguous: false,
    subset: positive ? `${variant}.${lang}` : undefined,
    derivedFrom,
    host: positive ? hostOf(page.url) : '',
    urlBearing,
    literalUnreachable,
    anchor: anchor === '' ? undefined : anchor,
  };
}

/** urlPrefix：完整 URL 或最短唯一前缀，导航直达（地址栏最原生形态） */
function genUrlPrefix(
  page: RealPage,
  idx: number,
  hits: (q: string) => number[],
): AddressBarQuery[] {
  const out: AddressBarQuery[] = [];
  const u = page.url;
  if (isUniqueTarget(hits(u), idx)) out.push(mk('urlPrefix', u, page.lang, true, page, 'url:full'));
  try {
    const parsed = new URL(u);
    const segs = parsed.pathname.split('/').filter(Boolean);
    for (let keep = segs.length; keep >= 1; keep -= 1) {
      const cand = `${parsed.origin}/${segs.slice(0, keep).join('/')}`;
      if (cand.length < 20) break; // 过短 = 裸域名，多页歧义，留给已知局限
      if (isUniqueTarget(hits(cand), idx)) {
        out.push(mk('urlPrefix', cand, page.lang, true, page, 'url:prefix'));
        break;
      }
    }
  } catch {
    /* 非法 URL 跳过 */
  }
  return out;
}

/** 分隔符（空白 / 连字符 / 标点）——锚点必须切在分块边界上 */
const SEP_RE = /[\s\-–—:：/、,，.()（）|]/;

/**
 * 候选锚点前缀（按长度升序）。
 * 统一规则：**切点必须落在分块边界**——剥掉结尾分隔符后的前缀，其后紧跟的字符
 * 必须是分隔符或字符串结尾。这样各语种都不会切在词中间：
 *  - 拉丁文："Document：hidden 属性" → 候选 "Document" / "Document：hidden"，不会出现 "Document：h"；
 *  - 中文："什麼是擴展功能" → 只能整体取 "什麼是擴展功能"，不会出现 "什麼是擴"；
 *  - 韩文/俄文："배경 이미지" → 不会切出 "배경 이"。
 * 注意分块边界**允许**词前缀（"배경 이미" 这类"用户只打了一半"的输入本身是真实的
 * 地址栏行为），是否唯一由字面唯一性门禁把关。
 */
function prefixCandidates(subject: string, maxLen: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const limit = Math.min(subject.length, maxLen);
  for (let n = 4; n <= limit; n += 1) {
    // 剥掉结尾的分隔符（"CSP -" → "CSP"、"Media (CSS" → "Media"），剥后不足 4 字则放弃
    const trimmed = subject
      .slice(0, n)
      .replace(/[\s\-–—:：/、,，.()（）|]+$/u, '')
      .trim();
    if (trimmed.length < 4) continue;
    const endIdx = trimmed.length; // trimmed 前缀之后紧跟的字符位置
    if (endIdx < subject.length && !SEP_RE.test(subject[endIdx])) continue; // 必须切在分块边界
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** shortKeyword：短关键词/专有名词（API 名、函数名、中文短词） */
function genShortKeyword(
  page: RealPage,
  idx: number,
  hits: (q: string) => number[],
): AddressBarQuery[] {
  const out: AddressBarQuery[] = [];
  const subject = titleSubject(page.title);
  // 1) 标题中的长拉丁词（API/函数名），越长越可能唯一；拉丁词是英文查询，归入 en
  const latin = [...subject.matchAll(/[A-Za-z][A-Za-z0-9+._-]{2,}/g)]
    .map((m) => m[0])
    .sort((a, b) => b.length - a.length);
  for (const tok of latin) {
    if (tok.length < 3) continue;
    if (isUniqueTarget(hits(tok), idx)) {
      out.push(mk('shortKeyword', tok, 'en', false, page, 'title-token'));
      return out;
    }
  }
  // 2) 最短唯一标题前缀（升序试探，命中即停），封顶 12 字符
  for (const c of prefixCandidates(subject, 12)) {
    if (isUniqueTarget(hits(c), idx)) {
      out.push(mk('shortKeyword', c, page.lang, false, page, 'title-prefix'));
      return out;
    }
  }
  // 3) 中文短词窗口（2–4 字），从标题首部滑窗
  const cjkRuns = [...subject.matchAll(/[一-鿿]+/gu)].map((m) => m[0]);
  for (const run of cjkRuns) {
    let added = false;
    for (const len of [4, 3, 2]) {
      if (run.length < len) continue;
      for (let s = 0; s + len <= run.length; s += 1) {
        const c = run.slice(s, s + len);
        if (isUniqueTarget(hits(c), idx)) {
          out.push(mk('shortKeyword', c, 'zh', false, page, 'cjk-phrase'));
          added = true;
          break;
        }
      }
      if (added) break;
    }
    if (added) break;
  }
  return out;
}

/** 中英混排查询的总长上限（字符） */
const MIXED_MAX_LEN = 18;

/** mixedLang：中英混排短查询（唯一拉丁词 + 中文意图后缀）。
 *  锚点（拉丁词）字面唯一 ⇒ ground truth 唯一；中文后缀是合成文本，字面不出现在语料，
 *  故本变体只能靠语义通道召回，标 literalUnreachable。 */
function genMixedLang(
  page: RealPage,
  idx: number,
  hits: (q: string) => number[],
): AddressBarQuery[] {
  if (page.lang !== 'zh') return [];
  const subject = titleSubject(page.title);
  const latin = [...subject.matchAll(/[A-Za-z][A-Za-z0-9+._-]{2,}/g)]
    .map((m) => m[0])
    .sort((a, b) => b.length - a.length);
  const suffixes = [' 怎么用', ' 用法', ' 是什么', ' 怎么配置', ' 怎么读'];
  for (const tok of latin) {
    if (tok.length < 3 || tok.length > 12) continue;
    if (!isUniqueTarget(hits(tok), idx)) continue;
    for (const suf of suffixes) {
      const c = tok + suf;
      if (c.length > MIXED_MAX_LEN) continue; // 不截断，超限就换后缀
      return [mk('mixedLang', c, 'mixed', false, page, `mixed:${tok}`, true, tok)];
    }
  }
  return [];
}

/** 短自然语言查询的总长上限（字符） */
const NL_MAX_LEN = 20;

/**
 * 短自然语言模板。overhead = 模板中非锚点部分的长度，用于**按预算构造**：
 * 只有 anchor.length + overhead <= NL_MAX_LEN 时才采用该模板，绝不事后截断
 * （截断会产出 "extension.lastEr usa" 这类残词，既不真实也破坏了锚点）。
 */
interface NlTemplate {
  render: (anchor: string) => string;
  overhead: number;
}

const NL_TEMPLATES_ZH: readonly NlTemplate[] = [
  { render: (a) => `${a} 用法`, overhead: 3 }, // " 用法"
  { render: (a) => `如何 ${a}`, overhead: 3 }, // "如何 "
  { render: (a) => `${a} 是什么`, overhead: 4 }, // " 是什么"
  { render: (a) => `${a} 怎么配置`, overhead: 5 }, // " 怎么配置"
];

const NL_TEMPLATES_EN: readonly NlTemplate[] = [
  { render: (a) => `${a} api`, overhead: 4 }, // " api"
  { render: (a) => `${a} docs`, overhead: 5 }, // " docs"
  { render: (a) => `about ${a}`, overhead: 6 }, // "about "
  { render: (a) => `${a} usage`, overhead: 6 }, // " usage"
];

/** shortNL：短自然语言问题，锚定唯一短语，总长按预算构造（不截断）。
 *  锚点（标题唯一前缀/拉丁词）字面唯一 ⇒ ground truth 唯一；NL 模板是合成文本，字面不出现在语料，
 *  故本变体主要靠语义通道召回，标 literalUnreachable。 */
function genShortNL(page: RealPage, idx: number, hits: (q: string) => number[]): AddressBarQuery[] {
  const subject = titleSubject(page.title);
  let anchor = '';
  // 升序取最短唯一前缀（词边界对齐，避免半个单词）
  for (const c of prefixCandidates(subject, 16)) {
    if (isUniqueTarget(hits(c), idx)) {
      anchor = c;
      break;
    }
  }
  if (!anchor) {
    const latin = [...subject.matchAll(/[A-Za-z][A-Za-z0-9+._-]{2,}/g)]
      .map((m) => m[0])
      .sort((a, b) => b.length - a.length)[0];
    if (latin && latin.length <= 14 && isUniqueTarget(hits(latin), idx)) anchor = latin;
  }
  if (!anchor) return [];
  const zh = page.lang === 'zh';
  // 按预算构造而非事后截断：模板固定开销已知，选第一个总长不超限的模板。
  // （旧实现用 slice(0,20) 截整条模板，会把锚点与模板尾部都截成残词，
  //   如 "extension.lastEr usa"——那种查询真实地址栏里不存在，属于无效考场样本。）
  const templates = zh ? NL_TEMPLATES_ZH : NL_TEMPLATES_EN;
  for (const tpl of templates) {
    if (anchor.length + tpl.overhead > NL_MAX_LEN) continue;
    const c = tpl.render(anchor);
    if (c.length > NL_MAX_LEN) continue; // 双保险：模板渲染后仍不得超限
    return [mk('shortNL', c, page.lang, false, page, 'nl', true, anchor)];
  }
  return [];
}

/** 负例：与语料无字面重合的查询（含真实域名但不在本语料内，地址栏风格） */
const NEGATIVE_DOMAINS = [
  'github.com',
  'stackoverflow.com',
  'baidu.com',
  'youtube.com',
  'google.com',
  'bilibili.com',
  'zhihu.com',
  'weibo.com',
  'taobao.com',
  'jd.com',
  'wikipedia.org',
  'reddit.com',
  'twitter.com',
  'facebook.com',
  'amazon.com',
  'openai.com',
];

const NEGATIVE_OFFTOPIC: readonly { query: string; derivedFrom: string }[] = [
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
  { query: 'asdkjh qwezxcv poiunm lkjhgf mnbvcx', derivedFrom: 'manual:gibberish' },
  { query: 'zzq xxj vvk random gibberish tokens here', derivedFrom: 'manual:gibberish' },
  { query: 'qwerty asdf zxcv poiuy lkjhg mnbv', derivedFrom: 'manual:gibberish' },
  { query: 'lorem ipsum dolor sit amet consectetur garbage', derivedFrom: 'manual:gibberish' },
  { query: 'bxnqwl ztvm kphrds aeiou ywxz', derivedFrom: 'manual:gibberish' },
  { query: 'mnbvcxzlkjhgfdsapoiuytrewq 9981', derivedFrom: 'manual:gibberish' },
  { query: 'the purple umbrella sang quietly on tuesday', derivedFrom: 'manual:gibberish' },
  { query: 'grapefruit elevator maintenance logbook appendix', derivedFrom: 'manual:off-topic' },
];

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function main(): void {
  const t0 = performance.now();
  const pages = loadPages();
  console.log(`真实语料 ${pages.length} 篇  ${CORPUS_PATH}`);

  const haystacks = pages.map((p) => norm([p.title, p.body, p.url].join('\n')));
  const hits = makeHitProbe(haystacks);

  const byIntent: Record<Intent, AddressBarQuery[]> = {
    urlPrefix: [],
    shortKeyword: [],
    mixedLang: [],
    shortNL: [],
  };

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    byIntent.urlPrefix.push(...genUrlPrefix(page, i, hits));
    byIntent.shortKeyword.push(...genShortKeyword(page, i, hits));
    byIntent.mixedLang.push(...genMixedLang(page, i, hits));
    byIntent.shortNL.push(...genShortNL(page, i, hits));
  }

  // 各意图按占比定目标条数，等距抽样覆盖全语料的语言/站点
  const sampled: AddressBarQuery[] = [];
  const candidateCounts: Record<string, number> = {};
  for (const spec of INTENT_TARGETS) {
    const intent = spec.intent;
    const all = byIntent[intent];
    const target = Math.round(TOTAL * spec.proportion);
    const step = Math.max(1, Math.floor(all.length / Math.max(1, target)));
    const picked: AddressBarQuery[] = [];
    for (let i = 0; i < all.length && picked.length < target; i += step) picked.push(all[i]);
    sampled.push(...picked);
    candidateCounts[intent] = all.length;
  }

  // 负例：真实域名（不在语料内）+ 离题/乱码，均 0 字面命中
  const negatives: AddressBarQuery[] = [];
  let droppedNegatives = 0;
  for (const d of NEGATIVE_DOMAINS) {
    if (hits(d).length !== 0) {
      droppedNegatives += 1;
      continue;
    }
    negatives.push(
      mk(
        'negative',
        d,
        'domain',
        false,
        { url: '', title: '', body: '', lang: '', corpusVersion: '' } as RealPage,
        'manual:domain',
      ),
    );
  }
  for (const n of NEGATIVE_OFFTOPIC) {
    if (hits(n.query).length !== 0) {
      droppedNegatives += 1;
      continue;
    }
    negatives.push(
      mk(
        'negative',
        n.query,
        'offtopic',
        false,
        { url: '', title: '', body: '', lang: '', corpusVersion: '' } as RealPage,
        n.derivedFrom,
      ),
    );
  }

  // 全局去重（不同页可能派生出相同短查询）
  const allRaw = [...sampled, ...negatives];
  const seen = new Set<string>();
  const all: AddressBarQuery[] = [];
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

  // --- 分布统计（供 validateDistribution 与报告使用） ---
  const lengths = positives.map((x) => x.query.length).sort((a, b) => a - b);
  const at = (p: number): number =>
    lengths.length === 0
      ? 0
      : lengths[Math.min(lengths.length - 1, Math.ceil(p * lengths.length) - 1)];
  const urlBearing = positives.filter((x) => x.urlBearing).length;
  const shortCount = positives.filter((x) => x.query.length <= 20).length;
  const langCounts = positives.reduce<Record<string, number>>((acc, x) => {
    const lang = x.subset?.split('.').pop() ?? '?';
    acc[lang] = (acc[lang] ?? 0) + 1;
    return acc;
  }, {});
  const byVariant: Record<string, { count: number; avgLen: number }> = {};
  for (const spec of INTENT_TARGETS) {
    const group = positives.filter((x) => x.variant === spec.intent);
    byVariant[spec.intent] = {
      count: group.length,
      avgLen: group.length === 0 ? 0 : group.reduce((s, x) => s + x.query.length, 0) / group.length,
    };
  }

  const stats = {
    generatedAt: new Date().toISOString(),
    strategy: 'C: 合成地址栏风格分布 + 真实集校验',
    corpus: CORPUS_PATH,
    corpusPages: pages.length,
    queryCount: all.length,
    positiveCount: positives.length,
    negativeCount: all.length - positives.length,
    duplicatesRemoved,
    droppedNegatives,
    intentCandidateCounts: candidateCounts,
    byVariant,
    queryLength: { p50: at(0.5), p90: at(0.9), max: at(1) },
    urlBearing: {
      count: urlBearing,
      ratio: positives.length === 0 ? 0 : urlBearing / positives.length,
      target: URL_BEARING_TARGET,
    },
    shortQueryRatio: {
      count: shortCount,
      ratio: positives.length === 0 ? 0 : shortCount / positives.length,
      threshold: 20,
    },
    languageMix: {
      actual: langCounts,
      target: LANGUAGE_MIX,
    },
    modelNote: MODEL_NOTE,
    notes: [
      '查询文本逐字来自真实页面（标题/URL），expectedUrl 即来源页，每条正向查询过字面唯一性门禁。',
      '分布按 eval/addressBarModel.ts 的意图占比重采样：URL 直达 / 短关键词 / 中英混排 / 短自然语言。',
      '相比 v4（p50≈106 字符、多来自正文长片段），本集长度中位数目标 ~30、URL 占比 ~34%，更贴近地址栏。',
      '查询仍是文档派生，不是真实地址栏日志；本集是近似考场，分布经 T2Ranking/ORCAS 校验（见 validateDistribution）。',
      '裸域名级导航（github.com 类）多页歧义，当前 eval 要求唯一命中 1 页，故不计入评分集——已知局限。',
      '负例含真实域名（不在本 500 页语料内），应返回零结果，是地址栏风格的合法负例。',
    ],
  };
  writeFileSync(STATS_PATH, `${JSON.stringify(stats, null, 2)}\n`, 'utf8');

  console.log(`\n== 地址栏风格查询集 ==`);
  for (const spec of INTENT_TARGETS) {
    const s = byVariant[spec.intent];
    console.log(
      `${spec.intent.padEnd(14)} 候选 ${String(candidateCounts[spec.intent]).padStart(4)} → 取 ${String(s.count).padStart(4)}  平均长度 ${s.avgLen.toFixed(1)}  (目标占比 ${(spec.proportion * 100).toFixed(0)}%)`,
    );
  }
  console.log(
    `negative          取 ${all.length - positives.length} 条（丢弃 ${droppedNegatives}），其中真实域名负例 ${negatives.filter((x) => x.derivedFrom === 'manual:domain').length}`,
  );
  console.log(
    `长度 p50=${stats.queryLength.p50} p90=${stats.queryLength.p90} max=${stats.queryLength.max}；URL 占比 ${(stats.urlBearing.ratio * 100).toFixed(1)}%（目标 ${(URL_BEARING_TARGET * 100).toFixed(0)}%）；≤20字符占比 ${(stats.shortQueryRatio.ratio * 100).toFixed(1)}%`,
  );
  console.log(`全局去重移除 ${duplicatesRemoved} 条；合计 ${all.length} 条`);
  console.log(`耗时 ${(performance.now() - t0).toFixed(0)}ms`);
  console.log(`输出 ${OUT_PATH}\n     ${STATS_PATH}`);
}

main();
