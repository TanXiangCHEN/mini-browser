/**
 * 抓取真实网页语料，输出 eval/corpus.real.jsonl
 *
 *   node_modules/.bin/tsx eval/fetchRealCorpus.ts --limit 500
 *
 * 只使用 Node 内置模块（fetch / fs / path / url / zlib），不引入任何 npm 依赖。
 * 约束：遵守 robots.txt；并发 <= 4；任意两次请求发起间隔 >= 170ms；
 *       单页超时 15s；明确 User-Agent；失败跳过并计数；
 *       已抓结果即时落盘，重跑时读取输出文件跳过已完成 URL，不重复请求。
 *
 * URL 来源：
 *   - MDN：sitemap.xml（sitemapindex）-> 10 个语言子图(.gz) -> /docs/ 文档页
 *   - docs.python.org：sitemap.xml 指向的 /3/ 文档树，从各目录 index.html 发现 .html 文档页
 *   - hf-mirror.com：robots.txt 全站 Disallow，仅 Allow 根路径，故按规矩只取首页
 *
 * 定向补抓（阶段③扩充中文真实语料）：
 *   --glossary-zh <n>   从 zh-CN 的 /docs/Glossary/ 术语池补抓 n 篇
 *   --webapi-zh <n>     从 zh-CN 的 /docs/Web/ 目录补抓 n 篇
 *
 *   为什么单独开这两个池，而不是把 LIMIT 调大走 roundRobin：
 *   地址栏集的 mixedLang 变体要求「标题里的拉丁词在全语料字面唯一」
 *   （eval/buildAddressBarQueries.ts 的 isUniqueTarget）。实测现有 91 篇中文页里
 *   只有 6 篇满足——瓶颈不是中文页数量，而是**术语名被正文引用**导致词不唯一
 *   （漏斗统计：notUnique 173 次 > ok 6 次）。
 *   所以按证据选池：
 *   - Glossary 术语页：一术语一页、正文极短（中位 436 字符）、几乎不互相引用，
 *     天然满足唯一性；但中文标题主体是**译名**，拉丁词只在未翻译的术语里出现，
 *     实测产出率 10/133（7.5%）。
 *   - /docs/Web/ 页面：MDN Web API 参考页，标题主体保留拉丁实体名
 *     （"AesCtrParams" 这类），URL 末段即实体名。离线估算未抓的 3477 个合规候选里
 *     有 848 个在现有语料零命中，产出率显著高于 Glossary。
 *
 *   同时只抓 zh-CN、不抓 zh-TW：两者术语同名（Arpanet 等），
 *   同抓会让同一拉丁词在语料里出现两次 → 反而破坏唯一性闸门。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

// 语料版本：v5 = v4 基础上定向补抓 zh-CN Glossary 术语页（扩充中文真实语料）
const CORPUS_VERSION = 'corpus-v5-real-2026-11-10';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'corpus.real.jsonl');

const UA = 'RealCorpusFetcher/1.0 (offline search-eval corpus; polite crawl; contact: local)';
const CONCURRENCY = 4;
const TIMEOUT_MS = 15_000;
let requestInterval = 170; // ms，>= 150；若站点 robots 声明更大的 Crawl-delay 则取更大值

const argv = process.argv.slice(2);
function arg(name: string, def: string): string {
  const i = argv.findIndex((a) => a === name || a.startsWith(name + '='));
  if (i < 0) return def;
  if (argv[i].includes('=')) return argv[i].split('=').slice(1).join('=');
  return argv[i + 1] ?? def;
}
const LIMIT = Math.max(1, parseInt(arg('--limit', '500'), 10) || 500);
/** 定向补抓：从 zh-CN 的 Glossary 术语池补抓多少篇（0 = 不补抓，走常规 roundRobin） */
const GLOSSARY_ZH = Math.max(0, parseInt(arg('--glossary-zh', '0'), 10) || 0);
/** 定向补抓：从 zh-CN 的 /docs/Web/ 目录补抓多少篇 */
const WEBAPI_ZH = Math.max(0, parseInt(arg('--webapi-zh', '0'), 10) || 0);
/** 补抓模式：只补定向池，不重跑常规语言池，避免扰动既有语料的采样分布 */
const SUPPLEMENT = GLOSSARY_ZH > 0 || WEBAPI_ZH > 0;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 限速 fetch：nextSlot 在同步代码中原子推进，保证任意两次请求发起时刻相差 >= requestInterval
// ---------------------------------------------------------------------------
let nextSlot = 0;
async function politeFetch(url: string): Promise<Response> {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + requestInterval;
  if (at > now) await sleep(at - now);
  return fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en,zh-CN;q=0.8',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'follow',
  });
}

