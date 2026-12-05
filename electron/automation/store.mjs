/**
 * 阶段4 · 本地定时自动化（local-first，零外发）
 *
 * 对比 OpenClaw 的 cron / heartbeat：只做「本地定时触发已注册受控动作」，
 * 支持 once / every / 5 字段 cron + IANA 时区（解析在同目录纯函数 cron.mjs）；
 * 不做任意命令调度、不做 webhook / 远程节点。
 *
 * 安全不变量（不可放宽，沿用 P2 / 阶段2 / 阶段3 纪律）：
 *   1. 任务只能引用「已注册技能命令」：plugin/cmd 必须命中注入的 skillBindings，
 *      argv 走 validateSkillArgs 白名单（只收 @引用），不接受任意命令字符串 / shell 元字符。
 *   2. 到点只通过注入的 run(job) 回调调用 executor.call('cli_run', ..., {origin:'automation'})，
 *      复用 capabilities → security.classify → gate.submit → runner 全链；不新增执行入口。
 *   3. 本模块不持有 gate.confirm / reject，mutating 任务到点进 pending，只能由用户在 UI 确认；
 *      origin 固定 'automation'（按确认闸的多队列隔离，独立于 ui 通道），任务不可自定义来源。
 *   4. 只写本机 SQLite（复用 roundtable/sqlite.mjs 适配层），零外发；不 import electron、不碰 main.mjs。
 *   5. 一次性任务执行后置 enabled=false；周期/cron 推进 nextAt；重复 tick 不会重复触发。
 *   6. 启动漏跑默认 skip（只记 missed 并推进 nextAt），missedPolicy='run' 才补跑一次；
 *      运行历史只存归因字段，不记命令正文与返回值。
 *
 * 纯模块：可被 Node 直接自检。
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDatabase } from "../roundtable/sqlite.mjs";
import { validateSkillArgs } from "../cli/skills.mjs";
import { nextCronAt } from "./cron.mjs";

export const SCHEDULE_KINDS = Object.freeze(["once", "every", "cron"]);
export const AUTOMATION_ORIGIN = "automation";
export const MAX_JOBS = 50;
export const MAX_NAME_CHARS = 80;
export const MIN_EVERY_MS = 60_000; // 最短 1 分钟，防止高频轰炸确认闸
export const MAX_EVERY_MS = 30 * 24 * 60 * 60 * 1000; // 最长 30 天
export const DEFAULT_TZ = "Asia/Shanghai";
export const MISSED_POLICIES = Object.freeze(["skip", "run"]);

/**
 * 校验一条定时任务的命令引用。fail-closed：
 * 未注入 skillBindings、plugin/cmd 未注册、argv 含非法形态，都拒绝。
 * 返回 { ok, cmdText?, plugin?, cmd?, argv? } 或 { ok:false, code, error }。
 */
export function validateJobCommand(task, skillBindings) {
  if (!skillBindings || typeof skillBindings.appById !== "function")
    return { ok: false, code: "NO_SKILL_BINDINGS", error: "技能绑定表不可用" };
  if (!task || typeof task !== "object")
    return { ok: false, code: "BAD_TASK", error: "任务格式不合法" };
  const plugin = String(task.plugin || "").toLowerCase();
  const cmd = String(task.cmd || "").toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(plugin) || !/^[a-z][a-z0-9_-]{0,31}$/.test(cmd))
    return { ok: false, code: "BAD_COMMAND_REF", error: "技能名/命令名格式不合法" };
  const app = skillBindings.appById(plugin);
  if (!app || !app.skill)
    return { ok: false, code: "UNKNOWN_SKILL", error: "定时任务只能引用已注册技能命令" };
  const def = app.commands[cmd];
  if (!def || !def.bundled)
    return { ok: false, code: "UNKNOWN_SKILL_COMMAND", error: "该技能没有此命令" };
  const checked = validateSkillArgs(def.bundled, task.argv);
  if (!checked.ok) return checked;
  // 不接受任务自定义 origin / 任意命令串；cmdText 由已校验字段拼出，不读 task 的原始字符串。
  const cmdText = [plugin, cmd, ...checked.args].join(" ");
  return { ok: true, plugin, cmd, argv: checked.args, cmdText, mutating: !!def.mutating };
}

