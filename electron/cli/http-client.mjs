/**
 * CLI-Anything · 回环 HTTP JSON 客户端（P4）
 *
 * 为什么用 node:http 而不是全局 fetch：桥只监听回环，外部 AI 的机器可能挂了
 * HTTP_PROXY；Node 各版本 / 运行时的 fetch 对代理环境变量的处理并不一致，
 * 用 node:http 显式直连 127.0.0.1 可让连接行为确定、可预测。
 * 不引入 undici 之类的外部依赖，安装版也能直接用。
 *
 * 纯函数式：每次请求新建连接，不持有状态，便于自检。
 */
import http from "node:http";

/** 把 {status, data} 解包；非 2xx 抛出带 code/msg/paused 的结构化错误 */
function unwrap(status, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 200) };
  }
  if (status < 200 || status >= 300) {
    const err = new Error(data?.msg || data?.error || "HTTP " + status);
    err.code = data?.code;
    err.status = status;
    err.paused = !!data?.paused;
    err.payload = data;
    throw err;
  }
  return data;
}

/**
 * 发一个 JSON 请求到本机桥。
 * @param {string} baseUrl 形如 http://127.0.0.1:17860
 * @param {string} path 以 / 开头
 * @param {{method?:string, body?:object, token?:string, timeoutMs?:number}} opts
 */
export function requestJson(baseUrl, path, opts = {}) {
  const method = opts.method || (opts.body === undefined ? "GET" : "POST");
  const token = String(opts.token || "");
  const timeoutMs = Math.max(1000, Math.min(Number(opts.timeoutMs) || 30000, 60000));
  const url = new URL(String(baseUrl).replace(/\/+$/, "") + path);
  if (url.protocol !== "http:") throw new Error("只支持本机 http 回环连接");

  const headers = { Accept: "application/json", Host: url.host };
  if (token) headers["X-MB-Agent-Token"] = token;
  let payload;
  if (opts.body !== undefined) {
    payload = JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json; charset=utf-8";
    headers["Content-Length"] = Buffer.byteLength(payload);
  }

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: url.hostname,
        port: Number(url.port) || 80,
        path: url.pathname + url.search,
        method,
        headers,
        // node:http 直连 host:port，不经过任何 fetch dispatcher / 代理
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => {
          if (text.length < 2 * 1024 * 1024) text += d;
        });
        res.on("end", () => {
          try {
            resolve(unwrap(res.statusCode || 500, text));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error("请求超时（" + timeoutMs + "ms）")));
    req.on("error", (e) => {
      const err = new Error(
        "连不上 Mini Browser（" +
          url.host +
          "）：" +
          (e?.message || e) +
          "。请确认浏览器已启动且 AI 驾驶模式处于开启状态。",
      );
      err.cause = e;
      reject(err);
    });
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

export const postJson = (base, path, body, token, timeoutMs) =>
  requestJson(base, path, { method: "POST", body, token, timeoutMs });
export const getJson = (base, path, token, timeoutMs) =>
  requestJson(base, path, { method: "GET", token, timeoutMs });
