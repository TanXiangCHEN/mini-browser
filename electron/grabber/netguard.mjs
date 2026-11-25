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
 *
 * HTTP/2 故障（实测 2026-11-22，hhls.jfly.xyz）：
 *   跨太平洋链路上的 HTTP/2 长连接会被 CDN / 中间设备静默回收，
 *   Chromium 只有在发 PING 帧超时后才察觉 —— 报 net::ERR_HTTP2_PING_FAILED。
 *   这时同一连接上的所有在途请求一起失败，看起来像「随机几片下载失败」。
 *   注意 ERR_FAILED 不是 ERR_HTTP2_PING_FAILED 的子串，光靠 ERR_FAILED 匹配不到，
 *   必须显式列出 ERR_HTTP2_*，否则这类故障不会切到 Node 的 HTTP/1.1 通道，
 *   也不会计入通道熔断 —— 结果就是整片拷贝反复卡在同一批分片上。
 */
export function shouldFallbackToNode(err) {
  if (!err) return false;
  // 硬超时自带标记，直接放行（文案可能是中文「超时」，正则认不出来）
  if (err.hardTimeout === true) return true;
  const msg = String((err && (err.message || err)) || "");
  return /ERR_BLOCKED_BY_CLIENT|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_REFUSED|ERR_EMPTY_RESPONSE|ERR_FAILED|ERR_HTTP2_|ERR_HTTP2_PROTOCOL_ERROR|ERR_SSL_PROTOCOL_ERROR|timeout|超时|aborted|abort|operation was aborted/i.test(
    msg,
  );
}

/** 是否是「被客户端拦截」这一类错误（用于错误文案提示） */
export function isClientBlocked(err) {
  return /ERR_BLOCKED_BY_CLIENT/i.test(String((err && (err.message || err)) || ""));
}

/**
 * 给「Chromium 通道」用的 Referer：必须与 Chromium 自己按 referrer policy 重算出来的
 * 结果完全一致，否则请求在发出之前就被取消。
 *
 * 根因（实测 Electron 45 / Chromium 142，见 .tmp/probe-referrer2.mjs、probe-referrer3.mjs）：
 * net/url_request/url_request.cc 里有一段一致性校验——
 *   GURL referrer_url(referrer_);
 *   if (referrer_url != URLRequestJob::ComputeReferrerForPolicy(policy, referrer_url, url(), ...)) {
 *     // 不一致 → 判 policy 违规 → ERR_BLOCKED_BY_CLIENT
 *   }
 * Chromium 日志原文：
 *   Cancelling request to <url> with invalid referrer <referer>
 * Chromium 的重算规则（实测矩阵）：
 *   - 同源               → 保留完整 Referer（path + query 都留）
 *   - 跨源               → 只保留 origin（path / query 全丢）
 *   - https 页面 → http 目标 → 降级，一个 Referer 都不带
 * 之前这里一律传「整页 URL」，跨源时必然和 origin 重算值对不上 →
 * 每一个清单 / 分片请求都在发出前被 Chromium 取消，再回落 Node https 白跑一趟。
 * 实测（真实 CDN cdnawsgoogle.456311.xyz）：
 *   Referer = https://www.rerege.tattoo/porn2c/video/1257182/ → ERR_BLOCKED_BY_CLIENT
 *   Referer = https://www.rerege.tattoo/                        → HTTP 200
 *
 * 注意：这只约束「发往 Chromium 的那一份」。Node https 通道不受此限制，
 * 那里继续用完整页面 URL（防盗链严格按整页校验时只有完整 URL 能过）。
 */
