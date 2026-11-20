/**
 * 内置翻译端点（LibreTranslate 风格，仅本机）。
 *
 * 安全边界：
 *  - 只 listen 127.0.0.1，动态端口，不写死端口也不监听 0.0.0.0；
 *  - Host 白名单（防 DNS rebinding），只接受本机回环 Host；
 *  - 每次启动一个随机 token，POST /translate 必须带 token（query 或 X-MB-Token）；
 *    GET /health 与 /help 只读状态，不需要 token，也不回显 token / 上游密钥；
 *  - 请求体 64KB、单条文本 8000 字、并发 8 上限，超限直接拒绝；
 *  - 不记录、不落盘任何请求正文。
 *
 * 端点「待命」不等于「启用」：浏览器只有在 builtin=true 时才会把页面文本送进来，
 * 默认配置下整页翻译仍然是完全离线、零请求（见 engine.mjs）。
 */
import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

const MAX_BODY = 64 * 1024;
const MAX_Q = 8000;
const MAX_INFLIGHT = 8;
const HOST = "127.0.0.1";

export function newEndpointToken() {
  return randomBytes(24).toString("hex");
}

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

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      // 超限后继续把请求体读完，才能正常回 413；直接 destroy 会让客户端只看到断连
      if (size > MAX_BODY) {
        tooLarge = true;
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on("end", () => {
      if (tooLarge) return reject(new Error("请求体过大"));
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * 启动端点。translator = createTranslator(...)；getState 返回可公开的 UI 状态。
 * 返回 { port, url, urlWithToken, token, close }。
 */
export function createTranslateServer({
  translator,
  getState = () => ({}),
  token = newEndpointToken(),
  port = 0,
  maxInflight = MAX_INFLIGHT,
  logger = () => {},
} = {}) {
  if (!translator || typeof translator.translate !== "function") {
    throw new Error("translate-server: 缺少 translator");
  }
  let inflight = 0;
  let closed = false;

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || "/", `http://${HOST}`);
      const actualPort = server.address()?.port;
      const allowedHosts = new Set([
        `${HOST}:${actualPort}`,
        `localhost:${actualPort}`,
        `[::1]:${actualPort}`,
        `::1:${actualPort}`,
      ]);
      if (!allowedHosts.has(String(req.headers.host || ""))) {
        send(res, 403, { ok: false, error: "只允许本机回环 Host 访问" });
        return;
      }
      if (req.method === "GET" && u.pathname === "/health") {
        send(res, 200, {
          ok: true,
          service: "omnibox-translate",
          ...(translator.mode?.() || {}),
          ...(getState() || {}),
        });
        return;
      }
      if (req.method === "GET" && u.pathname === "/help") {
        send(res, 200, {
          ok: true,
          service: "Mini Browser 内置翻译端点",
          listen: `${HOST}:${actualPort}`,
          note: "POST 需要 token（?token= 或 X-MB-Token 头）；token 在设置 → 翻译里复制，每次启动更换。",
          endpoints: {
            "GET /health": "端点状态（无需 token）",
            "GET /help": "本说明（无需 token）",
            "POST /translate": "翻译文本（需要 token）",
          },
          request: { q: "要翻译的文本", source: "auto", target: "zh", format: "text" },
          response: {
            translatedText: "译文",
            engine: "local-dictionary | libre | openai",
            partial: false,
          },
          example: `curl -X POST "http://${HOST}:${actualPort}/translate?token=YOUR_TOKEN" -H "Content-Type: application/json" -d "{\\"q\\":\\"Open settings\\",\\"source\\":\\"auto\\",\\"target\\":\\"zh\\"}"`,
          privacy: "未配置上游时完全离线；配置上游后文本会发往你填写的地址。不记录请求正文。",
        });
        return;
      }
      if (req.method !== "POST" || u.pathname !== "/translate") {
        send(res, 404, { ok: false, error: "未知接口；见 GET /help" });
        return;
      }
      const supplied = u.searchParams.get("token") || req.headers["x-mb-token"] || "";
      if (!tokenEquals(supplied, token)) {
        send(res, 401, { ok: false, error: "token 无效；请在设置 → 翻译复制最新端点地址" });
        return;
      }
      if (inflight >= maxInflight) {
        send(res, 429, { ok: false, error: "端点正忙，请稍后重试" });
        return;
      }
      inflight += 1;
      try {
        const body = await readBody(req);
        const q = String(body.q ?? body.text ?? "");
        if (!q.trim()) {
          send(res, 400, { ok: false, error: "缺少 q（要翻译的文本）" });
          return;
        }
        if (q.length > MAX_Q) {
          send(res, 413, { ok: false, error: `单条文本超过 ${MAX_Q} 字上限` });
          return;
        }
        const r = await translator.translate(q, body.source, body.target);
        send(res, 200, {
          translatedText: r.text,
          engine: r.engine,
          partial: !!r.partial,
          external: !!r.external,
          ...(r.endpointHost ? { endpointHost: r.endpointHost } : {}),
          ...(r.hits !== undefined ? { hits: r.hits, total: r.total } : {}),
        });
      } finally {
        inflight -= 1;
      }
    } catch (err) {
      const msg = err?.message || "端点处理失败";
      const status = /请求体过大|超过 \d+ 字上限/.test(msg)
        ? 413
        : /请求体不是合法 JSON/.test(msg)
          ? 400
          : 502;
      if (!res.headersSent) send(res, status, { ok: false, error: msg });
      else if (!res.writableEnded) res.end();
    }
  });

  server.headersTimeout = 10000;
  server.requestTimeout = 30000;

  return new Promise((resolve, reject) => {
    const onError = (err) => {
      logger(`[translate] 端点启动失败：${err.message}`);
      reject(err);
    };
    server.once("error", onError);
    server.listen(port, HOST, () => {
      server.removeListener("error", onError);
      const actual = server.address().port;
      const url = `http://${HOST}:${actual}/translate`;
      resolve({
        port: actual,
        url,
        urlWithToken: `${url}?token=${token}`,
        token,
        healthUrl: `http://${HOST}:${actual}/health`,
        close: () =>
          new Promise((done) => {
            if (closed) return done();
            closed = true;
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
      logger(`[translate] 内置端点已就绪 · ${HOST}:${actual}（仅本机，POST 需 token）`);
    });
  });
}
