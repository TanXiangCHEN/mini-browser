/**
 * 本机代理自动发现与验证（纯逻辑模块，不 import electron）。
 *
 * 边界（重要）：
 * - 只探测本机回环地址（127.0.0.1 / ::1）上的常见代理端口，不扫描局域网或外网；
 * - 不内置、不提供任何代理服务或网络通道，只验证使用者自己已经启动的代理端点；
 * - 验证方式是让代理对目标域名发起 CONNECT / SOCKS5 连接并完成 TLS 握手，
 *   因此 DNS 污染、SNI 阻断、需要认证的代理都会被如实判为不可用；
 * - 仅用于链路可达性探测，不改变浏览器自身的证书校验策略。
 */
import net from "node:net";
import tls from "node:tls";
import { normalizeHost, normalizeHosts, parseProxyUrl } from "./pac.mjs";

/** 常见本机代理端口；只作为探测候选，不代表任何内置服务 */
export const DEFAULT_PROBE_PORTS = Object.freeze([
  7890, 7891, 7892, 1080, 1081, 1087, 10808, 10809, 8080, 8118, 8888, 33210,
]);

export const LOOPBACK_HOSTS = Object.freeze(["127.0.0.1", "::1"]);

const AUTH_REQUIRED = "代理需要认证，暂不支持自动配置，请在设置中手动填写";

function messageOf(err) {
  if (err?.autoProxyAuth) return AUTH_REQUIRED;
  return String(err?.message || err || "未知错误").slice(0, 200);
}

function authError() {
  const e = new Error(AUTH_REQUIRED);
  e.autoProxyAuth = true;
  return e;
}

/** 给 socket 包一个可保留余量的读取器：TLS 握手前不能丢掉多读的字节 */
function createReader(socket) {
  let buf = Buffer.alloc(0);
  let pending = null;
  let ended = null;

  const fail = (err) => {
    ended = err;
    if (pending) {
      const p = pending;
      pending = null;
      clearTimeout(p.timer);
      p.reject(err);
    }
  };
  socket.on("error", fail);
  socket.on("close", () => fail(new Error("连接已关闭")));

  const flushExact = () => {
    if (!pending || buf.length < pending.n) return;
    const value = buf.subarray(0, pending.n);
    buf = buf.subarray(pending.n);
    const p = pending;
    pending = null;
    clearTimeout(p.timer);
    p.resolve(value);
  };
  const flushAny = () => {
    if (!pending || !buf.length) return;
    const value = buf;
    buf = Buffer.alloc(0);
    const p = pending;
    pending = null;
    clearTimeout(p.timer);
    p.resolve(value);
  };

  const wait = (n, timeoutMs, any) =>
    new Promise((resolve, reject) => {
      if (ended) return reject(ended);
      const p = {
        n,
        any,
        resolve,
        reject,
        timer: setTimeout(() => {
          pending = null;
          reject(new Error("代理响应超时"));
        }, timeoutMs),
      };
      pending = p;
      if (any) flushAny();
      else flushExact();
    });

  const onData = (chunk) => {
    buf = Buffer.concat([buf, Buffer.from(chunk)]);
    if (pending?.any) flushAny();
    else flushExact();
  };
  socket.on("data", onData);

  return {
    /** 隧道建好后交还给 TLS：避免读取器继续吞掉握手数据 */
    stop: () => socket.off("data", onData),
    read: (n, timeoutMs) => wait(n, timeoutMs, false),
    readAny: (timeoutMs) => wait(1, timeoutMs, true),
    async readUntil(marker, timeoutMs, limit = 16 * 1024) {
      let text = "";
      while (!text.includes(marker)) {
        const chunk = await this.readAny(timeoutMs);
        text += chunk.toString("latin1");
        if (text.length > limit) throw new Error("代理响应过长");
      }
      return text.slice(0, text.indexOf(marker) + marker.length);
    },
  };
}

