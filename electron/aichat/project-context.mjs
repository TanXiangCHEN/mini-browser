/**
 * 内置 AI 对话 · 项目级上下文包（只读）
 *
 * 从工作区根目录读取 .omnibox/（原生）与 .codebuddy/（兼容）的上下文资产，
 * 产出注入文本与只读索引。**不写工作区任何文件**（保持 local-first 只读承诺）。
 *
 * 安全不变量：
 *   1. 候选目录 realpath 后必须仍在工作区内；符号链接逃逸 → rejected 并跳过，不读内容。
 *   2. 资产索引只收 .md/.txt/.csv/.html，只给路径与分词短摘要，不读正文；
 *      workspace_read 的字节上限 / realpath 校验 / 敏感串 fail-closed 全部不变。
 *   3. memory.md 含 hasSensitiveText 命中 → 整段拒绝并回 SENSITIVE，不截断一半。
 *   4. 项目规则复用 creed/style-rules 的 normalizeRule 白名单；同名规则项目级覆盖全局。
 *   5. 注入块有条数 / 字数上限，防撑爆 system；失败降级空串，不影响对话。
 *   6. 纯模块：文件 IO 由参数注入，可被 Node 直接自检。
 */
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { hasSensitiveText, SKIP_DIR_NAMES } from "./local-files.mjs";
import { normalizeRule } from "../creed/style-rules.mjs";

export const PROJECT_MANIFEST_DIRS = Object.freeze([".omnibox", ".codebuddy"]);
export const PROJECT_TEXT_EXT = Object.freeze([".md", ".txt", ".csv", ".html"]);
export const MAX_PROJECT_RULES = 8;
export const MAX_PROJECT_RULE_TEXT = 900;
export const MAX_PROJECT_ASSETS = 60;
export const MAX_PROJECT_MEMORY = 600;
export const MAX_PROJECT_SKILLS = 6;
export const MAX_PROJECT_CHARS = 1600;
const MAX_BLOCK_CHARS = 180;

const DEFAULT_FS = { existsSync, readFileSync, readdirSync, realpathSync, statSync };

