/**
 * 本地媒体中继（解决 B 站 DASH .m4s 在 Electron/Chromium 内被黑盒拦截）。
 *
 * 背景（实测，scripts/probe-bili-isolate.mjs / probe-header-isolate.mjs）：
 *  B 站页面播放器用 DASH，分片是 *.bilivideo.com/*.m4s。这类请求一旦带 Referer，
 *  Chromium 网络栈会在 0-1ms 内返回 net::ERR_BLOCKED_BY_CLIENT（请求根本没出网络栈），
 *  与去广告 / 隐私 / 风控无关；而同一 URL 用 Node https 则 200 + 正常字节。
 *  项目已有的 Node 回退（netguard.mjs）只覆盖主进程「拷贝下载」，不覆盖页面内 <video>。
 *
 * 方案：webRequest.onBeforeRequest 把符合条件的媒体请求重定向到本模块的 127.0.0.1 地址，
 *  本服务用 Node https 拉真实字节再流式回传。已验证 HTTPS 页面内 fetch 经此重定向能读到
 *  字节（localhost 混合内容豁免 + CORS），见探针 probe-inpage-relay.mjs。
 *
 * 安全边界（参照 electron/translate/server.mjs）：
 *  - 只 listen 127.0.0.1 动态端口，Host 白名单防 DNS rebinding；
 *  - 每次启动随机 token，/relay 必须带 token，且目标 URL 逐跳做 CDN host 白名单校验（防 SSRF）；
 *  - 只接受 GET / HEAD；只允许 https 目标；拒绝非媒体路径；
 *  - 不落盘、不记录目标 URL / token；客户端断连立即中断上游请求。
 */
import http from "node:http";
import https from "node:https";
import { randomBytes, timingSafeEqual } from "node:crypto";

/** 允许中继的媒体 CDN 后缀（仅 B 站视频分发域，收窄以杜绝 SSRF） */
const ALLOWED_HOST_SUFFIXES = [".bilivideo.com", ".bilivideo.cn"];
/** 允许中继的媒体扩展名（按 URL 路径判定，忽略 query 签名） */
const ALLOWED_MEDIA_EXT = /\.(m4s|mp4|ts|flv|m4a|mp3)$/i;
const MAX_UPSTREAM_BYTES = 512 * 1024 * 1024; // 单片上限，防御异常大响应
const UPSTREAM_TIMEOUT_MS = 30000;
const MAX_REDIRECTS = 4;

function tokenEquals(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  if (x.length !== y.length || !y.length) return false;
  try {
    return timingSafeEqual(x, y);
  } catch {
    return false;
  }
}

/** 这个 host 是否是允许的 B 站媒体 CDN（严格后缀匹配，防 b.bilivideo.com.evil.com） */
export function isAllowedMediaHost(host) {
  const h = String(host || "").toLowerCase();
  if (!h || /[\s/\\]/.test(h)) return false;
  return ALLOWED_HOST_SUFFIXES.some((s) => h === s.slice(1) || h.endsWith(s));
}

/**
 * 这个 URL 是否值得中继：https + 白名单 host + 媒体扩展名路径。
 * 纯函数，供 main 与自检共用。
 */
export function isRelayableUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ""));
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  if (!isAllowedMediaHost(u.hostname)) return false;
  // 锚定到路径（去掉 query 签名）再判扩展名，避免把 ?name=x.mp4 的埋点当成媒体
  const path = u.pathname.split("#")[0];
  return ALLOWED_MEDIA_EXT.test(path);
}

/** webRequest 层是否应把这条请求重定向到中继。details: { url, method? } */
export function shouldRelayRequest(details) {
  if (!details || typeof details.url !== "string") return false;
  const method = String(details.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  return isRelayableUrl(details.url);
}

/** 构造重定向目标：把原始媒体 URL 与 token 作为 query 传给本地中继 */
export function buildRelayUrl(baseUrl, targetUrl, token) {
  const u = new URL("/relay", baseUrl);
  u.searchParams.set("t", token);
  u.searchParams.set("u", String(targetUrl));
  return u.toString();
}

/** 从 /relay 的 query 解析出目标 URL（纯函数，便于自检） */
export function parseRelayRequest(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ""), "http://127.0.0.1");
  } catch {
    return null;
  }
  return { token: u.searchParams.get("t") || "", target: u.searchParams.get("u") || "" };
}

/** 生成回传给页面播放器的响应头（含 CORS，允许读 Content-Range 支持拖动） */
function responseHeaders(up) {
  const h = {
    "Content-Type": String(up.headers["content-type"] || "application/octet-stream"),
    "Accept-Ranges": String(up.headers["accept-ranges"] || "bytes"),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers":
      "Content-Range,Accept-Ranges,Content-Length,ETag,Last-Modified",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Media-Relay": "1",
  };
  if (up.headers["content-length"]) h["Content-Length"] = String(up.headers["content-length"]);
  if (up.headers["content-range"]) h["Content-Range"] = String(up.headers["content-range"]);
  if (up.headers.etag) h.ETag = String(up.headers.etag);
  if (up.headers["last-modified"]) h["Last-Modified"] = String(up.headers["last-modified"]);
  return h;
}