function connectSocket(netImpl, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = netImpl.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy?.();
      reject(new Error("连接代理超时"));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function httpTunnel(reader, socket, targetHost, targetPort, timeoutMs) {
  socket.write(
    `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
      `Host: ${targetHost}:${targetPort}\r\n` +
      "Proxy-Connection: Keep-Alive\r\n\r\n",
  );
  const head = await reader.readUntil("\r\n\r\n", timeoutMs);
  const status = Number(/^HTTP\/1\.[01]\s+(\d{3})/.exec(head)?.[1] || 0);
  if (status === 407) throw authError();
  if (status !== 200) throw new Error(`HTTP 代理拒绝 CONNECT：${status || "无响应"}`);
}

async function socks5Tunnel(reader, socket, targetHost, targetPort, timeoutMs) {
  socket.write(Buffer.from([0x05, 0x01, 0x00]));
  const method = await reader.read(2, timeoutMs);
  if (method[0] !== 0x05) throw new Error("不是 SOCKS5 代理");
  if (method[1] === 0x02) throw authError();
  if (method[1] !== 0x00) throw new Error(`SOCKS5 认证方式不支持：${method[1]}`);

  const hostBuf = Buffer.from(targetHost, "ascii");
  socket.write(
    Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
      hostBuf,
      Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]),
    ]),
  );
  const head = await reader.read(4, timeoutMs);
  if (head[1] !== 0x00) throw new Error(`SOCKS5 连接失败：${head[1]}`);
  const atyp = head[3];
  let addrLen = 0;
  if (atyp === 0x01) addrLen = 4;
  else if (atyp === 0x04) addrLen = 16;
  else if (atyp === 0x03) addrLen = (await reader.read(1, timeoutMs))[0];
  else throw new Error(`SOCKS5 地址类型不支持：${atyp}`);
  await reader.read(addrLen + 2, timeoutMs);
}

function verifyTls(tlsImpl, socket, servername, timeoutMs) {
  return new Promise((resolve, reject) => {
    let secure;
    const timer = setTimeout(() => {
      try {
        secure?.destroy?.();
      } catch {}
      reject(new Error("TLS 握手超时"));
    }, timeoutMs);
    try {
      // 只判断链路是否可达；浏览器自身的证书校验不在这里放行。
      secure = tlsImpl.connect({ socket, servername, rejectUnauthorized: false });
      secure.once("secureConnect", () => {
        clearTimeout(timer);
        resolve();
      });
      secure.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

export function createAutoProxyDiscovery({
  netImpl = net,
  tlsImpl = tls,
  ports = DEFAULT_PROBE_PORTS,
  hosts = LOOPBACK_HOSTS,
  timeoutMs = 1200,
  concurrency = 6,
  now = () => Date.now(),
  env = process.env,
} = {}) {
  async function verifyCandidate({ url, targetHost, targetPort = 443 }) {
    const started = now();
    const parsed = parseProxyUrl(url);
    if (!parsed.ok) return { ok: false, url, error: parsed.error };
    const scheme = parsed.scheme.startsWith("socks")
      ? parsed.scheme === "socks4"
        ? "socks4"
        : "socks5"
      : parsed.scheme;
    if (scheme === "socks4") return { ok: false, url, error: "不支持 SOCKS4 自动探测" };
    const [host, portRaw] = parsed.hostPort.split(":");
    const port = Number(portRaw);
    let socket = null;
    try {
      socket = await connectSocket(netImpl, host, port, timeoutMs);
      const reader = createReader(socket);
      if (scheme === "http") await httpTunnel(reader, socket, targetHost, targetPort, timeoutMs);
      else await socks5Tunnel(reader, socket, targetHost, targetPort, timeoutMs);
      reader.stop();
      await verifyTls(tlsImpl, socket, targetHost, timeoutMs);
      return {
        ok: true,
        url: `${scheme}://${host}:${port}`,
        scheme,
        hostPort: parsed.hostPort,
        latencyMs: Math.max(0, now() - started),
      };
    } catch (err) {
      return { ok: false, url, error: messageOf(err), authRequired: !!err?.autoProxyAuth };
    } finally {
      try {
        socket?.destroy?.();
      } catch {}
    }
  }

  function candidateUrls({ preferred, envProxy }) {
    const urls = [];
    const add = (raw) => {
      const value = String(raw || "").trim();
      if (!value) return;
      const parsed = parseProxyUrl(value);
      if (parsed.ok && !urls.includes(`${parsed.scheme}://${parsed.hostPort}`))
        urls.push(`${parsed.scheme}://${parsed.hostPort}`);
    };
    add(preferred);
    add(envProxy);
    add(env.OMNIBOX_PROXY || env.HTTPS_PROXY || env.HTTP_PROXY);
    for (const h of hosts) {
      for (const p of ports) {
        add(`http://${h}:${p}`);
        add(`socks5://${h}:${p}`);
      }
    }
    return urls;
  }

  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        out[i] = await fn(items[i], i);
      }
    });
    await Promise.all(workers);
    return out;
  }

  async function discover({ target, preferred = "", envProxy = "", targetPort = 443 } = {}) {
    const targetHost = normalizeHost(target);
    if (!targetHost) return { ok: false, error: "目标域名无效", candidates: [], scanned: 0 };
    const urls = candidateUrls({ preferred, envProxy });
    const results = await mapLimit(urls, concurrency, (url) =>
      verifyCandidate({ url, targetHost, targetPort }),
    );
    const candidates = results.filter((r) => r.ok).sort((a, b) => a.latencyMs - b.latencyMs);
    return {
      ok: candidates.length > 0,
      targetHost,
      candidates,
      scanned: urls.length,
      authRequired: results.some((r) => r.authRequired),
    };
  }

  return { discover, verifyCandidate };
}