async function fetchText(url: string): Promise<string> {
  const resp = await politeFetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} ${url}`);
  const buf = Buffer.from(await resp.arrayBuffer());
  // fetch 通常已按 Content-Encoding 自动解压 gzip；这里对仍是 gzip 魔数的情况做兜底
  if (buf[0] === 0x1f && buf[1] === 0x8b) return gunzipSync(buf).toString('utf8');
  return buf.toString('utf8');
}

// ---------------------------------------------------------------------------
// HTML 实体反转义
// ---------------------------------------------------------------------------
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zwnj: '',
  zwj: '',
  lrm: '',
  rlm: '',
  shy: '',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  sbquo: '‚',
  bdquo: '„',
  bull: '•',
  middot: '·',
  para: '¶',
  sect: '§',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  plusmn: '±',
  deg: '°',
  sup1: '¹',
  sup2: '²',
  sup3: '³',
  frac14: '¼',
  frac12: '½',
  frac34: '¾',
  micro: 'µ',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  larr: '←',
  uarr: '↑',
  rarr: '→',
  darr: '↓',
  harr: '↔',
  ne: '≠',
  le: '≤',
  ge: '≥',
  hellip2: '…',
  prime: '′',
  Prime: '″',
  oelig: 'œ',
  OElig: 'Œ',
  aelig: 'æ',
  AElig: 'Æ',
  szlig: 'ß',
};
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    }
    return NAMED[e] ?? NAMED[e.toLowerCase()] ?? all;
  });
}
const stripTags = (s: string) => s.replace(/<[^>]+>/g, '');

function cleanText(s: string): string {
  const lines = s.split('\n').map((l) => l.replace(/[ \t\r\f\v]+/g, ' ').trim());
  const out: string[] = [];
  for (const l of lines) {
    if (l === '') {
      if (out.length && out[out.length - 1] !== '') out.push('');
    } else out.push(l);
  }
  return out.join('\n').trim();
}

// ---------------------------------------------------------------------------
// 标题 / 正文提取（正则 + 字符串处理，不依赖 DOM 解析库）
// ---------------------------------------------------------------------------
function extractTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  let t = m ? decodeEntities(stripTags(m[1])) : '';
  if (!t.trim()) {
    const h = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    if (h) t = decodeEntities(stripTags(h[1]));
  }
  return cleanText(t).replace(/\s+/g, ' ').trim();
}

function extractBody(html: string): string {
  // 1) 优先主内容容器：<main> / <article>（MDN、hf-mirror 用 <main>）
  let s: string;
  const main = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(html);
  // 2) Sphinx 文档（docs.python.org）：<div class="body" role="main"> 到侧栏/页脚之前
  const pyBody =
    /<div class="body" role="main"[^>]*>([\s\S]*?)(?:<div class="sphinxsidebar"|<div class="footer"|<\/body>)/i.exec(
      html,
    );
  const body = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  if (main) s = main[2];
  else if (pyBody) s = pyBody[1];
  else if (body) s = body[1];
  else s = html;

  // 去掉脚本、样式、导航、页脚、侧栏、表单、SVG 等噪声块
  // 保留 <main>/<article>/<section> 里的段落、面包屑、prev-next、列表、<pre> 代码块文本
  s = s.replace(
    /<(script|style|nav|footer|aside|form|svg|noscript|template|iframe|select|button)\b[^>]*>[\s\S]*?<\/\1>/gi,
    ' ',
  );

  // 块级结束标签 / 换行标签 -> 换行（<pre> 起止也各自断开，代码块文本得以保留）
  s = s.replace(
    /<\/(p|div|li|h[1-6]|pre|blockquote|section|article|tr|ul|ol|table|thead|tbody|figure|figcaption|dt|dd|dl|details|summary|center)\s*>/gi,
    '\n',
  );
  s = s.replace(/<(pre|br|hr)\b[^>]*\/?>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return cleanText(s);
}

// ---------------------------------------------------------------------------
// robots.txt：解析 User-agent 组，支持 Allow / Disallow / Crawl-delay / * / $
// ---------------------------------------------------------------------------
type Rule = { re: RegExp; allow: boolean; len: number };
type Robots = { rules: Rule[]; crawlDelay?: number };

function pathToRegex(p: string): RegExp {
  let out = '^';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*') out += '.*';
    else if (ch === '$' && i === p.length - 1) out += '$';
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(out);
}
function parseRobots(txt: string): Robots {
  type Group = { agents: string[]; rules: Rule[]; crawlDelay?: number };
  const groups: Group[] = [];
  let cur: Group | null = null;
  let lastKey = '';
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || lastKey !== 'user-agent') {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(val.toLowerCase());
    } else if (key === 'disallow' || key === 'allow' || key === 'crawl-delay') {
      if (!cur) {
        cur = { agents: ['*'], rules: [] };
        groups.push(cur);
      }
      if (key === 'crawl-delay') {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) cur.crawlDelay = Math.max(cur.crawlDelay ?? 0, n * 1000);
      } else if (val) {
        cur.rules.push({
          re: pathToRegex(val),
          allow: key === 'allow',
          len: val.replace(/[*?$]/g, '').length,
        });
      }
    }
    lastKey = key;
  }
  const specific = groups.find((g) => g.agents.some((a) => a.includes('realcorpusfetcher')));
  const star = groups.find((g) => g.agents.includes('*'));
  const g = specific ?? star;
  return g ? { rules: g.rules, crawlDelay: g.crawlDelay } : { rules: [] };
}
function isAllowed(r: Robots, url: string): boolean {
  const u = new URL(url);
  const p = u.pathname + u.search;
  let best: { len: number; allow: boolean } | undefined;
  for (const rule of r.rules) {
    if (!rule.re.test(p)) continue;
    if (!best || rule.len > best.len || (rule.len === best.len && rule.allow && !best.allow)) {
      best = { len: rule.len, allow: rule.allow };
    }
  }
  return best ? best.allow : true;
}

const robotsCache = new Map<string, Robots>();
async function robotsFor(url: string): Promise<Robots> {
  const origin = new URL(url).origin;
  let r = robotsCache.get(origin);
  if (!r) {
    try {
      const resp = await politeFetch(origin + '/robots.txt');
      r = resp.ok ? parseRobots(await resp.text()) : { rules: [] };
    } catch {
      r = { rules: [] }; // 取不到 robots 时保守视为无额外限制
    }
    robotsCache.set(origin, r);
  }
  return r;
}

// ---------------------------------------------------------------------------
// URL 发现
// ---------------------------------------------------------------------------
function locs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]));
}
function hrefs(html: string, base: string): string[] {
  return [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)]
    .map((m) => {
      try {
        return new URL(m[1], base).href.split('#')[0];
      } catch {
        return '';
      }
    })
    .filter(Boolean);
}
function sampleEven(urls: string[], n: number): string[] {
  const uniq = [...new Set(urls)];
  if (uniq.length <= n) return uniq;
  const step = uniq.length / n;
  const out: string[] = [];
  for (let i = 0; i < n; i++)
    out.push(uniq[Math.min(uniq.length - 1, Math.floor((i + 0.5) * step))]);
  return [...new Set(out)];
}
type Pool = { name: string; urls: string[]; quota: number };
function roundRobin(pools: Pool[], exclude?: Set<string>): string[] {
  // 各语言 sitemap 都按 URL 字母序排列；若各池用相同起点均匀抽样，
  // 同一轮 i 会撞到同一主题（例如都落在 /Glossary/ 附近），语义空间偏窄。
  // 用质数步长对每个池做确定性旋转，让不同语言在同一轮抽到不同主题段。
  const sampled = pools.map((p, pi) => {
    // exclude：补抓模式下先剔除已抓 URL 再抽样，保证 quota 个名额全是新增页
    const uniq = [...new Set(p.urls)].filter((u) => !exclude?.has(u));
    const rot = uniq.length ? (pi * 7919) % uniq.length : 0;
    const rotated = rot ? uniq.slice(rot).concat(uniq.slice(0, rot)) : uniq;
    return { name: p.name, urls: sampleEven(rotated, p.quota) };
  });
  const max = Math.max(0, ...sampled.map((s) => s.urls.length));
  const out: string[] = [];
  for (let i = 0; i < max; i++) {
    for (const s of sampled) if (i < s.urls.length) out.push(s.urls[i]);
  }
  return out;
}

async function discover(): Promise<{ pools: Pool[]; sources: string[] }> {
  const sources: string[] = [];
  const pools: Pool[] = [];

  // --- MDN ---
  try {
    const index = await fetchText('https://developer.mozilla.org/sitemap.xml');
    const subs = locs(index);
    sources.push(`MDN sitemapindex: ${subs.length} 个语言子图`);
    for (const sub of subs) {
      const subLang = new URL(sub).pathname.split('/')[2] || 'mdn';
      // 补抓模式只看 zh-CN 的子图：其余语言无需重新发现，且避免扰动既有采样分布
      if (SUPPLEMENT && !/^zh-cn$/i.test(subLang)) continue;
      const xml = await fetchText(sub);
      const docs = locs(xml).filter(
        (u) => /\/docs\//.test(u) && !/\/(404|about|advertising)$/.test(u),
      );
      const lang = subLang;
      if (SUPPLEMENT) {
        // 定向补抓池：zh-CN 的 Glossary 术语页 / Web 参考页（详见文件头「定向补抓」说明）
        if (GLOSSARY_ZH > 0) {
          const glossary = docs.filter((u) => /\/docs\/Glossary\//.test(u));
          pools.push({ name: 'mdn:zh-cn:glossary', urls: glossary, quota: GLOSSARY_ZH });
          sources.push(
            `  zh-cn Glossary 定向补抓池：${glossary.length} 个术语页，取 ${GLOSSARY_ZH}`,
          );
        }
        if (WEBAPI_ZH > 0) {
          const web = docs.filter((u) => /\/docs\/Web\//.test(u));
          pools.push({ name: 'mdn:zh-cn:web', urls: web, quota: WEBAPI_ZH });
          sources.push(`  zh-cn /docs/Web/ 定向补抓池：${web.length} 个页面，取 ${WEBAPI_ZH}`);
        }
        continue;
      }
      pools.push({ name: `mdn:${lang}`, urls: docs, quota: 56 });
      sources.push(`  ${lang}: ${docs.length} 个 /docs/ 文档页`);
    }
  } catch (e) {
    sources.push(`MDN sitemap 失败: ${(e as Error).message}`);
  }

  if (SUPPLEMENT) return { pools, sources };

  // --- docs.python.org ---
  try {
    const sm = await fetchText('https://docs.python.org/sitemap.xml');
    const roots = locs(sm);
    sources.push(
      `Python sitemap: ${roots.length} 个版本首页（不含具体文档页，改由目录索引页发现）`,
    );
    const dirs = [
      'library',
      'tutorial',
      'reference',
      'howto',
      'using',
      'c-api',
      'faq',
      'extending',
      'installing',
      'whatsnew',
      'distributing',
      'builtins',
    ];
    const found = new Set<string>();
    for (const d of dirs) {
      const idx = `https://docs.python.org/3/${d}/index.html`;
      try {
        const html = await fetchText(idx);
        for (const h of hrefs(html, idx)) {
          if (!/^https:\/\/docs\.python\.org\/3\//.test(h)) continue;
          if (!/\.html$/i.test(h)) continue;
          if (
            /\/(genindex|search|py-modindex|glossary|about|copyright|license|bugs|download|contents)\.html$/i.test(
              h,
            )
          )
            continue;
          found.add(h);
        }
      } catch {
        /* 目录不存在则跳过 */
      }
    }
    sources.push(`  目录页发现 ${found.size} 个 /3/*.html 文档页`);
    pools.push({ name: 'python', urls: [...found], quota: 60 });
  } catch (e) {
    sources.push(`Python 源失败: ${(e as Error).message}`);
  }

  // --- hf-mirror.com：robots 全站 Disallow，仅根路径 Allow，按规矩只取首页 ---
  sources.push('hf-mirror.com: robots.txt Disallow: /（仅 Allow: /$ 等），按规矩只取首页');
  pools.push({ name: 'hf-mirror', urls: ['https://hf-mirror.com/'], quota: 1 });

  return { pools, sources };
}

