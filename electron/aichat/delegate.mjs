/**
 * P2-A · 工作模式内委派：参数整形 / 结果投影 / 终态映射（纯模块）
 *
 * 安全不变量：
 *   1. goal 为空或 >300 字 → BAD_GOAL，不进闸、不调 manager；
 *   2. role 只作为展示字段（manualTasks[].assigneeName），不转成 endpoint / apiKey / command；
 *   3. 主会话只拿结构化结果：summary ≤1000 字、artifactIds 为 P0-B 产物 id，
 *      不回报告正文、绝对路径、审计正文与密钥；
 *   4. 状态未终态一律 PENDING / ok:false，绝不把「已派单」说成「已完成」；
 *   5. 默认串行 1 个 run，并发不开放。
 *
 * 无 Electron / 网络依赖，可直接纯 Node 自检。
 */

export const MAX_DELEGATE_GOAL = 300;
export const MAX_DELEGATE_RUNS = 1;
export const DELEGATE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
const DELEGATE_ACTIONS = Object.freeze(["start", "status", "stop"]);
const TERMINAL_FAILED = new Set(["failed", "interrupted", "timeout"]);

const reject = (code, error) => ({ ok: false, code, error });

/** 只收 action/goal/runId/role/reason；goal 是 start 的硬门槛。 */
export function shapeDelegateArgs(args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return reject("BAD_ARGS", "委派参数格式不合法");
  const action = String(args.action || "");
  if (!DELEGATE_ACTIONS.includes(action)) return reject("BAD_ACTION", "委派动作只支持 start / status / stop");
  const value = { action };
  if (args.goal != null) {
    const goal = String(args.goal).trim();
    if (!goal || goal.length > MAX_DELEGATE_GOAL)
      return reject("BAD_GOAL", "子目标不能为空，且不超过 " + MAX_DELEGATE_GOAL + " 字");
    value.goal = goal;
  }
  if (action === "start" && !value.goal) return reject("BAD_GOAL", "启动委派需要子目标");
  if (args.runId != null) value.runId = String(args.runId).trim().slice(0, 80);
  if (args.role != null) value.role = String(args.role).trim().slice(0, 40); // 展示名，不是执行目标
  if (args.reason != null) value.reason = String(args.reason).trim().slice(0, 120);
  return { ok: true, value };
}

/** 终态：done=成功；failed/interrupted/timeout=明确失败；其余一律 pending。 */
export function mapDelegateTerminal(state = {}) {
  const status = String(state?.status || "idle");
  if (status === "done") return { ok: true, code: "OK", terminal: true };
  if (TERMINAL_FAILED.has(status))
    return { ok: false, code: status.toUpperCase(), terminal: true };
  return { ok: false, code: "PENDING", terminal: false };
}

/** 只回公开字段；未终态强制 PENDING，失败态强制 ok:false。 */
export function projectDelegateResult(result = {}) {
  if (!result || typeof result !== "object") return reject("BAD_RESULT", "委派返回格式不合法");
  const out = { ok: result.ok !== false };
  if (result.runId != null) out.runId = String(result.runId).slice(0, 80);
  if (result.summary != null) out.summary = String(result.summary).slice(0, 1000);
  if (Array.isArray(result.artifactIds))
    out.artifactIds = result.artifactIds
      .slice(0, 20)
      .map((x) => String(x?.id || x).slice(0, 80));
  if (result.reason) out.reason = String(result.reason).slice(0, 160);

  if (result.status != null) {
    out.status = String(result.status).slice(0, 24);
    const terminal = mapDelegateTerminal({ status: result.status });
    if (!terminal.terminal) {
      out.ok = false;
      out.code = "PENDING";
    } else if (!terminal.ok) {
      out.ok = false;
      out.code = String(result.code || terminal.code).slice(0, 60);
    } else if (result.ok === false) {
      out.ok = false;
      if (result.code) out.code = String(result.code).slice(0, 60);
    } else {
      out.code = "OK";
    }
  } else if (result.ok === false && result.code) {
    out.code = String(result.code).slice(0, 60);
  }
  return out;
}