/** 把自动发现接到既有代理状态与 applyProxy 上；不增加任何 IPC 通道 */
export function createAutoProxyController({
  discovery,
  stateStore,
  applyProxy,
  log = () => {},
  now = () => Date.now(),
} = {}) {
  let lastResult = null;

  async function run({
    target,
    extraHosts,
    enabled = false,
    persist = true,
    split = true,
    preferred = "",
    envProxy = "",
  } = {}) {
    const saved = stateStore.readAutoProxy();
    const targetHost = normalizeHost(target) || normalizeHost(saved.target);
    if (!targetHost) {
      lastResult = { ok: false, error: "请先填写要自动配置的目标域名" };
      return lastResult;
    }
    const found = await discovery.discover({ target: targetHost, preferred, envProxy });
    if (!found.ok) {
      lastResult = {
        ok: false,
        error:
          found.error || `未发现能访问 ${targetHost} 的本机代理（扫描 ${found.scanned} 个端点）`,
        targetHost,
        scanned: found.scanned,
        authRequired: !!found.authRequired,
      };
      log(`[auto-proxy] 未找到可用代理：${targetHost}`);
      return lastResult;
    }
    const best = found.candidates[0];
    const rawExtra = Array.isArray(extraHosts)
      ? extraHosts
      : typeof extraHosts === "string"
        ? extraHosts.split(/[,;\s]+/)
        : [];
    const hosts = normalizeHosts([
      ...stateStore.readExtraHosts(),
      ...rawExtra,
      targetHost,
      "holymolly.ai",
    ]);
    stateStore.writeExtraHosts(hosts);
    stateStore.writeProxySetting(best.url);
    if (persist) {
      stateStore.writeAutoProxy({
        enabled: enabled === true,
        target: targetHost,
        proxyUrl: best.url,
        lastGoodAt: now(),
      });
    }
    const applied = await applyProxy(best.url, split !== false);
    lastResult = {
      ok: applied.mode !== "error",
      proxyUrl: best.url,
      targetHost,
      candidateCount: found.candidates.length,
      latencyMs: best.latencyMs,
      extraHosts: hosts,
      hostCount: hosts.length,
      split: split !== false,
      auto: stateStore.readAutoProxy(),
      error: applied.mode === "error" ? applied.error : "",
    };
    log(`[auto-proxy] 已应用 ${best.url} · ${targetHost} · ${best.latencyMs}ms`);
    return lastResult;
  }

  async function restoreOnStart() {
    const cfg = stateStore.readAutoProxy();
    if (!cfg.enabled) return null;
    return run({
      target: cfg.target,
      enabled: true,
      persist: false,
      preferred: cfg.proxyUrl,
      split: true,
    });
  }

  function status() {
    return { ...stateStore.readAutoProxy(), lastResult };
  }

  return { run, restoreOnStart, status };
}
