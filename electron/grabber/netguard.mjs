/**
 * 网络层判定 + 兜底下载（主进程与自检共用）。
 *
 * 这里的每一条都对应一次真实线上故障，改之前先看注释，别凭直觉改。
 * 判定部分是纯函数；nodeHttpsBuffer 是「Chromium 网络栈把媒体请求拦掉」时的确定性退路。
 */
import https from "node:https";
import http from "node:http";

/**
 * 这个请求是不是「主进程自己发的」（ses.fetch / net.fetch）。
 *
 * 实测（scripts/probe-bili-fetch.mjs）：主进程 ses.fetch 的 details.webContentsId 是
 * undefined；但历史版本出现过 0，而旧守卫写的是 `wcId == null || wcId < 0` ——
 * 0 会漏过去落到去广告判定里被 cancel，表现就是整片拷贝报 ERR_BLOCKED_BY_CLIENT。
 * 因此统一按「非正数即主进程」处理。
 */
export function isMainProcessRequest(webContentsId) {
  const id = Number(webContentsId);
  return !Number.isFinite(id) || id <= 0;
}

/**
 * 这个错误值不值得换 Node https 通道再试一次。
 *
 * ERR_BLOCKED_BY_CLIENT 是 Chromium 网络栈层的黑盒拦截：实测连「一个 webRequest
 * 监听器都没有」的干净 session 也会 1ms 内返回它，说明不是我们 cancel 的。
 * 连接被重置 / 空响应同理值得换通道。
 *
 * 超时 / 被 abort 也换通道：这是「CDN 挂起连接」（实测 B 站部分节点）场景下的关键兜底——
 * Chromium 已等到超时却一无所获，换 Node https（独立 TLS 指纹与连接池）往往能拿到字节。
 * 为避免无谓翻倍等待，Node 兜底通道在调用处被单独限到 ≤15s；用户主动取消的信号已在更上层
 * 拦截，不会走到这里。
 */
export function shouldFallbackToNode(err) {
  const msg = String((err && (err.message || err)) || "");
  return /ERR_BLOCKED_BY_CLIENT|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_REFUSED|ERR_EMPTY_RESPONSE|ERR_FAILED|timeout|aborted|operation was aborted/i.test(
    msg,
  );
}

/** 是否是「被客户端拦截」这一类错误（用于错误文案提示） */
export function isClientBlocked(err) {
  return /ERR_BLOCKED_BY_CLIENT/i.test(String((err && (err.message || err)) || ""));
}

/**
 * Node 原生 https 下载（带进度）。
 *
 * 为什么必须有这条通道：实测（scripts/probe-bili-isolate.mjs）Chromium 网络栈对
 * bilivideo CDN 的媒体地址直接返回 net::ERR_BLOCKED_BY_CLIENT —— 即使该 session
 * 一个 webRequest 监听器都没有、离线规则匹配也是 BLOCK_HITS=0；同一条 URL 用
 * Node https 则是 200 + 正常出字节。所以「被客户端拦截」≠「被去广告拦截」。
 *
 * 放在本模块（而不是 main.mjs）是为了能被自检/探针直接 import 验证。
 */
export function nodeHttpsBuffer(url, headers = {}, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 60000;
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  const signal = opts.signal; // 整片拷贝的「取消 / 整体超时」信号
  const request = (target, depth) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("下载已取消"));
        return;
      }
      let parsed;
      try {
        parsed = new URL(target);
      } catch {
        reject(new Error("地址不合法"));
        return;
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        reject(new Error("只允许 http(s) 地址"));
        return;
      }
      const lib = parsed.protocol === "https:" ? https : http;
      const req = lib.get(
        parsed,
        {
          headers: { "Accept-Encoding": "identity", ...headers },
        },
        (res) => {
          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if (status >= 300 && status < 400 && loc && depth < 5) {
            res.resume();
            resolve(request(new URL(loc, parsed).toString(), depth + 1));
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            reject(new Error(`HTTP ${status} @ ${parsed.host}`));
            return;
          }
          const total = Number(res.headers["content-length"]) || 0;
          const chunks = [];
          let received = 0;
          let lastAt = 0;
          res.on("data", (chunk) => {
            chunks.push(chunk);
            received += chunk.length;
            const now = Date.now();
            if (onProgress && now - lastAt > 200) {
              lastAt = now;
              onProgress(received, total);
            }
          });
          res.on("end", () => {
            if (onProgress) onProgress(received, total);
            const buffer = Buffer.concat(chunks);
            if (!buffer.length) {
              reject(new Error("空响应"));
              return;
            }
            resolve({ buffer, contentType: String(res.headers["content-type"] || "") });
          });
          res.on("error", reject);
        },
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error("下载超时")));
      // Chromium 层被拦截时走的是 Node https：取消信号同样要能打断这个通道，
      // 否则用户点「取消」后底层请求还在跑，界面看起来依旧卡住。
      if (signal) {
        signal.addEventListener("abort", () => req.destroy(new Error("下载已取消")), {
          once: true,
        });
      }
      req.on("error", reject);
    });
  return request(url, 0);
}

/** 进度文案：有总长给百分比，没有就给已下载量 */
export function progressNote(received, total) {
  const r = Math.max(0, Number(received) || 0);
  const t = Math.max(0, Number(total) || 0);
  const mb = (n) => (n / 1048576).toFixed(1) + " MB";
  if (t > 0) {
    const pct = Math.min(100, Math.round((r / t) * 100));
    return `已下载 ${pct}% · ${mb(r)} / ${mb(t)}`;
  }
  return `已下载 ${mb(r)}`;
}