// ---------------------------------------------------------------------------
// 字段构造
// ---------------------------------------------------------------------------
type CorpusRow = {
  corpusVersion: string;
  url: string;
  title: string;
  body: string;
  lang: string;
  htmlLang: string;
  hreflang: null;
  sameContent: null;
  subject: string;
  category: string;
  kind: string;
  mirrorOf: null;
  updatedAt: string;
  archivedFrom: null;
};
function langOf(url: string, html: string): { lang: string; htmlLang: string } {
  const m = /<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i.exec(html);
  if (m) {
    const raw = m[1].trim();
    return { lang: raw.split('-')[0].toLowerCase(), htmlLang: raw };
  }
  const seg = new URL(url).pathname.split('/').filter(Boolean)[0] || '';
  if (/^[a-z]{2}(-[a-z]{2})?$/i.test(seg)) {
    return { lang: seg.split('-')[0].toLowerCase(), htmlLang: seg };
  }
  return { lang: 'en', htmlLang: 'en' };
}
function segmentsOf(url: string): string[] {
  return new URL(url).pathname
    .split('/')
    .filter(Boolean)
    .map((s) => s.replace(/\.html?$/i, ''))
    .filter((s) => !/^[a-z]{2}(-[a-z]{2})?$/i.test(s)) // 语言段 en-US / ja / zh-CN
    .filter((s) => s.toLowerCase() !== 'docs') // MDN 的 /docs/
    .filter((s) => !/^\d+(\.\d+)*$/.test(s)) // Python 的 /3/
    .filter((s) => !/^(web|www)$/i.test(s)); // 过泛的前缀段
}
function buildRow(url: string, html: string, title: string, body: string): CorpusRow {
  const segs = segmentsOf(url);
  const { lang, htmlLang } = langOf(url, html);
  return {
    corpusVersion: CORPUS_VERSION,
    url, // sitemap / 目录页里的真实绝对 URL，也是本次实际发起请求的 URL
    title,
    body,
    lang,
    htmlLang,
    hreflang: null,
    sameContent: null,
    subject: segs[0] ?? 'home',
    category: segs[1] ?? 'general',
    kind: 'primary',
    mirrorOf: null,
    updatedAt: new Date().toISOString(),
    archivedFrom: null,
  };
}

