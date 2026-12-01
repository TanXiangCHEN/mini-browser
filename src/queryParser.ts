/**
 * Omnibox QueryParser —— 输入分类信号。
 *
 * 对外导出：
 *  - classifyForms(q, cfg): 主入口，永不抛异常
 *  - parseHost / publicSuffixLen / isIPv4 / isIPv6Literal / toAsciiHost
 *  - isPlausibleHostName / isMathExpression
 */
import { isFullPinyinLike, isInitialsLike } from './pinyin';

export interface Signals {
  hasScheme: boolean;
  isIPv4: boolean;
  isIPv6: boolean;
  isLocalhost: boolean;
  isDomainLike: boolean;
  tldKnown: boolean;
  isBrandOnly: boolean;
  isEmailLike: boolean;
  hasSpace: boolean;
  isMath: boolean;
  isVeryLong: boolean;
  dangerous: boolean;
  hostAscii: string | null;
  trailingDot: boolean;
}

export interface ParseConfig {
  enableCalculator: boolean;
  intranetNames: Set<string>;
  brandSet: Set<string>;
  cacheSalt?: string;
  /** 是否允许远程建议（buildRecallPlan 使用） */
  remoteSuggestions?: boolean;
}

export interface HostParseResult {
  /** 规范化（punycode + 小写）后的 host；无法解析时为 null */
  host: string | null;
  isIPv4Literal: boolean;
  isIPv6Literal: boolean;
  trailingDot: boolean;
  plausible: boolean;
  labels: string[];
}

/** 显式协议：scheme + `://` */
const URL_SCHEME_RE = /^[a-z][a-z0-9+.\-]*:\/\//i;
/** 不带 `//` 的显式协议前缀 */
const BARE_SCHEME_RE = /^(?:about|chrome|edge|file|view-source|mailto|javascript|data|blob):/i;
/** 需要标记为危险协议的 scheme */
const DANGEROUS_SCHEME_RE = /^(?:javascript|data|blob):/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** IPv6 方括号字面量粗筛 */
const IPV6_COARSE_RE = /^\[[0-9a-fA-F:.]+\]$/;
const LABEL_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i;
/** 仅尾部纯数字视为端口 */
const PORT_RE = /:\d+$/;

/** 公共后缀骨架：exact */
const SUFFIX_EXACT = new Set([
  'com',
  'cn',
  'uk',
  'jp',
  'io',
  'dev',
  'app',
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'ac.cn',
  'co.jp',
  'ne.jp',
  'or.jp',
  'github.io',
  'appspot.com',
  'vercel.app',
  'netlify.app',
  'xn--0zwm56d',
]);
/** 公共后缀骨架：wildcard（规则本身代表 `<rule>` 前缀，匹配时取其 label 数 + 1） */
const SUFFIX_WILDCARD = ['ck', 'kawasaki.jp'];
/** 公共后缀骨架：exception（命中时后缀长度为规则 label 数 - 1） */
const SUFFIX_EXCEPTION = ['www.ck'];

function emptySignals(): Signals {
  return {
    hasScheme: false,
    isIPv4: false,
    isIPv6: false,
    isLocalhost: false,
    isDomainLike: false,
    tldKnown: false,
    isBrandOnly: false,
    isEmailLike: false,
    hasSpace: false,
    isMath: false,
    isVeryLong: false,
    dangerous: false,
    hostAscii: null,
    trailingDot: false,
  };
}

/** 主分类入口：任何输入都不抛异常 */
export function classifyForms(q: string, cfg: ParseConfig): Signals {
  const s = emptySignals();
  const input = typeof q === 'string' ? q : '';
  try {
    s.hasSpace = /\s/.test(input);
    s.isVeryLong = input.length > 200;
    s.dangerous = DANGEROUS_SCHEME_RE.test(input);

    // 显式协议：直接返回，不再做算式判定
    if (URL_SCHEME_RE.test(input) || BARE_SCHEME_RE.test(input)) {
      s.hasScheme = true;
      return s;
    }

    // 有空格：跳过全部域名启发式，只做算式判定
    if (s.hasSpace) {
      s.isMath = cfg.enableCalculator === true && isMathExpression(input);
      return s;
    }

    s.isMath = cfg.enableCalculator === true && isMathExpression(input);
    s.isEmailLike = EMAIL_RE.test(input);

    const hp = parseHost(input);
    s.trailingDot = hp.trailingDot;

    if (hp.isIPv6Literal) {
      s.isIPv6 = true;
      s.isDomainLike = true;
      s.hostAscii = hp.host;
      return s;
    }
    if (hp.host === null) return s;

    s.hostAscii = hp.host;

    if (hp.isIPv4Literal) {
      s.isIPv4 = true;
      s.isDomainLike = true;
      return s;
    }

    const labels = hp.labels;
    if (labels.length <= 1) {
      const name = labels[0] ?? '';
      if (name === 'localhost') {
        s.isLocalhost = true;
        s.isDomainLike = true;
      } else if (hp.plausible && cfg.intranetNames.has(name)) {
        s.isDomainLike = true;
      }
      if (cfg.brandSet.has(name)) s.isBrandOnly = true;
      return s;
    }

    if (hp.plausible) {
      s.isDomainLike = true;
      // multi-label 的 localhost 子域（app.localhost / x.y.localhost）同样视作 localhost
      if (labels[labels.length - 1] === 'localhost') {
        s.isLocalhost = true;
        return s;
      }
      const psLen = publicSuffixLen(hp.host as string);
      s.tldKnown = psLen > 0 && labels.length > psLen;
    }
    return s;
  } catch {
    // 保守兜底：保留已计算出的部分信号
    return s;
  }
}

