/**
 * AI 项目群 · 自动化任务管理者主进程接线（M5）
 *
 * 为什么单独成模块：main.mjs 受 S0-1 棘轮预算约束，这里只留 import +
 * 一行 setupManager。所有实现都在 electron/manager/ 域模块里。
 *
 * 职责：
 *   1. 依赖装配：aichat failover → send；roundtable 内核 → taskAction/taskList/reportWork；
 *      SQLite store 落盘；summarizer 生成报告 + 群汇报；
 *   2. IPC：manager:start/stop/status/summary/approve/open-report，全部 assertTrustedSender；
 *   3. 持有 tick 定时器（M1 明确不进编排器）；状态到 done/failed 自动收尾总结并停表；
 *   4. 事件推 UI：omnibox:manager-event。
 *
 * 安全红线：
 *   - key / admin 令牌 / 模型端点明文永不进渲染层；send 只在主进程内用 failover 链；
 *   - 报告路径由主进程自己算，渲染层只给 runId（open-report 不接受任意路径）；
 *   - 所有写操作过可信来源校验；人工否决 origin=human 落到审计。
 */
import { join } from "node:path";
import { shell } from "electron";
import { createOrchestrator } from "./orchestrator.mjs";
import { createPlanner } from "./planner.mjs";
import { createReviewer } from "./reviewer.mjs";
import { createExecutor } from "./executor.mjs";
import { createSqliteStore } from "./sqlite-store.mjs";
import { createSummarizer } from "./summarizer.mjs";
import { chatCompletionWithFailover } from "../aichat/client.mjs";

const DENY = { ok: false, error: "untrusted sender" };