/** 校验调度描述，返回规范化的 schedule 或拒绝原因。 */
export function validateSchedule(schedule, now = Date.now()) {
  if (!schedule || typeof schedule !== "object")
    return { ok: false, code: "BAD_SCHEDULE", error: "缺少调度描述" };
  const kind = String(schedule.kind || "");
  if (!SCHEDULE_KINDS.includes(kind))
    return { ok: false, code: "BAD_SCHEDULE_KIND", error: "调度类型只支持 once / every / cron" };
  if (kind === "cron") {
    const missedPolicy = String(schedule.missedPolicy || "skip");
    if (!MISSED_POLICIES.includes(missedPolicy))
      return {
        ok: false,
        code: "BAD_MISSED_POLICY",
        error: "漏跑策略只支持 skip / run",
      };
    const next = nextCronAt(schedule.expr, schedule.tz || DEFAULT_TZ, now);
    if (!next.ok) return next;
    return {
      ok: true,
      schedule: {
        kind: "cron",
        expr: String(schedule.expr).trim(),
        tz: String(schedule.tz || DEFAULT_TZ).trim(),
        missedPolicy,
      },
    };
  }
  if (kind === "once") {
    const at = Number(schedule.at);
    // 必须是未来时点：过去/当前时间直接拒绝，避免创建即执行造成困惑；
    // 「立即执行一次」由 IPC 的 automation:run 手动触发覆盖。
    if (!Number.isFinite(at) || at <= now || at > now + 3650 * 24 * 60 * 60 * 1000)
      return { ok: false, code: "BAD_AT", error: "一次性任务时间必须是将来的时点" };
    return { ok: true, schedule: { kind: "once", at: Math.floor(at) } };
  }
  const everyMs = Number(schedule.everyMs);
  if (!Number.isFinite(everyMs) || everyMs < MIN_EVERY_MS || everyMs > MAX_EVERY_MS)
    return {
      ok: false,
      code: "BAD_INTERVAL",
      error: `周期需在 ${MIN_EVERY_MS / 1000}s ~ ${MAX_EVERY_MS / 86400000}天之间`,
    };
  return { ok: true, schedule: { kind: "every", everyMs: Math.floor(everyMs) } };
}

function normalizeName(name) {
  return String(name || "")
    .trim()
    .slice(0, MAX_NAME_CHARS);
}

let seq = 0;
function nextId(now) {
  seq += 1;
  return "j" + now.toString(36) + "-" + seq.toString(36);
}

/**
 * 创建自动化任务库。
 * @param {object}   opts
 * @param {string}   opts.file            SQLite 文件路径
 * @param {Function} opts.run             执行回调 (job) => Promise<result>，由 wire 注入 executor 调用
 * @param {object}   opts.skillBindings    技能绑定表（createSkillBindings 的返回）
 * @param {Function} [opts.now]            时钟，便于自检注入
 * @param {Function} [opts.log]
 */
