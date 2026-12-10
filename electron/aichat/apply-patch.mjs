/**
 * S3b · 受控补丁写入（预览 → 人工确认 → 写入）
 *
 * 安全不变量（不可放宽）：
 *   1. 只接受单文件 unified diff 的有限子集，不执行任何命令、不创建符号链接。
 *   2. 路径相对、禁 .. / 绝对路径 / 盘符 / 反斜杠 / 控制字符；realpath 必须在 baseDir 内。
 *   3. 只允许修改已存在的普通文本文件；危险扩展名、超大文件、超大补丁一律拒绝。
 *   4. prepare 只生成预览、不落盘；真正的写入只能由上层确认闸调用 commit(id)，
 *      且 id 一次性、提交前再做一次 realpath 校验。
 *   5. 写入前备份原文件；原子替换（临时文件 + rename），失败不留半截文件。
 *
 * 纯模块：文件 IO 由 fs 注入，可被 Node 直接自检。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve, sep, isAbsolute } from "node:path";
import { randomBytes } from "node:crypto";

export const PATCH_MAX_LINES = 200;
export const PATCH_MAX_FILE_BYTES = 200_000;
export const PREVIEW_MAX_LINES = 20;
export const PREVIEW_FIELD_LIMIT = 200;
const MAX_PREVIEWS = 8;

const DEFAULT_FS = {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
};
const DANGEROUS_EXT = /\.(?:exe|dll|bat|cmd|ps1|sh|vbs|scr|msi|jar|node)$/i;

/** 与 local-skills 同一套 realpath 包含判断，避免 ../ 与盘符绕过。 */
export function isInsideRoot(base, target) {
  const root = String(base || "");
  const t = String(target || "");
  if (!root || !t) return false;
  const rel = relative(root, t);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

/** 校验并规范化补丁里的相对路径。失败返回拒绝码。 */
export function safePatchPath(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 200 || /[\u0000-\u001f\u007f]/.test(s) || s.includes("\\")) return null;
  if (DANGEROUS_EXT.test(s)) return null;
  const parts = s.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  if (/^[A-Za-z]:/.test(s) || s.startsWith("/")) return null;
  return parts.join("/");
}

/**
 * 解析单文件 unified diff。
 * 支持：--- a/path / +++ b/path、@@ -a,b +c,d @@、' ' 上下文 / '-' 删除 / '+' 新增。
 * 忽略 diff --git / index / \ No newline 行；其余未知行一律拒绝。
 */
export function parsePatch(raw) {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return { ok: false, code: "EMPTY_PATCH" };
  const lines = text.split("\n");
  if (lines.length > PATCH_MAX_LINES) return { ok: false, code: "PATCH_TOO_LARGE" };
  let oldPath = null;
  let newPath = null;
  const hunks = [];
  let cur = null;
  for (const line of lines) {
    if (line.startsWith("diff --git ") || line.startsWith("index ")) continue;
    if (line.startsWith("--- ")) {
      oldPath = line.slice(4).trim();
      continue;
    }
    if (line.startsWith("+++ ")) {
      newPath = line.slice(4).trim();
      continue;
    }
    if (line.startsWith("@@ ")) {
      const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!m) return { ok: false, code: "BAD_HUNK" };
      cur = {
        oldStart: Number(m[1]),
        newStart: Number(m[3]),
        lines: [],
      };
      hunks.push(cur);
      continue;
    }
    if (!cur) {
      if (!line.trim()) continue;
      return { ok: false, code: "BAD_PATCH_LINE" };
    }
    const op = line[0];
    if (op === " " || op === "-" || op === "+") cur.lines.push({ op, text: line.slice(1) });
    else if (line.startsWith("\\ No newline")) continue;
    else if (!line.trim()) continue;
    else return { ok: false, code: "BAD_PATCH_LINE" };
  }
  if (!oldPath || !newPath || !hunks.length) return { ok: false, code: "INCOMPLETE_PATCH" };
  if (!oldPath.startsWith("a/") || !newPath.startsWith("b/"))
    return { ok: false, code: "BAD_PATCH_PATH" };
  if (oldPath.slice(2) !== newPath.slice(2)) return { ok: false, code: "MULTI_FILE_REJECTED" };
  const file = safePatchPath(newPath.slice(2));
  if (!file) return { ok: false, code: "UNSAFE_PATH" };
  if (hunks.some((h) => !h.lines.length)) return { ok: false, code: "EMPTY_HUNK" };
  return { ok: true, file, hunks };
}

/** 在全文里找旧片段的唯一匹配；多处匹配时优先 hunk 声明位置附近，仍不唯一则拒绝。 */
export function applyHunks(sourceLines, hunks) {
  let out = sourceLines.slice();
  for (const h of hunks) {
    // hunk 行的 op 是 ' ' / '-' / '+'；上下文两边都要保留。
    const oldLines = h.lines.filter((l) => l.op !== "+").map((l) => l.text);
    const newLines = h.lines.filter((l) => l.op !== "-").map((l) => l.text);
    if (!oldLines.length) return { ok: false, code: "EMPTY_HUNK" };
    const matches = [];
    for (let i = 0; i <= out.length - oldLines.length; i++) {
      if (oldLines.every((t, j) => out[i + j] === t)) matches.push(i);
    }
    let idx = -1;
    if (matches.length === 1) idx = matches[0];
    else if (matches.length > 1) {
      const prefer = Math.max(0, Number(h.oldStart || 1) - 1);
      const near = matches.filter((i) => Math.abs(i - prefer) <= 3);
      if (near.length === 1) idx = near[0];
      else return { ok: false, code: "AMBIGUOUS_CONTEXT" };
    } else {
      const at = Math.max(0, Number(h.oldStart || 1) - 1);
      if (at + oldLines.length <= out.length && oldLines.every((t, j) => out[at + j] === t))
        idx = at;
      else return { ok: false, code: "CONTEXT_MISMATCH" };
    }
    out = [...out.slice(0, idx), ...newLines, ...out.slice(idx + oldLines.length)];
  }
  return { ok: true, lines: out };
}