export function refererForChromium(pageUrl, targetUrl) {
  let page = null;
  let target = null;
  try {
    page = new URL(String(pageUrl || ""));
  } catch {
    page = null;
  }
  try {
    target = new URL(String(targetUrl || ""));
  } catch {
    target = null;
  }
  if (!page) return "";
  if (!target) return page.href;
  if (page.origin === target.origin) return page.href; // 同源：完整 URL 与重算值一致
  // https → http 降级：Chromium 重算结果为空，带上任何 Referer 都会被判违规
  if (page.protocol === "https:" && target.protocol === "http:") return "";
  return page.origin; // 跨源：只留 origin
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
          // 每次都用新连接：CDN 边缘会静默回收长连接，复用池里的半死 socket
          // 会让请求「写进去但永远等不到响应」（实测 hhls.jfly.xyz）。
          agent: new lib.Agent({ keepAlive: false }),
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
      // 硬超时：自己计时强杀，不依赖 socket 的 idle 检测。
      // req.setTimeout 设的是「socket 无数据活动」计时器，连接一旦收到任何字节
      // （TLS keepalive / HTTP/2 PING / 中间设备的探测包）计时器就被重置 ——
      // 实测设 12s 实际 42s 才触发，用户的「等待响应 Ns」会一直涨。
      // 这里另起一个不依赖 socket 活动的定时器，保证 timeoutMs 内一定返回。
      const hardTimer = setTimeout(() => {
        req.destroy(new Error(`下载超时（${timeoutMs}ms）`));
      }, timeoutMs);
      const clearHard = () => clearTimeout(hardTimer);
      req.on("close", clearHard);
      req.on("error", (err) => {
        clearHard();
        reject(err);
      });
      // Chromium 层被拦截时走的是 Node https：取消信号同样要能打断这个通道，
      // 否则用户点「取消」后底层请求还在跑，界面看起来依旧卡住。
      if (signal) {
        signal.addEventListener(
          "abort",
          () => {
            clearHard();
            req.destroy(new Error("下载已取消"));
          },
          { once: true },
        );
      }
    });
  return request(url, 0);
}

/**
 * 这个失败是不是「换一条连接就能好」的类型？
 *
 * 实测（2026-11-22 晚，hhls.jfly.xyz）：
 *   同一个 CDN 上，成功时 2-7 秒返回，失败时**一律硬超时、拿不到任何响应头**
 *   （不是 4xx/5xx，也不是连接重置，就是纯挂死）。
 *   同一时刻交替测「有/无 Origin 头」：有 1/5 成功、无 2/5 成功 —— 差异在噪声内，
 *   证明跟 Origin 无关，是**请求被路由到某个坏边缘节点**（cf-ray 在 AMS / LAX 之间跳）。
 *   Chromium 通道 6/6 成功而 Node 0/6，差别在于：Chromium 有 HTTP/2 连接复用与
 *   自己的重试，Node 每次都是全新连接（keepAlive:false），撞上坏节点的概率高得多。
 *
 * 但**满超时不能重试**（这是实测后的关键修正）：
 *   实测带重试跑 8 片：不重试 4/8、带重试 4/8 —— 成功率**没有提升**，
 *   因为失败已经占了一半，且黑洞持续存在，换连接也躲不掉。
 *   而每次重试要多等一个完整超时（8s → 16s），
 *   在真·限流时这会把请求量翻倍、让限流更严重。
 *
 * 所以只对**快速失败**重试（连接被重置 / socket 半死 / DNS 抖动）：
 *   这类是「连接本身有问题」，换一条连接通常就好了，而且失败很快、代价小。
 * 满超时交给上层的退避熔断处理（那才是限流的正确应对）。
 *
 * 确定性错误（4xx/5xx、空响应、地址非法、用户取消）一律不重试。
 */
export function isEdgeBlackhole(err) {
  if (!err) return false;
  if (err.nonRetryable === true) return false;
  const msg = String(err.message || err);
  if (/HTTP\s+[45]\d\d/.test(msg)) return false; // 确定性 HTTP 错误
  if (/地址不合法|只允许 http|空响应|已取消/.test(msg)) return false;
  // 快速失败：连接层问题，换连接有意义
  //   注意 Chromium 的错误码是 `net::ERR_CONNECTION_RESET`（带下划线），
  //   Node 的是 `ECONNRESET`（无下划线）—— 两种写法都要覆盖，否则等于没判。
  if (
    /ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|ECONNABORTED|EPROTO|EPROXYCONNECTION|ENOTFOUND|EAI_AGAIN|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_ABORTED|ERR_SOCKET_NOT_CONNECTED|ERR_EMPTY_RESPONSE|ERR_HTTP2_PING_FAILED|ERR_HTTP2_PROTOCOL_ERROR/i.test(
      msg,
    )
  ) {
    return true;
  }
  // 满超时：这是限流信号，不重试（交给上层退避），否则请求量翻倍、更限流
  if (/下载超时|硬超时|超时|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(msg)) return false;
  return false;
}

/**
 * Node 通道下载：遇到「边缘黑洞」挂死时换连接重试。
 *
 * 为什么需要：见 isEdgeBlackhole 的注释。一句话——
 *   同一个分片第一次挂死、第二次成功，是这条 CDN 的常态，
 *   不重试就等于把 1/2 的成功率的请求直接判死刑。
 *
 * retried 次数默认 1（再试一次），避免在真·限流时把请求量翻三倍。
 */
