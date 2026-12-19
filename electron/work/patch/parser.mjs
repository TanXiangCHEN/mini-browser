/**
 * Safe parser for bounded, text-only, multi-file unified diffs.
 *
 * Supported operations are add, update and delete. The parser accepts the
 * output shape produced by `git diff --no-renames --binary=false`: `diff --git`,
 * `index`, new/deleted mode metadata, `---`/`+++` headers and standard hunks.
 * The complete patch is validated before any target file is opened for writing.
 */
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { join, resolve } from "node:path";
import { BUILTIN_IGNORED_DIRS } from "../workspace/ignore.mjs";
import { isBinaryBuffer } from "../workspace/content-safety.mjs";
import { buildPatchPreview } from "./preview.mjs";

export const PATCH_LIMITS = Object.freeze({
  maxFiles: 8,
  maxLines: 1_200,
  maxFileBytes: 200_000,
  maxTotalBytes: 1024 * 1024,
});

const EXECUTABLE_EXT = /\.(?:exe|dll|com|bat|cmd|ps1|sh|vbs|scr|msi|jar|node)$/i;
const PROTECTED_SEGMENTS = new Set(BUILTIN_IGNORED_DIRS.map((item) => item.toLowerCase()));
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/;

function fail(code, error) {
  return { ok: false, code, error };
}

function hashText(text) {
  return createHash("sha256")
    .update(String(text ?? ""))
    .digest("hex");
}

function safePatchPath(raw) {
  const value = String(raw || "").trim();
  if (!value || value.length > 240 || /[\u0000-\u001f\u007f]/.test(value)) {
    return fail("UNSAFE_PATH", "补丁路径为空、过长或包含控制字符");
  }
  if (value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    return fail("UNSAFE_PATH", "补丁路径必须是工作区相对路径");
  }
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    return fail("UNSAFE_PATH", "补丁路径包含空段或目录穿越");
  }
  if (EXECUTABLE_EXT.test(value)) return fail("EXECUTABLE_REJECTED", "不支持写入可执行文件");
  if (parts.some((part) => PROTECTED_SEGMENTS.has(part.toLowerCase()))) {
    return fail("PROTECTED_PATH", "补丁目标属于受保护目录");
  }
  return { ok: true, path: parts.join("/") };
}

function headerPath(raw) {
  const value = String(raw || "").trim();
  if (value === "/dev/null") return { ok: true, value: null };
  if (value.startsWith('"') || value.includes("\t"))
    return fail("UNSAFE_PATH", "不支持带引号或时间戳的路径");
  if (!value.startsWith("a/") && !value.startsWith("b/")) {
    return fail("BAD_PATCH_PATH", "diff 路径必须以 a/ 或 b/ 开头");
  }
  const checked = safePatchPath(value.slice(2));
  return checked.ok ? { ok: true, value: checked.path } : checked;
}

function newSection() {
  return { oldPath: undefined, newPath: undefined, hunks: [] };
}

function parseHunkLine(line, current) {
  const match = line.match(HUNK_RE);
  if (!match) return fail("BAD_HUNK", "hunk 头格式不合法");
  const hunk = {
    oldStart: Number(match[1]),
    oldCount: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newCount: match[4] === undefined ? 1 : Number(match[4]),
    lines: [],
    oldSeen: 0,
    newSeen: 0,
    noNewlineOld: false,
    noNewlineNew: false,
  };
  current.hunks.push(hunk);
  return { ok: true, hunk };
}

function hunkComplete(hunk) {
  return hunk.oldSeen === hunk.oldCount && hunk.newSeen === hunk.newCount;
}

function finishHunk(hunk) {
  if (!hunkComplete(hunk)) return fail("BAD_HUNK_COUNTS", "hunk 行列数与头声明不一致");
  return { ok: true };
}

