/**
 * 本地信誉启发式（纯函数，不依赖 electron / DOM）。
 *
 * 用途：在无任何联网查询的情况下，对未命中内置哈希名单的域名给出风险评分，
 * 充当 Safe Browsing 的本地替代——零外联、零隐私泄露。
 *
 *   - 品牌仿冒（typosquatting）：与知名品牌的注册标签编辑距离过近
 *   - 同形异义（IDN homograph）：含非 ASCII 或 punycode（xn--）标签
 *   - 高风险后缀：常被滥用的廉价 / 免费 TLD
 *
 * 评分只给「线索」，是否拦截由 engine.mjs 按防护等级裁决。
 */
const MULTI_SUFFIX = new Set([
  "co.uk",
  "org.uk",
  "me.uk",
  "com.cn",
  "net.cn",
  "gov.cn",
  "edu.cn",
  "com.tw",
  "co.jp",
  "com.au",
  "co.nz",
  "com.br",
  "co.za",
  "com.hk",
  "org.hk",
]);

/** 受保护的高价值品牌（小写）。命中其一且形态可疑即视为仿冒线索。 */
export const BRANDS = [
  "google",
  "gmail",
  "youtube",
  "facebook",
  "fb",
  "instagram",
  "whatsapp",
  "messenger",
  "paypal",
  "apple",
  "icloud",
  "microsoft",
  "msn",
  "live",
  "outlook",
  "office365",
  "azure",
  "amazon",
  "aws",
  "prime",
  "netflix",
  "spotify",
  "taobao",
  "tmall",
  "alipay",
  "wechat",
  "weixin",
  "qq",
  "jd",
  "baidu",
  "bilibili",
  "tiktok",
  "douyin",
  "xiaomi",
  "huawei",
  "oppo",
  "vivo",
  "meituan",
  "didi",
  "bankofchina",
  "icbc",
  "ccb",
  "abchina",
  "boc",
  "chinamobile",
  "chase",
  "citibank",
  "wellsfargo",
  "hsbc",
  "capitalone",
  "americanexpress",
  "discover",
  "schwab",
  "fidelity",
  "vanguard",
  "robinhood",
  "dropbox",
  "github",
  "gitlab",
  "discord",
  "steam",
  "epicgames",
  "origin",
  "ubisoft",
  "ea",
  "twitch",
  "reddit",
  "twitter",
  "x",
  "linkedin",
  "yahoo",
  "ebay",
  "aliexpress",
  "shein",
  "temu",
  "wish",
  "binance",
  "coinbase",
  "kraken",
  "okx",
  "bybit",
  "metamask",
  "trustwallet",
  "blockchain",
  "uber",
  "airbnb",
  "booking",
  "expedia",
  "payoneer",
  "skrill",
  "stripe",
  "shopify",
  "walmart",
  "target",
];

/** 常被滥用的 TLD（仅作线索，单独出现不作为拦截依据，避免误伤）。 */
export const RISK_TLDS = new Set([
  "tk",
  "ml",
  "ga",
  "cf",
  "gq",
  "xyz",
  "top",
  "click",
  "country",
  "stream",
  "zip",
  "mov",
  "live",
  "rest",
  "icu",
  "su",
  "link",
  "work",
  "ninja",
  "loan",
  "date",
  "race",
  "buzz",
  "cc",
  "ws",
  "nu",
  "st",
  "to",
  "ru",
  "works",
  "shop",
  "best",
  "vip",
  "pro",
]);

/** 去掉端口、首尾点、统一小写。 */
export function normalizeHost(host) {
  if (!host) return "";
  return String(host)
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "")
    .replace(/:\d+$/, "");
}

/** 提取 eTLD+1（注册域名）与各级标签。 */
export function extractEtld1(host) {
  const h = normalizeHost(host);
  if (!h) return { etld1: "", labels: [], suffix: "" };
  const labels = h.split(".");
  if (labels.length <= 2) return { etld1: h, labels, suffix: labels[labels.length - 1] || "" };
  const last2 = labels.slice(-2).join(".");
  const suffixLen = MULTI_SUFFIX.has(last2) ? 2 : 1;
  const suffix = labels.slice(-suffixLen).join(".");
  const regStart = labels.length - suffixLen - 1;
  const etld1 = regStart >= 0 ? labels.slice(regStart).join(".") : h;
  return { etld1, labels, suffix };
}

/** Levenshtein 编辑距离（滚动数组，省内存）。 */
export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a) return b.length;
  if (!b) return a.length;
  const m = a.length,
    n = b.length;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  return prev[n];
}

/**
 * 品牌仿冒判定：把域名的每个标签与品牌表比对。
 *
 * 判定规则（按优先级）：
 *   - 注册标签（eTLD+1 的首段）完整等于品牌 → 视为官方域名，放行（google.com / paypal.co.uk）
 *   - 标签用 -/_ 拆开后含品牌词 → 强仿冒（secure-paypal-login.example）
 *   - 标签与品牌编辑距离 1 → 强仿冒（g0ogle.com）
 *   - 编辑距离 2 且品牌长度 ≥5 → 弱仿冒（g00gle.com）
 *   - 4 字符以下的短品牌只做「完全相等」匹配，避免 ec.com / it.com 之类误伤
 *
 * 返回 { brand, dist, label } 或 null。dist 越小越像仿冒。
 */
export function brandDistance(host) {
  const { labels, etld1 } = extractEtld1(host);
  if (!labels.length) return null;
  // 注册标签：eTLD+1 的首段（如 google.com.hk → google）
  const sldLabel = etld1 ? etld1.split(".")[0] : labels[0];
  let best = null;

  for (const label of labels) {
    const isRegLabel = label === sldLabel;
    const tokens = label.split(/[-_]+/).filter(Boolean);
    for (const brand of BRANDS) {
      // 完整等于品牌的注册标签 → 官方域名，不判仿冒
      if (isRegLabel && label === brand) continue;
      const short = brand.length < 4;
      let hit = null;
      if (tokens.includes(brand)) {
        hit = 0; // 含品牌词：secure-paypal-login / apple-support
      } else if (!short) {
        const d = levenshtein(label, brand);
        if (d === 1) hit = 1;
        else if (d === 2 && brand.length >= 5) hit = 2;
        else if (d <= 2 && (label.includes(brand) || brand.includes(label))) hit = d;
      }
      if (hit !== null && (!best || hit < best.dist)) {
        best = { brand, dist: hit, label };
      }
    }
  }
  return best;
}

/** 同形异义（IDN Homograph）：含非 ASCII 或 punycode 标签。 */
export function isHomograph(host) {
  const h = normalizeHost(host);
  if (/[^\x00-\x7f]/.test(h)) return true;
  return /\bxn--/i.test(h);
}

/** 高风险后缀。 */
export function isRiskTld(host) {
  const { suffix } = extractEtld1(host);
  return RISK_TLDS.has(suffix);
}

/**
 * 综合评分：返回 { typosquat, homograph, riskTld, etld1, suffix, score }。
 * score 仅作线索，是否拦截由 engine 按等级裁决。
 */
export function scoreHost(host) {
  const typosquat = brandDistance(host);
  const homograph = isHomograph(host);
  const riskTld = isRiskTld(host);
  let score = 0;
  if (typosquat) score += typosquat.dist === 0 ? 85 : typosquat.dist === 1 ? 80 : 45;
  if (homograph) score += 70;
  if (riskTld) score += 15;
  const { etld1, suffix } = extractEtld1(host);
  return { typosquat, homograph, riskTld, etld1, suffix, score };
}