/**
 * 递归拉取上游并流式回传；重定向逐跳校验 host，杜绝被导向非白名单域。
 * 返回 { abort() } 供客户端断连时使用。
 */
function pipeUpstream(targetUrl, headers, res, reqMethod, depth, state, httpsGet = https.get) {
  const req = httpsGet(targetUrl, { headers }, (up) => {
    const status = up.statusCode || 502;
    const loc = up.headers.location;
    if (status >= 300 && status < 400 && loc && depth < MAX_REDIRECTS) {
      up.resume();
      let next;
      try {
        next = new URL(loc, targetUrl).toString();
      } catch {
        res.writeHead(502);
        res.end();
        return;
      }
      if (!isRelayableUrl(next)) {
        res.writeHead(502);
        res.end();
        return;
      }
      const child = pipeUpstream(next, headers, res, reqMethod, depth + 1, state, httpsGet);
      state.abort = child.abort;
      return;
    }
    if (status < 200 || status >= 300) {
      up.resume();
      if (!res.headersSent) res.writeHead(status === 416 ? 416 : 502);
      res.end();
      return;
    }
    res.writeHead(status, responseHeaders(up));
    if (reqMethod === "HEAD") {
      up.destroy();
      res.end();
      return;
    }
    let received = 0;
    up.on("data", (chunk) => {
      received += chunk.length;
      if (received > MAX_UPSTREAM_BYTES) {
        state.abort();
        return;
      }
      if (!res.write(chunk)) up.pause();
    });
    up.on("end", () => {
      if (!res.writableEnded) res.end();
    });
    up.on("error", () => {
      if (!res.writableEnded) res.end();
    });
    res.on("drain", () => up.resume());
    state.abort = () => {
      try {
        up.destroy();
      } catch {
        /* 忽略 */
      }
    };
  });
  req.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    if (!res.writableEnded) res.end();
  });
  if (typeof req.setTimeout === "function") {
    req.setTimeout(UPSTREAM_TIMEOUT_MS, () => req.destroy(new Error("upstream timeout")));
  }
  state.abort = () => {
    try {
      req.destroy();
    } catch {
      /* 忽略 */
    }
  };
  return { abort: () => state.abort() };
}

/**
 * 启动本地媒体中继服务。
 * 返回 { port, baseUrl, urlFor(target), token, close }。
 */
export function createMediaRelay({
  token = randomBytes(24).toString("hex"),
  port = 0,
  logger = () => {},
  httpsGet = https.get,
} = {}) {
  const HOST = "127.0.0.1";
  let closed = false;

  const server = http.createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(502);
      if (!res.writableEnded) res.end();
    });
  });

  async function handle(req, res) {
    const actualPort = server.address()?.port;
    const allowedHosts = new Set([
      `${HOST}:${actualPort}`,
      `localhost:${actualPort}`,
      `[::1]:${actualPort}`,
      `::1:${actualPort}`,
    ]);
    if (!allowedHosts.has(String(req.headers.host || ""))) {
      res.writeHead(403);
      res.end("forbidden host");
      return;
    }
    let u;
    try {
      u = new URL(req.url || "/", `http://${HOST}`);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    if (u.pathname !== "/relay") {
      res.writeHead(404);
      res.end();
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405);
      res.end();
      return;
    }

    const supplied = u.searchParams.get("t") || "";
    const target = u.searchParams.get("u") || "";
    if (!tokenEquals(supplied, token)) {
      res.writeHead(401);
      res.end("bad token");
      return;
    }
    if (!isRelayableUrl(target)) {
      res.writeHead(400);
      res.end("bad target");
      return;
    }

    const headers = {
      "User-Agent": String(req.headers["user-agent"] || ""),
      Accept: "*/*",
      Referer: "https://www.bilibili.com/", // Node 通道不受 Chromium 拦截；规范 Referer 过防盗链
      "Accept-Encoding": "identity",
    };
    if (req.headers.range) headers.Range = String(req.headers.range);
    if (req.headers["if-range"]) headers["If-Range"] = String(req.headers["if-range"]);

    const state = { abort: () => {} };
    res.on("close", () => state.abort()); // 客户端断连 → 中断上游
    pipeUpstream(target, headers, res, req.method.toUpperCase(), 0, state, httpsGet);
  }

  return new Promise((resolve, reject) => {
    const onError = (err) => {
      logger(`[media-relay] 启动失败：${err.message}`);
      reject(err);
    };
    server.once("error", onError);
    server.listen(port, HOST, () => {
      server.removeListener("error", onError);
      const actual = server.address().port;
      const baseUrl = `http://${HOST}:${actual}`;
      logger(`[media-relay] 媒体中继已就绪 · ${HOST}:${actual}（仅本机，token 校验）`);
      resolve({
        port: actual,
        baseUrl,
        token,
        urlFor: (target) => buildRelayUrl(baseUrl, target, token),
        close: () =>
          new Promise((done) => {
            if (closed) return done();
            closed = true;
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}