function finishSection(section) {
  if (!section) return { ok: true, file: null };
  if (section.oldPath === undefined || section.newPath === undefined) {
    return fail("INCOMPLETE_PATCH", "文件补丁缺少 --- 或 +++ 头");
  }
  if (!section.hunks.length) return fail("INCOMPLETE_PATCH", "文件补丁缺少 hunk");
  const last = section.hunks[section.hunks.length - 1];
  const completed = finishHunk(last);
  if (!completed.ok) return completed;
  if (section.hunks.some((hunk) => hunk.lines.some((line) => line.op === "\\"))) {
    return fail("BAD_PATCH_LINE", "补丁控制行位置不合法");
  }

  let operation;
  let path;
  if (section.oldPath === null && section.newPath !== null) {
    operation = "add";
    path = section.newPath;
    if (
      section.hunks.some(
        (hunk) => hunk.oldCount !== 0 || hunk.lines.some((line) => line.op !== "+"),
      )
    ) {
      return fail("ADD_PATCH_INVALID", "新增文件只能包含新增行且旧行数必须为 0");
    }
  } else if (section.oldPath !== null && section.newPath === null) {
    operation = "delete";
    path = section.oldPath;
    if (
      section.hunks.some(
        (hunk) => hunk.newCount !== 0 || hunk.lines.some((line) => line.op === "+"),
      )
    ) {
      return fail("DELETE_PATCH_INVALID", "删除文件不能包含新增行且新行数必须为 0");
    }
  } else if (section.oldPath !== null && section.newPath !== null) {
    if (section.oldPath !== section.newPath) {
      return fail("UNSUPPORTED_OPERATION", "不支持 rename/copy 补丁");
    }
    operation = "update";
    path = section.oldPath;
  } else {
    return fail("INCOMPLETE_PATCH", "文件补丁两侧不能同时为 /dev/null");
  }
  return {
    ok: true,
    file: {
      operation,
      path,
      hunks: section.hunks.map(({ oldSeen, newSeen, ...hunk }) => hunk),
    },
  };
}

function validateHunkOrder(file) {
  let previousEnd = -1;
  for (const hunk of file.hunks) {
    const start = hunk.oldCount === 0 ? hunk.oldStart : Math.max(0, hunk.oldStart - 1);
    if (start < previousEnd) return fail("CONFLICTING_HUNKS", "文件补丁包含重叠或乱序 hunk");
    previousEnd = start + hunk.oldCount;
  }
  return { ok: true };
}

export function parseMultiFilePatch(raw, limits = {}) {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return fail("EMPTY_PATCH", "补丁为空");
  const config = {
    maxFiles: Math.max(
      1,
      Math.min(Number(limits.maxFiles) || PATCH_LIMITS.maxFiles, PATCH_LIMITS.maxFiles),
    ),
    maxLines: Math.max(
      1,
      Math.min(Number(limits.maxLines) || PATCH_LIMITS.maxLines, PATCH_LIMITS.maxLines),
    ),
  };
  const lines = text.split("\n");
  if (lines.length > config.maxLines) return fail("PATCH_TOO_LARGE", "补丁行数超过上限");

  const files = [];
  let section = null;
  let hunk = null;
  const seen = new Set();

  function appendSection() {
    const finished = finishSection(section);
    if (!finished.ok) return finished;
    if (!finished.file) return { ok: true };
    const targetKey = finished.file.path.toLowerCase();
    if (seen.has(targetKey)) return fail("DUPLICATE_TARGET", "同一补丁重复修改目标文件");
    seen.add(targetKey);
    files.push(finished.file);
    if (files.length > config.maxFiles) return fail("TOO_MANY_FILES", "补丁文件数超过上限");
    return { ok: true };
  }

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const prior = appendSection();
      if (!prior.ok) return prior;
      section = newSection();
      hunk = null;
      continue;
    }

    if (hunk && !hunkComplete(hunk)) {
      if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff --git ")) {
        return fail("BAD_HUNK_COUNTS", "hunk 在声明行数完成前结束");
      }
      const op = line[0];
      if (op === " " || op === "-" || op === "+") {
        hunk.lines.push({ op, text: line.slice(1) });
        if (op !== "+") hunk.oldSeen += 1;
        if (op !== "-") hunk.newSeen += 1;
        if (hunk.oldSeen > hunk.oldCount || hunk.newSeen > hunk.newCount) {
          return fail("BAD_HUNK_COUNTS", "hunk 行列数超过头声明");
        }
        continue;
      }
      if (line.startsWith("\\ No newline at end of file")) {
        const previous = hunk.lines[hunk.lines.length - 1];
        if (!previous) return fail("BAD_PATCH_LINE", "无换行标记前没有内容行");
        if (previous.op !== "+") hunk.noNewlineOld = true;
        if (previous.op !== "-") hunk.noNewlineNew = true;
        continue;
      }
      return fail("BAD_PATCH_LINE", "hunk 内存在无法识别的行");
    }

    if (hunk && line.startsWith("\\ No newline at end of file")) {
      const previous = hunk.lines[hunk.lines.length - 1];
      if (!previous) return fail("BAD_PATCH_LINE", "无换行标记前没有内容行");
      if (previous.op !== "+") hunk.noNewlineOld = true;
      if (previous.op !== "-") hunk.noNewlineNew = true;
      continue;
    }

    if (line.startsWith("--- ")) {
      if (section && (section.oldPath !== undefined || section.hunks.length)) {
        const prior = appendSection();
        if (!prior.ok) return prior;
        section = null;
      }
      if (!section) section = newSection();
      const parsed = headerPath(line.slice(4));
      if (!parsed.ok) return parsed;
      section.oldPath = parsed.value;
      hunk = null;
      continue;
    }
    if (line.startsWith("+++ ")) {
      if (!section || section.oldPath === undefined)
        return fail("INCOMPLETE_PATCH", "+++ 头前缺少 --- 头");
      const parsed = headerPath(line.slice(4));
      if (!parsed.ok) return parsed;
      section.newPath = parsed.value;
      continue;
    }
    if (line.startsWith("@@ ")) {
      if (!section || section.oldPath === undefined || section.newPath === undefined) {
        return fail("INCOMPLETE_PATCH", "hunk 前缺少文件头");
      }
      const previousHunk = section.hunks[section.hunks.length - 1];
      if (previousHunk) {
        const finished = finishHunk(previousHunk);
        if (!finished.ok) return finished;
      }
      const parsed = parseHunkLine(line, section);
      if (!parsed.ok) return parsed;
      hunk = parsed.hunk;
      continue;
    }
    if (
      line.startsWith("index ") ||
      line.startsWith("new file mode ") ||
      line.startsWith("deleted file mode ") ||
      !line.trim()
    ) {
      if (line.startsWith("new file mode ") && /[7531]\s*$/.test(line)) {
        return fail("UNSUPPORTED_MODE_CHANGE", "不支持创建可执行文件");
      }
      continue;
    }
    if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
      return fail("BINARY_PATCH", "不支持二进制补丁");
    }
    if (
      line.startsWith("rename ") ||
      line.startsWith("copy ") ||
      line.startsWith("similarity index ")
    ) {
      return fail("UNSUPPORTED_OPERATION", "不支持 rename/copy 补丁");
    }
    if (line.startsWith("old mode ") || line.startsWith("new mode ")) {
      return fail("UNSUPPORTED_MODE_CHANGE", "不支持修改文件权限位");
    }
    return fail("BAD_PATCH_LINE", "补丁存在无法识别的行");
  }

  const final = appendSection();
  if (!final.ok) return final;
  if (!files.length) return fail("INCOMPLETE_PATCH", "补丁没有文件段");
  for (const file of files) {
    const valid = validateHunkOrder(file);
    if (!valid.ok) return valid;
  }
  return { ok: true, files };
}