export async function nodeHttpsBufferWithRetry(url, headers = {}, opts = {}) {
  const retries = Math.max(0, Number(opts.retries ?? 1)) | 0;
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await nodeHttpsBuffer(url, headers, opts);
    } catch (err) {
      lastErr = err;
      if (attempt >= retries || !isEdgeBlackhole(err)) throw err;
      // 换连接重试：Node 每次都是新连接（keepAlive:false），
      // 重试会重新走 DNS 与路由，可能命中另一个边缘节点。
      if (typeof opts.onRetry === "function") {
        opts.onRetry(attempt + 1, err);
      }
    }
  }
  throw lastErr;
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

/**
 * 给一个 Promise 加「硬超时」：到点必定 reject，不依赖底层是否响应取消信号。
 *
 * 为什么需要（实测 2026-11-22，hhls.jfly.xyz）：
 *   Chromium 的 ses.fetch 收到 AbortSignal 后，只有在网络服务还活着时才会
 *   立刻 reject。实测把 abort 设在 20 秒，请求却到 271 秒才以 ERR_FAILED 结束 ——
 *   因为那段时间 Chromium 网络服务本身已经卡死 / 崩溃重启，根本处理不了取消。
 *   结果就是「整片拷贝」在界面上一直停在「0 B 已下载 · 等待响应 89s」，
 *   用户既看不到进展，也等不到超时。
 *
 *   Node 通道有同样的坑：req.setTimeout 设的是 socket 的「无数据活动」计时器，
 *   连接一旦收到任何字节（TLS keepalive / HTTP/2 PING / 中间设备探测包）
 *   计时器就被重置 —— 实测设 12 秒实际 42 秒才触发。
 *
 * 所以两处都改成「自己计时，到点强杀/强拒」，与底层是否配合无关。
 */
