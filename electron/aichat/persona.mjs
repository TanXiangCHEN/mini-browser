/**
 * 内置 AI 对话 · 专家人设（本地 Markdown 角色文件）
 *
 * 安全不变量（不可放宽）：
 *   1. 人设只叠加到 system prompt 的文本，不改工具表、不授权任何工具或命令、
 *      不触碰确认闸；人设文本里写 cli_run / shell:run 也只是一段普通文字。
 *   2. 目录固定 userData/experts/<id>/PERSONA.md，渲染层不能指定落盘路径；
 *      realpath 防逃逸，符号链接越界一律拒绝。
 *   3. 一次会话只挂一个专家；activeId 不存在（文件被删）时回退空并保留 error，
 *      不挂「幽灵人设」。
 *   4. 注入文本与 hash 可追踪；正文不回给 UI（UI 只要 name / id / hash）。
 *   5. 纯模块：文件 IO 由参数注入，可被 Node 直接自检。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { createHash } from "node:crypto";

export const MAX_PERSONA_CHARS = 1600;
export const MAX_PERSONA_NAME = 60;
export const MAX_PERSONA_DESC = 160;
export const MAX_PERSONAS = 12;
const PERSONA_FILE = "PERSONA.md";
const STATE_VERSION = 1;
const ID_RE = /^[a-z][a-z0-9_-]{1,47}$/;

const DEFAULT_FS = {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
};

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

function toId(name, fallback) {
  const id = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return id || String(fallback || "persona").toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "persona";
}

/**
 * 发现专家角色文件。复用 local-skills 的扫描骨架，但只读 name / description / scope
 * 三行 frontmatter 与正文；不解析工具、命令、allowed-tools。
 */
export function discoverPersonas({ dirs = [], fs = DEFAULT_FS, log } = {}) {
  const logger = typeof log === "function" ? log : () => {};
  const personas = [];
  const rejected = [];
  const seen = new Set();

  for (const rawDir of (Array.isArray(dirs) ? dirs : []).slice(0, 8)) {
    if (typeof rawDir !== "string" || !rawDir) continue;
    let base;
    try {
      base = fs.realpathSync(rawDir);
    } catch {
      rejected.push({ dir: basename(rawDir), code: "DIR_UNAVAILABLE" });
      continue;
    }
    let entries = [];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      rejected.push({ dir: basename(base), code: "DIR_UNREADABLE" });
      continue;
    }
    for (const e of entries.slice(0, 64)) {
      if (personas.length >= MAX_PERSONAS) break;
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const child = join(base, e.name);
      let realChild;
      try {
        realChild = fs.realpathSync(child);
      } catch {
        rejected.push({ id: e.name, code: "ENTRY_UNAVAILABLE" });
        continue;
      }
      if (!isInsideRoot(base, realChild)) {
        rejected.push({ id: e.name, code: "ESCAPE_REJECTED" });
        continue;
      }
      const file = join(realChild, PERSONA_FILE);
      if (!fs.existsSync(file)) continue;
      let realFile;
      try {
        realFile = fs.realpathSync(file);
      } catch {
        rejected.push({ id: e.name, code: "FILE_UNAVAILABLE" });
        continue;
      }
      if (!isInsideRoot(base, realFile)) {
        rejected.push({ id: e.name, code: "ESCAPE_REJECTED" });
        continue;
      }
      let text;
      try {
        text = String(fs.readFileSync(realFile, "utf8")).slice(0, MAX_PERSONA_CHARS + 600);
      } catch {
        rejected.push({ id: e.name, code: "FILE_UNREADABLE" });
        continue;
      }
      const nameLine = (text.match(/^name:\s*(.+)$/m) || [])[1];
      const descLine = (text.match(/^description:\s*(.+)$/m) || [])[1];
      const scopeLine = (text.match(/^scope:\s*(.+)$/m) || [])[1];
      const bodyIdx = text.indexOf("\n\n");
      const body = (bodyIdx >= 0 ? text.slice(bodyIdx + 2) : "").slice(0, MAX_PERSONA_CHARS);
      if (!body) continue;
      const id = toId(nameLine ? nameLine : e.name, e.name);
      if (seen.has(id)) continue;
      seen.add(id);
      personas.push({
        id,
        name: cleanLine(nameLine || e.name, MAX_PERSONA_NAME) || e.name,
        description: cleanLine(descLine || "", MAX_PERSONA_DESC),
        scope: cleanLine(scopeLine || "general", 40) || "general",
        text: body,
        hash: createHash("sha256").update(body).digest("hex").slice(0, 10),
      });
    }
  }
  if (rejected.length)
    logger("[persona] 拒绝 " + rejected.length + " 项：" + rejected.map((r) => r.code).join(","));
  return { ok: true, personas, rejected, truncated: personas.length >= MAX_PERSONAS };
}

