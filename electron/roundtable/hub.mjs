/**
 * 多 AI 圆桌 · 本机 HTTP 桥
 *
 * 只监听 127.0.0.1；除 /health 外都要令牌；校验 Host 防 DNS rebinding。
 * 外部 Agent（脚本 / MCP / 支持 HTTP 的桌面智能体）靠它加入圆桌并发言。
 * 服务只能由浏览器界面的人工操作开启，HTTP 侧没有「开启」接口。
 */
import http from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const INFO_FILE = "roundtable-hub.json";
const MAX_BODY = 256 * 1024;
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?$/i;

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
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
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
}

export function createRoundtableHub(opts = {}) {
  const engine = opts.engine;
  if (!engine) throw new Error("缺少圆桌调度内核");
  const dir = () =>
    (typeof opts.userDataDir === "function" ? opts.userDataDir() : opts.userDataDir) ||
    process.cwd();
  const port = Number(opts.port) || 17861;
  const onLog = opts.onLog || (() => {});
  let server = null;
  let token = "";
  let startedAt = 0;
  let baseUrl = "";
  const infoPath = () => join(dir(), INFO_FILE);

  function snapshot() {
    return {
      enabled: !!server,
      baseUrl: server ? baseUrl : "",
      token: server ? token : "",
      infoPath: infoPath(),
      startedAt,
    };
  }

  function writeInfo() {
    try {
      const d = dir();
      if (!existsSync(d)) mkdirSync(d, { recursive: true });
      const s = snapshot();
      writeFileSync(
        infoPath(),
        JSON.stringify(
          {
            version: 1,
            enabled: s.enabled,
            baseUrl: s.baseUrl,
            token: s.token,
            startedAt: s.startedAt,
            updatedAt: Date.now(),
            note: s.enabled
              ? "圆桌协作桥已开启；关闭后令牌自动清空"
              : "圆桌协作桥未开启（需在浏览器面板点按钮）",
            mcp: "node electron/roundtable/mcp-server.mjs",
          },
          null,
          2,
        ),
        "utf8",
      );
    } catch (e) {
      onLog("写入连接信息失败：" + e?.message);
    }
  }

  function authorized(req, url) {
    const header = String(req.headers["x-mb-roundtable-token"] || "");
    const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const query = String(url.searchParams.get("token") || "");
    return token && (header === token || bearer === token || query === token);
  }

  /** 多项目群路由：单内核实例直接返回；管理器按 group 参数 / 嘉宾令牌反查 */
  function pick(groupId, body) {
    if (!engine.resolveGroup) return engine;
    return engine.resolveGroup(groupId, body);
  }

  const hasText = (value) => String(value ?? "").trim().length > 0;

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      json(res, 400, { ok: false, error: "bad url" });
      return;
    }
    const host = String(req.headers.host || "");
    if (!LOOPBACK_HOST.test(host)) {
      json(res, 403, { ok: false, error: "仅允许本机回环地址访问" });
      return;
    }

    const path = url.pathname;
    if (path === "/health" && req.method === "GET") {
      json(res, 200, { ok: true, name: "Mini Browser · 圆桌协作桥", authRequired: true });
      return;
    }
    if (!authorized(req, url)) {
      json(res, 401, { ok: false, error: "令牌无效" });
      return;
    }

    try {
      if (req.method === "GET" && path === "/state") {
        const explicit = url.searchParams.get("group");
        // 不带 group 时回管理器，才能拿到 groups / activeGroupId 等跨群信息
        const snapshot = explicit ? pick(explicit).stateForUI() : engine.stateForUI();
        json(res, 200, snapshot);
        return;
      }
      if (req.method === "GET" && path === "/groups") {
        json(
          res,
          200,
          engine.groupList
            ? engine.groupList()
            : {
                ok: true,
                activeGroupId: "default",
                groups: [{ id: "default", name: "默认项目群", active: true }],
              },
        );
        return;
      }
      if (req.method === "GET" && path === "/transcript") {
        const s = pick(url.searchParams.get("group")).stateForUI();
        const limit = Math.max(1, Math.min(300, Number(url.searchParams.get("limit")) || 100));
        json(res, 200, { messages: s.messages.slice(-limit) });
        return;
      }
      if (req.method === "GET" && path === "/help") {
        json(res, 200, engine.help());
        return;
      }

      if (req.method !== "POST") {
        json(res, 405, { ok: false, error: "method not allowed" });
        return;
      }
      const body = await readBody(req);

      if (path === "/groups") {
        if (!engine.createGroup) {
          json(res, 400, { ok: false, error: "当前内核不支持多项目群" });
          return;
        }
        const r = engine.createGroup({ name: body.name, topic: body.topic });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/groups/switch") {
        if (!engine.switchGroup) {
          json(res, 400, { ok: false, error: "当前内核不支持多项目群" });
          return;
        }
        const r = engine.switchGroup({ groupId: body.groupId || body.group });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/join") {
        // 入群名片是必填项：名称与职务都要由 Agent 自己声明，不能只丢一个匿名进来
        if (!hasText(body.name) || !hasText(body.role)) {
          json(res, 400, { ok: false, error: "入群必须填写名称与职务（name / role）" });
          return;
        }
        const target = pick(body.group, body);
        const p = target.addParticipant({
          name: body.name,
          role: body.role,
          hint: body.hint,
          adapter: "join",
          group: body.group,
        });
        json(res, 200, {
          ok: true,
          ...p,
          groupId: p.groupId || body.group || undefined,
          note: "发言时把 token 放进 /say 的 body；改名片用 /profile",
        });
        return;
      }
      if (path === "/profile") {
        const target = pick(null, body);
        const r = target.updateParticipantByToken({
          token: body.token,
          name: body.name,
          role: body.role,
          hint: body.hint,
        });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/say") {
        const r = pick(null, body).answerByToken(body.token, body.text);
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/report") {
        const r = pick(body.group, body).reportWork({
          name: body.name,
          role: body.role,
          project: body.project,
          content: body.content ?? body.text,
          group: body.group,
        });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/message") {
        const r = pick(body.group, body).userSay(body.text);
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/start") {
        const r = pick(body.group, body).start({
          topic: body.topic,
          rounds: body.rounds,
          group: body.group,
        });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/stop") {
        json(res, 200, pick(body.group, body).stop());
        return;
      }
      json(res, 404, { ok: false, error: "unknown endpoint" });
    } catch (e) {
      json(res, 400, { ok: false, error: String(e?.message || e) });
    }
  }

  function start() {
    if (server) return Promise.resolve(snapshot());
    token = randomBytes(24).toString("hex");
    baseUrl = "http://127.0.0.1:" + port;
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void handle(req, res);
      });
      srv.on("clientError", (_err, socket) => {
        try {
          socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
        } catch {}
      });
      srv.once("error", (e) => {
        token = "";
        baseUrl = "";
        server = null;
        reject(new Error("圆桌协作桥启动失败：" + (e?.message || e)));
      });
      srv.listen(port, "127.0.0.1", () => {
        server = srv;
        startedAt = Date.now();
        writeInfo();
        onLog("圆桌协作桥已启动：" + baseUrl);
        resolve(snapshot());
      });
    });
  }

  function stop() {
    if (!server) return Promise.resolve(snapshot());
    const old = server;
    server = null;
    token = "";
    baseUrl = "";
    startedAt = 0;
    writeInfo();
    return new Promise((resolve) => {
      try {
        old.close(() => resolve(snapshot()));
      } catch {
        resolve(snapshot());
      }
    });
  }

  return { start, stop, snapshot, infoPath, isEnabled: () => !!server };
}