export function withHardTimeout(task, timeoutMs, label = "请求") {
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 60000;
  let timer = null;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      // 显式打标记：判定层据此换通道，不依赖文案匹配。
      // 实测（2026-11-22 晚，hhls.jfly.xyz 全量 103 片）：
      //   这里原本抛的是中文「超时」，而 shouldFallbackToNode 的正则只认英文 timeout，
      //   导致硬超时**不换 Node 通道** —— 日志里只剩「Chromium 通道超时（20000ms）」，
      //   Node 兜底一次都没派上用场，整片拷贝被 Chromium 单通道拖死。
      const err = new Error(`${label}超时（${ms}ms）`);
      err.hardTimeout = true;
      err.timeoutMs = ms;
      reject(err);
    }, ms);
  });
  const real = Promise.resolve(typeof task === "function" ? task() : task);
  // 真实任务在超时后才失败也不能变成 unhandled rejection
  real.catch(() => {});
  return Promise.race([real, guard]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * 通道可信度：按 host 记录「Chromium 通道是否稳定」。
 *
 * 为什么要有这个状态：
 *   双通道竞速会给同一个 CDN 增加一倍请求量。对健康的站点这是纯浪费
 *   （实测 rerege 站点：竞速让 240 片从 9.2s 变成 13.3s，多出的 143 个
 *   Node 请求一个都没派上用场）。
 *   但对「Chromium 会挂起」的站点，竞速是唯一的救命稻草。
 *   所以：默认不竞速（只等 Chromium），等某个 host 真的被 Chromium 坑过
 *   （拦截 / 连接重置 / 挂起超时）之后，才给这个 host 打开竞速。
 *
 * 熔断（circuit breaker）：
 *   实测（2026-11-22，hhls.jfly.xyz）高并发跑全量 103 片时，Chromium
 *   网络服务直接崩溃（"Network service crashed or was terminated"），
 *   崩溃瞬间所有在途请求一起变成 net::ERR_FAILED —— 这不是单片失败，
 *   是「继续用 Chromium 打这个 host 只会反复把网络服务打崩」。
 *   所以连续失败达到阈值后，对该 host 短暂关闭 Chromium 通道，
 *   一律走 Node https（慢但稳），等冷却期过去再放行。
 */
const channelTrust = new Map();

/** 连续失败多少次就熔断（Chromium 通道） */
const CHROMIUM_TRIP_COUNT = 3;
/** 熔断后冷却多久再试 Chromium（毫秒） */
const CHROMIUM_COOLDOWN_MS = 30000;

function trustState(host) {
  const key = String(host || "").toLowerCase();
  if (!key) return null;
  let st = channelTrust.get(key);
  if (!st) {
    st = { fails: 0, consecutive: 0, openUntil: 0, speedSum: 0, speedCount: 0 };
    channelTrust.set(key, st);
  }
  return st;
}

/**
 * 记一次「这个 host 上 Chromium 通道出过问题」 */
export function noteChromiumFailure(host) {
  const st = trustState(host);
  if (!st) return;
  st.fails += 1;
  st.consecutive += 1;
  if (st.consecutive >= CHROMIUM_TRIP_COUNT) {
    st.openUntil = Date.now() + CHROMIUM_COOLDOWN_MS;
    st.consecutive = 0;
  }
}

/** Chromium 通道成功一次：清掉连续失败计数（熔断冷却期结束后自动恢复） */
export function noteChromiumSuccess(host) {
  const st = trustState(host);
  if (!st) return;
  st.consecutive = 0;
}

/**
 * 记一次「这个 host 上 Chromium 通道成功，且花了多久」。
 *
 * 用途：给 hedge 延迟做自适应（见 chromiumHedgeMs）。
 *   实测（2026-11-22 晚，hhls.jfly.xyz）：Chromium 通道在这个 CDN 上
 *   **5-23ms** 就返回（而 Node 通道要 2-7 秒甚至挂死）。
 *   也就是说：这条 CDN 的正确策略是「只走 Chromium，别拉 Node 帮手」。
 *   但固定 1200ms 的 hedge 延迟会在每次请求时都拉起一个 Node 请求，
 *   白白让 CDN 请求量翻倍 —— 这正是把站点打进限流的元凶。
 */
export function noteChromiumLatency(host, ms) {
  const st = trustState(host);
  if (!st) return;
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return;
  // 只统计「快」的样本：慢样本多是限流期的，混进来会把画像拉高
  if (v > 3000) return;
  st.speedSum += v;
  st.speedCount += 1;
}

/** 这个 host 的 Chromium 通道典型响应时长（毫秒；没有样本时返回 -1） */
export function chromiumMedianLatency(host) {
  const st = trustState(host);
  if (!st || !st.speedCount) return -1;
  return Math.round(st.speedSum / st.speedCount);
}

/**
 * 按 host 的 Chromium 速度画像，给出该用的 hedge 延迟。
 *
 * 为什么（实测 2026-11-22 晚）：
 *   - Chromium 在这个 host 上很快（典型 < 300ms）→ 用**大**延迟，
 *     让 Chromium 独自完成，几乎不拉 Node，请求量不翻倍。
 *   - Chromium 慢或出过问题 → 用**小**延迟，尽快让 Node 兜底顶上。
 *
 * 返回值是「等多久才拉起 Node 通道」。
 */
export function chromiumHedgeMs(host, baseMs = 1200, fastMs = 1200, slowMs = 300) {
  const med = chromiumMedianLatency(host);
  // 没有样本 → 用「慢」那一档（大方一点）。
  // 理由：实测两个真实 CDN（hhls.jfly.xyz / cdnawsgoogle.456311.xyz）
  // 上 Chromium 都是**又快又稳**的主通道（5-23ms），
  // 而 Node 通道要么慢（2-7 秒）要么直接挂死。
  // 第一个分片就贸然拉 Node 帮手，等于一开始就往 CDN 上打双倍请求量 ——
  // 实测这正是把站点打进限流的元凶。所以宁可多等一会儿 Chromium。
  if (med < 0) return slowMs;
  if (med <= 300) return fastMs; // Chromium 很快 → 多给它时间，别急着叫 Node
  if (med >= 1000) return slowMs; // Chromium 慢 → 早点叫 Node
  return baseMs;
}

/** 这个 host 的 Chromium 通道是否已经出过问题（出过 → 值得开竞速兜底） */
export function chromiumLooksUnreliable(host) {
  const st = trustState(host);
  return !!st && st.fails > 0;
}

/** 这个 host 的 Chromium 通道是否处于熔断期（是 → 只走 Node 通道） */
export function chromiumCircuitOpen(host, now = Date.now()) {
  const st = trustState(host);
  if (!st) return false;
  if (st.openUntil && st.openUntil <= now) {
    st.openUntil = 0; // 冷却结束，放行 Chromium
    st.fails = 0;
    st.consecutive = 0;
    return false;
  }
  return !!st.openUntil && st.openUntil > now;
}

/** 清空通道可信度记录（自检 / 测试用） */
export function resetChannelTrust() {
  channelTrust.clear();
}

/**
 * 每 host 独立的自适应并发闸门（AIMD：加性增、乘性减）。
 *
 * 为什么固定并发不行（实测 2026-11-22，hhls.jfly.xyz / Cloudflare LAX 边缘）：
 *   并发 1 → 每片中位 1935ms，12 片总耗时 26.5s（跨太平洋单连接被 CDN 限速）
 *   并发 2 → 每片中位 9ms，12 片总耗时 58ms（多连接把 RTT 摊平，差 456 倍）
 *   并发 6 → 每片中位 22ms，但跑全量 103 片时把 Chromium 网络服务打崩
 *   → 固定值两头都不讨好：低了慢得离谱，高了会把 Chromium 网络服务打崩。
 *
 * 所以做成「每个 host 一条独立额度」：
 *   - 起点 2（实测并发 2 已经是最优点，起点 1 会慢 400 倍）
 *   - 连续成功 growAfter 次 → +1（上限 max），健康 host 自动爬到满速
 *   - 一次传输层失败 → 折半（下限 min），出问题的 host 立刻退到安全档
 *   - 失败只统计「传输层」失败（非媒体响应、解密失败这类内容问题不惩罚并发）
 *
 * 与固定版的关键差别：额度是 per-host 的。不同 CDN 互不影响，
 * 一个 host 被打崩时不会把其它 host 的速度一起拖下水。
 *
 * 另外加了两件事（实测 2026-11-22 晚间，hhls.jfly.xyz 全量 103 片）：
 *   1) 速率节流（minIntervalMs）：该 host 一旦开始失败，就在请求之间插入间隔。
 *      实测「前 14 片 4-6ms → 第 15 片起挂起 271 秒」是 CDN 边缘速率配额
 *      被瞬间打满的典型表现；继续加并发只会更快撞墙。
 *   2) 退避熔断（tripCount / cooldownMs）：连续失败到阈值就整体暂停该 host，
 *      期间一个请求都不发，等冷却过去再恢复。
 *      注意这跟「换 Node 通道」是两回事：CDN 限流是 host 级的，
 *      换通道照样被限 —— 换通道只对「Chromium 专属故障」有效。
 */
export function createHostGate(opts = {}) {
  const min = Math.max(1, Number(opts.min) || 2);
  const max = Math.max(min, Number(opts.max) || 4);
  const initial = Math.min(max, Math.max(min, Number(opts.initial) || 2));
  const growAfter = Math.max(1, Number(opts.growAfter) || 4);
  // 节流与熔断参数
  const minIntervalMs = Math.max(0, Number(opts.minIntervalMs) || 0);
  /**
   * 成功时也保留的最小请求间隔（毫秒）。
   *
   * 为什么需要（实测 2026-11-22 深夜，hhls.jfly.xyz）：
   *   那条 CDN 的限流是**累积型**的 —— 前 20 片飞快（5-23ms），
   *   之后突然全挂（配额打满）。也就是说：请求速率越高，撞墙来得越早。
   *   原实现里 `noteSuccess` 会把 intervalMs 归零，等于「越成功越快」，
   *   正好加速撞墙。实测开着自适应 hedge 时前 20 片零失败，
   *   但额度爬到 4 之后立刻开始限流。
   *
   * 所以健康状态也要保底一个间隔（默认 0 = 关闭，由调用方按 host 决定）。
   */
  const baseIntervalMs = Math.max(0, Number(opts.baseIntervalMs) || 0);
  const tripCount = Math.max(1, Number(opts.tripCount) || 3);
  const cooldownMs = Math.max(100, Number(opts.cooldownMs) || 30000);
  const states = new Map();

  const stateOf = (host) => {
    const key = String(host || "").toLowerCase();
    let st = states.get(key);
    if (!st) {
      st = {
        active: 0,
        waiters: [],
        limit: initial,
        streak: 0,
        success: 0,
        failure: 0,
        consecutive: 0,
        // 熔断到什么时候（0 = 未熔断）
        openUntil: 0,
        // 连续熔断次数：冷却时间按它指数增长（CDN 限流窗口通常比想象的长）
        tripCount: 0,
        // 半开：冷却结束后只放 1 个请求试探，成功才全面恢复
        halfOpen: false,
        halfOpenSlotTaken: false,
        // 最近一次请求的发起时刻，用于节流
        lastStartAt: 0,
        // 该 host 当前生效的请求间隔（失败后加大，成功后归零）
        intervalMs: 0,
      };
      states.set(key, st);
    }
    return st;
  };

  /**
   * 唤醒排队者。
   * 注意这里**不**替等待者预占名额：它只负责「叫醒」，由等待者自己醒来后
   * 重新检查额度并占位。两处都占位会重复计数（active 被算两次），
   * 结果是并发度被悄悄压低一半。
   */
  const drain = (st) => {
    // 半开期只放 1 个请求在途：试探没出结果前不能再放第二个出去，
    // 否则「试探」本身又变成了并发冲击。
    if (st.halfOpen && st.halfOpenSlotTaken) return;
    while (st.waiters.length && st.active < st.limit) {
      const next = st.waiters.shift();
      next(); // 醒来后重新检查状态并自行占位
    }
  };

  /** 熔断期：等到冷却结束才继续 */
  const waitForCooldown = (st) => {
    // openUntil === 0 表示「从未熔断」，直接放行。
    // 不能用「冷却已过」来判定：那会让所有 host 一开始就进入半开状态。
    if (!st.openUntil) return Promise.resolve();
    const wait = st.openUntil - Date.now();
    if (wait > 0) return new Promise((resolve) => setTimeout(resolve, wait));
    // 冷却结束 → 进入半开：只放 1 个请求试探。
    // 这一步是「惊群」与「雪崩」的分界线：
    //   冷却一到就放开 6 路并发 → 6 个请求同时打过去 → CDN 再次限流 → 再次熔断，
    //   永远出不来（实测 hhls.jfly.xyz：冷却 30s 后所有等待者一起冲出去，
    //   立刻又被限流，分片 15 之后全灭）。
    //   半开只放 1 个：成功就恢复，失败就重新熔断并把冷却时间翻倍。
    // 多个 acquire 同时到达时只做一次状态切换，否则 halfOpenSlotTaken 会被
    // 反复重置回 false，第二个请求也会被放出去。
    if (!st.halfOpen) {
      st.halfOpen = true;
      st.halfOpenSlotTaken = false;
      st.consecutive = 0;
    }
    st.openUntil = 0;
    return Promise.resolve();
  };

  /** 节流：保证两次请求发起的间隔不小于该 host 当前的 intervalMs */
  const waitForInterval = (st) => {
    // 半开期只有 1 个请求在途，本来就是串行的，不需要再叠加节流间隔
    // （否则「冷却 30s + 节流 1.2s」叠加，恢复时间被拖长一倍）。
    if (st.halfOpen) return Promise.resolve();
    // 生效间隔 = 失败后加大的间隔 与 健康时的保底间隔 取大者
    const gap = Math.max(st.intervalMs, baseIntervalMs);
    if (gap <= 0) return Promise.resolve();
    const wait = st.lastStartAt + gap - Date.now();
    if (wait <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, wait));
  };

  return {
    /**
     * 占用一个名额：先等熔断冷却，再等节流间隔，最后才拿并发名额。
     * 拿到名额时写 lastStartAt，让节流间隔按「请求发起时刻」计算。
     *
     * 用循环而不是一次性判断：等待者被唤醒后必须**重新检查**状态。
     * 否则会出现这种越狱：探测请求失败 → noteFailure 又开了一次 30s 熔断 →
     * 但它的 release() 触发的 drain 把排队者直接放行了，它们根本不知道
     * 熔断刚刚重新打开，于是所有等待者同时冲出去 → 再次被限流（惊群）。
     * 循环保证每个等待者醒来后都重新过一遍冷却 / 半开判定。
     */
    async acquire(host) {
      const st = stateOf(host);
      for (;;) {
        await waitForCooldown(st);
        // 半开判定必须与「占位」之间没有任何 await：
        // 否则多个并发 acquire 会在同一个 tick 里全部通过判定，
        // 「只放 1 个试探」就失效了（实测会同时放 2 个出去 → 又是并发冲击）。
        if (st.halfOpen) {
          if (st.halfOpenSlotTaken) {
            await new Promise((resolve) => st.waiters.push(resolve));
            continue; // 醒来后重新检查状态
          }
          st.halfOpenSlotTaken = true;
        }
        await waitForInterval(st);
        if (st.active < st.limit) {
          st.active += 1;
          st.lastStartAt = Date.now();
          return;
        }
        await new Promise((resolve) => st.waiters.push(resolve));
      }
    },
    /** 归还名额，并唤醒排队者 */
    release(host) {
      const st = stateOf(host);
      st.active = Math.max(0, st.active - 1);
      drain(st);
    },
    /** 本片成功：连续成功够多就把额度加 1（加性增） */
    noteSuccess(host) {
      const st = stateOf(host);
      st.success += 1;
      st.streak += 1;
      st.consecutive = 0;
      // 半开试探成功 → 全面恢复：限速归零、熔断计数清零、并发额度拉回起点
      if (st.halfOpen) {
        st.halfOpen = false;
        st.halfOpenSlotTaken = false;
        st.tripCount = 0;
        st.intervalMs = 0;
        st.limit = initial;
        drain(st);
        return;
      }
      // 健康了就恢复满速：节流间隔归零，熔断解除
      st.intervalMs = 0;
      if (st.openUntil && st.openUntil <= Date.now()) st.openUntil = 0;
      // AIMD 加档，但对「曾经失败过的 host」要保守：
      //   实测（2026-11-22 深夜，hhls.jfly.xyz）那条 CDN 的限流是**累积型**的 ——
      //   前 20 片飞快，额度爬到 4 之后立刻开始限流。
      //   也就是说「连续成功」不代表可以加速，**请求速率**才是撞墙的主因。
      //   所以：这个 host 只要失败过一次，加档门槛翻倍（更保守），
      //   并且加档后要留一段冷却，别一口气冲到顶。
      const growNeed = st.failure > 0 ? growAfter * 2 : growAfter;
      if (st.streak >= growNeed && st.limit < max) {
        st.limit += 1;
        st.streak = 0;
        // 加档后主动放慢一点：并发多了就得让请求间隔跟上，
        // 否则「并发 ↑ + 间隔 0」= 速率飙升 = 更快撞限流墙
        if (baseIntervalMs > 0) st.intervalMs = Math.max(st.intervalMs, baseIntervalMs);
        drain(st);
      }
    },
    /** 本片传输层失败：额度折半（乘性减），并进入节流 / 熔断计数 */
    noteFailure(host) {
      const st = stateOf(host);
      st.failure += 1;
      st.streak = 0;
      st.consecutive += 1;
      const next = Math.max(min, Math.floor(st.limit / 2));
      if (next !== st.limit) st.limit = next;
      // 失败了就放慢这个 host 的请求节奏（CDN 限流的正解是少发请求，不是多发）
      st.intervalMs = st.intervalMs ? Math.min(2000, st.intervalMs * 2) : minIntervalMs || 300;
      // 半开试探失败 → 还没恢复，重新熔断，冷却时间翻倍
      if (st.halfOpen) {
        st.halfOpen = false;
        st.halfOpenSlotTaken = false;
        st.tripCount += 1;
        st.openUntil = Date.now() + Math.min(300000, cooldownMs * 2 ** (st.tripCount - 1));
        st.consecutive = 0;
        return;
      }
      // 连续失败到阈值 → 整体熔断该 host，等冷却过去再试
      if (st.consecutive >= tripCount) {
        st.tripCount += 1;
        st.openUntil = Date.now() + Math.min(300000, cooldownMs * 2 ** (st.tripCount - 1));
        st.consecutive = 0;
      }
    },
    /** 当前额度（测试 / 日志用） */
    limitOf(host) {
      return stateOf(host).limit;
    },
    /** 该 host 是否处于熔断期 */
    isTripped(host) {
      const st = stateOf(host);
      return !!st.openUntil && st.openUntil > Date.now();
    },
    /** 快照（测试 / 日志用） */
    stats() {
      const now = Date.now();
      return [...states.entries()].map(([host, st]) => ({
        host,
        limit: st.limit,
        active: st.active,
        waiting: st.waiters.length,
        success: st.success,
        failure: st.failure,
        consecutive: st.consecutive,
        tripped: !!st.openUntil && st.openUntil > now,
        // 熔断还剩多久（毫秒）——给界面提示用
        trippedInMs: st.openUntil > now ? st.openUntil - now : 0,
        intervalMs: st.intervalMs,
      }));
    },
    /** 清空（测试用） */
    reset() {
      states.clear();
    },
  };
}

