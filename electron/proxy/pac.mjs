/**
 * 代理分流规则生成（纯函数，不依赖 Electron）。
 *
 * 抽出来的原因：PAC 脚本在 Chromium 的独立 JS 环境里执行，出问题很难定位，
 * 而且规则生成逻辑需要能离线验证（scripts/check-proxy-hosts.mjs）。
 * 这里只做「字符串 → 规则」，不读写磁盘、不碰 session。
 *
 * 边界：本模块不内置任何代理服务地址，也不提供任何网络通道；
 * 代理地址一律由使用者自行填写，且应确保符合所在地区的网络管理规定。
 */

/** 内置分流清单：维持原有站点，不在代码里预置任何特定新站点 */
export const DEFAULT_SLOW_HOSTS = [
  // GitHub 静态资源与头像
  "github.githubassets.com",
  "avatars.githubusercontent.com",
  "camo.githubusercontent.com",
  "objects.githubusercontent.com",
  "raw.githubusercontent.com",
  "user-images.githubusercontent.com",
  "private-user-images.githubusercontent.com",
  "github.com",
  "api.github.com",
  "gist.github.com",
  // 常见境外站点
  "google.com",
  "www.google.com",
  "googleapis.com",
  "gstatic.com",
  "youtube.com",
  "www.youtube.com",
  "ytimg.com",
  "googlevideo.com",
  "twitter.com",
  "x.com",
  "twimg.com",
  "wikipedia.org",
  "wikimedia.org",
  "telegram.org",
  "t.me",
  "reddit.com",
  "www.reddit.com",
  "medium.com",
  "duckduckgo.com",
];

/** 域名合法性：只用 ASCII 字母/数字/连字符/点，杜绝把任意文本注入 PAC 脚本 */
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * 把用户输入归一化成纯小写域名。
 * 支持：example.com / *.example.com / WWW.Example.COM / https://www.example.com/path / example.com:443
 * 非法输入返回 null（调用方静默丢弃，避免污染规则）。
 */
