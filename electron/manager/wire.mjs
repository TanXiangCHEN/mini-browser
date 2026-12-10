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
 *   4. 事件推 UI：omnibox:manager-event；
 *   5. M7：按 runId 并发多个自动化 run（多项目群），各 run 的编排器 / tick 定时器 /
 *      报告缓存彼此隔离；不传 runId 时沿用最近启动的 run，旧 UI 无需改动。
 *
 * 安全红线：
 *   - key / admin 令牌 / 模型端点明文永不进渲染层；send 只在主进程内用 failover 链；
 *   - 报告路径由主进程自己算，渲染层只给 runId（open-report 不接受任意路径）；
 *   - 所有写操作过可信来源校验；人工否决 origin=human 落到审计；
 *   - 并发 run 之间只共享 store / summarizer 工厂，不共享令牌、报告缓存与定时器。
 */
import { join } from "node:path";
import { shell } from "electron";
import { createOrchestrator } from "./orchestrator.mjs";
import { createPlanner } from "./planner.mjs";
import { createReviewer } from "./reviewer.mjs";
import { createExecutor } from "./executor.mjs";
import { createSqliteStore } from "./sqlite-store.mjs";
import { createSummarizer } from "./summarizer.mjs";
import { MAX_RUNS } from "./run-registry.mjs";
import { buildMembers, resolveSelection, manualConnectionId } from "./members.mjs";
import { publicStyles } from "./style.mjs";
import { publicPolicies, rankChain } from "./model-policy.mjs";
import { createChatter } from "./chatter.mjs";
import { listCliAgents, matchCliAgent, createCliRunner } from "./cli-agents.mjs";
import { chatCompletionWithFailover } from "../aichat/client.mjs";
import { fullCreed, LAYERS, SCENES } from "../creed/creed.mjs";
import { createWorkspaceStore } from "../creed/workspace-store.mjs";
import { mergeRules } from "../creed/style-rules.mjs";
import { recordRejection } from "../creed/rule-writer.mjs";
import { distill } from "../creed/distiller.mjs";
import { createRuleStore } from "../creed/rule-store.mjs";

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
  // 第一层：产物目录由主进程固定注入 可用/ 与 旧稿-不要用/；渲染层无法指定路径。
  const workspace = createWorkspaceStore({ dir: join(userData, "manager", "workspace") });
  const rulesPath = join(userData, "creed", "rules.json");
  // C4：规则读写收敛到共用 rule-store，工作模式蒸馏与这里写同一份文件、同一套白名单。
  const ruleStore = createRuleStore({ file: rulesPath });
  const loadRules = () => ruleStore.load();
  /** C3/C4：面板编辑、驳回回写与经验蒸馏都经此函数落盘。 */
  function persistRules(rules) {
    return ruleStore.persist(rules);
  }
  const summarizer = createSummarizer({
    dir: join(userData, "manager", "runs"),
    workspace,
    report: (input) =>
      roundtable && typeof roundtable.reportWork === "function"
        ? roundtable.reportWork(input)
        : { ok: false, skipped: true },
    now: () => Date.now(),
  });

  /** 唯一的模型发送器：从 aichat 的 failover 链惰性取 key，key 只在主进程内存。
   *  第二期：按管理员策略重排链（省钱 / 效率），并随角色微调；不碰密钥与白名单。 */
  function buildSend(policy, role) {
    const cfg = aiChat?.config;
    if (!cfg || typeof cfg.failoverChain !== "function")
      throw new Error("未接线 AI 连接，无法执行自动化任务");
    const rawChain = cfg.failoverChain();
    if (!Array.isArray(rawChain) || rawChain.length === 0)
      throw new Error("没有可用的 AI 连接，请先在设置里添加");
    const chain = rankChain(rawChain, policy, role);
    return async (messages, temperature) => {
      const result = await chatCompletionWithFailover(
        { chain, messages, temperature, retry: { max: 1, baseMs: 200 } },
        {},
      );
      return { text: String(result?.text || "") };
    };
  }

  /** 群消息写入：带 group 时会按群路由；没绑群则由内核落到当前活动群。 */
  function groupReport(input = {}, groupId = "") {
    if (!roundtable || typeof roundtable.reportWork !== "function")
      return { ok: false, skipped: true };
    const group = String(groupId || "").slice(0, 80);
    let current = "";
    if (!group && typeof roundtable.stateForUI === "function") {
      try {
        current = String(roundtable.stateForUI()?.activeGroupId || "").slice(0, 80);
      } catch {
        current = "";
      }
    }
    try {
      return roundtable.reportWork({
        ...input,
        ...(group || current ? { group: group || current } : {}),
      });
    } catch (e) {
      emit("[manager] 群消息写入失败：" + String(e?.message || e).slice(0, 120));
      return { ok: false, error: String(e?.message || e).slice(0, 120) };
    }
  }

  // M7：runId → { orch, timer, lastSummary, lastReport, groupId }，多群并发彼此隔离。
  // 隔离语义与上限由 run-registry.mjs 的纯函数单测覆盖，这里持有实际定时器句柄。
  const runs = new Map();
  let activeRunId = null;

  /**
   * 成员清单来源：aichat 连接 + roundtable 嘉宾，全部经纯函数脱敏。
   * 两个来源都做可选链守卫——未接线时给空数组，不抛错。
   */
  function memberList() {
    const connections = aiChat?.config?.publicState?.()?.connections || [];
    let participants = [];
    try {
      participants = roundtable?.stateForUI?.()?.participants || [];
    } catch {
      participants = [];
    }
    return buildMembers({ connections, participants });
  }

  function push(event, data = {}) {
    if (typeof sendToUI === "function") sendToUI("omnibox:manager-event", { event, ...data });
  }

  /** 取目标 run；不传 runId 时用最近启动的（兼容旧 UI 单 run 调用）。 */
  function resolveRun(runId) {
    if (runId && runs.has(String(runId)))
      return { id: String(runId), ctx: runs.get(String(runId)) };
    if (activeRunId && runs.has(activeRunId))
      return { id: activeRunId, ctx: runs.get(activeRunId) };
    return null;
  }

  function stopTimer(ctx) {
    if (ctx && ctx.timer !== null) {
      clearInterval(ctx.timer);
      ctx.timer = null;
    }
  }

  /** 状态到终态时：落报告 + 群汇报 + 停 tick，缓存供 summary/open-report 读取。 */
  async function settle(id, ctx, state) {
    if (!state || !state.summary) return;
    ctx.lastSummary = state.summary;
    try {
      const audit = ctx.orch ? ctx.orch.audit() : [];
      ctx.lastReport = summarizer.writeReport(state.summary, audit);
      // 第五层：报告没落盘就绝不能报「可交付」，缓存里的终检结论同步降级为 pending。
      if (ctx.lastReport && ctx.lastReport.ok !== true && state.summary.delivery) {
        const d = state.summary.delivery;
        d.status = "pending";
        d.failed = [...new Set([...(Array.isArray(d.failed) ? d.failed : []), "report-written"])];
        d.items = [
          ...(Array.isArray(d.items) ? d.items : []).filter((x) => x.id !== "report-written"),
          { id: "report-written", label: "报告已落盘", ok: false, reason: "报告写入失败" },
        ];
        push("manager:delivery-pending", { runId: id, reason: "report-written" });
      }
      push("manager:report", { runId: id, report: ctx.lastReport });
      await summarizer.announce(state.summary);
    } catch (e) {
      emit("[manager] 总结落盘失败：" + String(e?.message || e));
      ctx.lastReport = { ok: false, error: String(e?.message || e).slice(0, 200) };
    }
    stopTimer(ctx);
  }

  async function doTick(id, ctx) {
    if (!ctx || !ctx.orch || !runs.has(id)) return;
    const before = ctx.orch.state();
    if (["done", "failed"].includes(before.status)) {
      stopTimer(ctx);
      return;
    }
    let after;
    try {
      after = await ctx.orch.tick();
    } catch (e) {
      emit("[manager] tick 异常：" + String(e?.message || e));
      push("manager:error", { runId: id, error: String(e?.message || e).slice(0, 200) });
      return;
    }
    push("manager:tick", { runId: id, status: after.status, stats: after.stats });
    if (["done", "failed"].includes(after.status)) await settle(id, ctx, after);
  }

  function startTimer(id, ctx, intervalMs) {
    stopTimer(ctx);
    const ms = Math.max(2000, Math.min(30_000, Math.floor(Number(intervalMs) || 5000)));
    ctx.timer = setInterval(() => void doTick(id, ctx), ms);
    // 首帧立刻推进一次，避免用户点了开始要等一个 tick 才看到规划完成
    void doTick(id, ctx);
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

  register("manager:members", () => ({
    ok: true,
    members: memberList(),
    styles: publicStyles(),
    policies: publicPolicies(),
  }));

  /**
   * 准则查看与项目规则编辑（第三、四层 + C3）：默认只读；
   * add=追加、save=全量替换（面板编辑）、remove=按 id 删除，统一经 persistRules 落盘。
   * 写操作过 assertTrustedSender，规则只收白名单字段，不接收正文/密钥。
   */
  register("manager:creed", (input = {}) => {
    const action = String(input.action || "view");
    if (action === "add" || action === "save") {
      const incoming = mergeRules(Array.isArray(input.rules) ? input.rules : [input]);
      if (!incoming.length)
        return { ok: false, code: "BAD_RULE", error: "规则为空或不属于审美/风格两类" };
      try {
        const merged = persistRules(
          action === "save" ? incoming : [...loadRules(), ...incoming],
        );
        return { ok: true, rules: merged };
      } catch (e) {
        return {
          ok: false,
          code: "RULE_WRITE_FAILED",
          error: String(e?.message || e).slice(0, 200),
        };
      }
    }
    if (action === "remove") {
      const raw = Array.isArray(input.ids) ? input.ids : [input.id];
      const ids = new Set(raw.map((x) => String(x ?? "")).filter(Boolean));
      if (!ids.size) return { ok: false, code: "BAD_RULE", error: "缺少要删除的规则 id" };
      try {
        return { ok: true, rules: persistRules(loadRules().filter((r) => !ids.has(r.id))) };
      } catch (e) {
        return {
          ok: false,
          code: "RULE_WRITE_FAILED",
          error: String(e?.message || e).slice(0, 200),
        };
      }
    }
    return {
      ok: true,
      creed: fullCreed(),
      rules: loadRules(),
      layers: LAYERS.map((l) => ({ id: l.id, label: l.label })),
      scenes: SCENES.map((s) => ({ id: s.id, label: s.label })),
      workspace: { usableDir: workspace.usableDir, quarantineDir: workspace.quarantineDir },
    };
  });

  /**
   * C4 项目群经验蒸馏：从最近一次运行的任务失败、自检未过项与终检未过项提炼规则。
   * 显式调用、不烧模型 token；只读结构化结果，不读 artifact 正文；
   * 落盘经规则存储统一白名单格式，写失败不打断 run 状态。
   */
  register("manager:distill", ({ runId } = {}) => {
    const target = resolveRun(runId);
    const ctx = target?.ctx;
    const state = ctx ? ctx.orch.state() : null;
    const summary = state?.summary || ctx?.lastSummary;
    if (!summary)
      return { ok: false, code: "NO_RUN", error: "还没有可蒸馏的自动化运行，先跑一轮任务" };
    const result = distill({ kind: "run", summary, audit: ctx?.orch ? ctx.orch.audit() : [] });
    if (!result.ok || !result.rules.length)
      return { ok: true, skipped: true, distilled: [], reason: result.reason, rules: loadRules() };
    try {
      const rules = persistRules([...loadRules(), ...result.rules]);
      push("manager:distilled", { runId: target.id, distilled: result.distilled });
      return { ok: true, skipped: false, distilled: result.distilled, reason: result.reason, rules };
    } catch (e) {
      return {
        ok: false,
        code: "RULE_WRITE_FAILED",
        error: String(e?.message || e).slice(0, 200),
        rules: loadRules(),
      };
    }
  });

  /** 手动添加本地模型成员：复用 aichat 连接配置，明文 key 当场入保险库，不经渲染层落盘。 */
  register("manager:member-add", (input = {}) => {
    const config = aiChat?.config;
    if (!config || typeof config.update !== "function")
      return { ok: false, code: "NO_AI_CONFIG", error: "AI 连接配置未接线" };
    const model = String(input.model || "").trim().slice(0, 120);
    const endpoint = String(input.endpoint || "").trim();
    if (!model || !endpoint)
      return { ok: false, code: "BAD_MEMBER", error: "模型与接口地址不能为空" };
    const id = manualConnectionId(
      String(input.id || Math.random().toString(36).slice(2, 10)),
    );
    const result = config.update({
      connection: {
        id,
        label: String(input.name || model).trim().slice(0, 40) || id,
        endpoint,
        modelMode: "manual",
        model,
        ...(input.apiKey ? { apiKey: String(input.apiKey).trim() } : {}),
      },
    });
    if (!result || result.ok !== true)
      return { ok: false, code: "MEMBER_REJECTED", error: result?.error || "添加成员失败" };
    return { ok: true, id, members: memberList() };
  });

  /** 只移除由本模块添加的成员（mgr- 前缀），不动用户在设置里建立的连接。 */
  register("manager:member-remove", (input = {}) => {
    const config = aiChat?.config;
    if (!config || typeof config.update !== "function")
      return { ok: false, code: "NO_AI_CONFIG", error: "AI 连接配置未接线" };
    const id = String(input.id || "").trim();
    if (!id.startsWith("mgr-"))
      return { ok: false, code: "NOT_MANAGED", error: "只能移除自动化面板添加的成员" };
    const result = config.update({ removeConnectionId: id });
    if (!result || result.ok !== true)
      return { ok: false, code: "MEMBER_REJECTED", error: result?.error || "移除成员失败" };
    return { ok: true, id, members: memberList() };
  });

  // P2-A：四个 IPC 的实现体抽成受控函数，行为逐字保留；handler 只做可信校验 + 转调。
  // 编程式入口（delegate*）复用它们，但入参先过白名单，绝不透传渲染层的回调 / 路径。
  const doStart = (input = {}) => {
    if (runs.size >= MAX_RUNS) {
      return { ok: false, code: "TOO_MANY_RUNS", error: "并发自动化任务已达上限 " + MAX_RUNS };
    }
    // 成员来源两者都要：面板传 memberIds，主进程用脱敏清单解析，绝不信任渲染层的成员详情。
    const selection = resolveSelection(memberList(), input?.memberIds);
    const policy = String(input?.policy || "cost");
    let sendPlan, sendReview, sendExec;
    try {
      sendPlan = buildSend(policy, "plan");
      sendReview = buildSend(policy, "review");
      sendExec = buildSend(policy, "execute");
    } catch (e) {
      return { ok: false, code: "NO_AI_CONNECTION", error: String(e?.message || e) };
    }

    // 第二期：消息写群 + 桌面 CLI 成员唤醒。两者都只从内核公开画像取身份。
    const groupId = String(input?.groupId || "").slice(0, 80);
    let orch = null;
    const chatter = createChatter({
      report: (msg) => groupReport(msg, groupId),
      styleId: input?.adminStyle,
      runId: String(input?.runId || "").slice(0, 80),
      lookupTask: (taskId) => {
        try {
          return orch?.tasks().find((t) => String(t?.id) === String(taskId)) || null;
        } catch {
          return null;
        }
      },
      onLog: (m) => emit(m),
    });
    const cliAgents = listCliAgents(
      typeof roundtable?.stateForUI === "function" ? roundtable.stateForUI()?.participants : [],
    );
    const cliRunner = createCliRunner({
      report: (msg) => groupReport(msg, groupId),
      onLog: (m) => emit(m),
    });
    const goal = String(input?.goal || "").slice(0, 300);
    const agentDispatch = async (task) => {
      const agent = matchCliAgent(cliAgents, task);
      if (!agent) return null; // 不适用，继续走本地模型
      return cliRunner.run(agent, task, { goal, group: groupId });
    };

    const executor = createExecutor({
      send: sendExec,
      agentDispatch,
      agentOwner: (task) => matchCliAgent(cliAgents, task)?.name || "",
      roundtable,
      onLog: (m) => emit(m),
      autoMatch: input.autoMatch !== false,
    });
    /**
     * C3：驳回理由自动归类回写。编排器只把理由送进来，去重/落盘在这里完成；
     * 写失败只记审计并推 UI，绝不打断验收与回炉状态机。
     */
    const ruleSink = (input = {}) => {
      const result = recordRejection(input, loadRules());
      if (!result.ok || !result.added)
        return {
          ok: result.ok === true,
          added: false,
          code: result.code,
          layer: result.layer || "",
          scene: result.scene || "",
        };
      try {
        const rules = persistRules(result.rules);
        const saved = rules.find((x) => x.id === result.rule.id) || result.rule;
        push("manager:rule-added", {
          runId: String(input.runId || "").slice(0, 80),
          rule: {
            id: saved.id,
            layer: saved.layer || "",
            kind: saved.kind,
            scene: saved.scene,
            source: saved.source,
            text: saved.text,
          },
        });
        return { ok: true, added: true, layer: saved.layer || "", scene: saved.scene };
      } catch (e) {
        emit("[manager] 驳回规则回写失败：" + String(e?.message || e).slice(0, 120));
        return {
          ok: false,
          code: "RULE_WRITE_FAILED",
          layer: result.layer || "",
          scene: result.scene || "",
        };
      }
    };

    orch = createOrchestrator({
      planner: createPlanner({ send: sendPlan, onLog: (m) => emit(m) }),
      executor,
      reviewer: createReviewer({ send: sendReview, onLog: (m) => emit(m) }),
      store,
      workspace,
      ruleSource: loadRules,
      ruleSink,
      onLog: (e) => {
        push("manager:event", e);
        chatter.onEvent(e);
      },
    });
    const startInput = {
      ...input,
      ...(selection.members.length
        ? { members: selection.members, channels: selection.channels }
        : {}),
    };
    const started = orch.start(startInput);
    const id = String(started.runId);
    const ctx = {
      orch,
      timer: null,
      lastSummary: null,
      lastReport: null,
      groupId,
      chatter,
      cliRunner,
    };
    runs.set(id, ctx);
    activeRunId = id;
    startTimer(id, ctx, input?.tickMs);
    push("manager:start", { runId: id, groupId, policy, cliAgents: cliAgents.length });
    return { ok: true, state: started, runId: id };
  };
  register("manager:start", doStart);

  const doStatus = ({ runId } = {}) => {
    const target = resolveRun(runId);
    if (!target)
      return { ok: true, state: { status: "idle", stats: {} }, remainingMs: 0, runs: [] };
    const state = target.ctx.orch.state();
    const remainingMs =
      state.status === "running" ? Math.max(0, Number(state.deadlineAt || 0) - Date.now()) : 0;
    return {
      ok: true,
      state,
      remainingMs,
      tasks: target.ctx.orch.tasks(),
      runId: target.id,
      runs: [...runs.keys()],
    };
  };
  register("manager:status", doStatus);

  const doSummary = ({ runId } = {}) => {
    const target = resolveRun(runId);
    const ctx = target?.ctx;
    const state = ctx ? ctx.orch.state() : null;
    const summary = state?.summary || ctx?.lastSummary;
    return {
      ok: true,
      summary: summary || null,
      report: summary ? ctx.lastReport || summarizer.writeReport(summary, ctx.orch.audit()) : null,
      runId: target?.id || null,
    };
  };
  register("manager:summary", doSummary);

  const doStop = ({ reason, runId, mode } = {}) => {
    const target = resolveRun(runId);
    if (!target) return { ok: false, error: "当前没有运行中的自动化任务" };
    const stopMode = String(mode) === "immediate" ? "immediate" : "grace";
    const state = target.ctx.orch.stop(String(reason || "human").slice(0, 80), stopMode);
    stopTimer(target.ctx);
    push("manager:stop", { runId: target.id, reason, mode: stopMode });
    // 立即终止也要落报告 + 群汇报，并把已唤醒的桌面成员进程一并收掉
    if (stopMode === "immediate") {
      try {
        target.ctx.cliRunner?.killAll();
      } catch (e) {
        emit("[manager] 桌面成员终止失败：" + String(e?.message || e).slice(0, 120));
      }
      void settle(target.id, target.ctx, state);
    }
    return { ok: true, state, runId: target.id };
  };
  register("manager:stop", doStop);

  register("manager:approve", async ({ taskId, verdict, reason, by, runId } = {}) => {
    const target = resolveRun(runId);
    if (!target) return { ok: false, error: "当前没有运行中的自动化任务" };
    const v = String(verdict || "reject").toLowerCase() === "pass" ? "pass" : "reject";
    // 面板只提供「人工否决」按钮；pass 仍走模型自动验收，禁止 UI 直接放行。
    if (v === "pass")
      return { ok: false, code: "HUMAN_PASS_DISABLED", error: "人工只能否决，通过由模型自动验收" };
    try {
      const state = await target.ctx.orch.rejectHuman(
        String(taskId || ""),
        String(reason || "人工否决").slice(0, 260),
        String(by || "user").slice(0, 40),
      );
      push("manager:human", { runId: target.id, taskId, by });
      return { ok: true, state, runId: target.id };
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200), code: e?.code || null };
    }
  });

  register("manager:open-report", async ({ runId } = {}) => {
    const target = resolveRun(runId);
    const ctx = target?.ctx;
    const id = ctx?.lastReport?.runId || ctx?.lastSummary?.runId || target?.id;
    if (!id) return { ok: false, error: "还没有可打开的报告" };
    const dir = join(
      userData,
      "manager",
      "runs",
      String(id)
        .replace(/[^A-Za-z0-9_-]/g, "")
        .slice(0, 80),
    );
    await shell.openPath(dir);
    return { ok: true, dir, runId: id };
  });

  return {
    store,
    summarizer,
    // P2-A：供主进程 AI 工具循环使用的受控入口。入参白名单；出参经 delegate.mjs
    // 再投影一次才回模型，这里也不把报告正文 / 绝对路径 / 密钥放进返回值。
    delegateStart: (input = {}) => {
      const clean = {};
      if (input?.goal != null) clean.goal = String(input.goal).slice(0, 300);
      if (input?.groupId != null) clean.groupId = String(input.groupId).slice(0, 80);
      if (Array.isArray(input?.memberIds))
        clean.memberIds = input.memberIds.slice(0, 16).map((x) => String(x).slice(0, 80));
      if (input?.policy != null) clean.policy = String(input.policy).slice(0, 24);
      if (Array.isArray(input?.manualTasks))
        clean.manualTasks = input.manualTasks.slice(0, 16).map((t) => ({
          title: String(t?.title || "").slice(0, 200),
          ...(t?.assigneeName ? { assigneeName: String(t.assigneeName).slice(0, 40) } : {}),
          ...(t?.acceptance ? { acceptance: String(t.acceptance).slice(0, 500) } : {}),
        }));
      for (const key of ["maxTasks", "durationMs"]) {
        const n = Number(input?.[key]);
        if (Number.isFinite(n) && n > 0) clean[key] = n;
      }
      return doStart(clean);
    },
    delegateStop: (runId, mode = "immediate") =>
      doStop({
        runId: String(runId || "").slice(0, 80),
        reason: "aichat-delegate",
        mode: String(mode) === "grace" ? "grace" : "immediate",
      }),
    delegateStatus: (runId) => doStatus({ runId: String(runId || "").slice(0, 80) }),
    delegateSummary: (runId) => {
      const r = doSummary({ runId: String(runId || "").slice(0, 80) });
      return {
        ok: r?.ok !== false,
        runId: r?.runId || null,
        summary: r?.summary || null,
        reportId: String(r?.report?.runId || "").slice(0, 80) || null,
      };
    },
    state: () => {
      const target = resolveRun(undefined);
      return target ? target.ctx.orch.state() : { status: "idle", stats: {} };
    },
    runIds: () => [...runs.keys()],
    dispose: () => {
      for (const ctx of runs.values()) stopTimer(ctx);
      for (const ctx of runs.values()) {
        try {
          ctx.cliRunner?.killAll();
        } catch {
          /* 已退出 */
        }
      }
      runs.clear();
      activeRunId = null;
      try {
        store.close();
      } catch {
        /* 已关闭 */
      }
    },
  };
}
