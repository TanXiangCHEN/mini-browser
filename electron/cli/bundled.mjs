/**
 * CLI-Anything · 内置插件（bundled）
 *
 * 五个随应用发布的能力包：Agent Browser / 办公文档四件套 / Local Whisper /
 * Skill scanner / Find skills。与 userData 外部插件不同，清单来自代码常量，
 * 不读 manifest、不执行任意脚本；每条命令都映射到已有的受控执行面：
 *   - browser：browser 语义动作层（toAction → runAction）
 *   - runner ：runner 固定模板（libreoffice 转换 / whisper 转写）
 *   - skill  ：只读扫描本机技能目录，纯文本输出
 *
 * 依赖未装的命令标 available:false，调用直接返回 DEPENDENCY_MISSING，
 * 绝不把平台侧 skill 伪装成 mini browser 里跑得通的调用。
 * 纯模块：probe / runBrowser / runRunner 均由 wire 注入，可被 Node 直接自检。
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { toAction } from "./executor.mjs";
import { validateSkillArgs } from "./skills.mjs";

export const BUNDLED_KIND = "bundled";

/** 依赖规格：全部交给注入的 probe（与 registry 同一套 {kind,...} 语义） */
const DEPS = Object.freeze({
  libreoffice: { kind: "version", cmd: "soffice", args: ["--version"] },
  whisper: { kind: "where", target: "whisper.exe" },
});

/** 内置插件清单：命令字段只声明意图，执行面由 run() 严格分流。 */
export const BUNDLED = Object.freeze([
  {
    id: "agent-browser",
    name: "Agent Browser",
    version: "1.0.0",
    description: "浏览器语义动作层：读取页面、点击、输入、导航。只走已有动作层，不截图不猜坐标。",
    requires: null,
    commands: {
      snapshot: { label: "读取当前页面结构", exec: "browser", mutating: false },
      read: { label: "读取当前页面正文", exec: "browser", mutating: false },
      click: { label: "点击页面元素（编号/文字/CSS）", exec: "browser", mutating: true },
      type: { label: "在页面元素输入内容", exec: "browser", mutating: true },
      goto: { label: "打开网址或搜索词", exec: "browser", mutating: true },
    },
  },
  {
    id: "office-suite",
    name: "办公文档四件套",
    version: "1.0.0",
    description: "PDF / Word / PPT / Excel 互转，依赖本机 LibreOffice（未安装时不可调用）。",
    requires: ["libreoffice"],
    commands: {
      toPdf: {
        label: "转换本机文件为 PDF",
        exec: "runner",
        target: "libreoffice.convert",
        preset: ["--to", "pdf"],
        mutating: true,
      },
      toDocx: {
        label: "转换本机文件为 Word",
        exec: "runner",
        target: "libreoffice.convert",
        preset: ["--to", "docx"],
        mutating: true,
      },
      toPptx: {
        label: "转换本机文件为 PPT",
        exec: "runner",
        target: "libreoffice.convert",
        preset: ["--to", "pptx"],
        mutating: true,
      },
      toXlsx: {
        label: "转换本机文件为 Excel",
        exec: "runner",
        target: "libreoffice.convert",
        preset: ["--to", "xlsx"],
        mutating: true,
      },
    },
  },
  {
    id: "local-whisper",
    name: "Local Whisper",
    version: "1.0.0",
    description:
      "本地语音转写，依赖隔离环境中的 faster-whisper 与本地 tiny 模型（未安装时不可调用）。",
    requires: ["whisper"],
    commands: {
      transcribe: {
        label: "转写本机音频文件",
        exec: "runner",
        target: "whisper.transcribe",
        mutating: true,
      },
    },
  },
  {
    id: "skill-scanner",
    name: "Skill scanner",
    version: "1.0.0",
    description: "只读扫描本机已装技能清单（含内置插件），纯文本输出，不执行技能内容。",
    requires: null,
    commands: {
      scan: { label: "列出本机已装技能", exec: "skill", mutating: false },
    },
  },
  {
    id: "find-skills",
    name: "Find skills",
    version: "1.0.0",
    description: "在已扫描的技能清单里按关键词检索，纯本机只读。",
    requires: null,
    commands: {
      find: { label: "按关键词查找技能", exec: "skill", mutating: false },
    },
  },
]);

function clip(s, n) {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n) + "…" : t;
}

