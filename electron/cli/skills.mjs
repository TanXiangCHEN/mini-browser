/**
 * CLI-Anything · 阶段2 技能受控执行（复用 gate，零新增执行入口）
 *
 * 安全不变量（不可放宽）：
 *   1. 技能「能不能执行、能执行什么」只由本文件的代码常量 SKILL_BINDINGS 决定；
 *      SKILL.md 只被 bundled.catalog() 当作文本读取 name/description，
 *      里面的 allowed-tools / Bash(...) / 脚本正文一律不解析、不执行。
 *   2. 每条绑定只能指向 allowedTargets（runner 的 TEMPLATES）里已注册的模板 key。
 *      没有注入 allowedTargets 时一条命令都不暴露（fail-closed）。
 *   3. preset 是固定常量，用户参数走白名单：只接受 @引用令牌，
 *      不接受位置字面量、额外 flag、shell 元字符——因此无法覆盖 preset 或套任意命令。
 *   4. 技能被包装成 bundled 命令（exec:"runner"），统一走
 *      executor → capabilityFor → security.classify → gate.submit → runner，
 *      只读直跑、写操作逐次人工确认，模型无法自确认。
 *
 * 纯模块：不 import electron、不碰进程，可被 Node 直接自检。
 */

/** 技能 → 已注册模板的固定绑定。target 必须是 runner TEMPLATES 的 key。 */
export const SKILL_BINDINGS = Object.freeze({
  "sys-check": {
    label: "系统信息检视",
    description: "只读查看本机系统信息与所选目录的文件名。",
    commands: {
      system: {
        label: "查看系统信息（只读）",
        target: "shell.info",
        preset: [],
        mutating: false,
        allowRef: false,
      },
      version: {
        label: "查看 PowerShell 版本（只读）",
        target: "shell.version",
        preset: [],
        mutating: false,
        allowRef: false,
      },
      files: {
        label: "列出所选目录的文件名（只读）",
        target: "shell.list",
        preset: [],
        mutating: false,
        allowRef: true,
      },
    },
  },
  "doc-tools": {
    label: "文档格式工具",
    description: "把本机文档转成 PDF / Word，结果写入隔离沙箱，需人工确认。",
    commands: {
      pdf: {
        label: "转 PDF（写沙箱，需确认）",
        target: "libreoffice.convert",
        preset: ["--to", "pdf"],
        mutating: true,
        allowRef: true,
      },
      docx: {
        label: "转 Word（写沙箱，需确认）",
        target: "libreoffice.convert",
        preset: ["--to", "docx"],
        mutating: true,
        allowRef: true,
      },
    },
  },
});

const REF_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SHELL_RE = /[;`|<>$\r\n]/;

/**
 * 校验一条技能命令绑定。返回 null 表示合法，否则返回拒绝原因 code。
 * fail-closed：allowedTargets 未注入、target 不在白名单、preset 非法，都拒绝。
 */
export function invalidBindingReason(def, allowedTargets) {
  if (!def || typeof def !== "object") return "BAD_BINDING";
  if (!allowedTargets || typeof allowedTargets !== "object") return "NO_ALLOWED_TARGETS";
  const target = String(def.target || "");
  if (!Object.prototype.hasOwnProperty.call(allowedTargets, target)) return "TARGET_NOT_REGISTERED";
  if (!Array.isArray(def.preset) || def.preset.length > 8) return "BAD_PRESET";
  for (const p of def.preset) {
    if (typeof p !== "string" || !p || SHELL_RE.test(p)) return "BAD_PRESET";
  }
  if (typeof def.mutating !== "boolean") return "BAD_MUTATING";
  if (typeof def.label !== "string" || !def.label) return "BAD_LABEL";
  return null;
}

/**
 * 用户参数白名单：只接受 @ref（且技能声明 allowRef），其余一律拒绝。
 * 这样 preset 不可被覆盖，也塞不进位置字面量或 shell 元字符。
 */
export function validateSkillArgs(spec, argv) {
  const args = Array.isArray(argv) ? argv.slice(0, 12) : [];
  for (const raw of args) {
    const s = String(raw ?? "");
    if (!s) continue;
    if (SHELL_RE.test(s) || s.includes("$(") || s.includes("${"))
      return { ok: false, code: "SKILL_ARG_REJECTED", msg: "技能参数含 shell 元字符，已拒绝" };
    if (s.startsWith("--"))
      return { ok: false, code: "SKILL_ARG_REJECTED", msg: "技能不接受额外 flag，格式由技能固定" };
    if (s.startsWith("@")) {
      if (!spec?.allowRef || !REF_RE.test(s.slice(1)))
        return { ok: false, code: "SKILL_ARG_REJECTED", msg: "该技能不接受这个 @引用" };
      continue;
    }
    return { ok: false, code: "SKILL_ARG_REJECTED", msg: "技能只接受 @引用，不接受位置参数" };
  }
  return { ok: true, args };
}

/**
 * @param {object} deps
 * @param {object} deps.allowedTargets runner 的 TEMPLATES（key -> 模板），必填
 */
export function createSkillBindings({ allowedTargets = null } = {}) {
  /** 只保留 target 已注册、绑定合法的技能命令 */
  function build(skillId, skill) {
    const commands = {};
    for (const [name, def] of Object.entries(skill.commands || {})) {
      const key = String(name).toLowerCase();
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(key)) continue;
      if (invalidBindingReason(def, allowedTargets)) continue;
      commands[key] = {
        label: def.label,
        mutating: !!def.mutating,
        refArg: !!def.allowRef,
        bundled: {
          plugin: skillId,
          cmd: key,
          exec: "runner",
          target: def.target,
          preset: def.preset.slice(),
          skill: true,
          skillId,
          allowRef: !!def.allowRef,
        },
      };
    }
    return commands;
  }

  const apps = new Map();
  for (const [id, skill] of Object.entries(SKILL_BINDINGS)) {
    const key = String(id).toLowerCase();
    const commands = build(key, skill);
    if (!Object.keys(commands).length) continue; // 无合法命令的技能不暴露
    apps.set(key, {
      id: key,
      label: skill.label,
      version: "1.0.0",
      description: skill.description,
      skill: true,
      commands,
    });
  }

  function appById(id) {
    return apps.get(String(id || "").toLowerCase()) || null;
  }
  function has(id) {
    return apps.has(String(id || "").toLowerCase());
  }
  function list() {
    return [...apps.values()];
  }
  function catalog() {
    return [...apps.values()].map((a) => ({
      id: a.id,
      name: a.label,
      source: "skill-binding",
      description: a.description,
      executable: true,
    }));
  }
  function snapshot() {
    return [...apps.values()].map((a) => ({
      id: a.id,
      name: a.label,
      commands: Object.keys(a.commands),
    }));
  }

  return { has, list, appById, catalog, snapshot, bindings: SKILL_BINDINGS };
}
