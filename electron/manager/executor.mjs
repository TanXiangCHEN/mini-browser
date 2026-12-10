/**
 * AI 项目群 · 自动化任务管理执行器（M3）
 *
 * 双通道派单 + 回读，零 Electron / 定时器依赖，全部靠注入：
 *   send(messages, temperature) → Promise<{ text }>        本地模型通道（wire 接 aichat failover）
 *   roundtable.taskAction(input) / roundtable.taskList()  嘉宾通道（wire 接主进程内内核，持 admin）
 *
 * 两条通道：
 *   local：模型直接执行任务 → artifact 存内存 → collect 回读；
 *   peer ：项目群建任务 → 外部 agent 经 /report(带 taskId) 回报 → taskList 回读 artifact。
 *
 * 安全边界（不可放宽）：
 *   1. peer 端点必须是回环地址（127.0.0.1 / localhost / ::1），公网端点一律拒绝；
 *   2. peer 通道不可用时自动降级 local（若 send 可用），并把实际通道回报给编排器审计；
 *   3. owner / artifact 按上限截断，模型正文与群消息不进日志；
 *   4. 不持有 admin 令牌本身，也不发起 HTTP——只调注入的内核接口，令牌留在 wire 层；
 *   5. M4 的 finalize() 是唯一的审核回写口：只认 pass/fail，note 截断，失败 fail-closed；
 *   6. M7：peer 派单可由注入的 participants 画像按 role/capability 匹配嘉宾身份，
 *      只取 id/name/role，不接触 joinToken/apiKey 明文（匹配器输出已脱敏）。
 */
import { taskFail } from "./failures.mjs";
import { matchPeer } from "./matching.mjs";
import { agentCreed, matchScene } from "../creed/creed.mjs";

const LOCAL_SYSTEM_PROMPT =
  "你是自动化任务管理器的执行单元。认真完成下面的任务，直接给出可验收的成果正文。" +
  "不要解释你将怎么做，只输出成果本身。成果应具体、可核对，避免空话。";

const MAX_ARTIFACT = 4000;
const MAX_OWNER = 80;

/** 只接受回环地址：拒绝公网端点，防止把任务派到外部不受控服务。 */
export function isLoopbackEndpoint(value) {
  const s = String(value ?? "").trim();
  if (!s) return true; // 未给端点（mock / 内置嘉宾）视为本机
  try {
    const u = new URL(s.includes("://") ? s : "http://" + s);
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]") return true;
    // 裸 IPv4 127.x 段
    return /^127\.\d+\.\d+\.\d+$/.test(h);
  } catch {
    return false;
  }
}

/**
 * 创建执行器。
 * @param {object} deps
 * @param {(messages:Array, temperature?:number)=>Promise<{text:string}>} [deps.send]
 * @param {{taskAction?:(i:object)=>any, taskList?:()=>Array, stateForUI?:()=>object}} [deps.roundtable]
 * @param {(msg:string)=>void} [deps.onLog]
 * @param {boolean} [deps.autoMatch] 是否按画像自动匹配嘉宾（默认 true，无匹配仍降级）
 */
