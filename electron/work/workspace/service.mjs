/** Per-run bounded workspace index and read/search service. */
import * as nodeFs from "node:fs";
import { posix, relative, sep } from "node:path";
import { loadWorkspaceRules } from "./context.mjs";
import { hasSensitiveWorkspaceText, isBinaryBuffer } from "./content-safety.mjs";
import { createWorkspaceIgnore } from "./ignore.mjs";

export const WORKSPACE_LIMITS = Object.freeze({
  maxFiles: 20_000,
  maxDepth: 12,
  maxGlobResults: 200,
  maxGrepMatches: 120,
  maxReadLines: 400,
  maxReadChars: 24_000,
  maxFileBytes: 4 * 1024 * 1024,
  maxContextChars: 12_000,
});

function clamp(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
}

function toPosix(value) {
  return String(value || "")
    .split(sep)
    .join("/");
}

function globRegExp(pattern) {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") {
        source += "(?:.*/)?";
        i += 2;
      } else {
        source += ".*";
        i += 1;
      }
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }
  return new RegExp(source + "$");
}

function matchesGlob(path, pattern) {
  const value = String(pattern || "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
  if (!value || value.includes("..")) return false;
  const regex = globRegExp(value);
  if (value.includes("/")) return regex.test(path);
  return regex.test(posix.basename(path));
}

function clip(value, max) {
  const text = String(value ?? "");
  return text.length > max ? text.slice(0, max) + "…" : text;
}

export function createWorkspaceService({
  root,
  pathPolicy,
  fs = nodeFs,
  maxFiles = WORKSPACE_LIMITS.maxFiles,
  maxDepth = WORKSPACE_LIMITS.maxDepth,
  maxGlobResults = WORKSPACE_LIMITS.maxGlobResults,
  maxGrepMatches = WORKSPACE_LIMITS.maxGrepMatches,
  maxReadLines = WORKSPACE_LIMITS.maxReadLines,
  maxReadChars = WORKSPACE_LIMITS.maxReadChars,
  maxFileBytes = WORKSPACE_LIMITS.maxFileBytes,
  maxContextChars = WORKSPACE_LIMITS.maxContextChars,
  log = () => {},
} = {}) {
  if (!pathPolicy) throw new Error("workspace service 需要 pathPolicy");
  const realRoot = pathPolicy.root();
  const ignore = createWorkspaceIgnore({ root: realRoot, fs });
  const limits = {
    maxFiles: clamp(maxFiles, 1, WORKSPACE_LIMITS.maxFiles, WORKSPACE_LIMITS.maxFiles),
    maxDepth: clamp(maxDepth, 1, WORKSPACE_LIMITS.maxDepth, WORKSPACE_LIMITS.maxDepth),
    maxGlobResults: clamp(
      maxGlobResults,
      1,
      WORKSPACE_LIMITS.maxGlobResults,
      WORKSPACE_LIMITS.maxGlobResults,
    ),
    maxGrepMatches: clamp(
      maxGrepMatches,
      1,
      WORKSPACE_LIMITS.maxGrepMatches,
      WORKSPACE_LIMITS.maxGrepMatches,
    ),
    maxReadLines: clamp(
      maxReadLines,
      1,
      WORKSPACE_LIMITS.maxReadLines,
      WORKSPACE_LIMITS.maxReadLines,
    ),
    maxReadChars: clamp(
      maxReadChars,
      1,
      WORKSPACE_LIMITS.maxReadChars,
      WORKSPACE_LIMITS.maxReadChars,
    ),
    maxFileBytes: clamp(
      maxFileBytes,
      1,
      WORKSPACE_LIMITS.maxFileBytes,
      WORKSPACE_LIMITS.maxFileBytes,
    ),
    maxContextChars: clamp(
      maxContextChars,
      1,
      WORKSPACE_LIMITS.maxContextChars,
      WORKSPACE_LIMITS.maxContextChars,
    ),
  };
  let files = [];
  let indexed = false;
  let indexTruncated = false;

  function readText(relativePath) {
    const classified = pathPolicy.classify(relativePath, "read");
    if (!classified.ok) return classified;
    let stat;
    try {
      stat = fs.statSync(classified.path);
    } catch {
      return { ok: false, code: "NOT_FOUND", error: "文件不存在" };
    }
    if (!stat.isFile()) return { ok: false, code: "NOT_A_FILE", error: "目标不是文件" };
    if (stat.size > limits.maxFileBytes) {
      return { ok: false, code: "FILE_TOO_LARGE", error: "文件超过读取上限" };
    }
    let buffer;
    try {
      buffer = fs.readFileSync(classified.path);
    } catch {
      return { ok: false, code: "READ_FAILED", error: "文件读取失败" };
    }
    if (isBinaryBuffer(buffer)) {
      return { ok: false, code: "BINARY_FILE", error: "二进制文件不可读取" };
    }
    const text = buffer.toString("utf8");
    if (hasSensitiveWorkspaceText(text)) {
      return { ok: false, code: "SENSITIVE_FILE", error: "敏感文件不可读取" };
    }
    const lines = text.split(/\r?\n/);
    if (text.endsWith("\n")) lines.pop();
    return {
      ok: true,
      path: toPosix(relative(realRoot, classified.path)),
      text,
      lines,
      size: stat.size,
    };
  }

  function refresh() {
    const next = [];
    let truncated = false;
    ignore.refresh();
    function walk(dir, depth) {
      if (next.length >= limits.maxFiles) {
        truncated = true;
        return;
      }
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        log("workspace 目录读取失败：" + String(error?.message || error));
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
      for (const entry of entries) {
        if (next.length >= limits.maxFiles) {
          truncated = true;
          break;
        }
        if (entry.isSymbolicLink()) continue;
        const full = dir + sep + entry.name;
        const rel = toPosix(relative(realRoot, full));
        const classified = pathPolicy.classify(rel, "read");
        if (!classified.ok) continue;
        if (entry.isDirectory()) {
          if (depth >= limits.maxDepth || ignore.match(rel, { isDirectory: true }).ignored) {
            if (depth >= limits.maxDepth) truncated = true;
            continue;
          }
          walk(full, depth + 1);
          continue;
        }
        if (!entry.isFile() || ignore.match(rel).ignored) continue;
        try {
          const stat = fs.statSync(full);
          if (stat.size > limits.maxFileBytes) continue;
          next.push({ path: rel, size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {
          /* file changed during scan */
        }
      }
    }
    try {
      walk(realRoot, 0);
    } catch (error) {
      log("workspace 索引失败：" + String(error?.message || error));
      return { ok: false, code: "INDEX_FAILED", error: "工作区索引失败" };
    }
    files = next.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
    indexed = true;
    indexTruncated = truncated;
    return {
      ok: true,
      files: files.map((file) => ({ ...file })),
      truncated,
      total: files.length,
    };
  }

  function ensureIndex() {
    if (!indexed) refresh();
  }

  function glob({ pattern = "**", maxResults } = {}) {
    ensureIndex();
    const limit = clamp(maxResults, 1, limits.maxGlobResults, limits.maxGlobResults);
    const paths = [];
    let truncated = indexTruncated;
    for (const file of files) {
      if (!matchesGlob(file.path, pattern)) continue;
      if (paths.length >= limit) {
        truncated = true;
        break;
      }
      paths.push(file.path);
    }
    return { ok: true, paths, total: paths.length, truncated };
  }

  function grep({
    query = "",
    mode = "literal",
    glob: globFilter = "",
    contextLines = 0,
    maxResults,
  } = {}) {
    ensureIndex();
    const needle = String(query || "").trim();
    if (!needle) return { ok: false, code: "EMPTY_QUERY", error: "检索词为空" };
    if (needle.length > 200) {
      return { ok: false, code: "QUERY_TOO_LONG", error: "检索词过长" };
    }
    let matcher = null;
    if (mode === "regex") {
      try {
        matcher = new RegExp(needle, "gi");
      } catch {
        return { ok: false, code: "BAD_REGEX", error: "正则表达式不合法" };
      }
    } else if (mode !== "literal") {
      return { ok: false, code: "BAD_MODE", error: "检索模式必须是 literal 或 regex" };
    }
    const limit = clamp(maxResults, 1, limits.maxGrepMatches, limits.maxGrepMatches);
    const contextLimit = clamp(contextLines, 0, 3, 0);
    const items = [];
    let truncated = indexTruncated;
    outer: for (const file of files) {
      if (globFilter && !matchesGlob(file.path, globFilter)) continue;
      const read = readText(file.path);
      if (!read.ok) continue;
      const lines = read.lines;
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        const line = lines[lineIndex];
        const columns = [];
        if (matcher) {
          matcher.lastIndex = 0;
          let match;
          while ((match = matcher.exec(line))) {
            columns.push(match.index + 1);
            if (!match[0]) matcher.lastIndex += 1;
          }
        } else {
          const hay = line.toLowerCase();
          const low = needle.toLowerCase();
          let from = 0;
          for (;;) {
            const pos = hay.indexOf(low, from);
            if (pos < 0) break;
            columns.push(pos + 1);
            from = pos + Math.max(1, low.length);
          }
        }
        for (const column of columns) {
          if (items.length >= limit) {
            truncated = true;
            break outer;
          }
          items.push({
            path: file.path,
            line: lineIndex + 1,
            column,
            snippet: clip(line, 240),
            why: mode,
            ...(contextLimit
              ? {
                  before: lines
                    .slice(Math.max(0, lineIndex - contextLimit), lineIndex)
                    .map((value) => clip(value, 160)),
                  after: lines
                    .slice(lineIndex + 1, lineIndex + 1 + contextLimit)
                    .map((value) => clip(value, 160)),
                }
              : {}),
          });
        }
      }
    }
    return { ok: true, items, total: items.length, truncated };
  }

  function readLines({ path = "", startLine = 1, maxLines } = {}) {
    const read = readText(path);
    if (!read.ok) return read;
    const start = clamp(startLine, 1, Number.MAX_SAFE_INTEGER, 1);
    const count = clamp(maxLines, 1, limits.maxReadLines, Math.min(200, limits.maxReadLines));
    const selected = [];
    let chars = 0;
    let lineNumber = start;
    for (; lineNumber <= read.lines.length && selected.length < count; lineNumber++) {
      const line = clip(read.lines[lineNumber - 1], limits.maxReadChars);
      const numbered = lineNumber + " | " + line;
      const add = numbered.length + (selected.length ? 1 : 0);
      if (chars + add > limits.maxReadChars) break;
      selected.push(numbered);
      chars += add;
    }
    const hasMore = lineNumber <= read.lines.length;
    return {
      ok: true,
      path: read.path,
      startLine: start,
      endLine: selected.length ? start + selected.length - 1 : start - 1,
      text: selected.join("\n"),
      chars,
      hasMore,
      ...(hasMore ? { nextLine: start + selected.length } : {}),
    };
  }

  function tree({ dir = "", depth = 2, maxEntries = 300 } = {}) {
    ensureIndex();
    const base = String(dir || "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "");
    const max = clamp(maxEntries, 1, 300, 300);
    const levels = clamp(depth, 1, limits.maxDepth, 2);
    const items = [];
    for (const file of files) {
      if (base && !file.path.startsWith(base + "/")) continue;
      const rel = base ? file.path.slice(base.length + 1) : file.path;
      if (rel.split("/").length > levels) continue;
      if (items.length >= max) break;
      items.push({ path: file.path, type: "file", size: file.size });
    }
    return {
      ok: true,
      items,
      total: items.length,
      truncated: items.length >= max,
    };
  }

  function rulesFor(targetPath = "") {
    return loadWorkspaceRules({
      root: realRoot,
      targetPath,
      pathPolicy,
      fs,
      maxChars: limits.maxContextChars,
    });
  }

  return {
    root: () => realRoot,
    refresh,
    glob,
    grep,
    readLines,
    tree,
    rulesFor,
    readText,
    invalidate: () => {
      indexed = false;
      ignore.refresh();
    },
    snapshot: () => ({
      indexed,
      files: files.length,
      truncated: indexTruncated,
      limits: { ...limits },
    }),
  };
}
