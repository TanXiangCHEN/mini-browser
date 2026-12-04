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

/**
 * 阶段6 可选技能包。与 SKILL_BINDINGS 同为代码常量：
 * 本地清单只能按 id 选择这里已审核的条目，不能新增 target / preset / mutating。
 * target 仍必须是 runner TEMPLATES 的 key，由 createSkillBindings 统一 fail-closed 校验。
 */
export const SKILL_PACKS = Object.freeze({
  "sys-probe": {
    label: "系统状态探查",
    description: "只读查看磁盘用量、占用最高进程、运行中服务与已装补丁，不接收参数。",
    commands: {
      disks: {
        label: "磁盘用量（只读）",
        target: "shell.disks",
        preset: [],
        mutating: false,
        allowRef: false,
      },
      processes: {
        label: "占用最高进程（只读）",
        target: "shell.processes",
        preset: [],
        mutating: false,
        allowRef: false,
      },
      services: {
        label: "运行中服务（只读）",
        target: "shell.services",
        preset: [],
        mutating: false,
        allowRef: false,
      },
      hotfix: {
        label: "已装补丁（只读）",
        target: "shell.hotfix",
        preset: [],
        mutating: false,
        allowRef: false,
      },
    },
  },
  "env-probe": {
    label: "软件版本探查",
    description: "只读查看本机 LibreOffice / Blender / GIMP 版本；依赖未安装时如实回显失败。",
    commands: {
      libreoffice: {
        label: "LibreOffice 版本（只读）",
        target: "libreoffice.version",
        preset: [],
        mutating: false,
        allowRef: false,
      },
      blender: {
        label: "Blender 版本（只读）",
        target: "blender.version",
        preset: [],
        mutating: false,
        allowRef: false,
      },
      gimp: {
        label: "GIMP 版本（只读）",
        target: "gimp.version",
        preset: [],
        mutating: false,
        allowRef: false,
      },
    },
  },
  "doc-more": {
    label: "文档格式扩展",
    description: "把本机文档转成 TXT / HTML，结果写入隔离沙箱，需人工确认。",
    commands: {
      txt: {
        label: "转 TXT（写沙箱，需确认）",
        target: "libreoffice.convert",
        // 用 --to=txt 而非 --to txt：runner 的 parseFlags 只认等号形式取值，
        // 分开写会把值当位置参数、to 退化为 true，最终错误地回落到 pdf。
        preset: ["--to=txt"],
        mutating: true,
        allowRef: true,
      },
      html: {
        label: "转 HTML（写沙箱，需确认）",
        target: "libreoffice.convert",
        preset: ["--to=html"],
        mutating: true,
        allowRef: true,
      },
    },
  },
  "media-transcribe": {
    label: "本机语音转写",
    description: "用本机 Whisper 转写音频，结果写入隔离沙箱，需人工确认。",
    commands: {
      transcribe: {
        label: "转写音频（写沙箱，需确认）",
        target: "whisper.transcribe",
        preset: [],
        mutating: true,
        allowRef: true,
      },
    },
  },
});

export const SKILL_MANIFEST_VERSION = 1;

export function emptySkillManifest() {
  return { version: SKILL_MANIFEST_VERSION, enabled: [] };
}

/** 本地技能包清单校验：只允许版本 + 启用 ID，且 ID 必须命中代码常量。 */
export function validateSkillManifest(raw) {
  const bad = (code, msg) => ({ ok: false, code, msg });
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return bad("BAD_MANIFEST", "技能包清单根节点必须是对象");
  const fields = Object.keys(raw);
  const extra = fields.filter((k) => k !== "version" && k !== "enabled");
  if (extra.length) return bad("BAD_MANIFEST_FIELD", "技能包清单含非法字段：" + extra.join(","));
  if (raw.version !== SKILL_MANIFEST_VERSION)
    return bad("BAD_MANIFEST_VERSION", "技能包清单版本不支持");
  if (!Array.isArray(raw.enabled)) return bad("BAD_ENABLED", "enabled 必须是数组");
  const known = new Set(Object.keys(SKILL_PACKS));
  if (raw.enabled.length > known.size) return bad("BAD_ENABLED", "技能包数量超过上限");
  const seen = new Set();
  const enabled = [];
  for (const item of raw.enabled) {
    const id = String(item || "").toLowerCase();
    if (!known.has(id)) return bad("UNKNOWN_SKILL_PACK", "未知技能包：" + id);
    if (seen.has(id)) return bad("DUPLICATE_SKILL_PACK", "技能包重复：" + id);
    seen.add(id);
    enabled.push(id);
  }
  return { ok: true, manifest: { version: SKILL_MANIFEST_VERSION, enabled } };
}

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
export function createSkillBindings({ allowedTargets = null, enabledPackIds = [] } = {}) {
  // 清单里的 id 先过代码常量白名单：未知 id 直接忽略，不进入任何执行面。
  const enabled = new Set(
    (Array.isArray(enabledPackIds) ? enabledPackIds : [])
      .map((x) => String(x || "").toLowerCase())
      .filter((x) => Object.prototype.hasOwnProperty.call(SKILL_PACKS, x)),
  );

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
  function install(id, skill, pack) {
    const key = String(id).toLowerCase();
    const commands = build(key, skill);
    if (!Object.keys(commands).length) return; // 无合法命令的技能不暴露
    apps.set(key, {
      id: key,
      label: skill.label,
      version: "1.0.0",
      description: skill.description,
      skill: true,
      pack: !!pack,
      commands,
    });
  }
  for (const [id, skill] of Object.entries(SKILL_BINDINGS)) install(id, skill, false);
  for (const id of enabled) install(id, SKILL_PACKS[id], true);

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
      source: a.pack ? "skill-pack" : "skill-binding",
      description: a.description,
      executable: true,
    }));
  }
  function snapshot() {
    return [...apps.values()].map((a) => ({
      id: a.id,
      name: a.label,
      pack: !!a.pack,
      commands: Object.keys(a.commands),
    }));
  }
  /** UI 审阅用：只给标签与性质，不给 target / preset，渲染层无法定义命令 */
  function packs() {
    return Object.entries(SKILL_PACKS).map(([id, p]) => ({
      id,
      label: p.label,
      description: p.description,
      enabled: enabled.has(id),
      commands: Object.entries(p.commands).map(([name, c]) => ({
        id: id + "." + name,
        label: c.label,
        mutating: !!c.mutating,
        refArg: !!c.allowRef,
      })),
    }));
  }

  return { has, list, appById, catalog, snapshot, packs, bindings: SKILL_BINDINGS };
}