function isInsideRoot(base, target) {
  const root = String(base || "");
  const t = String(target || "");
  if (!root || !t) return false;
  const rel = relative(root, t);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

function cleanLine(raw, limit) {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

/** 路径分词短摘要（不读正文，只从路径取词） */
function pathDigest(p) {
  return cleanLine(
    String(p || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[-_./]+/g, " ")
      .slice(0, 20),
    20,
  );
}

function emptyState() {
  return {
    ok: true,
    workspace: "",
    workspaceName: "",
    rules: [],
    skills: [],
    commands: [],
    memory: "",
    assets: [],
    rejected: [],
    error: null,
    chars: 0,
  };
}

/**
 * @param {object} deps
 * @param {object} [deps.fs]
 * @param {Function} [deps.log]
 */
export function createProjectContext({ fs = DEFAULT_FS, log } = {}) {
  const logger = typeof log === "function" ? log : () => {};
  let state = emptyState();

  /** 读 manifest 目录：只取第一个存在且越界校验通过的目录，不拼接重复项。 */
  function load(root) {
    state = emptyState();
    const rawRoot = String(root || "");
    if (!rawRoot || !isAbsolute(rawRoot)) return state;
    let realRoot;
    try {
      realRoot = fs.realpathSync(rawRoot);
    } catch {
      state.error = "ROOT_UNAVAILABLE";
      return state;
    }
    let st;
    try {
      st = fs.statSync(realRoot);
    } catch {
      state.error = "ROOT_UNAVAILABLE";
      return state;
    }
    if (!st.isDirectory()) {
      state.error = "NOT_DIRECTORY";
      return state;
    }
    state.workspace = realRoot;
    state.workspaceName = basename(realRoot);

    let manifestDir = "";
    for (const name of PROJECT_MANIFEST_DIRS) {
      const candidate = join(realRoot, name);
      if (!fs.existsSync(candidate)) continue;
      let real;
      try {
        real = fs.realpathSync(candidate);
      } catch {
        state.rejected.push({ dir: name, code: "DIR_UNAVAILABLE" });
        continue;
      }
      if (!isInsideRoot(realRoot, real)) {
        state.rejected.push({ dir: name, code: "ESCAPE_REJECTED" });
        continue;
      }
      manifestDir = real;
      break;
    }

    if (manifestDir) {
      loadRules(manifestDir);
      loadSkills(manifestDir);
      loadCommands(manifestDir);
      loadMemory(manifestDir);
    }
    loadAssets();
    state.chars = contextBlock().length;
    return state;
  }

  function readText(manifestDir, file, limit) {
    let real;
    try {
      real = fs.realpathSync(file);
    } catch {
      return null;
    }
    if (!isInsideRoot(manifestDir, real)) return null;
    try {
      return String(fs.readFileSync(real, "utf8")).slice(0, limit);
    } catch {
      return null;
    }
  }

  function loadRules(manifestDir) {
    const lines = [];
    for (const file of ["rules.md", "CODEBUDDY.md"]) {
      const text = readText(manifestDir, join(manifestDir, file), MAX_PROJECT_RULE_TEXT + 2000);
      if (!text) continue;
      if (hasSensitiveText(text)) {
        state.rejected.push({ dir: file, code: "SENSITIVE" });
        continue;
      }
      for (const line of text.split(/\r?\n/)) {
        const t = cleanLine(line.replace(/^[-*>]\s*/, ""), 180);
        if (!t || t.startsWith("#")) continue;
        const rule = normalizeRule({ kind: "style-guide", text: t, source: "project" });
        if (rule) lines.push(rule);
      }
      // 只取第一个存在的规则文件：.omnibox/rules.md 覆盖 .codebuddy/CODEBUDDY.md
      break;
    }
    // 去重（同 text 不重复），上限 8
    const seen = new Set();
    state.rules = lines
      .filter((r) => {
        if (seen.has(r.text)) return false;
        seen.add(r.text);
        return true;
      })
      .slice(0, MAX_PROJECT_RULES)
      .map((r) => ({ id: r.id, text: r.text }));
  }

  function loadSkills(manifestDir) {
    const skillsDir = join(manifestDir, "skills");
    let entries = [];
    try {
      if (!fs.existsSync(skillsDir)) return;
      entries = fs.readdirSync(skillsDir, { withFileTypes: true });
    } catch {
      state.rejected.push({ dir: "skills", code: "DIR_UNREADABLE" });
      return;
    }
    for (const e of entries.slice(0, 24)) {
      if (state.skills.length >= MAX_PROJECT_SKILLS) break;
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const file = join(skillsDir, e.name, "SKILL.md");
      let real;
      try {
        real = fs.realpathSync(file);
      } catch {
        continue;
      }
      if (!isInsideRoot(manifestDir, real)) {
        state.rejected.push({ dir: "skills/" + e.name, code: "ESCAPE_REJECTED" });
        continue;
      }
      let text;
      try {
        text = String(fs.readFileSync(real, "utf8")).slice(0, 4000);
      } catch {
        continue;
      }
      const name = cleanLine((text.match(/^name:\s*(.+)$/m) || [])[1] || e.name, 64);
      const desc = cleanLine((text.match(/^description:\s*(.+)$/m) || [])[1] || "", 160);
      // 只记 name / description；allowed-tools / 正文一律不进注入块。
      state.skills.push({ name, description: desc });
    }
  }

  function loadCommands(manifestDir) {
    const cmdDir = join(manifestDir, "commands");
    let entries = [];
    try {
      if (!fs.existsSync(cmdDir)) return;
      entries = fs.readdirSync(cmdDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.slice(0, 16)) {
      if (!e.isFile() || !e.name.toLowerCase().endsWith(".md")) continue;
      // 只记文件名（去掉 .md），不解析内容、不执行。
      state.commands.push("/" + e.name.slice(0, -3).slice(0, 32));
    }
  }

  function loadMemory(manifestDir) {
    const text = readText(manifestDir, join(manifestDir, "memory.md"), MAX_PROJECT_MEMORY + 2000);
    if (!text) return;
    if (hasSensitiveText(text)) {
      state.rejected.push({ dir: "memory.md", code: "SENSITIVE" });
      return;
    }
    state.memory = cleanLine(text, MAX_PROJECT_MEMORY);
  }

  /** 资产索引：复用传入的文件清单（来自 workspace 的内存索引），不扫盘、不读正文。 */
  function loadAssets() {
    const files = _assetFiles.filter((f) => {
      const p = String(f?.path || "");
      if (!p || p.split("/").some((seg) => seg.startsWith(".") || SKIP_DIR_NAMES.has(seg.toLowerCase())))
        return false;
      const dot = p.lastIndexOf(".");
      return dot > 0 && PROJECT_TEXT_EXT.includes(p.slice(dot).toLowerCase());
    });
    state.assets = files.slice(0, MAX_PROJECT_ASSETS).map((f) => ({
      path: String(f.path).slice(0, 260),
      size: Number(f.size) || 0,
      digest: pathDigest(f.path),
    }));
  }

  let _assetFiles = [];
  /** 由 workspace 接线注入其内存索引（只读引用，不修改）。 */
  function setFiles(files) {
    _assetFiles = Array.isArray(files) ? files : [];
    loadAssets();
    state.chars = contextBlock().length;
    return state.assets.length;
  }

  /** 注入文本：项目级规则覆盖全局 creed，块首明确声明，避免模型做冲突推理。 */
  function contextBlock() {
    const parts = [];
    if (state.rules.length) {
      parts.push(
        "【项目上下文 · " + (state.workspaceName || "工作区") + "】" +
          "以下项目规则覆盖上文同名泛化准则：项目规则（" + state.rules.length + " 条）：" +
          state.rules.map((r, i) => (i + 1) + ". " + r.text.slice(0, MAX_BLOCK_CHARS)).join("；"),
      );
    }
    if (state.skills.length) {
      parts.push(
        "项目技能（提示词，不可调用）：" +
          state.skills.map((s) => s.name + "：" + (s.description || "无描述")).join("；"),
      );
    }
    if (state.commands.length) parts.push("项目命令提示：" + state.commands.join("、"));
    if (state.memory) parts.push("项目记忆（节选）：" + state.memory);
    if (!parts.length) return "";
    return ("\n" + parts.join("\n")).slice(0, MAX_PROJECT_CHARS);
  }

  function stateView() {
    return {
      workspace: state.workspaceName,
      rules: state.rules.length,
      skills: state.skills.map((s) => s.name),
      commands: [...state.commands],
      memory: !!state.memory,
      assets: state.assets.length,
      rejected: state.rejected.map((r) => r.code),
      error: state.error,
      chars: state.chars,
    };
  }

  return { load, setFiles, contextBlock, state: stateView, raw: () => state };
}