export function setupManager({
  ipcMain,
  app,
  assertTrustedSender,
  aiChat = null,
  roundtable = null,
  sendToUI = null,
  log = null,
} = {}) {
  if (!ipcMain || !app) throw new Error("manager: 缺少 ipcMain / app");
  const emit = typeof log === "function" ? log : (m) => console.warn("[manager] " + m);
  const userData = app.getPath("userData");
  const store = createSqliteStore({ dir: join(userData, "manager") });
  const summarizer = createSummarizer({
    dir: join(userData, "manager", "runs"),
    report: (input) =>
      roundtable && typeof roundtable.reportWork === "function"
        ? roundtable.reportWork(input)
        : { ok: false, skipped: true },
    now: () => Date.now(),
  });

  /** 唯一的模型发送器：从 aichat 的 failover 链惰性取 key，key 只在主进程内存。 */
  function buildSend() {
    const cfg = aiChat?.config;
    if (!cfg || typeof cfg.failoverChain !== "function")
      throw new Error("未接线 AI 连接，无法执行自动化任务");
    const chain = cfg.failoverChain();
    if (!Array.isArray(chain) || chain.length === 0)
      throw new Error("没有可用的 AI 连接，请先在设置里添加");
    return async (messages, temperature) => {
      const result = await chatCompletionWithFailover(
        { chain, messages, temperature, retry: { max: 1, baseMs: 200 } },
        {},
      );
      return { text: String(result?.text || "") };
    };
  }

  let orch = null;
  let timer = null;
  let lastSummary = null;
  let lastReport = null;

  function push(event, data = {}) {
    if (typeof sendToUI === "function") sendToUI("omnibox:manager-event", { event, ...data });
  }

  function stopTimer() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  /** 状态到终态时：落报告 + 群汇报 + 停 tick，缓存供 summary/open-report 读取。 */
  async function settle(state) {
    if (!state || !state.summary) return;
    lastSummary = state.summary;
    try {
      const audit = orch ? orch.audit() : [];
      lastReport = summarizer.writeReport(state.summary, audit);
      push("manager:report", { report: lastReport });
      await summarizer.announce(state.summary);
    } catch (e) {
      emit("[manager] 总结落盘失败：" + String(e?.message || e));
      lastReport = { ok: false, error: String(e?.message || e).slice(0, 200) };
    }
    stopTimer();
  }

  async function doTick() {
    if (!orch) return;
    const before = orch.state();
    if (["done", "failed"].includes(before.status)) {
      stopTimer();
      return;
    }
    let after;
    try {
      after = await orch.tick();
    } catch (e) {
      emit("[manager] tick 异常：" + String(e?.message || e));
      push("manager:error", { error: String(e?.message || e).slice(0, 200) });
      return;
    }
    push("manager:tick", { status: after.status, stats: after.stats });
    if (["done", "failed"].includes(after.status)) await settle(after);
  }

  function startTimer(intervalMs) {
    stopTimer();
    const ms = Math.max(2000, Math.min(30_000, Math.floor(Number(intervalMs) || 5000)));
    timer = setInterval(() => void doTick(), ms);
    // 首帧立刻推进一次，避免用户点了开始要等一个 tick 才看到规划完成
    void doTick();
  }

  const trusted = (event) =>
    typeof assertTrustedSender === "function" ? assertTrustedSender(event) : { ok: true };
  const register = (name, fn) => {
    ipcMain.handle(name, async (event, arg) => {
      const verdict = trusted(event);
      if (!verdict.ok) return { ...DENY, error: verdict.error || DENY.error };
      try {
        return await fn(arg || {});
      } catch (e) {
        return { ok: false, error: String(e?.message || e).slice(0, 300), code: e?.code || null };
      }
    });
  };

  register("manager:start", (input) => {
    let send;
    try {
      send = buildSend();
    } catch (e) {
      return { ok: false, code: "NO_AI_CONNECTION", error: String(e?.message || e) };
    }
    const executor = createExecutor({ send, roundtable, onLog: (m) => emit(m) });
    orch = createOrchestrator({
      planner: createPlanner({ send, onLog: (m) => emit(m) }),
      executor,
      reviewer: createReviewer({ send, onLog: (m) => emit(m) }),
      store,
      onLog: (e) => push("manager:event", e),
    });
    const started = orch.start(input);
    lastSummary = null;
    lastReport = null;
    startTimer(input?.tickMs);
    push("manager:start", { runId: started.runId });
    return { ok: true, state: started };
  });

  register("manager:status", () => {
    if (!orch) return { ok: true, state: { status: "idle", stats: {} }, remainingMs: 0 };
    const state = orch.state();
    const remainingMs =
      state.status === "running" ? Math.max(0, Number(state.deadlineAt || 0) - Date.now()) : 0;
    return { ok: true, state, remainingMs, tasks: orch.tasks() };
  });

  register("manager:summary", () => {
    const state = orch ? orch.state() : null;
    const summary = state?.summary || lastSummary;
    return {
      ok: true,
      summary: summary || null,
      report: summary
        ? lastReport || summarizer.writeReport(summary, orch ? orch.audit() : [])
        : null,
    };
  });

  register("manager:stop", ({ reason } = {}) => {
    if (!orch) return { ok: false, error: "当前没有运行中的自动化任务" };
    const state = orch.stop(String(reason || "human").slice(0, 80));
    push("manager:stop", { reason });
    return { ok: true, state };
  });

  register("manager:approve", async ({ taskId, verdict, reason, by } = {}) => {
    if (!orch) return { ok: false, error: "当前没有运行中的自动化任务" };
    const v = String(verdict || "reject").toLowerCase() === "pass" ? "pass" : "reject";
    // 面板只提供「人工否决」按钮；pass 仍走模型自动验收，禁止 UI 直接放行。
    if (v === "pass")
      return { ok: false, code: "HUMAN_PASS_DISABLED", error: "人工只能否决，通过由模型自动验收" };
    try {
      const state = await orch.rejectHuman(
        String(taskId || ""),
        String(reason || "人工否决").slice(0, 260),
        String(by || "user").slice(0, 40),
      );
      push("manager:human", { taskId, by });
      return { ok: true, state };
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200), code: e?.code || null };
    }
  });

  register("manager:open-report", async () => {
    const runId = lastReport?.runId || lastSummary?.runId;
    if (!runId) return { ok: false, error: "还没有可打开的报告" };
    const dir = join(
      userData,
      "manager",
      "runs",
      String(runId)
        .replace(/[^A-Za-z0-9_-]/g, "")
        .slice(0, 80),
    );
    await shell.openPath(dir);
    return { ok: true, dir };
  });

  return {
    store,
    summarizer,
    state: () => (orch ? orch.state() : { status: "idle", stats: {} }),
    dispose: () => {
      stopTimer();
      try {
        store.close();
      } catch {
        /* 已关闭 */
      }
    },
  };
}
