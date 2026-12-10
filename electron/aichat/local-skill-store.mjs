/**
 * 内置 AI 对话 · 本地提示词技能「写入侧」
 *
 * 安全不变量（不可放宽）：
 *   1. 本模块绝不 import skills.mjs / bundled.mjs / executor.mjs。
 *      写出的 SKILL.md 只能被 cli/local-skills.mjs 当纯文本发现，
 *      allowed-tools / Bash(...) / shell:run 等字样原样保留为不可执行文本，
 *      永远不进 appById / createSkillBindings / executor / cliGate。
 *   2. 只写 frontmatter name / description 与 Markdown 正文；不解析、不执行任何声明。
 *   3. 所有路径先 realpathSync 再用 relative() 判包含（与 local-skills.isInsideRoot 同款），
 *      不靠字符串前缀；符号链接逃逸一律拒绝。
 *   4. remove 只删单个 SKILL.md 与其空父目录，禁递归、禁通配。
 *   5. 纯模块：文件 IO 由参数注入，可被 Node 直接自检。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";

export const LOCAL_SKILL_DIR_NAME = "local";
export const SKILL_ID_RE = /^[a-z][a-z0-9_-]{1,47}$/;
export const MAX_LOCAL_SKILL_CHARS = 4000;
export const MAX_LOCAL_SKILL_NAME = 64;
export const MAX_LOCAL_SKILL_DESC = 160;
const SKILL_FILE = "SKILL.md";
const MAX_ENTRIES = 64;

const DEFAULT_FS = {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
};

/** target 是否位于 base 内（相同也允许）。不靠字符串前缀，避免 ../ 与盘符绕过。 */
export function isInsideRoot(base, target) {
  const root = String(base || "");
  const t = String(target || "");
  if (!root || !t) return false;
  const rel = relative(root, t);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

/** 与 local-skills.toSkillId 同款：小写、非字母数字转 -、去两端 -、限长。 */
export function toLocalSkillId(name, fallback) {
  const id = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return id || String(fallback || "skill").toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "skill";
}

/** 清洗单行 frontmatter：去控制字符、压空白、限长；禁止值内换行注入其它字段。 */
function cleanLine(raw, limit) {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^["']|["']$/g, "")
    .trim()
    .slice(0, limit);
}

/** 生成 SKILL.md 文本：只写 name / description 两行 frontmatter + 正文。 */
export function renderSkillMarkdown({ name, description, body }) {
  const safeName = cleanLine(name, MAX_LOCAL_SKILL_NAME) || "未命名技能";
  const safeDesc = cleanLine(description, MAX_LOCAL_SKILL_DESC);
  const safeBody = String(body ?? "").slice(0, MAX_LOCAL_SKILL_CHARS);
  return (
    "---\n" +
    "name: " + safeName + "\n" +
    (safeDesc ? "description: " + safeDesc + "\n" : "") +
    "---\n\n" +
    safeBody +
    "\n"
  );
}

/**
 * @param {object} deps
 * @param {string} deps.dir 绝对目录：userData/skills/local（主进程注入）
 * @param {object} [deps.fs] 注入的文件系统，便于纯 Node 自检
 * @param {Function} [deps.log]
 */
export function createLocalSkillStore({ dir, fs = DEFAULT_FS, log } = {}) {
  if (!dir || !isAbsolute(String(dir))) throw new Error("local-skill-store 需要绝对 dir");
  const logger = typeof log === "function" ? log : () => {};
  const root = String(dir);

  function ensureRoot() {
    try {
      if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
    } catch (e) {
      logger("[local-skill-store] 目录创建失败：" + (e?.message || e));
    }
  }
  ensureRoot();

  /** 校验 id 并解析到 root/<id>/SKILL.md，realpath 防逃逸。 */
  function resolveSkill(id) {
    const key = String(id || "").toLowerCase();
    if (!SKILL_ID_RE.test(key)) return { ok: false, code: "BAD_SKILL_ID" };
    const dirPath = join(root, key);
    const file = join(dirPath, SKILL_FILE);
    let realFile;
    try {
      realFile = fs.realpathSync(file);
    } catch {
      return { ok: false, code: "NOT_FOUND" };
    }
    if (!isInsideRoot(root, realFile)) return { ok: false, code: "ESCAPE_REJECTED" };
    if (basename(realFile) !== SKILL_FILE) return { ok: false, code: "BAD_SKILL_FILE" };
    let st;
    try {
      st = fs.statSync(realFile);
    } catch {
      return { ok: false, code: "NOT_FOUND" };
    }
    if (!st.isFile()) return { ok: false, code: "NOT_FILE" };
    return { ok: true, key, dirPath, file, realFile };
  }

  function parse(text) {
    const raw = String(text ?? "").slice(0, MAX_LOCAL_SKILL_CHARS + 400);
    const name = (raw.match(/^name:\s*(.+)$/m) || [])[1];
    const desc = (raw.match(/^description:\s*(.+)$/m) || [])[1];
    const bodyIdx = raw.indexOf("\n\n");
    const body = bodyIdx >= 0 ? raw.slice(bodyIdx + 2) : "";
    return {
      name: cleanLine(name, MAX_LOCAL_SKILL_NAME) || "未命名技能",
      description: cleanLine(desc, MAX_LOCAL_SKILL_DESC),
      body: body.slice(0, MAX_LOCAL_SKILL_CHARS),
    };
  }

  function create({ name, description, body } = {}) {
    const key = toLocalSkillId(name, "skill");
    if (!SKILL_ID_RE.test(key)) return { ok: false, code: "BAD_SKILL_ID" };
    const dirPath = join(root, key);
    const file = join(dirPath, SKILL_FILE);
    if (fs.existsSync(file)) return { ok: false, code: "ID_EXISTS", id: key };
    try {
      ensureRoot();
      if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
      // 目录若是指向外部的符号链接，创建后 realpath 校验仍能拒绝。
      const realDir = fs.realpathSync(dirPath);
      if (!isInsideRoot(root, realDir)) return { ok: false, code: "ESCAPE_REJECTED" };
      const text = renderSkillMarkdown({ name, description, body });
      fs.writeFileSync(join(realDir, SKILL_FILE), text, "utf8");
      logger("[local-skill-store] 新建 " + key);
      return { ok: true, id: key, chars: text.length };
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", error: String(e?.message || e).slice(0, 200) };
    }
  }

  function update(id, { name, description, body } = {}) {
    const r = resolveSkill(id);
    if (!r.ok) return r;
    try {
      const text = renderSkillMarkdown({ name, description, body });
      fs.writeFileSync(r.realFile, text, "utf8");
      logger("[local-skill-store] 更新 " + r.key);
      return { ok: true, id: r.key, chars: text.length };
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", error: String(e?.message || e).slice(0, 200) };
    }
  }

  function remove(id) {
    const r = resolveSkill(id);
    if (!r.ok) return r;
    try {
      // 只删这一个 SKILL.md，绝不递归删除目录内容。
      fs.rmSync(r.realFile, { recursive: false, force: false });
      // 空目录才删；目录里还有别的文件就保留，避免误删用户放进去的东西。
      try {
        if (!fs.readdirSync(r.dirPath).length) fs.rmSync(r.dirPath, { recursive: false });
      } catch {
        /* 目录清理失败不影响文件已删除 */
      }
      logger("[local-skill-store] 删除 " + r.key);
      return { ok: true, id: r.key };
    } catch (e) {
      return { ok: false, code: "REMOVE_FAILED", error: String(e?.message || e).slice(0, 200) };
    }
  }

  function read(id) {
    const r = resolveSkill(id);
    if (!r.ok) return r;
    try {
      const text = String(fs.readFileSync(r.realFile, "utf8")).slice(0, MAX_LOCAL_SKILL_CHARS + 400);
      return { ok: true, id: r.key, text, ...parse(text) };
    } catch (e) {
      return { ok: false, code: "READ_FAILED", error: String(e?.message || e).slice(0, 200) };
    }
  }

  function listEditable() {
    const out = [];
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return { ok: true, skills: out };
    }
    for (const e of entries.slice(0, MAX_ENTRIES)) {
      const file = join(root, e.name, SKILL_FILE);
      if (!fs.existsSync(file)) continue;
      let real;
      try {
        real = fs.realpathSync(file);
      } catch {
        continue;
      }
      if (!isInsideRoot(root, real)) continue;
      const r = read(e.name);
      if (!r.ok) continue;
      // 不返回 body 全文：编辑回填走 read(id)。
      out.push({
        id: r.id,
        name: r.name,
        description: r.description,
        chars: r.body.length,
      });
    }
    return { ok: true, skills: out };
  }

  return { create, update, remove, read, listEditable, dir: root };
}
