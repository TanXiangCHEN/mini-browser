/**
 * AI 项目群 · 真实跨进程回报桥客户端（M7）
 *
 * 模拟「外部带 key agent」经 roundtable HTTP 桥回报的最小客户端：
 *   POST /report  { name, project, content, taskId, artifact }  header: X-MB-Roundtable-Token
 *   GET  /tasks   → 回读 artifact 状态
 *
 * 零 Electron 依赖，fetch / 地址发现全部注入，便于真机子进程与单测共用。
 *
 * 安全边界（不可放宽）：
 *   1. 目标 URL 必须是回环地址（127.x / localhost / ::1），公网一律拒绝；
 *   2. token 只走请求头，绝不进 URL / body / 日志 / 返回值；
 *   3. taskId / artifact / owner 按上限截断，回报正文不进日志；
 *   4. 失败一律返回结构化错误（PEER_UNREACHABLE / PEER_REJECTED），不抛异常穿透编排器；
 *   5. 不持有 admin 令牌，只接受调用方注入的 speaker/join token。
 */
import { taskFail } from "./failures.mjs";

const MAX_ARTIFACT = 4000;
const MAX_TEXT = 400;
const TIMEOUT_MS = 5000;

/** 只接受回环地址；path 允许但 host 必须本机 */
export function isLoopbackUrl(value) {
  const s = String(value ?? "").trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
    return /^127\.\d+\.\d+\.\d+$/.test(h);
  } catch {
    return false;
  }
}

function clean(value, max) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

/**
 * 创建回报桥客户端。
 * @param {object} deps
 * @param {string} deps.baseUrl 回环桥地址
 * @param {(url:string, init:object)=>Promise<{ok:boolean,status?:number,json?:()=>Promise<any>,text?:()=>Promise<string>}>} deps.fetchImpl
 */
export function createPeerBridge({ baseUrl, fetchImpl } = {}) {
  const base = String(baseUrl ?? "").replace(/\/+$/, "");
  if (!isLoopbackUrl(base)) {
    // 构造期就拒绝公网，避免任何请求发出
    throw taskFail("PEER_UNREACHABLE", "回报桥地址必须是本机回环地址");
  }
  const doFetch = typeof fetchImpl === "function" ? fetchImpl : (...a) => fetch(...a);

  async function request(path, { token, body, method = "POST" } = {}) {
    if (!token) return { ok: false, code: "PEER_REJECTED", error: "缺少回报令牌" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await doFetch(base + path, {
        method,
        headers: {
          "content-type": "application/json",
          "x-mb-roundtable-token": String(token),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (e) {
      return {
        ok: false,
        code: "PEER_UNREACHABLE",
        error: String(e?.name === "AbortError" ? "回报桥超时" : e?.message || e).slice(0, 160),
      };
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try {
      data = typeof res?.json === "function" ? await res.json() : null;
    } catch {
      data = null;
    }
    if (!res?.ok || data?.ok === false) {
      return {
        ok: false,
        code: "PEER_REJECTED",
        status: res?.status || 0,
        error: clean(data?.error || "回报桥拒绝请求", 160),
      };
    }
    return { ok: true, data };
  }

  return {
    /**
     * 群消息汇报（/report）。hub 的 /report 端点不透传 taskId，
     * 带 taskId 的成果回报必须走 complete()（/task action=complete）。
     */
    async report(input = {}) {
      const body = {
        name: clean(input.name, 40) || "外部 Agent",
        role: clean(input.role, 40),
        project: clean(input.project, 80),
        content: clean(input.content ?? input.artifact, MAX_TEXT),
        group: clean(input.group, 60),
      };
      if (!body.content) {
        return { ok: false, code: "PEER_REJECTED", error: "群汇报内容为空" };
      }
      const r = await request("/report", { token: input.token, body });
      return r.ok ? { ok: true, group: body.group } : r;
    },

    /**
     * 带 taskId 完工回报（走 /task action=complete，内核 reportWork 的等价 HTTP 路径）。
     * /report 端点不透传 taskId，只有 /task 能把 artifact 写进任务状态机。
     */
    async complete(input = {}) {
      // 注意：桥的 scope token 只走 header（authorize）；body.token 是嘉宾 joinToken
      // 归属认证，两者不能混用——绝不把 header token 复制进 body。
      const body = {
        action: "complete",
        taskId: clean(input.taskId, 80),
        project: clean(input.project, 80),
        name: clean(input.name, 40) || "外部 Agent",
        artifact: clean(input.artifact, MAX_ARTIFACT),
        note: clean(input.note, MAX_TEXT),
        group: clean(input.group, 60),
      };
      if (!body.taskId || !body.artifact) {
        return { ok: false, code: "PEER_REJECTED", error: "完工回报缺少 taskId 或 artifact" };
      }
      const r = await request("/task", { token: input.token, body });
      return r.ok ? { ok: true, taskId: body.taskId } : r;
    },

    /** 回读某个任务的 artifact（只读，供 manager 侧 collect） */
    async readTask(input = {}) {
      const group = clean(input.group, 60);
      const path = group ? "/tasks?group=" + encodeURIComponent(group) : "/tasks";
      const r = await request(path, { token: input.token, method: "GET" });
      if (!r.ok) return r;
      const tasks = Array.isArray(r.data?.tasks) ? r.data.tasks : [];
      const id = clean(input.taskId, 80);
      const found = tasks.find((t) => String(t?.id ?? t?.taskId) === id);
      if (!found) return { ok: true, artifact: null };
      return { ok: true, artifact: clean(found.artifact, MAX_ARTIFACT), status: found.status };
    },
  };
}