export function normalizeHost(input) {
  if (typeof input !== "string") return null;
  let s = input.trim().toLowerCase();
  if (!s) return null;
  // 通配符前缀
  s = s.replace(/^\*\./, "");
  // 带 scheme 的完整 URL
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {
      return null;
    }
  } else {
    // 去掉路径、查询、片段与端口
    s = s.split(/[/?#]/)[0];
    if (/^\d+$/.test(s.slice(s.lastIndexOf(":") + 1)) && s.includes(":")) {
      s = s.slice(0, s.lastIndexOf(":"));
    }
  }
  s = s.replace(/^\.+|\.+$/g, "").replace(/^\[|\]$/g, "");
  // IPv6 / 纯 IP 不作分流域名处理
  if (s.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(s)) return null;
  return HOST_RE.test(s) ? s : null;
}

/** 批量归一化：去重、去空、排序（保证同一输入生成同一份 PAC，便于比对） */
export function normalizeHosts(list) {
  if (!Array.isArray(list)) return [];
  const set = new Set();
  for (const item of list) {
    const h = normalizeHost(item);
    if (h) set.add(h);
  }
  return [...set].sort();
}

/**
 * 合并清单：
 *  - customBase（OMNIBOX_SLOW_HOSTS）存在时替换内置清单，保持旧用法「覆盖」语义；
 *  - extras（设置面板持久化 + OMNIBOX_EXTRA_HOSTS）一律追加，不覆盖。
 */
export function mergeHosts({ customBase = "", extras = [] } = {}) {
  const base = normalizeHosts(
    customBase && String(customBase).trim() ? String(customBase).split(",") : DEFAULT_SLOW_HOSTS,
  );
  const extra = normalizeHosts(
    Array.isArray(extras) ? extras.flatMap((v) => String(v).split(/[,;\s]+/)) : [],
  );
  return [...new Set([...base, ...extra])].sort();
}

/** host 是否命中清单：精确相等，或作为其子域（不会把 notgithub.com 误判为 github.com） */
export function hostMatches(host, patterns) {
  const h = normalizeHost(host);
  if (!h) return false;
  return normalizeHosts(patterns).some((d) => h === d || h.endsWith("." + d));
}

/**
 * 解析代理地址，产出 PAC 指令与 Electron proxyRules 两种格式。
 * 未写端口时按协议补默认值，并在 assumedPort 里标记（调用方打日志提示）。
 */
export function parseProxyUrl(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) return { ok: false, error: "代理地址为空" };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let u;
  try {
    u = new URL(withScheme);
  } catch {
    return { ok: false, error: "代理地址格式无法解析" };
  }
  const scheme = u.protocol.replace(/:$/, "").toLowerCase();
  const known = ["http", "https", "socks", "socks4", "socks5", "socks5h"];
  if (!known.includes(scheme) || !u.hostname) {
    return { ok: false, error: `不支持的代理协议：${scheme}` };
  }
  const defaults = { http: 80, https: 443, socks: 1080, socks4: 1080, socks5: 1080, socks5h: 1080 };
  const assumedPort = !u.port;
  const port = u.port || String(defaults[scheme]);
  const hostPort = `${u.hostname}:${port}`;
  const isSocks = scheme.startsWith("socks");
  return {
    ok: true,
    scheme,
    hostPort,
    assumedPort,
    // PAC 的 PROXY 指令是 HTTP 代理；SOCKS 代理必须用 SOCKS5/SOCKS 指令，
    // 旧实现统一写 PROXY，导致 socks5 代理下所有分流站点都连不上。
    pacResult:
      scheme === "socks" || scheme === "socks4"
        ? `SOCKS ${hostPort}`
        : isSocks
          ? `SOCKS5 ${hostPort}`
          : `PROXY ${hostPort}`,
    // Electron setProxy({proxyRules}) 不吃 http:// 前缀，需要 http=host:port;https=host:port
    proxyRules: isSocks ? `socks5://${hostPort}` : `http=${hostPort};https=${hostPort}`,
  };
}

/**
 * 把 PAC 脚本包装成 Chromium 能加载的 data: URL。
 *
 * 关键：Electron/Chromium 的 setProxy({ pacScript }) 收的是「PAC 的 URL」，
 * 不是脚本文本。旧实现直接传内联脚本，Chromium 报
 * `Invalid proxy PAC url` 后静默退回 DIRECT —— 智能分流其实从未生效。
 * 实测（Electron 45 / Chrome 156）只有 data: URL 形式会被正确执行；
 * base64 比 URL 编码更稳，脚本里的 # & 等字符不会干扰 URL 解析。
 */
export function toPacUrl(script) {
  return (
    "data:application/x-ns-proxy-autoconfig;base64," +
    Buffer.from(String(script), "utf8").toString("base64")
  );
}

/**
 * 生成 PAC 脚本文本：命中清单的域名（含子域）走代理，其余直连。
 * 交给 setProxy 前必须经过 toPacUrl() 包装。
 * 用 slice 比较而非正则，避免旧实现 `/github.com/i.test(host)` 里
 * 未转义的通配、以及 examplegithub.com 之类相似域名被误命中。
 */
export function buildPac(proxyUrl, hosts) {
  const parsed = parseProxyUrl(proxyUrl);
  if (!parsed.ok) throw new Error(parsed.error);
  const list = normalizeHosts(hosts);
  return `function FindProxyForURL(url, host) {
  var h = String(host).toLowerCase();
  var list = ${JSON.stringify(list)};
  for (var i = 0; i < list.length; i++) {
    var d = list[i];
    if (h === d || h.slice(-(d.length + 1)) === "." + d) return "${parsed.pacResult}";
  }
  return "DIRECT";
}`;
}

/** 全局代理（关闭智能分流）时使用的 Electron proxyRules */
export function toProxyRules(proxyUrl) {
  const parsed = parseProxyUrl(proxyUrl);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.proxyRules;
}