/**
 * 双通道竞速（hedged request）：Chromium 优先，Node https 并行兜底，谁先成功用谁。
 *
 * 为什么需要（实测，2026-11-22）：
 *   同一个分片，Chromium 通道命中时只要 4-48ms；Node https 要 0.9-42s（CDN 边缘节点质量参差）。
 *   而 Chromium 偶尔会「挂住」——实测 ja7play 的 CDN（hhls.jfly.xyz）在应用里挂满 20s 才被超时掐断。
 *   串行写法是「等 Chromium 超时(20s) → 再走 Node(≤15s)」，单片最坏 35s，
 *   240 片就是几十分钟，界面一直停在「0 B 已下载 · 等待响应 Ns」。
 *   改成竞速后：Chromium 挂起时 Node 已经在跑，单片耗时 = max(两边) ≈ Node 的时间。
 *
 * 语义：
 *   - Chromium 先跑；hedgeMs 内没有结果就并行拉起 Node（两个通道可能同时在途）。
 *   - Chromium 明确失败（被拦 / HTTP 错误）时立刻拉起 Node，不等 hedge 延迟。
 *   - Chromium 已经出结果时不再拉起 Node（避免无谓的双倍请求量）。
 *   - 两边都失败时抛 Chromium 的错误（信息更贴近根因）。
 */