export function createExecutor({
  send,
  roundtable,
  onLog,
  autoMatch = true,
  agentDispatch,
  agentOwner,
} = {}) {
  const log = typeof onLog === "function" ? onLog : () => {};
  const localPending = new Map(); // manager taskId → Promise<artifact|null>
  const localOwners = new Map(); // manager taskId → 实际执行者（桌面 CLI 成员名）
  const peerTasks = new Map(); // manager taskId → roundtable taskId
  const peerEndpoints = new Map(); // manager taskId → endpoint（回读时校验）
  const peerGuests = new Map(); // manager taskId → 匹配到的嘉宾身份（脱敏）
  const peerGroups = new Map(); // manager taskId → 所属项目群（M7 多群回读/回写路由）
  const MATCH_TOPICS = new Set(["label", "title", "project"]);

  /** 只读注入画像，不传 stateForUI 或显式 owner 时保持原行为。 */
  function matchedGuest(task) {
    if (!autoMatch || task.owner) return null;
    if (typeof roundtable?.stateForUI !== "function") return null;
    let participants;
    try {
      participants = roundtable.stateForUI()?.participants;
    } catch {
      return null;
    }
    const subject = {};
    for (const k of MATCH_TOPICS) if (task[k] != null) subject[k] = task[k];
    const guest = matchPeer(subject, participants);
    // 防御：匹配器若意外带出敏感字段，只保留白名单身份字段
    if (!guest) return null;
    return { id: guest.id, name: guest.name, role: guest.role, owner: guest.owner };
  }

  function buildPrompt(task) {
    // M4：回炉重派时把上轮驳回理由带进 prompt，执行者才知道哪里不达标。
    const retryNote =
      Number(task.attempts || 0) > 0 && task.note
        ? "上一轮未通过验收的原因（务必针对修正）：" + String(task.note).slice(0, 500)
        : "";
    return [
      "任务：" + String(task.title ?? "").slice(0, 200),
      task.acceptance ? "验收标准：" + String(task.acceptance).slice(0, 500) : "",
      task.goal ? "总目标：" + String(task.goal).slice(0, 300) : "",
      task.label && task.label !== "general" ? "类别：" + String(task.label).slice(0, 40) : "",
      retryNote,
    ]
      .filter(Boolean)
      .join("\n");
  }

  async function dispatchLocal(task) {
    if (typeof send !== "function" && typeof agentDispatch !== "function") {
      throw taskFail("CHANNEL_UNAVAILABLE", "未接线本地模型发送器，无法执行任务");
    }
    const user = buildPrompt(task);
    const promise = (async () => {
      try {
        // 第二期：桌面 CLI 成员优先。agentDispatch 返回 null 表示本任务不适用，
        // 继续走模型；返回 ok:false 则是真实执行失败，不静默降级成模型顶替。
        if (typeof agentDispatch === "function") {
          const agentResult = await agentDispatch(task);
          if (agentResult && agentResult.ok === true) {
            if (agentResult.agent)
              localOwners.set(String(task.id), String(agentResult.agent).slice(0, MAX_OWNER));
            const agentText = String(agentResult.text || "").trim();
            return agentText ? agentText.slice(0, MAX_ARTIFACT) : null;
          }
          if (agentResult && agentResult.ok === false) {
            log(
              "executor: 桌面成员执行失败 " +
                String(agentResult.code || "ERROR"),
            );
            return null;
          }
        }
        const r = await send(
          [
            {
              role: "system",
              content:
                LOCAL_SYSTEM_PROMPT +
                agentCreed("executor", matchScene(String(task.title ?? "")).scene),
            },
            { role: "user", content: user },
          ],
          0.3,
        );
        const text = String((r && r.text) || "").trim();
        return text ? text.slice(0, MAX_ARTIFACT) : null;
      } catch (e) {
        log("executor: 本地执行失败 " + String(e && e.code ? e.code : "ERROR"));
        return null;
      }
    })();
    localPending.set(String(task.id), promise);
    const knownOwner =
      typeof agentOwner === "function" ? String(agentOwner(task) || "").slice(0, MAX_OWNER) : "";
    return {
      ok: true,
      channel: "local",
      owner: knownOwner || localOwners.get(String(task.id)) || "本地模型",
    };
  }

  async function dispatchPeer(task) {
    if (!roundtable || typeof roundtable.taskAction !== "function") {
      return null; // 交给降级逻辑
    }
    const endpoint = String(task.endpoint ?? "");
    if (!isLoopbackEndpoint(endpoint)) {
      return { ok: false, code: "CHANNEL_UNAVAILABLE", error: "嘉宾端点必须是本机回环地址" };
    }
    let result;
    try {
      // M7：group 必传，多群并发时任务必须落到所属群，不能串到 active 群。
      const group = String(task.group ?? task.groupId ?? "").slice(0, 80);
      result = await roundtable.taskAction({
        action: "create",
        title: String(task.title ?? "").slice(0, 120),
        project: String(task.project ?? task.label ?? "").slice(0, 80),
        note: String(task.acceptance ?? "").slice(0, 500),
        name: "任务管理者",
        ...(group ? { group } : {}),
      });
      const routedGroup = String(result?.groupId || group).slice(0, 80);
      if (routedGroup) peerGroups.set(String(task.id), routedGroup);
    } catch (e) {
      log("executor: peer 建单异常");
      return null;
    }
    if (!result || result.ok !== true || !result.task || !result.task.id) return null;
    peerTasks.set(String(task.id), String(result.task.id));
    peerEndpoints.set(String(task.id), endpoint);

    // M7：按 label/title/project 匹配嘉宾，只写身份不写密钥；
    // 未匹配时沿用原 owner 兜底，不改变旧行为。
    const guest = matchedGuest(task);
    if (guest) peerGuests.set(String(task.id), guest);
    const owner = String(
      guest?.owner || task.owner || result.task.requestedBy || "项目群嘉宾",
    ).slice(0, MAX_OWNER);
    return {
      ok: true,
      channel: "peer",
      owner,
      ...(guest ? { guest: { id: guest.id, name: guest.name, role: guest.role } } : {}),
    };
  }

  return {
    async dispatch(input = {}) {
      const task = input || {};
      const id = String(task.id ?? "");
      if (!id) return { ok: false, error: "任务缺少 id，无法派单" };
      const wanted = String(task.channel ?? "local") === "peer" ? "peer" : "local";

      if (wanted === "peer") {
        const peer = await dispatchPeer(task);
        if (peer && peer.ok === true) return peer;
        // 端点非法是硬拒绝，不降级——降级会绕过安全边界。
        if (peer && peer.ok === false) return peer;
        // peer 不可用 → 降级 local
        log("executor: peer 不可用，降级 local");
        try {
          return await dispatchLocal(task);
        } catch (e) {
          return { ok: false, code: "CHANNEL_UNAVAILABLE", error: String(e?.message || e) };
        }
      }

      try {
        return await dispatchLocal(task);
      } catch (e) {
        return { ok: false, code: "CHANNEL_UNAVAILABLE", error: String(e?.message || e) };
      }
    },

    async collect(input = {}) {
      const id = String(input?.taskId ?? "");
      if (!id) return null;

      if (peerTasks.has(id)) {
        if (!roundtable || typeof roundtable.taskList !== "function") return null;
        const rtId = peerTasks.get(id);
        let tasks;
        try {
          // M7：按派单时记录的群回读，多群并发不会读到 active 群的任务。
          const group = peerGroups.get(id);
          tasks = roundtable.taskList(group ? { group } : undefined) || [];
        } catch {
          return null;
        }
        const found = tasks.find((t) => String(t?.id) === rtId);
        if (!found || String(found.status) !== "done") return null;
        const artifact = String(found.artifact ?? "").trim();
        if (!artifact) return null;
        return { artifact: artifact.slice(0, MAX_ARTIFACT), status: "done", channel: "peer" };
      }

      if (localPending.has(id)) {
        const artifact = await localPending.get(id);
        localPending.delete(id);
        localOwners.delete(id);
        if (!artifact) return null;
        return { artifact, status: "done", channel: "local" };
      }
      return null;
    },

    /**
     * M4 审核回写：把 pass/fail 同步到 roundtable 内核任务的 accept / reject。
     *   peer：调注入的 taskAction('accept'|'reject')，失败一律 fail-closed（ok:false）；
     *   local：无内核任务，本地确认即可（synced:false），不谎报已写内核。
     * 只认 verdict 枚举（非 pass 即 fail）、note 截断、origin 收敛；
     * 内核动作的 admin 令牌留在 wire 层，这里只经注入接口调用。
     */
    async finalize(input = {}) {
      const id = String(input?.taskId ?? input?.id ?? "");
      const verdict = String(input?.verdict ?? "") === "pass" ? "pass" : "fail";
      const origin = String(input?.origin ?? "model") === "human" ? "human" : "model";
      const note = String(input?.note ?? "").slice(0, 500);
      const rtId = peerTasks.get(id);

      if (!rtId) {
        // 本地通道或映射已清：无可回写的内核任务，仅本地确认。
        return {
          ok: true,
          synced: false,
          channel: "local",
          verdict,
          origin,
          action: null,
          rtTaskId: "",
        };
      }
      if (!roundtable || typeof roundtable.taskAction !== "function") {
        return {
          ok: false,
          synced: false,
          channel: "peer",
          verdict,
          origin,
          action: null,
          rtTaskId: rtId,
          code: "GATE_FAILED",
          error: "未接线内核任务动作接口，无法回写验收结论",
        };
      }
      const action = verdict === "pass" ? "accept" : "reject";
      let result;
      try {
        // reject 的 note 即驳回理由，内核回 open 时会写进 task.note，
        // 下一轮 create 命中 duplicate 短路不会覆盖它——执行者能看到失败原因。
        const group = peerGroups.get(id);
        result = await roundtable.taskAction({
          action,
          taskId: rtId,
          note,
          name: "任务管理者",
          silent: true,
          ...(group ? { group } : {}),
        });
      } catch (e) {
        log("executor: finalize 内核动作异常");
        return {
          ok: false,
          synced: false,
          channel: "peer",
          verdict,
          origin,
          action,
          rtTaskId: rtId,
          code: "GATE_FAILED",
          error: String(e?.message || e).slice(0, 160),
        };
      }
      if (!result || result.ok !== true) {
        return {
          ok: false,
          synced: false,
          channel: "peer",
          verdict,
          origin,
          action,
          rtTaskId: rtId,
          code: "GATE_FAILED",
          error: String(result?.error || "内核拒绝该任务动作").slice(0, 160),
        };
      }
      if (verdict === "pass") {
        // 通过即终态：清理映射，避免 collect 把旧任务当成新在途误读。
        peerTasks.delete(id);
        peerEndpoints.delete(id);
        peerGuests.delete(id);
        peerGroups.delete(id);
      }
      // 驳回保留映射：内核任务已回 open，下一轮 create 会命中 duplicate 复用它。
      return {
        ok: true,
        synced: true,
        channel: "peer",
        verdict,
        origin,
        action,
        rtTaskId: rtId,
        status: String(result.task?.status ?? ""),
      };
    },

    /** 仅供 wire/自检：当前内存中的在途任务数，便于排查卡单。 */
    pendingCount() {
      return localPending.size + peerTasks.size;
    },
  };
}