function splitText(text) {
  const value = String(text ?? "");
  const eol = value.includes("\r\n") ? "\r\n" : "\n";
  const endsWithNewline = value.endsWith(eol);
  const lines = value.split(/\r?\n/);
  if (endsWithNewline) lines.pop();
  return { eol, endsWithNewline, lines };
}

function applyHunks(source, hunks) {
  const parsed = splitText(source);
  const output = [];
  let cursor = 0;
  for (const hunk of hunks) {
    const oldLines = hunk.lines.filter((line) => line.op !== "+").map((line) => line.text);
    const newLines = hunk.lines.filter((line) => line.op !== "-").map((line) => line.text);
    if (oldLines.length !== hunk.oldCount || newLines.length !== hunk.newCount) {
      return fail("BAD_HUNK_COUNTS", "hunk 内容与声明行数不一致");
    }
    const start = hunk.oldCount === 0 ? hunk.oldStart : Math.max(0, hunk.oldStart - 1);
    if (start < cursor) return fail("CONFLICTING_HUNKS", "文件补丁包含重叠 hunk");
    if (start > parsed.lines.length) return fail("CONTEXT_MISMATCH", "hunk 起始行超出文件范围");
    const actual = parsed.lines.slice(start, start + oldLines.length);
    if (
      actual.length !== oldLines.length ||
      actual.some((line, index) => line !== oldLines[index])
    ) {
      return fail("CONTEXT_MISMATCH", "hunk 上下文与当前文件不一致");
    }
    output.push(...parsed.lines.slice(cursor, start), ...newLines);
    cursor = start + oldLines.length;
  }
  output.push(...parsed.lines.slice(cursor));
  const noFinalNewline = hunks.some((hunk) => hunk.noNewlineNew === true);
  const endsWithNewline = noFinalNewline ? false : parsed.endsWithNewline;
  return {
    ok: true,
    text: output.join(parsed.eol) + (output.length && endsWithNewline ? parsed.eol : ""),
  };
}

