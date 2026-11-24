/**
 * 多 AI 圆桌 · 本机 HTTP 桥
 *
 * 只监听 127.0.0.1；除 /health 外都要令牌；校验 Host 防 DNS rebinding。
 * 外部 Agent（脚本 / MCP / 支持 HTTP 的桌面智能体）靠它加入圆桌并发言。
 * 服务只能由浏览器界面的人工操作开启，HTTP 侧没有「开启」接口。
 */
import http from "node:http";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const INFO_FILE = "roundtable-hub.json";
const MAX_BODY = 256 * 1024;
const DEFAULT_PORT = 17861;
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
  const port = Number(opts.port) || DEFAULT_PORT;
  // 端口被占（上个实例没退干净、用户开着第二个窗口）时退回系统分配的临时端口，
  // 否则「开启协作」会直接失败，而 UI 与连接信息文件本来就能带上实际端口。
  const allowFallbackPort = opts.fallbackPort !== false;
  const onLog = opts.onLog || (() => {});
  let server = null;
  let activePort = 0;
  let portFallback = false;
  // token 保留为管理令牌，兼容已有 MCP 配置；另外签发最小权限令牌给新客户端
  let token = "";
  let tokens = { admin: "", speaker: "", observer: "" };
  const minted = new Map(); // 额外签发的令牌 -> scope，桥关闭即失效
  const sseClients = new Set();
  let unsubscribeEvents = null;
  let heartbeat = null;
  let startedAt = 0;
  let baseUrl = "";
  const infoPath = () => join(dir(), INFO_FILE);

  function snapshot() {
    return {
      enabled: !!server,
      baseUrl: server ? baseUrl : "",
      token: server ? token : "",
      tokens: server ? { ...tokens } : { admin: "", speaker: "", observer: "" },
      infoPath: infoPath(),
      startedAt,
      port: activePort || port,
      defaultPort: port,
      portFallback,
    };
  }

  /** 连接信息含令牌：POSIX 设 0600；Windows 额外用 icacls 去掉继承权限 */
  function secureInfoFile(path) {
    try {
      chmodSync(path, 0o600);
    } catch (e) {
      onLog("设置连接信息文件权限失败：" + e?.message);
      return;
    }
    if (process.platform !== "win32") return;
    const account = process.env.USERDOMAIN
      ? process.env.USERDOMAIN + "\\" + process.env.USERNAME
      : process.env.USERNAME;
    if (!account) return;
    try {
      const r = spawnSync("icacls", [path, "/inheritance:r", "/grant:r", account + ":F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      if (r.error || r.status !== 0)
        onLog("收紧连接信息 ACL 失败：" + (r.error?.message || "exit " + r.status));
    } catch (e) {
      onLog("收紧连接信息 ACL 失败：" + e?.message);
    }
  }

  function writeInfo() {
    try {
      const d = dir();
      if (!existsSync(d)) mkdirSync(d, { recursive: true });
      const s = snapshot();
      // 连接信息文件只写保险库引用；明文令牌只在内存与「复制接入信息」里出现
      const seal = (v) =>
        typeof engine.sealToken === "function" ? engine.sealToken(v) : v ? "vault:unavailable" : "";
      writeFileSync(
        infoPath(),
        JSON.stringify(
          {
            version: 1,
            enabled: s.enabled,
            baseUrl: s.baseUrl,
            port: s.port,
            defaultPort: s.defaultPort,
            portFallback: s.portFallback,
            token: seal(s.token),
            tokens: {
              admin: seal(s.tokens.admin),
              speaker: seal(s.tokens.speaker),
              observer: seal(s.tokens.observer),
            },
            scopeNotes: {
              admin: "全部操作：建群 / 启停 / 暂停恢复 / 用户插话 / 签发令牌",
              speaker: "入群 / 发言 / 工作汇报，不能启停或改群结构",
              observer: "只读状态、记录与群列表",
            },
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
        { encoding: "utf8", mode: 0o600 },
      );
      if (s.enabled) secureInfoFile(infoPath());
    } catch (e) {
      onLog("写入连接信息失败：" + e?.message);
    }
  }

  /** 只认请求头：URL 查询参数会进代理日志/浏览器历史，不能作为令牌通道 */
  function authorized(req) {
    const header = String(req.headers["x-mb-roundtable-token"] || "");
    const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const supplied = header || bearer;
    if (!supplied) return "";
    for (const scope of ["admin", "speaker", "observer"]) {
      if (tokens[scope] && supplied === tokens[scope]) return scope;
    }
    return minted.get(supplied) || "";
  }

  /** 把内核事件广播给 SSE 客户端；MCP stdio 侧再转成通知，外部 Agent 不必轮询 /state */
  function pushEvent(event) {
    if (!sseClients.size) return;
    const data = "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n";
    for (const client of sseClients) {
      if (client.groupId && event.groupId && client.groupId !== event.groupId) continue;
      try {
        client.res.write(data);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function ensureHeartbeat() {
    if (heartbeat || !sseClients.size) return;
    heartbeat = setInterval(() => {
      for (const client of sseClients) {
        try {
          client.res.write(": ping\n\n");
        } catch {
          sseClients.delete(client);
        }
      }
      if (!sseClients.size) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    }, 15_000);
    heartbeat.unref?.();
  }

  function handleEvents(req, res, url) {
    const wanted = url.searchParams.get("group") || "";
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 2000\n\n");
    res.write(
      "event: ready\ndata: " + JSON.stringify({ at: Date.now(), groupId: wanted }) + "\n\n",
    );
    const client = { res, groupId: wanted };
    sseClients.add(client);
    ensureHeartbeat();
    const cleanup = () => {
      sseClients.delete(client);
    };
    req.on("close", cleanup);
    req.on("error", cleanup);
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
    const scope = authorized(req);
    if (!scope) {
      const viaQuery = url.searchParams.has("token");
      json(res, 401, {
        ok: false,
        error: viaQuery
          ? "令牌不允许放在 URL 查询参数中，请使用 X-MB-Roundtable-Token 请求头"
          : "令牌无效",
      });
      return;
    }
    const allow = (...scopes) => scopes.includes(scope);
    const deny = (needed) => {
      json(res, 403, {
        ok: false,
        error: "当前令牌权限不足（" + scope + "），需要：" + needed.join(" / "),
      });
    };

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
      if (req.method === "GET" && path === "/tasks") {
        json(res, 200, { ok: true, tasks: pick(url.searchParams.get("group")).taskList() });
        return;
      }
      if (req.method === "GET" && path === "/help") {
        json(res, 200, engine.help());
        return;
      }
      if (req.method === "GET" && path === "/events") {
        handleEvents(req, res, url);
        return;
      }

      if (req.method !== "POST") {
        json(res, 405, { ok: false, error: "method not allowed" });
        return;
      }
      const body = await readBody(req);

      if (path === "/groups") {
        if (!allow("admin")) return deny(["admin"]);
        if (!engine.createGroup) {
          json(res, 400, { ok: false, error: "当前内核不支持多项目群" });
          return;
        }
        const r = engine.createGroup({ name: body.name, topic: body.topic });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/groups/switch") {
        if (!allow("admin")) return deny(["admin"]);
        if (!engine.switchGroup) {
          json(res, 400, { ok: false, error: "当前内核不支持多项目群" });
          return;
        }
        const r = engine.switchGroup({ groupId: body.groupId || body.group });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/join") {
        if (!allow("admin", "speaker")) return deny(["admin", "speaker"]);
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
        if (!allow("admin", "speaker")) return deny(["admin", "speaker"]);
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
        if (!allow("admin", "speaker")) return deny(["admin", "speaker"]);
        const r = pick(null, body).answerByToken(body.token, body.text, body.idempotencyKey);
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/report") {
        if (!allow("admin", "speaker")) return deny(["admin", "speaker"]);
        const r = pick(body.group, body).reportWork({
          name: body.name,
          role: body.role,
          project: body.project,
          content: body.content ?? body.text,
          group: body.group,
          idempotencyKey: body.idempotencyKey,
        });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/task") {
        const action = String(body.action || "");
        const adminOnly = action === "accept" || action === "reject";
        if (!allow(...(adminOnly ? ["admin"] : ["admin", "speaker"])))
          return deny(adminOnly ? ["admin"] : ["admin", "speaker"]);
        const r = pick(body.group, body).taskAction({
          action,
          taskId: body.taskId ?? body.id,
          title: body.title ?? body.task,
          project: body.project,
          name: body.name,
          ownerId: body.ownerId,
          token: body.token,
          artifact: body.artifact,
          note: body.note,
        });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/message") {
        if (!allow("admin")) return deny(["admin"]);
        const r = pick(body.group, body).userSay(body.text);
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/start") {
        if (!allow("admin")) return deny(["admin"]);
        const r = pick(body.group, body).start({
          topic: body.topic,
          rounds: body.rounds,
          group: body.group,
        });
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/stop") {
        if (!allow("admin")) return deny(["admin"]);
        json(res, 200, pick(body.group, body).stop());
        return;
      }
      if (path === "/pause") {
        if (!allow("admin")) return deny(["admin"]);
        const r = pick(body.group, body).pause();
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/resume") {
        if (!allow("admin")) return deny(["admin"]);
        const r = pick(body.group, body).resume();
        json(res, r.ok ? 200 : 400, r);
        return;
      }
      if (path === "/token") {
        if (!allow("admin")) return deny(["admin"]);
        const wanted = String(body.scope || "speaker");
        if (wanted !== "speaker" && wanted !== "observer") {
          json(res, 400, { ok: false, error: "scope 只能是 speaker 或 observer" });
          return;
        }
        const issued = randomBytes(24).toString("hex");
        minted.set(issued, wanted);
        json(res, 200, { ok: true, token: issued, scope: wanted, note: "关闭协作后失效" });
        return;
      }
      json(res, 404, { ok: false, error: "unknown endpoint" });
    } catch (e) {
      json(res, 400, { ok: false, error: String(e?.message || e) });
    }
  }

  /** 在指定端口监听，返回实际端口；端口被占用时由 start() 决定是否退回临时端口 */
  function listenOn(srv, wanted) {
    return new Promise((resolve, reject) => {
      const onError = (e) => {
        srv.removeListener("listening", onListening);
        reject(e);
      };
      const onListening = () => {
        srv.removeListener("error", onError);
        resolve(srv.address().port);
      };
      srv.once("error", onError);
      srv.once("listening", onListening);
      try {
        srv.listen(wanted, "127.0.0.1");
      } catch (e) {
        onError(e);
      }
    });
  }

  function failStart(error) {
    token = "";
    tokens = { admin: "", speaker: "", observer: "" };
    minted.clear();
    unsubscribeEvents?.();
    unsubscribeEvents = null;
    baseUrl = "";
    activePort = 0;
    server = null;
    return new Error("圆桌协作桥启动失败：" + (error?.message || error));
  }

  async function start() {
    if (server) return snapshot();
    token = randomBytes(24).toString("hex");
    tokens = {
      admin: token,
      speaker: randomBytes(24).toString("hex"),
      observer: randomBytes(24).toString("hex"),
    };
    minted.clear();
    portFallback = false;
    unsubscribeEvents = engine.subscribe ? engine.subscribe(pushEvent) : null;
    const srv = http.createServer((req, res) => {
      void handle(req, res);
    });
    srv.on("clientError", (_err, socket) => {
      try {
        socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      } catch {}
    });

    let actual = 0;
    try {
      actual = await listenOn(srv, port);
    } catch (e) {
      const inUse = e?.code === "EADDRINUSE";
      if (!inUse || !allowFallbackPort) throw failStart(e);
      // 端口被占：上个实例没退干净，或用户开了第二个窗口。退回系统分配端口，
      // 连接信息文件与「复制接入信息」都写实际端口，外部 Agent 仍能发现。
      onLog("端口 " + port + " 已被占用，改用系统分配的空闲端口");
      try {
        actual = await listenOn(srv, 0);
        portFallback = true;
      } catch (e2) {
        throw failStart(e2);
      }
    }

    server = srv;
    activePort = actual;
    baseUrl = "http://127.0.0.1:" + actual;
    startedAt = Date.now();
    writeInfo();
    onLog(
      "圆桌协作桥已启动：" + baseUrl + (portFallback ? "（默认端口 " + port + " 被占用）" : ""),
    );
    return snapshot();
  }

  function stop() {
    if (!server) return Promise.resolve(snapshot());
    const old = server;
    server = null;
    token = "";
    tokens = { admin: "", speaker: "", observer: "" };
    minted.clear();
    unsubscribeEvents?.();
    unsubscribeEvents = null;
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    for (const client of sseClients) {
      try {
        client.res.end();
      } catch {}
    }
    sseClients.clear();
    baseUrl = "";
    startedAt = 0;
    activePort = 0;
    portFallback = false;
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