function buildPreview(file, hunks, before, after) {
  const removed = [];
  const added = [];
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.op === "-" && removed.length < PREVIEW_MAX_LINES)
        removed.push(l.text.slice(0, PREVIEW_FIELD_LIMIT));
      if (l.op === "+" && added.length < PREVIEW_MAX_LINES)
        added.push(l.text.slice(0, PREVIEW_FIELD_LIMIT));
    }
  }
  return { file, removed, added, beforeChars: before.length, afterChars: after.length };
}

/**
 * @param {object} deps
 * @param {string} deps.baseDir 允许写入的根目录（userData/workspace）
 * @param {string} deps.backupDir 原文件备份目录
 * @param {object} [deps.fs]
 * @param {Function} [deps.log]
 */
export function createApplyPatchStore({ baseDir, backupDir, fs = DEFAULT_FS, log } = {}) {
  if (!baseDir || !backupDir) throw new Error("apply-patch 需要 baseDir 与 backupDir");
  const logger = typeof log === "function" ? log : () => {};
  fs.mkdirSync(baseDir, { recursive: true });
  const root = fs.realpathSync(baseDir);
  const previews = new Map();
  let seq = 0;

  function resolveTarget(file) {
    const target = resolve(root, file);
    let real;
    try {
      real = fs.realpathSync(target);
    } catch {
      return { ok: false, code: "TARGET_NOT_FOUND" };
    }
    if (!isInsideRoot(root, real)) return { ok: false, code: "ESCAPE_REJECTED" };
    try {
      if (!fs.statSync(real).isFile()) return { ok: false, code: "NOT_A_FILE" };
    } catch {
      return { ok: false, code: "TARGET_NOT_FOUND" };
    }
    return { ok: true, target: real };
  }

  /** 只解析与生成预览；不写任何文件。预览 id 由 commit 一次性消费，meta.turnId 供回退台账归属。 */
  function prepare(patchText, meta = {}) {
    const parsed = parsePatch(patchText);
    if (!parsed.ok) return parsed;
    const res = resolveTarget(parsed.file);
    if (!res.ok) return res;
    let before;
    try {
      before = String(fs.readFileSync(res.target, "utf8"));
    } catch {
      return { ok: false, code: "TARGET_UNREADABLE" };
    }
    if (Buffer.byteLength(before) > PATCH_MAX_FILE_BYTES)
      return { ok: false, code: "FILE_TOO_LARGE" };
    const eol = before.includes("\r\n") ? "\r\n" : "\n";
    const applied = applyHunks(before.split("\n").map((l) => l.replace(/\r$/, "")), parsed.hunks);
    if (!applied.ok) return applied;
    const after = applied.lines.join(eol);
    if (Buffer.byteLength(after) > PATCH_MAX_FILE_BYTES)
      return { ok: false, code: "RESULT_TOO_LARGE" };
    if (previews.size >= MAX_PREVIEWS) return { ok: false, code: "PREVIEW_LIMIT" };
    const id = "p" + ++seq + "-" + randomBytes(3).toString("hex");
    const preview = buildPreview(parsed.file, parsed.hunks, before, after);
    previews.set(id, {
      file: parsed.file,
      target: res.target,
      before,
      after,
      preview,
      turnId: String(meta?.turnId || "").slice(0, 80),
    });
    logger("[apply-patch] 已生成预览 " + id + " → " + parsed.file);
    return { ok: true, id, preview };
  }

  /** 只有确认闸确认后才调用：id 一次性，提交前重新校验路径与目标。 */
  function commit(id) {
    const entry = previews.get(String(id || ""));
    if (!entry) return { ok: false, code: "UNKNOWN_PREVIEW" };
    previews.delete(String(id));
    const res = resolveTarget(entry.file);
    if (!res.ok) return res;
    if (res.target !== entry.target) return { ok: false, code: "TARGET_CHANGED" };
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.writeFileSync(join(backupDir, String(id) + ".bak"), entry.before, "utf8");
      const tmp = entry.target + ".mbpatch-" + String(id);
      fs.writeFileSync(tmp, entry.after, "utf8");
      fs.renameSync(tmp, entry.target);
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", error: String(e?.message || e).slice(0, 160) };
    }
    logger("[apply-patch] 已写入 " + entry.file);
    return {
      ok: true,
      id: String(id),
      file: entry.file,
      target: entry.target, // 回退台账用绝对路径，不再二次拼接
      backup: join(backupDir, String(id) + ".bak"),
      turnId: entry.turnId || "",
      added: entry.preview.added.length,
      removed: entry.preview.removed.length,
    };
  }

  function discard(id) {
    return previews.delete(String(id || ""));
  }

  return { prepare, commit, discard, root, count: () => previews.size };
}