export function createAutomationStore({
  file,
  run,
  skillBindings,
  now = () => Date.now(),
  log,
} = {}) {
  if (!file) throw new Error("automation store 需要 file");
  if (typeof run !== "function") throw new Error("automation store 需要 run 执行器");
  const emit = typeof log === "function" ? log : () => {};
  mkdirSync(dirname(file), { recursive: true });
  const db = openDatabase(file);
  db.exec(
    "CREATE TABLE IF NOT EXISTS jobs (" +
      "id TEXT PRIMARY KEY, name TEXT, plugin TEXT, cmd TEXT, argv TEXT, schedule TEXT, " +
      "enabled INTEGER, source TEXT, createdAt INTEGER, nextAt INTEGER, " +
      "lastRunAt INTEGER, lastStatus TEXT, runCount INTEGER)",
  );
  // S2：运行历史只存归因字段（时间/状态/短标识），不记命令正文与返回值
  db.exec(
    "CREATE TABLE IF NOT EXISTS runs (" +
      "id TEXT PRIMARY KEY, jobId TEXT, at INTEGER, status TEXT, detail TEXT, origin TEXT)",
  );

  /** 下一次触发时刻：周期从当前时刻起算，cron 由表达式+时区计算，once 保持原值 */
  function nextFor(schedule, t) {
    if (schedule?.kind === "every") return t + Number(schedule.everyMs);
    if (schedule?.kind === "cron") {
      const r = nextCronAt(schedule.expr, schedule.tz || DEFAULT_TZ, t);
      return r.ok ? r.at : t + MIN_EVERY_MS;
    }
    return t;
  }

  function recordRun(jobId, at, status, detail) {
    db.prepare("INSERT INTO runs (id,jobId,at,status,detail,origin) VALUES (?,?,?,?,?,?)").run(
      nextId(at),
      String(jobId),
      at,
      String(status || "").slice(0, 24),
      String(detail || "").slice(0, 120),
      AUTOMATION_ORIGIN,
    );
  }

  const rowToJob = (r) =>
    r && {
      id: r.id,
      name: r.name,
      plugin: r.plugin,
      cmd: r.cmd,
      argv: JSON.parse(r.argv || "[]"),
      schedule: JSON.parse(r.schedule || "{}"),
      enabled: !!r.enabled,
      source: r.source,
      createdAt: r.createdAt,
      nextAt: r.nextAt,
      lastRunAt: r.lastRunAt || null,
      lastStatus: r.lastStatus || "never",
      runCount: r.runCount || 0,
    };

  function count() {
    return Number(db.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n || 0);
  }

  /** 新增任务。任何字段非法都 fail-closed，不落库。 */
  function add(input = {}) {
    const t = now();
    const cmd = validateJobCommand(input, skillBindings);
    if (!cmd.ok) return cmd;
    const sch = validateSchedule(input.schedule, t);
    if (!sch.ok) return sch;
    const name = normalizeName(input.name) || cmd.cmdText;
    if (count() >= MAX_JOBS)
      return { ok: false, code: "JOB_LIMIT", error: `定时任务最多 ${MAX_JOBS} 条` };
    const id = nextId(t);
    const nextAt = sch.schedule.kind === "once" ? sch.schedule.at : nextFor(sch.schedule, t);
    db.prepare(
      "INSERT INTO jobs (id,name,plugin,cmd,argv,schedule,enabled,source,createdAt,nextAt,lastRunAt,lastStatus,runCount) " +
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      name,
      cmd.plugin,
      cmd.cmd,
      JSON.stringify(cmd.argv),
      JSON.stringify(sch.schedule),
      1,
      "user",
      t,
      nextAt,
      null,
      "never",
      0,
    );
    return { ok: true, job: get(id), cmdText: cmd.cmdText };
  }

  function get(id) {
    const r = db.prepare("SELECT * FROM jobs WHERE id=?").get(String(id || ""));
    return rowToJob(r) || null;
  }

  function list() {
    return db.prepare("SELECT * FROM jobs ORDER BY createdAt DESC").all().map(rowToJob);
  }

  function remove(id) {
    const r = db.prepare("DELETE FROM jobs WHERE id=?").run(String(id || ""));
    return { ok: true, removed: Number(r?.changes || 0) > 0 };
  }

  /** 启停任务；重新启用时按当前时间重置 nextAt，避免积压后立刻连跑。 */
  function toggle(id, enabled) {
    const job = get(id);
    if (!job) return { ok: false, code: "UNKNOWN_JOB", error: "没有这条定时任务" };
    const on = !!enabled;
    const nextAt = on ? nextFor(job.schedule, now()) : job.nextAt;
    db.prepare("UPDATE jobs SET enabled=?, nextAt=? WHERE id=?").run(on ? 1 : 0, nextAt, job.id);
    return { ok: true, job: get(job.id) };
  }

  /** 列出当前到期且启用的任务（不改状态）。once 到点即到期；every 到 nextAt 到期。 */
  function due() {
    const t = now();
    return list().filter((j) => j.enabled && j.nextAt && j.nextAt <= t);
  }

  /**
   * 真正执行一条到期任务：只经 run 回调，不改命令、不自行确认。
   * mutating 任务拿到的是 pending 结果，记录 lastStatus='pending' 等 UI 确认。
   */
  async function fire(id) {
    const job = get(id);
    if (!job || !job.enabled) return { ok: false, code: "NOT_DUE", error: "任务不存在或已停用" };
    const t = now();
    const cmdText = [job.plugin, job.cmd, ...job.argv].join(" ");
    let result;
    try {
      result = await run({ ...job, cmdText, origin: AUTOMATION_ORIGIN });
    } catch (e) {
      result = { ok: false, code: "AUTOMATION_FAILED", msg: String(e?.message || e).slice(0, 200) };
    }
    const status = result?.pending ? "pending" : result?.ok === false ? "failed" : "done";
    // once 执行后停用；every 推进到下一个周期（从本次实际时刻起算，避免积压连跑）。
    const enabled = job.schedule.kind === "once" ? 0 : 1;
    const nextAt = job.schedule.kind === "once" ? job.nextAt : nextFor(job.schedule, t);
    db.prepare(
      "UPDATE jobs SET enabled=?, nextAt=?, lastRunAt=?, lastStatus=?, runCount=runCount+1 WHERE id=?",
    ).run(enabled, nextAt, t, status, job.id);
    recordRun(job.id, t, status, result?.pending ? "PENDING" : result?.code || "OK");
    emit(`[automation] 执行 ${job.id} ${cmdText} → ${status}`);
    return { ok: result?.ok !== false, status, result, job: get(job.id) };
  }

  /** 扫描并执行所有到期任务。返回逐条结果，单条失败不影响其它。 */
  async function tick() {
    const results = [];
    for (const job of due()) results.push({ id: job.id, ...(await fire(job.id)) });
    return results;
  }

  /** 运行历史：默认最近 10 条，最多 50 条；只含归因字段，不记命令正文与返回值 */
  function history(id, limit = 10) {
    const cap = Math.max(1, Math.min(50, Number(limit) || 10));
    const key = String(id || "");
    const rows = key
      ? db.prepare("SELECT * FROM runs WHERE jobId=? ORDER BY at DESC LIMIT ?").all(key, cap)
      : db.prepare("SELECT * FROM runs ORDER BY at DESC LIMIT ?").all(cap);
    return {
      ok: true,
      items: rows.map((r) => ({
        id: r.id,
        jobId: r.jobId,
        at: r.at,
        status: r.status,
        detail: r.detail,
        origin: r.origin,
      })),
    };
  }

  /**
   * S2 启动漏跑恢复：扫描 nextAt<=now 的启用任务。
   * 默认 skip —— 只写 lastStatus='missed' 并把 nextAt 推到未来，绝不补跑；
   * missedPolicy='run' 才补跑一次（仍走 fire 的 gate 链），不会追补多次。
   */
  async function recoverMissed() {
    const t = now();
    const missed = list().filter((j) => j.enabled && j.nextAt && j.nextAt <= t);
    const results = [];
    for (const job of missed) {
      const policy = job.schedule?.kind === "cron" ? job.schedule.missedPolicy || "skip" : "skip";
      if (policy === "run") {
        results.push({ id: job.id, ...(await fire(job.id)) });
        continue;
      }
      const nextAt = nextFor(job.schedule, t);
      db.prepare("UPDATE jobs SET lastStatus='missed', lastRunAt=?, nextAt=? WHERE id=?").run(
        t,
        nextAt,
        job.id,
      );
      recordRun(job.id, t, "missed", "SKIPPED");
      emit(`[automation] 漏跑跳过 ${job.id}（不补跑）`);
      results.push({ id: job.id, ok: true, status: "missed" });
    }
    return results;
  }

  function stats() {
    const rows = list();
    const byStatus = {};
    for (const j of rows) byStatus[j.lastStatus] = (byStatus[j.lastStatus] || 0) + 1;
    return {
      ok: true,
      total: rows.length,
      enabled: rows.filter((j) => j.enabled).length,
      byStatus,
      max: MAX_JOBS,
      origin: AUTOMATION_ORIGIN,
      runs: Number(db.prepare("SELECT COUNT(*) AS n FROM runs").get()?.n || 0),
    };
  }

  function close() {
    try {
      db.close();
    } catch {
      /* 重复关闭无害 */
    }
  }

  return { add, get, list, remove, toggle, due, fire, tick, history, recoverMissed, stats, close, count };
}