export async function raceWithHedge({
  chromium,
  node,
  hedgeMs = 1200,
  retryOnChromiumError = null,
} = {}) {
  if (typeof chromium !== "function" && !chromium?.then) {
    throw new TypeError("raceWithHedge 需要 chromium Promise");
  }
  if (typeof node !== "function") throw new TypeError("raceWithHedge 需要 node 工厂函数");
  const chromiumPromise = Promise.resolve(typeof chromium === "function" ? chromium() : chromium);
  let nodeTask = null;
  let chromiumSettled = false;
  const startNode = () => {
    if (!nodeTask) {
      nodeTask = Promise.resolve().then(() => node());
      nodeTask.catch(() => {});
    }
    return nodeTask;
  };
  const chromiumResult = chromiumPromise.then(
    (v) => {
      chromiumSettled = true;
      return { ok: true, v, from: "chromium" };
    },
    (e) => {
      chromiumSettled = true;
      return { ok: false, e, from: "chromium" };
    },
  );
  const nodeResult = (async () => {
    await new Promise((r) => setTimeout(r, Math.max(0, Number(hedgeMs) || 0)));
    if (chromiumSettled)
      return {
        ok: false,
        e: new Error("Chromium 已有结果，不启用 Node 通道"),
        from: "node-skipped",
      };
    try {
      return { ok: true, v: await startNode(), from: "node" };
    } catch (e) {
      return { ok: false, e, from: "node" };
    }
  })();

  const first = await Promise.race([chromiumResult, nodeResult]);
  if (first.ok) return first;
  if (first.from === "chromium") {
    // Chromium 明确失败：只有「值得换通道再试」的失败才拉起 Node。
    // HTTP 4xx/5xx 是确定性答案（地址不存在 / 签名过期 / 被拒），换通道也是同样结果，
    // 不该白白发一次请求，更不该把原始错误换掉。
    const worth = typeof retryOnChromiumError === "function" ? retryOnChromiumError(first.e) : true;
    if (!worth) throw first.e;
    try {
      return { ok: true, v: await startNode(), from: "node" };
    } catch (nodeErr) {
      throw bothChannelsFailed(first.e, nodeErr);
    }
  }
  // Node（hedge 那一路）先失败：等 Chromium 的最终结果，它可能只是慢、并没有坏
  const other = await chromiumResult;
  if (other.ok) return other;
  throw bothChannelsFailed(other.e, first.e);
}

