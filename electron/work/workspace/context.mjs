/** Root-to-leaf AGENTS.md loading for a selected workspace. */
import * as nodeFs from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { hasSensitiveWorkspaceText } from "./content-safety.mjs";

const DEFAULT_MAX_CHARS = 12_000;
const MAX_RULE_FILE_BYTES = 128_000;

function inside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep));
}

function toPosix(value) {
  return String(value || "")
    .split(sep)
    .join("/");
}

export function loadWorkspaceRules({
  root,
  targetPath = "",
  pathPolicy,
  fs = nodeFs,
  maxChars = DEFAULT_MAX_CHARS,
} = {}) {
  const rawRoot = resolve(String(root || ""));
  if (!rawRoot || !pathPolicy) {
    return { ok: false, code: "BAD_INPUT", error: "缺少 root 或 pathPolicy" };
  }
  const canonicalTarget = pathPolicy.canonicalize(targetPath || ".");
  if (!canonicalTarget.ok) {
    return {
      ok: false,
      code: canonicalTarget.code,
      error: canonicalTarget.error,
    };
  }
  const realRoot = pathPolicy.root();
  let cursor = canonicalTarget.path;
  try {
    if (fs.existsSync(cursor) && fs.statSync(cursor).isFile()) cursor = dirname(cursor);
  } catch {
    cursor = dirname(cursor);
  }
  if (!inside(realRoot, cursor)) {
    return { ok: false, code: "PATH_OUTSIDE_WORKSPACE", error: "目标位于工作区之外" };
  }

  const relDir = toPosix(relative(realRoot, cursor));
  const parts = relDir ? relDir.split("/") : [];
  const dirs = [realRoot];
  let current = realRoot;
  for (const part of parts) {
    current = join(current, part);
    dirs.push(current);
  }

  const limit = Math.max(0, Math.min(DEFAULT_MAX_CHARS, Number(maxChars) || DEFAULT_MAX_CHARS));
  let used = 0;
  let truncated = false;
  const blocks = [];
  const rejected = [];
  for (const dir of dirs) {
    const file = join(dir, "AGENTS.md");
    if (!fs.existsSync(file)) continue;
    let canonicalFile;
    try {
      canonicalFile = pathPolicy.canonicalize(file, { mustExist: true });
    } catch (error) {
      rejected.push({ path: toPosix(relative(realRoot, file)), code: "REALPATH_FAILED" });
      continue;
    }
    if (!canonicalFile.ok) {
      rejected.push({ path: toPosix(relative(realRoot, file)), code: canonicalFile.code });
      continue;
    }
    const relativePath = toPosix(relative(realRoot, canonicalFile.path));
    try {
      const stat = fs.statSync(canonicalFile.path);
      if (!stat.isFile() || stat.size > MAX_RULE_FILE_BYTES) {
        rejected.push({ path: relativePath, code: "RULE_FILE_LIMIT" });
        continue;
      }
      const text = fs.readFileSync(canonicalFile.path, "utf8");
      if (text.includes("\0")) {
        rejected.push({ path: relativePath, code: "BINARY" });
        continue;
      }
      if (hasSensitiveWorkspaceText(text)) {
        rejected.push({ path: relativePath, code: "SENSITIVE" });
        continue;
      }
      const remaining = limit - used;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const clipped = text.length > remaining ? text.slice(0, remaining) : text;
      if (clipped.length < text.length) truncated = true;
      blocks.push({ path: relativePath, text: clipped });
      used += clipped.length;
    } catch {
      rejected.push({ path: relativePath, code: "READ_FAILED" });
    }
  }
  return { ok: true, blocks, chars: used, truncated, rejected };
}