/** 只读扫描 SKILL.md 的 name/description（不执行任何内容，标题截断） */
function readSkillDir(dir, out, seen) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const file = join(dir, e.name, "SKILL.md");
    if (!existsSync(file)) continue;
    try {
      const text = readFileSync(file, "utf8").slice(0, 3000);
      const name = (text.match(/^name:\s*(.+)$/m) || [])[1] || e.name;
      const desc = (text.match(/^description:\s*(.+)$/m) || [])[1] || "";
      const key = String(name).trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: key,
        name: String(name).trim(),
        source: basename(dir),
        description: clip(desc, 120),
      });
    } catch {
      /* 单个技能读取失败不影响整份清单 */
    }
  }
}

/**
 * @param {object} deps
 * @param {Function} deps.probe       async ({kind,...}) => boolean
 * @param {Function} deps.runBrowser  async (cmd, argv) => {ok,text,...}
 * @param {Function} deps.runRunner   async (task) => {ok,text,...}
 * @param {object}   [deps.deps]      依赖管理器（installed(id)），覆盖默认探测
 * @param {string[]} [deps.skillDirs] 只读扫描的技能目录
 * @param {object}   [deps.skillBindings] createSkillBindings 实例（阶段2 受控技能执行）
 * @param {Function} [deps.log]
 */
