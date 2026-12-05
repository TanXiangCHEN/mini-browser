/**
 * CLI-Anything · S3a 本地提示词技能发现
 *
 * 安全不变量（不可放宽）：
 *   1. 只读 SKILL.md 的 name / description 两行；allowed-tools / Bash(...) / 脚本正文
 *      一律不解析、不返回、不执行。发现的技能只是「提示词上下文」。
 *   2. 本模块的结果永远不进 appById / createSkillBindings / executor。
 *      「能不能执行、能执行什么」只由 skills.mjs 的代码常量决定。
 *   3. realpath 防目录逃逸：技能目录、SKILL.md 本身只要解析到 base 之外就拒绝。
 *   4. 有上限：目录条目数、技能数、名称与描述长度，防止本地文件撑爆 system prompt。
 *   5. 不递归：只扫 base 的一层子目录，不跟随目录树。
 *
 * 纯模块：文件 IO 由参数注入，可被 Node 直接自检。
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";

export const LOCAL_SKILL_LIMIT = 24;
export const LOCAL_SKILL_NAME_MAX = 64;
export const LOCAL_SKILL_DESC_MAX = 160;
const SCAN_ENTRY_LIMIT = 200;
const SKILL_FILE_LIMIT = 4000;
const PROMPT_LIMIT = 12;

const DEFAULT_FS = { existsSync, readdirSync, readFileSync, realpathSync, statSync };

/** 清洗单行 frontmatter：去控制字符、压空白、限长。 */
function cleanLine(raw, limit) {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/^["']|["']$/g, "")
    .trim()
    .slice(0, limit);
}

/** target 是否位于 base 内（相同也允许）。不靠字符串前缀，避免 ../ 与盘符绕过。 */
export function isInsideRoot(base, target) {
  const root = String(base || "");
  const t = String(target || "");
  if (!root || !t) return false;
  const rel = relative(root, t);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

/** 生成稳定 id：仅小写字母/数字/-/_，防止特殊字符混进提示词或目录键。 */
function toSkillId(name, fallback) {
  const id = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return id || String(fallback || "skill").toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "skill";
}

/**
 * @param {object} deps
 * @param {string[]} [deps.dirs] 待扫描的技能目录（每个目录只扫一层子目录）
 * @param {object} [deps.fs] 注入的文件系统，便于自检
 * @param {Function} [deps.log]
 */
export function discoverLocalSkills({ dirs = [], fs = DEFAULT_FS, log } = {}) {
  const logger = typeof log === "function" ? log : () => {};
  const skills = [];
  const rejected = [];
  const seen = new Set();
  const roots = [];

  const reject = (dir, code) => {
    rejected.push({ dir: String(dir || "").slice(0, 80), code });
  };

  for (const rawDir of Array.isArray(dirs) ? dirs.slice(0, 8) : []) {
    if (typeof rawDir !== "string" || !rawDir) continue;
    let base;
    try {
      base = fs.realpathSync(rawDir);
    } catch {
      reject(basename(rawDir), "DIR_UNAVAILABLE");
      continue;
    }
    try {
      if (!fs.statSync(base).isDirectory()) {
        reject(basename(rawDir), "NOT_DIRECTORY");
        continue;
      }
    } catch {
      reject(basename(rawDir), "DIR_UNAVAILABLE");
      continue;
    }
    roots.push(basename(base));

    let entries = [];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      reject(basename(rawDir), "DIR_UNREADABLE");
      continue;
    }
    for (const e of entries.slice(0, SCAN_ENTRY_LIMIT)) {
      if (skills.length >= LOCAL_SKILL_LIMIT) break;
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const child = join(base, e.name);
      let realChild;
      try {
        realChild = fs.realpathSync(child);
      } catch {
        reject(e.name, "ENTRY_UNAVAILABLE");
        continue;
      }
      if (!isInsideRoot(base, realChild)) {
        reject(e.name, "ESCAPE_REJECTED");
        continue;
      }
      const file = join(realChild, "SKILL.md");
      if (!fs.existsSync(file)) continue;
      let realFile;
      try {
        realFile = fs.realpathSync(file);
      } catch {
        reject(e.name, "FILE_UNAVAILABLE");
        continue;
      }
      if (!isInsideRoot(base, realFile)) {
        reject(e.name, "ESCAPE_REJECTED");
        continue;
      }
      let text;
      try {
        // 只取开头一段：frontmatter 在头部，正文再长也不读。
        text = String(fs.readFileSync(realFile, "utf8")).slice(0, SKILL_FILE_LIMIT);
      } catch {
        reject(e.name, "FILE_UNREADABLE");
        continue;
      }
      const nameLine = (text.match(/^name:\s*(.+)$/m) || [])[1];
      const descLine = (text.match(/^description:\s*(.+)$/m) || [])[1];
      const name = cleanLine(nameLine || e.name, LOCAL_SKILL_NAME_MAX);
      const description = cleanLine(descLine || "", LOCAL_SKILL_DESC_MAX);
      const id = toSkillId(nameLine ? name : e.name, e.name);
      if (seen.has(id)) continue;
      seen.add(id);
      // 刻意不返回 allowed-tools / path / 正文：渲染层与模型都拿不到执行线索。
      skills.push({ id, name, description, source: basename(base) });
    }
  }
  if (rejected.length) logger("[local-skills] 拒绝 " + rejected.length + " 项：" + rejected.map((r) => r.code).join(","));
  return {
    ok: true,
    skills,
    rejected,
    roots,
    truncated: skills.length >= LOCAL_SKILL_LIMIT,
  };
}

/**
 * 提示词文本：明确标注「不可调用」，避免模型把提示词技能当成可执行命令去猜 cli_run。
 * 上限 PROMPT_LIMIT 条，整块再限长，防止本地文件影响 token 预算。
 */
export function localSkillsPrompt(skills) {
  if (!Array.isArray(skills) || !skills.length) return "";
  const lines = skills.slice(0, PROMPT_LIMIT).map((s) => {
    const name = cleanLine(s?.name, LOCAL_SKILL_NAME_MAX) || "未命名技能";
    const desc = cleanLine(s?.description, LOCAL_SKILL_DESC_MAX) || "无描述";
    return "- " + name + "：" + desc;
  });
  return (
    "本机提示词技能（只说明本机装了什么，不可调用；可执行命令只看 cli_help 目录）：\n" +
    lines.join("\n")
  ).slice(0, 2000);
}
