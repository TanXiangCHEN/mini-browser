/**
 * P2-B · 对话化定时任务：工具定义 / 参数整形 / 结果投影（纯模块）
 *
 * 安全不变量（与 automation/store.mjs 的 fail-closed 一致）：
 *   1. 模型只能给 plugin/cmd 引用与调度描述，cmdText / command / argv / shell 一律 ARGS_REJECTED；
 *   2. plugin/cmd 只允许 /^[a-z][a-z0-9_-]{0,31}$/，最终由 validateJobCommand 对照绑定表二次拒绝；
 *   3. schedule 只透传白名单字段，tz/expr 交给 validateSchedule → nextCronAt 判；
 *   4. 本模块不持有 confirm / reject，automation_run 的 pending 原样回灌 UI 确认卡；
 *   5. 结果只投影公开字段，不回 argv 原文、命令正文、run 返回值正文与绝对路径。
 *
 * 无 Electron / 网络 / SQLite 依赖，可直接纯 Node 自检。
 */

export const AUTOMATION_TOOL_NAMES = new Set([
  "automation_list",
  "automation_create",
  "automation_pause",
  "automation_run",
  "automation_history",
]);

const CMD_REF_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const FORBIDDEN_CREATE_FIELDS = ["cmdText", "command", "argv", "shell", "origin"];
const SCHEDULE_FIELDS = ["kind", "expr", "tz", "at", "everyMs", "missedPolicy"];
const NUMERIC_SCHEDULE_FIELDS = new Set(["at", "everyMs"]);

export const AUTOMATION_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "automation_list",
      description: "列出本机定时任务（只读，只回脱敏摘要）",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "automation_create",
      description: "创建定时任务；只引用已注册技能命令，不能传命令串或参数串",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "任务名，不超过 80 字" },
          plugin: { type: "string", description: "已注册技能 id" },
          cmd: { type: "string", description: "该技能下已注册的命令 id" },
          schedule: {
            type: "object",
            description: "调度：kind=once/every/cron；cron 用 expr(5字段)+tz(IANA)+missedPolicy",
            properties: {
              kind: { type: "string", enum: ["once", "every", "cron"] },
              expr: { type: "string" },
              tz: { type: "string" },
              at: { type: "number" },
              everyMs: { type: "number" },
              missedPolicy: { type: "string", enum: ["skip", "run"] },
            },
            additionalProperties: false,
          },
        },
        required: ["plugin", "cmd", "schedule"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "automation_pause",
      description: "启用或停用一条定时任务",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          enabled: { type: "boolean" },
        },
        required: ["id", "enabled"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "automation_run",
      description: "立即执行一次定时任务；写任务仍进确认闸，不由工具确认",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "automation_history",
      description: "查看某条任务最近的运行状态与短归因（不回正文）",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          limit: { type: "number", description: "1~10，默认 5" },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
];

const reject = (code, error) => ({ ok: false, code, error });

function safeId(value) {
  return String(value || "")
    .trim()
    .slice(0, 80);
}

/** 参数白名单整形：未知字段一律丢弃，绝不拼接命令串。 */
export function shapeAutomationArgs(name, args = {}) {
  if (!AUTOMATION_TOOL_NAMES.has(String(name || ""))) return reject("UNKNOWN_TOOL", "未知的定时任务工具");
  if (!args || typeof args !== "object" || Array.isArray(args)) return reject("BAD_ARGS", "工具参数格式不合法");

  switch (name) {
    case "automation_list":
      return { ok: true, value: {} };

    case "automation_create": {
      // 字段存在即拒绝，不看值真假：避免空字符串绕过，也不做任何字符串拼接。
      for (const key of FORBIDDEN_CREATE_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(args, key))
          return reject("ARGS_REJECTED", "定时任务不接受命令串/参数串，只能引用已注册技能命令");
      }
      const plugin = String(args.plugin || "")
        .trim()
        .toLowerCase();
      const cmd = String(args.cmd || "")
        .trim()
        .toLowerCase();
      if (!CMD_REF_RE.test(plugin) || !CMD_REF_RE.test(cmd))
        return reject("BAD_COMMAND_REF", "技能名/命令名格式不合法");
      const raw = args.schedule;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return reject("BAD_SCHEDULE", "缺少调度描述");
      for (const key of Object.keys(raw)) {
        if (!SCHEDULE_FIELDS.includes(key)) return reject("ARGS_REJECTED", "调度描述含未知字段 " + key);
      }
      const schedule = {};
      for (const key of SCHEDULE_FIELDS) {
        if (raw[key] === undefined) continue;
        schedule[key] = NUMERIC_SCHEDULE_FIELDS.has(key) ? Number(raw[key]) : String(raw[key]);
      }
      return {
        ok: true,
        value: {
          name: String(args.name || "")
            .trim()
            .slice(0, 80),
          plugin,
          cmd,
          schedule,
        },
      };
    }

    case "automation_pause": {
      const id = safeId(args.id);
      if (!id) return reject("BAD_ID", "缺少任务 id");
      return { ok: true, value: { id, enabled: args.enabled === true } };
    }

    case "automation_run": {
      const id = safeId(args.id);
      if (!id) return reject("BAD_ID", "缺少任务 id");
      return { ok: true, value: { id } };
    }

    case "automation_history": {
      const id = safeId(args.id);
      if (!id) return reject("BAD_ID", "缺少任务 id");
      const n = Number(args.limit);
      const limit = Number.isFinite(n) && n > 0 ? Math.min(10, Math.max(1, Math.floor(n))) : 5;
      return { ok: true, value: { id, limit } };
    }

    default:
      return reject("UNKNOWN_TOOL", "未知的定时任务工具");
  }
}

/** 只保留面板可见的 job 字段；argv / cmdText / 路径永不出现。 */
export function publicAutomationJob(job = {}) {
  return {
    id: String(job.id || "").slice(0, 80),
    name: String(job.name || "").slice(0, 120),
    plugin: String(job.plugin || "").slice(0, 40),
    cmd: String(job.cmd || "").slice(0, 40),
    enabled: !!job.enabled,
    nextAt: Number(job.nextAt) || 0,
    lastStatus: String(job.lastStatus || "never").slice(0, 24),
    scheduleLabel: String(job.scheduleLabel || "").slice(0, 80),
  };
}

/**
 * 结果投影：只回 ok/code/id/name/status/pending/items/job/jobs，
 * 不回 argv 原文、cmdText、run 返回值正文与绝对路径。
 */
export function projectAutomationResult(name, result) {
  if (!result || typeof result !== "object") return reject("BAD_RESULT", "定时任务返回格式不合法");
  const out = { ok: result.ok !== false };
  if (result.code) out.code = String(result.code).slice(0, 60);
  if (result.error) out.error = String(result.error).slice(0, 160);
  if (result.id != null) out.id = safeId(result.id);
  if (result.job) out.job = publicAutomationJob(result.job);
  if (Array.isArray(result.jobs)) out.jobs = result.jobs.slice(0, 50).map(publicAutomationJob);
  if (name === "automation_run") {
    if (result.status) out.status = String(result.status).slice(0, 24);
    // pending 必须原样保留：mutating 任务由 UI 确认卡处理，工具不替用户确认。
    out.pending = result.pending === true;
  }
  if (Array.isArray(result.items)) {
    out.items = result.items.slice(0, 10).map((x) => ({
      id: safeId(x?.id),
      jobId: safeId(x?.jobId),
      at: Number(x?.at) || 0,
      status: String(x?.status || "").slice(0, 24),
      detail: String(x?.detail || "").slice(0, 60),
    }));
  }
  return out;
}