export function createBundledPlugins({
  probe,
  runBrowser,
  runRunner,
  deps: depManager = null,
  skillDirs = [],
  skillBindings = null,
  log,
} = {}) {
  const logger = typeof log === "function" ? log : () => {};
  const request = typeof probe === "function" ? probe : async () => false;
  const disabled = new Set();
  const availability = new Map(); // dep name -> boolean
  let ready = false;

  async function refresh() {
    const names = [...new Set(BUNDLED.flatMap((p) => p.requires || []))];
    await Promise.all(
      names.map(async (name) => {
        // 依赖管理器优先：LibreOffice 装后 PATH 不刷新、语音走隔离 venv，
        // 都由管理器统一探测；未注入时回落到原来的 where/version 探测。
        if (depManager && typeof depManager.installed === "function") {
          try {
            availability.set(name, !!(await depManager.installed(name)));
            return;
          } catch {
            availability.set(name, false);
            return;
          }
        }
        const spec = DEPS[name];
        let ok = false;
        if (spec) {
          if (Array.isArray(spec)) {
            for (const s of spec) {
              try {
                if (await request(s)) {
                  ok = true;
                  break;
                }
              } catch {
                /* 探测失败按未装处理 */
              }
            }
          } else {
            try {
              ok = !!(await request(spec));
            } catch {
              ok = false;
            }
          }
        }
        availability.set(name, ok);
      }),
    );
    ready = true;
    return snapshot();
  }

  function missingFor(plugin) {
    const reqs = plugin.requires || [];
    if (!reqs.length) return [];
    if (!ready) return reqs; // 未探测前一律按不可调用，避免误放行
    return reqs.filter((name) => !availability.get(name));
  }

  /** appById 只返回「当前可调用」的命令，供 executor / tool 清单使用 */
  function appById(id) {
    const key = String(id || "").toLowerCase();
    const p = BUNDLED.find((x) => x.id === key);
    if (p && !disabled.has(key)) {
      const missing = missingFor(p);
      const commands = {};
      for (const [name, c] of Object.entries(p.commands)) {
        if (missing.length) continue;
        commands[name] = {
          label: c.label,
          mutating: !!c.mutating,
          bundled: {
            plugin: key,
            cmd: name,
            exec: c.exec,
            target: c.target,
            preset: c.preset || [],
          },
        };
      }
      return { id: key, label: p.name, version: p.version, bundled: true, commands };
    }
    // 阶段2：受控技能走同一份 bundled 执行面，命令定义来自代码常量绑定表。
    // 未注入绑定表 / 未知技能一律返回 null，executor 会按 UNKNOWN_APP 拒绝。
    if (skillBindings && typeof skillBindings.appById === "function")
      return skillBindings.appById(key);
    return null;
  }

  function has(id) {
    return !!appById(String(id || "").toLowerCase());
  }

  function list() {
    const out = BUNDLED.map((p) => p.id)
      .filter((id) => !disabled.has(id))
      .map(appById)
      .filter(Boolean);
    if (skillBindings && typeof skillBindings.list === "function")
      out.push(...skillBindings.list());
    return out;
  }

  function snapshot() {
    const installed = BUNDLED.map((p) => {
      const missing = missingFor(p);
      return {
        id: p.id,
        name: p.name,
        version: p.version,
        description: p.description,
        bundled: true,
        enabled: !disabled.has(p.id),
        available: missing.length === 0,
        missing: missing.slice(),
        commands: Object.keys(p.commands),
      };
    });
    if (skillBindings && typeof skillBindings.snapshot === "function")
      installed.push(...skillBindings.snapshot());
    return { installed, disabled: [...disabled] };
  }

  function setEnabled(id, enabled) {
    const key = String(id || "").toLowerCase();
    if (!BUNDLED.some((p) => p.id === key))
      return { ok: false, code: "UNKNOWN_BUNDLED", msg: "没有这个内置插件" };
    if (enabled) disabled.delete(key);
    else disabled.add(key);
    return { ok: true, plugin: appById(key) };
  }

  function catalog() {
    const out = [];
    const seen = new Set();
    for (const p of BUNDLED) {
      seen.add(p.id.toLowerCase());
      out.push({
        id: p.id,
        name: p.name,
        source: "bundled",
        description: p.description,
      });
    }
    // 受控技能先入清单：SKILL.md 扫描遇到同名 id 会跳过，保证「可执行声明」只来自绑定表。
    if (skillBindings && typeof skillBindings.catalog === "function") {
      for (const s of skillBindings.catalog()) {
        if (seen.has(s.id.toLowerCase())) continue;
        seen.add(s.id.toLowerCase());
        out.push(s);
      }
    }
    for (const dir of skillDirs) readSkillDir(dir, out, seen);
    return out;
  }

  /** 统一执行：只接受 appById 里声明过的命令，参数由 executor 解析后传入 */
  async function run({ plugin, cmd, argv } = {}) {
    const app = appById(String(plugin || "").toLowerCase());
    const def = app && app.commands[String(cmd || "").toLowerCase()];
    if (!def)
      return { ok: false, code: "UNKNOWN_BUNDLED_COMMAND", msg: "内置命令不存在或依赖未就绪" };
    const spec = def.bundled;
    const args = Array.isArray(argv) ? argv.slice(0, 12) : [];
    try {
      if (spec.exec === "browser") {
        if (typeof runBrowser !== "function")
          return { ok: false, code: "BROWSER_UNAVAILABLE", msg: "浏览器动作层不可用" };
        // 关键：重新走 toAction 白名单，绝不把插件命令当任意动作执行。
        const { action, params } = toAction(spec.cmd, args);
        return await runBrowser(action, params);
      }
      if (spec.exec === "runner") {
        if (typeof runRunner !== "function")
          return { ok: false, code: "RUNNER_UNAVAILABLE", msg: "本机执行器不可用" };
        const parts = String(spec.target || "").split(".");
        let userArgs = args;
        // 阶段2：技能参数过白名单——只接受 @引用、不接受位置参数/额外 flag/shell 元字符。
        // preset 始终在前、由代码常量决定，用户参数无法覆盖转换目标与输出目录。
        if (spec.skill) {
          const checked = validateSkillArgs(spec, args);
          if (!checked.ok) return checked;
          userArgs = checked.args;
        }
        const task = {
          app: parts[0],
          cmd: parts.slice(1).join("."),
          argv: [...spec.preset, ...userArgs],
          source: spec.skill ? "skill:" + spec.skillId : undefined,
        };
        return await runRunner(task);
      }
      if (spec.exec === "skill") {
        const all = catalog();
        const list =
          spec.cmd === "find"
            ? all.filter((s) =>
                args.some((a) =>
                  (s.name + " " + s.description).toLowerCase().includes(String(a).toLowerCase()),
                ),
              )
            : all;
        const text = list.length
          ? list.map((s) => s.name + " · " + s.description).join("\n")
          : "没有找到匹配的技能";
        return { ok: true, text: clip(text, 4000) };
      }
      return { ok: false, code: "UNKNOWN_EXEC", msg: "未知执行面" };
    } catch (e) {
      logger("[bundled] 执行失败：" + String(e?.message || e));
      return { ok: false, code: e?.code || "BUNDLED_FAILED", msg: clip(e?.message || e, 200) };
    }
  }

  void refresh(); // 构造后后台探测，不阻塞
  return { refresh, has, list, appById, snapshot, setEnabled, catalog, run };
}