/**
 * 两个通道都失败时的合并错误。
 *
 * 为什么合并（实测 2026-11-22 晚，hhls.jfly.xyz）：
 *   原实现只抛 Chromium 的错误，于是日志里满屏都是「Chromium 通道超时（20000ms）」，
 *   看起来像 Node 通道压根没参与。实际上 Node 也在跑、也超时了 ——
 *   但排查时会被误导到「Chromium 网络服务坏了」这个错误方向上。
 *   合并后能一眼看出是「CDN 侧限流 / 两边都挂」，而不是「某个通道的 bug」。
 *
 * Chromium 的原始文案保留在最前面：上层有断言依赖它（自检里 HTTP 404 的原样透传）。
 */
function bothChannelsFailed(chromiumErr, nodeErr) {
  const cMsg = String((chromiumErr && (chromiumErr.message || chromiumErr)) || "未知错误");
  const nMsg = String((nodeErr && (nodeErr.message || nodeErr)) || "未知错误");
  if (cMsg === nMsg) return chromiumErr instanceof Error ? chromiumErr : new Error(cMsg);
  const err = new Error(`${cMsg}（Node 通道同样失败：${nMsg}）`);
  err.chromiumError = chromiumErr;
  err.nodeError = nodeErr;
  // 保留原始状态码等结构化字段，避免上层丢失诊断信息
  for (const src of [chromiumErr, nodeErr]) {
    if (!src || typeof src !== "object") continue;
    for (const k of ["status", "contentType", "stage", "nonRetryable", "hardTimeout"]) {
      if (src[k] !== undefined && err[k] === undefined) err[k] = src[k];
    }
  }
  return err;
}