// ---------------------------------------------------------------------------
// 断点续抓
// ---------------------------------------------------------------------------
function loadDone(): Set<string> {
  const done = new Set<string>();
  if (!fs.existsSync(OUT)) return done;
  for (const line of fs.readFileSync(OUT, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o.url) done.add(o.url);
    } catch {
      /* 忽略损坏行 */
    }
  }
  return done;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
const stats = {
  netFail: 0,
  httpFail: 0,
  notHtml: 0,
  empty: 0,
  tooShort: 0,
  robotsBlocked: 0,
  httpCodes: {} as Record<string, number>,
};

async function fetchOne(url: string): Promise<CorpusRow | null> {
  let resp: Response;
  try {
    resp = await politeFetch(url);
  } catch {
    stats.netFail++;
    return null;
  }
  if (!resp.ok) {
    stats.httpFail++;
    stats.httpCodes[String(resp.status)] = (stats.httpCodes[String(resp.status)] ?? 0) + 1;
    return null;
  }
  const ct = resp.headers.get('content-type') || '';
  if (ct && !/html|xml|text/i.test(ct)) {
    stats.notHtml++;
    return null;
  }
  let html: string;
  try {
    html = await resp.text();
  } catch {
    stats.netFail++;
    return null;
  }
  const title = extractTitle(html);
  const body = extractBody(html);
  if (!title && !body.trim()) {
    stats.empty++;
    return null;
  }
  if (body.replace(/\s/g, '').length < 120) {
    stats.tooShort++;
    return null;
  }
  return buildRow(url, html, title, body);
}