function hasSymlinkSegment(root, target, fs) {
  if (typeof fs.lstatSync !== "function") return false;
  const rootValue = resolve(root);
  const targetValue = resolve(target);
  const rootParts = rootValue.split(/[\\/]+/).filter(Boolean);
  const targetParts = targetValue.split(/[\\/]+/).filter(Boolean);
  let current = rootValue;
  for (const part of targetParts.slice(rootParts.length)) {
    current = join(current, part);
    if (!fs.existsSync(current)) break;
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function prepareFile(file, { pathPolicy, fs, limits }) {
  const classified = pathPolicy.classify(file.path, "write");
  if (!classified.ok) return classified;
  if (classified.scope !== "inside") return fail("PROTECTED_PATH", "补丁目标属于受保护路径");
  const root = pathPolicy.root();
  const rawTarget = resolve(root, file.path);
  if (hasSymlinkSegment(root, rawTarget, fs))
    return fail("SYMLINK_REJECTED", "补丁目标或父目录是符号链接");
  const target = classified.path;
  const exists = fs.existsSync(target);

  let before = "";
  if (file.operation === "add") {
    if (exists) return fail("ALREADY_EXISTS", "新增文件已经存在");
  } else {
    if (!exists) return fail("TARGET_NOT_FOUND", "补丁目标不存在");
    let stat;
    try {
      stat = fs.lstatSync ? fs.lstatSync(target) : fs.statSync(target);
    } catch {
      return fail("TARGET_UNREADABLE", "补丁目标无法读取");
    }
    if (!stat.isFile() || stat.isSymbolicLink?.())
      return fail("NOT_A_FILE", "补丁目标必须是普通文件");
    if (stat.size > limits.maxFileBytes)
      return fail("FILE_TOO_LARGE", "补丁目标超过单文件大小上限");
    let buffer;
    try {
      buffer = fs.readFileSync(target);
    } catch {
      return fail("TARGET_UNREADABLE", "补丁目标无法读取");
    }
    if (isBinaryBuffer(buffer)) return fail("BINARY_FILE", "不支持二进制文件补丁");
    before = buffer.toString("utf8");
  }

  let after;
  if (file.operation === "add") {
    const addedLines = file.hunks.flatMap((hunk) =>
      hunk.lines.filter((line) => line.op === "+").map((line) => line.text),
    );
    const noFinalNewline = file.hunks.some((hunk) => hunk.noNewlineNew === true);
    after = addedLines.join("\n") + (addedLines.length && !noFinalNewline ? "\n" : "");
  } else {
    const applied = applyHunks(before, file.hunks);
    if (!applied.ok) return applied;
    after = applied.text;
    if (file.operation === "delete" && after !== "") {
      return fail("DELETE_INCOMPLETE", "删除补丁没有覆盖整个文件");
    }
  }

  if (isBinaryBuffer(Buffer.from(after, "utf8")))
    return fail("BINARY_FILE", "补丁结果包含二进制内容");
  const afterBytes = Buffer.byteLength(after);
  if (afterBytes > limits.maxFileBytes)
    return fail("RESULT_TOO_LARGE", "补丁结果超过单文件大小上限");
  return {
    ok: true,
    file: {
      ...file,
      target,
      before,
      after,
      beforeBytes: Buffer.byteLength(before),
      afterBytes,
      beforeHash: hashText(before),
      afterHash: hashText(after),
    },
  };
}

export function preparePatch({ patch, pathPolicy, fs = nodeFs, limits = {} } = {}) {
  if (!pathPolicy) return fail("BAD_INPUT", "preparePatch 需要 pathPolicy");
  const config = {
    maxFiles: Math.max(
      1,
      Math.min(Number(limits.maxFiles) || PATCH_LIMITS.maxFiles, PATCH_LIMITS.maxFiles),
    ),
    maxLines: Math.max(
      1,
      Math.min(Number(limits.maxLines) || PATCH_LIMITS.maxLines, PATCH_LIMITS.maxLines),
    ),
    maxFileBytes: Math.max(
      1,
      Math.min(Number(limits.maxFileBytes) || PATCH_LIMITS.maxFileBytes, PATCH_LIMITS.maxFileBytes),
    ),
    maxTotalBytes: Math.max(
      1,
      Math.min(
        Number(limits.maxTotalBytes) || PATCH_LIMITS.maxTotalBytes,
        PATCH_LIMITS.maxTotalBytes,
      ),
    ),
  };
  const parsed = parseMultiFilePatch(patch, config);
  if (!parsed.ok) return parsed;
  const files = [];
  let totalBytes = 0;
  for (const file of parsed.files) {
    const prepared = prepareFile(file, { pathPolicy, fs, limits: config });
    if (!prepared.ok) return prepared;
    totalBytes += prepared.file.afterBytes;
    if (totalBytes > config.maxTotalBytes)
      return fail("TOTAL_TOO_LARGE", "补丁暂存内容超过总大小上限");
    files.push(prepared.file);
  }
  return { ok: true, files, preview: buildPatchPreview(files) };
}
