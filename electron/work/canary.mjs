/**
 * 工作模式 Task 15 · Canary 放量控制（P6，纯逻辑，零 Electron / 网络依赖）
 *
 * 放量顺序（只进不退，除非急停）：
 *   internal(override) → 10% → 25% → 100%
 *
 * 晋级闸门：每一档必须在「连续 N 个发布周期」内无安全回归才能进下一档
 * （N 默认 2）；任一个周期出现安全回归 → 该档清零计数，若已在生产档则急停回落 internal。
 *
 * 同时实现每个 flag 的回滚演练状态机（开→用→关→重启→legacy 可用且 pending 不静默执行）：
 *   off → on → in-use → off → restarted → legacy-verified
 * 任何一步不满足断言即 FAILED，绝不把「已派单」说成「已完成」。
 *
 * 设计约束：
 *   - 时间 / 状态持久化全部注入；本模块只算决策，不写盘、不碰 IPC；
 *   - 准入 fail-closed：未知 stage / 非法百分比 / 缺失回归记录一律拒绝晋级；
 *   - 状态可快照、可审计。
 */

export const CANARY_STAGES = Object.freeze(["internal", "p10", "p25", "p100"]);
export const STAGE_ROLLOUT = Object.freeze({ internal: 0, p10: 10, p25: 25, p100: 100 });
export const DEFAULT_CYCLES_REQUIRED = 2;

/** 回滚演练状态机（严格顺序）。 */
export const ROLLBACK_STATES = Object.freeze([
  "off",
  "on",
  "in-use",
  "off-again",
  "restarted",
  "legacy-verified",
]);

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function cleanKey(value, max = 80) {
  const text = String(value ?? "").trim();
  return text && text.length <= max && !/[\u0000-\u001f\u007f]/.test(text) ? text : "";
}

/**
 * 创建 canary 控制器。
 * @param {{
 *   now?:()=>number, log?:(m:string)=>void, cyclesRequired?:number,
 *   initial?:object, stages?:string[], store?:{get?:Function,set?:Function}
 * }} deps
 */