async function main(): Promise<void> {
  const t0 = Date.now();
  console.log(
    `[配置] limit=${LIMIT} 并发=${CONCURRENCY} 间隔>=${requestInterval}ms 超时=${TIMEOUT_MS}ms`,
  );
  console.log(`[配置] 输出=${OUT}`);
  console.log(`[配置] corpusVersion=${CORPUS_VERSION}`);
  if (SUPPLEMENT)
    console.log(`[配置] 补抓模式：zh-CN 定向补抓 Glossary=${GLOSSARY_ZH} Web=${WEBAPI_ZH}`);

  const done = loadDone();
  const before = done.size;
  console.log(`[续抓] 已有 ${done.size} 条已抓 URL`);
  // 补抓模式下 LIMIT 是「本次新增篇数」；常规模式下是「文件累计总数」
  const target = SUPPLEMENT ? before + GLOSSARY_ZH + WEBAPI_ZH : LIMIT;
  if (done.size >= target) {
    console.log(`[完成] 已有数量达到目标 ${target}，无需再抓。`);
    summarize();
    return;
  }

  const { pools, sources } = await discover();
  console.log('[来源]\n' + sources.map((s) => '  ' + s).join('\n'));

  // 读取并应用 robots.txt（同时按最大的 Crawl-delay 调整全局间隔）
  const robotsByOrigin = new Map<string, Robots>();
  for (const u of [
    'https://developer.mozilla.org/',
    'https://docs.python.org/3/',
    'https://hf-mirror.com/',
  ]) {
    const r = await robotsFor(u);
    robotsByOrigin.set(new URL(u).origin, r);
    if (r.crawlDelay) requestInterval = Math.max(requestInterval, r.crawlDelay);
  }
  console.log(`[robots] 已读取 ${robotsByOrigin.size} 个站点；最终请求间隔=${requestInterval}ms`);

  // 补抓模式：先剔除已抓 URL 再抽样，保证 quota 个名额全是新增页
  const candidates = roundRobin(pools, SUPPLEMENT ? done : undefined);
  const queue: string[] = [];
  for (const u of candidates) {
    if (done.has(u)) continue;
    const r = robotsByOrigin.get(new URL(u).origin) ?? (await robotsFor(u));
    if (!isAllowed(r, u)) {
      stats.robotsBlocked++;
      continue;
    }
    queue.push(u);
  }
  console.log(
    `[队列] 候选 ${candidates.length} 条，跳过已抓 ${candidates.length - queue.length - stats.robotsBlocked} 条，robots 拦截 ${stats.robotsBlocked} 条，待抓 ${queue.length} 条`,
  );

  let written = done.size;
  let cursor = 0;
  let active = 0;
  let stop = false;

  await new Promise<void>((resolve) => {
    const launch = () => {
      while (!stop && active < CONCURRENCY && cursor < queue.length && written + active < target) {
        const url = queue[cursor++];
        active++;
        void (async () => {
          try {
            const row = await fetchOne(url);
            if (row) {
              fs.appendFileSync(OUT, JSON.stringify(row) + '\n', 'utf8');
              written++;
              done.add(url);
              if (written % 25 === 0 || written === target) {
                console.log(
                  `[进度] 成功 ${written}/${target}  失败 ${stats.netFail + stats.httpFail + stats.notHtml + stats.empty + stats.tooShort}`,
                );
              }
            }
          } finally {
            active--;
            if (stop || written >= target || (cursor >= queue.length && active === 0)) stop = true;
            if (stop && active === 0) resolve();
            else launch();
          }
        })();
      }
      if (active === 0 && (cursor >= queue.length || written >= target || stop)) resolve();
    };
    launch();
  });

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `\n[结束] 耗时 ${sec}s  已写入 ${written} 条（本次新增 ${written - before} 条，文件累计见下方汇总）`,
  );
  console.log(
    `[失败] 网络/超时=${stats.netFail} HTTP非200=${stats.httpFail} ${JSON.stringify(stats.httpCodes)} 非HTML=${stats.notHtml} 空页=${stats.empty} 正文过短=${stats.tooShort} robots拦截=${stats.robotsBlocked}`,
  );
  summarize();
}

function summarize(): void {
  if (!fs.existsSync(OUT)) return;
  const rows: { url: string; body: string; title: string }[] = [];
  for (const line of fs.readFileSync(OUT, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* ignore */
    }
  }
  if (!rows.length) return;
  const byHost: Record<string, number> = {};
  for (const r of rows) {
    const h = new URL(r.url).host;
    byHost[h] = (byHost[h] ?? 0) + 1;
  }
  const lens = rows.map((r) => r.body.length).sort((a, b) => a - b);
  const avg = Math.round(lens.reduce((a, b) => a + b, 0) / lens.length);
  console.log(`\n[汇总] 文件 ${OUT}`);
  console.log(`  总行数: ${rows.length}`);
  console.log(`  站点分布: ${JSON.stringify(byHost)}`);
  console.log(
    `  正文长度: 平均 ${avg} 字符, 中位 ${lens[lens.length >> 1]}, 最短 ${lens[0]}, 最长 ${lens[lens.length - 1]}`,
  );
}

main().catch((e) => {
  console.error('[致命错误]', e);
  process.exitCode = 1;
});