/**
 * 解析 host：
 * IPv6 方括号字面量 → 去 userinfo → 去端口 → 剥尾点 → IPv4 → IDN punycode → 合法性。
 */
export function parseHost(raw: string): HostParseResult {
  const base: HostParseResult = {
    host: null,
    isIPv4Literal: false,
    isIPv6Literal: false,
    trailingDot: false,
    plausible: false,
    labels: [],
  };
  if (typeof raw !== 'string' || raw.length === 0) return base;

  try {
    // host 部分截止到第一个 / ? # 之前
    const head = raw.split(/[/?#]/)[0] ?? '';

    // 1. IPv6 方括号字面量（整体作为 host）
    if (IPV6_COARSE_RE.test(head) && isIPv6Literal(head)) {
      const host = head.toLowerCase();
      return {
        host,
        isIPv4Literal: false,
        isIPv6Literal: true,
        trailingDot: false,
        plausible: true,
        labels: [host],
      };
    }

    let rest = head;

    // 2. 去 userinfo（取最后一个 @ 之后）
    const at = rest.lastIndexOf('@');
    if (at >= 0) rest = rest.slice(at + 1);

    // 3. 去端口（仅尾部纯数字）
    rest = rest.replace(PORT_RE, '');

    // 4. 剥尾点
    let trailingDot = false;
    if (rest.endsWith('.')) {
      trailingDot = true;
      rest = rest.replace(/\.+$/, '');
    }

    if (!rest) return { ...base, trailingDot };

    // 5. IPv4 / IDN punycode / 合法性
    const ascii = toAsciiHost(rest);
    if (!ascii) return { ...base, trailingDot };

    return {
      host: ascii,
      isIPv4Literal: isIPv4(ascii),
      isIPv6Literal: false,
      trailingDot,
      plausible: isPlausibleHostName(ascii),
      labels: ascii.split('.'),
    };
  } catch {
    return base;
  }
}

/** 4 段、每段 <= 255、不允许前导零 */
export function isIPv4(s: string): boolean {
  if (typeof s !== 'string') return false;
  const parts = s.split('.');
  if (parts.length !== 4) return false;
  return parts.every(
    (p) => /^[0-9]{1,3}$/.test(p) && (p.length === 1 || p[0] !== '0') && Number(p) <= 255,
  );
}

/** 先粗筛方括号字面量，再用 URL 做真实校验 */
export function isIPv6Literal(lit: string): boolean {
  try {
    if (typeof lit !== 'string' || !IPV6_COARSE_RE.test(lit)) return false;
    new URL(`http://${lit}/`);
    return true;
  } catch {
    return false;
  }
}

/** 纯 ASCII 走快路径小写返回；含非 ASCII 才走 URL 转 punycode */
export function toAsciiHost(host: string): string | null {
  if (typeof host !== 'string' || host === '') return null;
  try {
    if (/^[\x00-\x7f]*$/.test(host)) return host.toLowerCase();
    const url = new URL(`http://${host}/`);
    const name = url.hostname;
    return name ? name.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** label 长度 1..63、合法字符、末段不得为纯数字 */
export function isPlausibleHostName(host: string): boolean {
  if (typeof host !== 'string' || host === '') return false;
  const labels = host.split('.');
  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return false;
    if (!LABEL_RE.test(label)) return false;
  }
  const last = labels[labels.length - 1] ?? '';
  if (/^[0-9]+$/.test(last)) return false;
  return true;
}

/**
 * 公共后缀长度：exception 优先，其次 exact / wildcard 取最长匹配；无匹配返回 0。
 */
export function publicSuffixLen(host: string): number {
  if (typeof host !== 'string' || host === '') return 0;
  const labels = host.toLowerCase().split('.');

  const matches = (ruleLabels: string[]): boolean => {
    const n = labels.length;
    const r = ruleLabels.length;
    if (n < r) return false;
    for (let i = 0; i < r; i += 1) {
      if (labels[n - r + i] !== ruleLabels[i]) return false;
    }
    return true;
  };

  for (const rule of SUFFIX_EXCEPTION) {
    const rl = rule.split('.');
    if (matches(rl)) return rl.length - 1;
  }

  let best = 0;
  for (const rule of SUFFIX_EXACT) {
    const rl = rule.split('.');
    if (matches(rl) && rl.length > best) best = rl.length;
  }
  for (const rule of SUFFIX_WILDCARD) {
    const rl = rule.split('.');
    if (labels.length >= rl.length + 1 && matches(rl) && rl.length + 1 > best) {
      best = rl.length + 1;
    }
  }
  return best;
}

/**
 * 算式判定：时刻（3:30pm）返回 false；纯数字（1.1）返回 false。
 * 支持四则/幂/百分号，以及货币/单位换算（100 usd to cny）。
 */
export function isMathExpression(q: string): boolean {
  if (typeof q !== 'string') return false;
  const s = q.trim().toLowerCase();
  if (!s || !/[0-9]/.test(s)) return false;

  // 时刻：3:30 / 3:30pm / 12:45:30
  if (/^[0-9]{1,2}\s*:\s*[0-9]{2}(?::[0-9]{2})?(\s*[ap]\.?m\.?)?$/.test(s)) {
    return false;
  }

  // 货币 / 单位换算：100 usd to cny
  if (/^[0-9]+(?:\.[0-9]+)?\s+[a-z]{2,6}\s+(?:to|in|as|->|→)\s+[a-z]{2,6}$/.test(s)) {
    return true;
  }

  // 纯算术表达式：至少一个二元运算符
  if (/^[0-9+\-*/^%().\s,]+$/.test(s) && /[+\-*/^%]/.test(s)) {
    return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// normalizeWithMap
// ---------------------------------------------------------------------------

export interface NormalizeConfig {
  lowerCase?: boolean;
  unifyTrad?: boolean;
  collapseWhitespace?: boolean;
  stripControl?: boolean;
  tradToSimp?: (ch: string) => string;
}

export interface NormalizeResult {
  normalized: string;
  /** offsetMap[i] 为产出 normalized 第 i 个码点的原始 UTF-16 起始下标；末位哨兵 = raw.length */
  offsetMap: Int32Array;
}

const COMBINING_MARK_RE = /\p{M}/u;
const ZERO_WIDTH_CODE_POINTS = new Set([0x200b, 0x200c, 0x200d, 0xfeff]);

/** C0（\t \n \r 留给空白步骤）与 C1、DEL */
function isControlCodePoint(cp: number): boolean {
  return (cp <= 0x1f && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) || (cp >= 0x7f && cp <= 0x9f);
}

/** 需要转成普通空格的空白 */
function isNormalizeSpace(cp: number): boolean {
  return cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d || cp === 0x3000;
}

function isCombiningMark(ch: string): boolean {
  const cp = ch.codePointAt(0);
  return typeof cp === 'number' && COMBINING_MARK_RE.test(String.fromCodePoint(cp));
}

interface NormChunk {
  /** 该原始码点（或注入映射）产出的文本 */
  text: string;
  /** 该原始码点在 raw 中的 UTF-16 起始下标 */
  offset: number;
}

/**
 * 归一化并生成 offsetMap。
 *
 * 顺序：控制字符 → 零宽字符 → 空白（可选折叠）→ 全角转半角 → 简繁（注入）→ 小写 → NFKC。
 * NFKC 以「组合字符簇」为单位执行，使 e + U+0301 之类跨码点的合成也能正确合并。
 */
export function normalizeWithMap(raw: string, cfg: NormalizeConfig = {}): NormalizeResult {
  const input = typeof raw === 'string' ? raw : '';
  const lowerCase = cfg.lowerCase ?? true;
  const unifyTrad = cfg.unifyTrad ?? false;
  const collapseWhitespace = cfg.collapseWhitespace ?? true;
  const stripControl = cfg.stripControl ?? true;
  const tradToSimp = unifyTrad && typeof cfg.tradToSimp === 'function' ? cfg.tradToSimp : null;

  const chunks: NormChunk[] = [];
  let prevSpace = false;

  let i = 0;
  while (i < input.length) {
    const cp = input.codePointAt(i) as number;
    const width = cp > 0xffff ? 2 : 1;
    const ch = String.fromCodePoint(cp);

    // 1. 控制字符整段丢弃
    if (stripControl && isControlCodePoint(cp)) {
      i += width;
      continue;
    }

    // 2. 零宽字符直接删除（不是分隔符）
    if (ZERO_WIDTH_CODE_POINTS.has(cp)) {
      i += width;
      continue;
    }

    // 3. 空白统一为空格（可选折叠）
    let text: string;
    if (isNormalizeSpace(cp)) {
      if (collapseWhitespace && prevSpace) {
        i += width;
        continue;
      }
      prevSpace = true;
      text = ' ';
    } else {
      prevSpace = false;
      // 4. 全角转半角
      text = cp >= 0xff01 && cp <= 0xff5e ? String.fromCodePoint(cp - 0xfee0) : ch;
    }

    // 5. 简繁（注入式，1:1）
    if (tradToSimp) {
      text = Array.from(text)
        .map((c) => tradToSimp(c))
        .join('');
      if (!text) {
        i += width;
        continue;
      }
    }

    // 6. 小写
    if (lowerCase) {
      text = Array.from(text)
        .map((c) => c.toLowerCase())
        .join('');
    }

    chunks.push({ text, offset: i });
    i += width;
  }

  // NFKC 放在最后：先把「基字符 + 其后组合记号」聚成簇，保证跨码点合成正确
  const clusters: NormChunk[][] = [];
  for (const chunk of chunks) {
    const first = String.fromCodePoint(chunk.text.codePointAt(0) as number);
    if (clusters.length > 0 && isCombiningMark(first)) {
      clusters[clusters.length - 1].push(chunk);
    } else {
      clusters.push([chunk]);
    }
  }

  const outCodePoints: string[] = [];
  const outOffsets: number[] = [];

  for (const cluster of clusters) {
    const text = cluster.map((c) => c.text).join('');
    const normalizedCodePoints = Array.from(text.normalize('NFKC'));

    // 每个簇内按 chunk 边界计算「归一化前缀码点数」，用于把输出码点归因到原始码点
    const bounds: Array<{ len: number; offset: number }> = [];
    let prefix = '';
    for (const chunk of cluster) {
      prefix += chunk.text;
      bounds.push({
        len: Array.from(prefix.normalize('NFKC')).length,
        offset: chunk.offset,
      });
    }

    for (let j = 0; j < normalizedCodePoints.length; j += 1) {
      let bi = 0;
      while (bi < bounds.length - 1 && bounds[bi].len <= j) bi += 1;
      outCodePoints.push(normalizedCodePoints[j]);
      outOffsets.push(bounds[bi].offset);
    }
  }

  outOffsets.push(input.length);
  return {
    normalized: outCodePoints.join(''),
    offsetMap: Int32Array.from(outOffsets),
  };
}

// ---------------------------------------------------------------------------
// tokenize
// ---------------------------------------------------------------------------

export type TokenKind = 'latin' | 'cjk' | 'digit' | 'mixed' | 'punct';

export interface Token {
  text: string;
  /** normalized 中的 UTF-16 起始下标 */
  start: number;
  /** 开区间结束下标 */
  end: number;
  kind: TokenKind;
  /** 是否是输入的最后一段（用户还在打字） */
  isTail: boolean;
}

const LATIN_SCRIPT_RE = /\p{Script=Latin}/u;

/** 常用 CJK 区段（扩展 A / 基本区 / 兼容区 / 扩展 B 起） */
function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2fa1f) ||
    cp === 0x3005 ||
    cp === 0x3007
  );
}

function isLatinCodePoint(cp: number): boolean {
  if (cp < 0x80) {
    return (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
  }
  return LATIN_SCRIPT_RE.test(String.fromCodePoint(cp));
}

type CharClass = 'cjk' | 'latin' | 'digit' | 'other';

function charClassOf(cp: number): CharClass {
  if (isCjkCodePoint(cp)) return 'cjk';
  if (cp >= 0x30 && cp <= 0x39) return 'digit';
  if (isLatinCodePoint(cp)) return 'latin';
  return 'other';
}

/**
 * 切分 normalized。
 * 拉丁/数字连续段产出 latin/digit/mixed；CJK 产出单字与相邻 bigram；
 * 标点、空白、emoji 等不产出 token，仅作为分隔。
 */
export function tokenize(normalized: string, locale: string): Token[] {
  void locale;
  const input = typeof normalized === 'string' ? normalized : '';
  const tokens: Token[] = [];

  let runStart = -1;
  let runEnd = -1;
  let runHasLetter = false;
  let runHasDigit = false;
  let prevCjk: { start: number; end: number } | null = null;

  const flushRun = (): void => {
    if (runStart < 0) return;
    const kind: TokenKind = runHasLetter && runHasDigit ? 'mixed' : runHasDigit ? 'digit' : 'latin';
    tokens.push({
      text: input.slice(runStart, runEnd),
      start: runStart,
      end: runEnd,
      kind,
      isTail: false,
    });
    runStart = -1;
    runEnd = -1;
    runHasLetter = false;
    runHasDigit = false;
  };

  let i = 0;
  while (i < input.length) {
    const cp = input.codePointAt(i) as number;
    const width = cp > 0xffff ? 2 : 1;
    const cls = charClassOf(cp);

    if (cls === 'cjk') {
      flushRun();
      const start = i;
      const end = i + width;
      tokens.push({
        text: input.slice(start, end),
        start,
        end,
        kind: 'cjk',
        isTail: false,
      });
      // 仅当上一个码点也是紧邻的 CJK 时才产出 bigram
      if (prevCjk !== null && prevCjk.end === start) {
        tokens.push({
          text: input.slice(prevCjk.start, end),
          start: prevCjk.start,
          end,
          kind: 'cjk',
          isTail: false,
        });
      }
      prevCjk = { start, end };
    } else if (cls === 'latin' || cls === 'digit') {
      prevCjk = null;
      if (runStart < 0) runStart = i;
      runEnd = i + width;
      if (cls === 'latin') runHasLetter = true;
      else runHasDigit = true;
    } else {
      flushRun();
      prevCjk = null;
    }
    i += width;
  }
  flushRun();

  if (tokens.length > 0) tokens[tokens.length - 1].isTail = true;
  return tokens;
}

// ---------------------------------------------------------------------------
// buildVariants
// ---------------------------------------------------------------------------

export type VariantKind = 'norm' | 'raw' | 'despaced' | 'pinyinFull' | 'pinyinInit';

export interface QueryVariant {
  text: string;
  kind: VariantKind;
  weight: number;
  /** 对应 normalized 区间 */
  from: number;
  to: number;
}

export function buildVariants(
  raw: string,
  normalized: string,
  tokens: Token[],
  locale: string,
): QueryVariant[] {
  void tokens;
  const rawInput = typeof raw === 'string' ? raw : '';
  const norm = typeof normalized === 'string' ? normalized : '';
  const variants: QueryVariant[] = [];
  const seen = new Set<string>();

  const add = (v: QueryVariant, allowEmpty = false): void => {
    if (!allowEmpty && v.text === '') return;
    const key = `${v.kind}\u0000${v.text}`;
    if (seen.has(key)) return;
    seen.add(key);
    variants.push(v);
  };

  add({ text: norm, kind: 'norm', weight: 1, from: 0, to: norm.length }, true);

  if (rawInput !== norm && rawInput !== '') {
    add({ text: rawInput, kind: 'raw', weight: 0.6, from: 0, to: norm.length });
  }

  if (norm.includes(' ')) {
    const despaced = norm.replace(/ /g, '');
    if (despaced !== norm) {
      add({ text: despaced, kind: 'despaced', weight: 0.7, from: 0, to: norm.length });
    }
  }

  const zhLocale = typeof locale === 'string' && locale.toLowerCase().startsWith('zh');
  if (zhLocale && /^[a-z]+$/.test(norm)) {
    if (isFullPinyinLike(norm)) {
      add({ text: norm, kind: 'pinyinFull', weight: 0.9, from: 0, to: norm.length });
    }
    if (isInitialsLike(norm)) {
      add({ text: norm, kind: 'pinyinInit', weight: 0.8, from: 0, to: norm.length });
    }
  }

  return variants;
}

// ---------------------------------------------------------------------------
// scoreIntents
// ---------------------------------------------------------------------------

export type IntentKey = 'navigate' | 'search' | 'local' | 'command' | 'siteSearch';

export interface LocalHit {
  exact: boolean;
  prefixLen: number;
}

export type DirectiveType = 'command' | 'site' | 'bang' | 'scholar';

export interface Directive {
  type: DirectiveType;
  value: string;
  /** 指令字符区间在 raw 中的起点 */
  start: number;
  /** 开区间终点（覆盖指令符与其值） */
  end: number;
}

const INTENT_KEYS: readonly IntentKey[] = [
  'navigate',
  'search',
  'local',
  'command',
  'siteSearch',
] as const;

/**
 * 意图打分。纯函数：不修改入参、不读时间、同输入同结果。
 * 最终做 sum-to-1 归一化。
 */
export function scoreIntents(
  signals: Signals,
  directives: Directive[],
  normalized: string,
  localHit: LocalHit | null,
): Record<IntentKey, number> {
  const n = typeof normalized === 'string' ? normalized : '';
  const dirs: Directive[] = Array.isArray(directives) ? directives : [];
  const scores: Record<IntentKey, number> = {
    navigate: 0,
    search: 0,
    local: 0,
    command: 0,
    siteSearch: 0,
  };

  // 2. 显式 URL / IP / localhost
  if (signals.hasScheme || signals.isIPv4 || signals.isIPv6 || signals.isLocalhost) {
    scores.navigate = 0.98;
  } else if (signals.isDomainLike) {
    // 3. 域名：已知 TLD 更强
    scores.navigate = signals.tldKnown ? 0.88 : 0.55;
  }

  // 4. 品牌词：navigate 与 search 双候选
  if (signals.isBrandOnly) {
    scores.navigate = Math.max(scores.navigate, 0.45);
    scores.search = Math.max(scores.search, 0.5);
  }

  // 5. email 形态：降低直达、抬高搜索
  if (signals.isEmailLike) {
    scores.navigate *= 0.3;
    scores.search += 0.3;
  }

  // 6. 尾点代表明确的 DNS 意图
  if (signals.trailingDot) {
    scores.navigate = Math.max(scores.navigate, 0.7);
  }

  // 7. 算式
  if (signals.isMath) {
    scores.command = Math.max(scores.command, 0.85);
  }

  // 8. 本地命中
  if (localHit) {
    if (localHit.exact) {
      scores.local = 0.95;
    } else {
      const ratio = localHit.prefixLen / Math.max(n.length, 1);
      scores.local = Math.max(0, Math.min(ratio, 0.85));
    }
  }

  // 1. 显式语法压制一切：先保留各分量的低档形态，再设置显式高分
  const hasCommand = dirs.some((d) => d && d.type === 'command');
  const hasSite = dirs.some((d) => d && d.type === 'site');
  const hasBang = dirs.some((d) => d && d.type === 'bang');
  if (hasCommand || hasSite || hasBang) {
    for (const key of INTENT_KEYS) scores[key] *= 0.05;
    // 同时出现多种显式指令时按 command > site > bang 的优先级，避免并列
    if (hasCommand) scores.command = 0.95;
    else if (hasSite) scores.siteSearch = 0.95;
    else scores.search = 0.95;
  }

  // 兜底：竞争性兜底（无显式指令、无本地命中、navigate 未达直达档、command 仍为 0 时）
  if (
    !hasCommand &&
    !hasSite &&
    !hasBang &&
    localHit === null &&
    scores.navigate < 0.7 &&
    scores.command === 0
  ) {
    scores.search = Math.max(scores.search, 0.35);
  }

  // 10. 分量非负
  for (const key of INTENT_KEYS) {
    if (!Number.isFinite(scores[key]) || scores[key] < 0) scores[key] = 0;
  }

  const sum = INTENT_KEYS.reduce((acc, k) => acc + scores[k], 0);
  if (sum > 0) {
    for (const key of INTENT_KEYS) scores[key] /= sum;
  } else {
    scores.search = 1;
  }
  return scores;
}

// ---------------------------------------------------------------------------
// buildRecallPlan
// ---------------------------------------------------------------------------

export interface RecallPlan {
  localChannels: Array<'hot' | 'trie' | 'fts' | 'vec'>;
  remote: { enabled: boolean; timeoutMs: number; appendOnly: true };
  budgetMs: { local: number; remote: number };
  maxCandidatesPerSource: number;
}

/**
 * 召回计划。
 *
 * 关于 isVeryLong：buildRecallPlan 拿不到 signals，因此这里选择「增加可选参数」
 * 的方式（而不是塞进 ParseConfig），调用方从 signals.isVeryLong 传进来即可。
 */
export function buildRecallPlan(
  normalized: string,
  intents: Record<IntentKey, number>,
  cfg: ParseConfig,
  isVeryLong = false,
): RecallPlan {
  const n = typeof normalized === 'string' ? normalized : '';
  const search = Number.isFinite(intents?.search) ? intents.search : 0;
  const navigate = Number.isFinite(intents?.navigate) ? intents.navigate : 0;

  const localChannels: RecallPlan['localChannels'] = ['hot', 'trie'];
  if (n.length >= 2) localChannels.push('fts');
  // 已经确定直达（navigate >= 0.9）时不做语义召回
  if ((n.length > 6 || search > 0.5) && navigate < 0.9) {
    localChannels.push('vec');
  }

  return {
    localChannels,
    remote: {
      enabled: n.length >= 2 && cfg.remoteSuggestions === true && isVeryLong !== true,
      timeoutMs: 120,
      appendOnly: true,
    },
    budgetMs: { local: 30, remote: 120 },
    maxCandidatesPerSource: 8,
  };
}

// ---------------------------------------------------------------------------
// extractDirectives
// ---------------------------------------------------------------------------

const DIRECTIVE_MARKER_TYPES: Record<string, DirectiveType> = {
  '>': 'command',
  '＞': 'command',
  '@': 'site',
  '＠': 'site',
  '!': 'bang',
  '！': 'bang',
};

/**
 * S2-1 学术指令前缀：多字符前缀，按开头最长匹配，先于单字符 marker 判定。
 * 只认规范小写与中文冒号；空值不视为指令（与 `>` / `@` 行为一致）。
 * 不进 DIRECTIVE_MARKER_TYPES，避免影响既有单字符指令与 IntentKey 打分。
 */
const SCHOLAR_PREFIXES: readonly string[] = ['论文:', '论文：', 'scholar:', 'scholar：'];

function isWhitespaceChar(ch: string): boolean {
  return /\s/.test(ch);
}

/**
 * 抽取开头（允许前置空白）的第一个指令。
 * 指令符与值之间允许有空白；值延伸到下一个空白为止。
 * 值为空（例如单独的 `>`、`@`）不视为指令，原样保留在 rest 中。
 */
export function extractDirectives(raw: string): {
  directives: Directive[];
  rest: string;
  restStart: number;
} {
  const input = typeof raw === 'string' ? raw : '';
  let i = 0;
  while (i < input.length && isWhitespaceChar(input[i])) i += 1;

  if (i >= input.length) {
    return { directives: [], rest: '', restStart: input.length };
  }

  // S2-1：学术前缀是多字符指令，必须在单字符 marker 之前判定。
  // 命中后 value 延伸到末尾（查询词可含空格）；rest 即查询词本身。
  for (const prefix of SCHOLAR_PREFIXES) {
    if (input.startsWith(prefix, i)) {
      let k = i + prefix.length;
      while (k < input.length && isWhitespaceChar(input[k])) k += 1;
      const value = input.slice(k).trim();
      if (value) {
        return {
          directives: [{ type: 'scholar', value, start: i, end: input.trimEnd().length }],
          rest: value,
          restStart: k,
        };
      }
      break;
    }
  }

  const type = DIRECTIVE_MARKER_TYPES[input[i]];
  if (!type) {
    return { directives: [], rest: input.slice(i), restStart: i };
  }

  let j = i + 1;
  while (j < input.length && isWhitespaceChar(input[j])) j += 1;

  // command 取指令符（及其后空白）之后的全部内容，首尾 trim；rest 为空
  if (type === 'command') {
    const commandValue = input.slice(j).trim();
    if (commandValue === '') {
      return { directives: [], rest: input.slice(i), restStart: i };
    }
    return {
      directives: [{ type, value: commandValue, start: i, end: input.trimEnd().length }],
      rest: '',
      restStart: input.length,
    };
  }

  // site / bang：值取到第一个空白为止，剩余作为 rest
  let k = j;
  while (k < input.length && !isWhitespaceChar(input[k])) k += 1;

  const value = input.slice(j, k);
  if (value === '') {
    return { directives: [], rest: input.slice(i), restStart: i };
  }

  let restStart = k;
  while (restStart < input.length && isWhitespaceChar(input[restStart])) {
    restStart += 1;
  }
  return {
    directives: [{ type, value, start: i, end: k }],
    rest: input.slice(restStart),
    restStart,
  };
}

// ---------------------------------------------------------------------------
// parseQuery
// ---------------------------------------------------------------------------

export interface LocalHintPort {
  prefixHit(text: string): { exact: boolean; prefixLen: number } | null;
}

export interface ParseInput {
  raw: string;
  now: number;
  locale: string;
  config: ParseConfig;
  localHint?: LocalHintPort;
}

export interface ParseResult {
  raw: string;
  rest: string;
  restStart: number;
  directives: Directive[];
  normalized: string;
  offsetMap: Int32Array;
  tokens: Token[];
  variants: QueryVariant[];
  signals: Signals;
  intents: Record<IntentKey, number>;
  plan: RecallPlan;
  notes: string[];
  /** bang 的 value（如 "g"）；无 bang 时为 undefined */
  engineHint?: string;
}

function createBlankSignals(): Signals {
  return {
    hasScheme: false,
    isIPv4: false,
    isIPv6: false,
    isLocalhost: false,
    isDomainLike: false,
    tldKnown: false,
    isBrandOnly: false,
    isEmailLike: false,
    hasSpace: false,
    isMath: false,
    isVeryLong: false,
    dangerous: false,
    hostAscii: null,
    trailingDot: false,
  };
}

function safeErrorMessage(err: unknown): string {
  try {
    return err instanceof Error ? err.message : String(err);
  } catch {
    return 'unknown error';
  }
}

/** 最多调用一次；抛异常或返回异常值都按 null 处理 */
function readLocalHint(port: LocalHintPort | undefined, text: string): LocalHit | null {
  if (!port || typeof port.prefixHit !== 'function') return null;
  try {
    const hit = port.prefixHit(text);
    if (
      hit !== null &&
      typeof hit === 'object' &&
      typeof hit.exact === 'boolean' &&
      typeof hit.prefixLen === 'number' &&
      Number.isFinite(hit.prefixLen) &&
      hit.prefixLen >= 0
    ) {
      return { exact: hit.exact, prefixLen: hit.prefixLen };
    }
    return null;
  } catch {
    return null;
  }
}

function degradedResult(raw: string, err: unknown): ParseResult {
  const input = typeof raw === 'string' ? raw : '';
  let restStart = 0;
  while (restStart < input.length && isWhitespaceChar(input[restStart])) {
    restStart += 1;
  }
  const signals = createBlankSignals();
  return {
    raw: input,
    rest: input.slice(restStart),
    restStart,
    directives: [],
    normalized: '',
    offsetMap: Int32Array.from([0]),
    tokens: [],
    variants: [],
    signals,
    intents: {
      navigate: 0,
      search: 1,
      local: 0,
      command: 0,
      siteSearch: 0,
    },
    plan: {
      localChannels: ['hot', 'trie'],
      remote: { enabled: false, timeoutMs: 120, appendOnly: true },
      budgetMs: { local: 30, remote: 120 },
      maxCandidatesPerSource: 8,
    },
    notes: [`degraded: ${safeErrorMessage(err)}`],
    engineHint: undefined,
  };
}

/**
 * parser 主流程。
 *
 * 注意：归一化作用在 extractDirectives 之后的 rest 上，因此 offsetMap 的坐标
 * 是相对 rest 的。要换算回原文区间，必须加上 restStart：
 *
 *     原文区间 = [restStart + offsetMap[s], restStart + offsetMap[e])
 *
 * 这是最容易踩坑的地方，调用方务必使用 restStart 做偏移。
 */
export function parseQuery(input: ParseInput): ParseResult {
  const raw = typeof input?.raw === 'string' ? input.raw : '';
  try {
    const extracted = extractDirectives(raw);

    // 空串或纯空白：空态结果，不调用 localHint
    if (raw.trim() === '') {
      const signals = createBlankSignals();
      const intents = scoreIntents(signals, [], '', null);
      const plan = buildRecallPlan('', intents, input.config, signals.isVeryLong);
      return {
        raw,
        rest: '',
        restStart: extracted.restStart,
        directives: [],
        normalized: '',
        offsetMap: Int32Array.from([0]),
        tokens: [],
        variants: [],
        signals,
        intents,
        plan,
        notes: ['empty'],
        engineHint: undefined,
      };
    }

    const normalizedResult = normalizeWithMap(extracted.rest);
    const normalized = normalizedResult.normalized;
    const offsetMap = normalizedResult.offsetMap;

    const tokens = tokenize(normalized, input.locale);
    const signals = classifyForms(normalized, input.config);

    // 最多一次，且异常/非法返回值一律降级为 null
    const localHit = readLocalHint(input.localHint, normalized);

    const variants = buildVariants(raw, normalized, tokens, input.locale);
    const intents = scoreIntents(signals, extracted.directives, normalized, localHit);
    const plan = buildRecallPlan(normalized, intents, input.config, signals.isVeryLong);
    const bang = extracted.directives.find((d) => d.type === 'bang');

    return {
      raw,
      rest: extracted.rest,
      restStart: extracted.restStart,
      directives: extracted.directives,
      normalized,
      offsetMap,
      tokens,
      variants,
      signals,
      intents,
      plan,
      notes: [],
      engineHint: bang?.value,
    };
  } catch (err) {
    return degradedResult(raw, err);
  }
}