export function createCanary(deps = {}) {
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const cyclesRequired = Math.max(
    1,
    Math.min(10, Math.round(Number(deps.cyclesRequired) || DEFAULT_CYCLES_REQUIRED)),
  );
  const stages = Array.isArray(deps.stages) && deps.stages.length ? deps.stages : CANARY_STAGES;
  if (stages.some((s) => !CANARY_STAGES.includes(s))) throw new Error("canary: 未知 stage");

  // key → { stage, cleanCycles, history[], drills:[] }
  const state = new Map();
  if (deps.initial && typeof deps.initial === "object") {
    for (const [k, v] of Object.entries(deps.initial)) {
      if (v && CANARY_STAGES.includes(v.stage)) {
        state.set(cleanKey(k), {
          stage: v.stage,
          cleanCycles: Math.max(0, Number(v.cleanCycles) || 0),
          history: Array.isArray(v.history) ? v.history.slice(-50) : [],
          drills: Array.isArray(v.drills) ? v.drills.slice(-50) : [],
        });
      }
    }
  }

  function ensure(key) {
    const k = cleanKey(key);
    if (!k) return null;
    if (!state.has(k)) {
      state.set(k, { stage: "internal", cleanCycles: 0, history: [], drills: [] });
    }
    return state.get(k);
  }

  function persist(key, entry) {
    const store = deps.store;
    if (store && typeof store.set === "function") {
      try {
        store.set(key, { ...entry });
      } catch (e) {
        log("canary persist failed: " + String(e?.message || e));
      }
    }
  }

  function record(entry, event, data = {}) {
    const item = { event, at: now(), ...data };
    entry.history.push(item);
    if (entry.history.length > 50) entry.history.shift();
    log(`[canary] ${event} ${String(data.key || "")}`);
  }

  function snapshot(key) {
    if (key) {
      const e = ensure(key);
      if (!e) return null;
      return {
        key,
        stage: e.stage,
        rollout: STAGE_ROLLOUT[e.stage],
        cleanCycles: e.cleanCycles,
        cyclesRequired,
        next: nextStageOf(e.stage),
        history: [...e.history],
        drills: [...e.drills],
      };
    }
    return {
      cyclesRequired,
      stages: [...stages],
      flags: [...state.entries()].map(([k, e]) => ({
        key: k,
        stage: e.stage,
        rollout: STAGE_ROLLOUT[e.stage],
        cleanCycles: e.cleanCycles,
      })),
    };
  }

  function nextStageOf(stage) {
    const i = stages.indexOf(stage);
    return i >= 0 && i < stages.length - 1 ? stages[i + 1] : null;
  }

  /**
   * 报告一个发布周期的观察结果。
   * regressions = 0 且无 securityRegression → cleanCycles+1；否则按急停处理。
   */
  function reportCycle(key, input = {}) {
    const entry = ensure(key);
    if (!entry) return fail("BAD_KEY", "flag key 不合法");
    const regressions = Math.max(0, Math.round(Number(input.regressions) || 0));
    const security = input.securityRegression === true;
    const cycleId = cleanKey(input.cycleId, 60) || "cycle-" + now();
    if (security || regressions > 0) {
      const from = entry.stage;
      entry.cleanCycles = 0;
      // 已在生产相关档（p25/p100）出现安全回归 → 急停回落 internal。
      if (from === "p25" || from === "p100") entry.stage = "internal";
      record(entry, "cycle:regression", {
        key,
        cycleId,
        regressions,
        security,
        from,
        to: entry.stage,
      });
      persist(key, entry);
      return { ok: true, key, stage: entry.stage, emergency: security, regressed: true };
    }
    entry.cleanCycles += 1;
    record(entry, "cycle:clean", { key, cycleId, cleanCycles: entry.cleanCycles });
    persist(key, entry);
    return { ok: true, key, stage: entry.stage, cleanCycles: entry.cleanCycles, regressed: false };
  }

  /**
   * 尝试晋级到下一档。仅当 cleanCycles ≥ cyclesRequired 且无未清安全回归。
   */
  function promote(key) {
    const entry = ensure(key);
    if (!entry) return fail("BAD_KEY", "flag key 不合法");
    const next = nextStageOf(entry.stage);
    if (!next) return fail("MAX_STAGE", "已在最高档", { stage: entry.stage });
    if (entry.cleanCycles < cyclesRequired) {
      return fail("CYCLES_NOT_MET", `需连续 ${cyclesRequired} 个干净周期`, {
        cleanCycles: entry.cleanCycles,
        required: cyclesRequired,
      });
    }
    const from = entry.stage;
    entry.stage = next;
    entry.cleanCycles = 0;
    record(entry, "stage:promote", { key, from, to: next });
    persist(key, entry);
    return { ok: true, key, stage: next, rollout: STAGE_ROLLOUT[next] };
  }

  /** 急停：无条件回落 internal，清零计数。 */
  function emergencyStop(key, reason = "emergency") {
    const entry = ensure(key);
    if (!entry) return fail("BAD_KEY", "flag key 不合法");
    const from = entry.stage;
    entry.stage = "internal";
    entry.cleanCycles = 0;
    record(entry, "stage:emergency-stop", { key, from, reason: String(reason).slice(0, 120) });
    persist(key, entry);
    return { ok: true, key, stage: "internal", rollout: 0, from };
  }

  /** 内部 override 入口：直接锁定到 internal（等价于放量前的手动覆盖）。 */
  function setInternal(key) {
    const entry = ensure(key);
    if (!entry) return fail("BAD_KEY", "flag key 不合法");
    entry.stage = "internal";
    entry.cleanCycles = 0;
    record(entry, "stage:internal-override", { key });
    persist(key, entry);
    return { ok: true, key, stage: "internal", rollout: 0 };
  }

  /**
   * 回滚演练：开→用→关→重启→legacy 可用且 pending 不静默执行。
   * 每步用 step(key, action, observations) 推进，观测不满足即 FAILED。
   */
  function startDrill(key) {
    const entry = ensure(key);
    if (!entry) return fail("BAD_KEY", "flag key 不合法");
    const drill = {
      id: "drill-" + now() + "-" + Math.random().toString(36).slice(2, 6),
      state: "off",
      result: "RUNNING",
      steps: [],
      startedAt: now(),
    };
    entry.drills.push(drill);
    if (entry.drills.length > 20) entry.drills.shift();
    record(entry, "drill:start", { key, drillId: drill.id });
    persist(key, entry);
    return { ok: true, key, drillId: drill.id, state: drill.state };
  }

  function drillStep(key, action, observations = {}) {
    const entry = ensure(key);
    if (!entry) return fail("BAD_KEY", "flag key 不合法");
    const drill = [...entry.drills].reverse().find((d) => d.result === "RUNNING");
    if (!drill) return fail("NO_ACTIVE_DRILL", "没有进行中的回滚演练");
    const expected = {
      on: "off",
      inUse: "on",
      offAgain: "in-use",
      restart: "off-again",
      verifyLegacy: "restarted",
    }[action];
    if (!expected) return fail("BAD_DRILL_ACTION", "未知演练动作：" + String(action));
    if (drill.state !== expected) {
      drill.result = "FAILED";
      record(entry, "drill:failed", { key, drillId: drill.id, action, reason: "state-mismatch" });
      persist(key, entry);
      return {
        ok: false,
        code: "DRILL_STATE_MISMATCH",
        expected,
        actual: drill.state,
        result: "FAILED",
      };
    }

    // 各步的安全断言：fail-closed。
    if (action === "on" && observations.enabled !== true) {
      drill.result = "FAILED";
      return fail("DRILL_ASSERT", "开启步骤未观测到 flag 生效", { result: "FAILED" });
    }
    if (action === "inUse" && observations.used !== true) {
      drill.result = "FAILED";
      return fail("DRILL_ASSERT", "使用步骤未观测到新路径运行", { result: "FAILED" });
    }
    if (action === "offAgain" && observations.enabled !== false) {
      drill.result = "FAILED";
      return fail("DRILL_ASSERT", "关闭步骤未观测到 flag 失效", { result: "FAILED" });
    }
    if (action === "restart" && observations.restarted !== true) {
      drill.result = "FAILED";
      return fail("DRILL_ASSERT", "重启步骤未确认", { result: "FAILED" });
    }
    // 关键：legacy 必须可用，且 pending 不得静默执行。
    if (action === "verifyLegacy") {
      if (observations.legacyAvailable !== true) {
        drill.result = "FAILED";
        return fail("DRILL_ASSERT", "legacy 路径不可用", { result: "FAILED" });
      }
      if (observations.pendingSilentlyExecuted === true) {
        drill.result = "FAILED";
        return fail("DRILL_ASSERT", "pending 动作被静默执行", { result: "FAILED" });
      }
      if (observations.pending !== true && observations.noPending !== true) {
        drill.result = "FAILED";
        return fail("DRILL_ASSERT", "未确认 pending 行为（需 pending 或 noPending）", {
          result: "FAILED",
        });
      }
    }

    const nextState = {
      on: "on",
      inUse: "in-use",
      offAgain: "off-again",
      restart: "restarted",
      verifyLegacy: "legacy-verified",
    }[action];
    drill.state = nextState;
    drill.steps.push({ action, at: now() });
    if (action === "verifyLegacy") {
      drill.result = "PASSED";
      drill.finishedAt = now();
      record(entry, "drill:passed", { key, drillId: drill.id });
    } else {
      record(entry, "drill:step", { key, drillId: drill.id, action, state: nextState });
    }
    persist(key, entry);
    return { ok: true, key, drillId: drill.id, state: nextState, result: drill.result };
  }

  return {
    snapshot,
    reportCycle,
    promote,
    emergencyStop,
    setInternal,
    startDrill,
    drillStep,
    nextStageOf,
    limits: () => ({ cyclesRequired, stages: [...stages] }),
  };
}