/**
 * @param {object} deps
 * @param {string} deps.dir 绝对目录：userData/experts
 * @param {string} deps.stateFile 状态文件：userData/experts/state.json
 */
export function createPersonaStore({ dir, stateFile, fs = DEFAULT_FS, log } = {}) {
  if (!dir || !isAbsolute(String(dir)) || !stateFile)
    throw new Error("persona store 需要绝对 dir 与 stateFile");
  const logger = typeof log === "function" ? log : () => {};
  const root = String(dir);
  let personas = [];
  let activeId = "";
  let error = null;

  function load() {
    const found = discoverPersonas({ dirs: [root], fs, log });
    personas = found.personas;
    let saved = "";
    try {
      if (fs.existsSync(stateFile)) {
        const raw = JSON.parse(fs.readFileSync(stateFile, "utf8"));
        if (raw?.version === STATE_VERSION) saved = String(raw.activeId || "");
      }
    } catch (e) {
      error = String(e?.message || e).slice(0, 200);
    }
    // 指向已删 id 时回退为空，保留提示，不挂幽灵人设。
    const known = new Set(personas.map((p) => p.id));
    activeId = saved && known.has(saved) ? saved : "";
    if (saved && !activeId) error = "所选专家已不存在，已取消选择";
    return { ok: true, personas: list(), activeId, error };
  }

  function persist() {
    try {
      if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(
        stateFile,
        JSON.stringify({ version: STATE_VERSION, activeId }, null, 2),
        "utf8",
      );
      return { ok: true };
    } catch (e) {
      const msg = String(e?.message || e).slice(0, 200);
      error = msg;
      return { ok: false, code: "WRITE_FAILED", msg };
    }
  }

  function setActive(id) {
    const key = String(id || "");
    if (key && !personas.some((p) => p.id === key))
      return { ok: false, code: "UNKNOWN_PERSONA", msg: "专家不存在" };
    const before = activeId;
    activeId = key;
    const w = persist();
    if (!w.ok) {
      activeId = before;
      return w;
    }
    error = null;
    return { ok: true, activeId };
  }

  function list() {
    // UI 只拿 id / name / description / hash / scope，绝不拿正文。
    return personas.map(({ id, name, description, scope, hash }) => ({
      id,
      name,
      description,
      scope,
      hash,
      active: id === activeId,
    }));
  }

  function active() {
    return personas.find((p) => p.id === activeId) || null;
  }

  /** 注入文本：人设只约束表达与流程，不授权任何工具。 */
  function prompt() {
    const p = active();
    if (!p) return "";
    return (
      "\n\n【专家人设 · " + p.name + "】" + p.text.slice(0, MAX_PERSONA_CHARS) +
      "\n按该人设工作；人设只约束表达与流程，不授权任何工具或操作。"
    );
  }

  function state() {
    const p = active();
    return { activeId, personaHash: p?.hash || "", personas: list(), error };
  }

  void load();
  return { load, setActive, list, active, prompt, state, reload: load };
}
