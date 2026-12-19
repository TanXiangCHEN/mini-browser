/** Explicit model/event projections for P2 work tools. */
import { P2_TOOL_DEFS } from "../aichat/p2-tool-definitions.mjs";

export const P2_TOOL_NAMES = new Set(P2_TOOL_DEFS.map((item) => item.function.name));

function clip(value, max) {
  return String(value ?? "").slice(0, max);
}

function bool(value) {
  return value === true;
}

function number(value) {
  return Math.max(0, Math.floor(Number(value) || 0));
}

function codeFields(result, out = {}) {
  if (result?.code !== undefined) out.code = clip(result.code, 80);
  if (result?.error !== undefined) out.error = clip(result.error, 240);
  return out;
}

function projectGlob(result) {
  return {
    ok: result?.ok !== false,
    ...codeFields(result),
    paths: Array.isArray(result?.paths)
      ? result.paths.slice(0, 200).map((path) => clip(path, 240))
      : [],
    total: number(result?.total),
    truncated: bool(result?.truncated),
  };
}

function projectGrep(result) {
  return {
    ok: result?.ok !== false,
    ...codeFields(result),
    items: Array.isArray(result?.items)
      ? result.items.slice(0, 120).map((item) => ({
          path: clip(item?.path, 240),
          line: number(item?.line),
          column: number(item?.column),
          snippet: clip(item?.snippet, 240),
          why: clip(item?.why, 40),
          ...(Array.isArray(item?.before)
            ? { before: item.before.slice(0, 3).map((line) => clip(line, 160)) }
            : {}),
          ...(Array.isArray(item?.after)
            ? { after: item.after.slice(0, 3).map((line) => clip(line, 160)) }
            : {}),
        }))
      : [],
    total: number(result?.total),
    truncated: bool(result?.truncated),
  };
}

function projectReadLines(result) {
  return {
    ok: result?.ok !== false,
    ...codeFields(result),
    path: clip(result?.path, 240),
    startLine: number(result?.startLine),
    endLine: number(result?.endLine),
    text: clip(result?.text, 24_000),
    chars: number(result?.chars),
    hasMore: bool(result?.hasMore),
    ...(result?.nextLine !== undefined ? { nextLine: number(result.nextLine) } : {}),
  };
}

function projectTree(result) {
  return {
    ok: result?.ok !== false,
    ...codeFields(result),
    items: Array.isArray(result?.items)
      ? result.items.slice(0, 300).map((item) => ({
          path: clip(item?.path, 240),
          type: item?.type === "file" ? "file" : "other",
          bytes: number(item?.size),
        }))
      : [],
    total: number(result?.total),
    truncated: bool(result?.truncated),
  };
}

function projectPatch(result) {
  const files = Array.isArray(result?.files)
    ? result.files.slice(0, 8).map((item) => ({
        path: clip(item?.path, 240),
        operation: ["add", "update", "delete"].includes(item?.operation)
          ? item.operation
          : "update",
        added: number(item?.added),
        deleted: number(item?.deleted),
      }))
    : [];
  return {
    ok: result?.ok !== false,
    ...codeFields(result),
    id: clip(result?.previewId || result?.id, 120),
    changed: number(result?.changed),
    additions: files.reduce((sum, item) => sum + item.added, 0),
    deletions: files.reduce((sum, item) => sum + item.deleted, 0),
    files,
  };
}

function outputStream(value) {
  return {
    ...(value?.outputId ? { outputId: clip(value.outputId, 120) } : {}),
    bytes: number(value?.bytes),
    truncated: bool(value?.truncated),
  };
}

function processFields(result = {}) {
  return {
    ok: result.ok !== false,
    ...codeFields(result),
    id: clip(result.id, 120),
    status: clip(result.status || "failed", 40),
    ...(result.isolation ? { isolation: clip(result.isolation, 40) } : {}),
    ...(Number.isInteger(result.exitCode) ? { exitCode: result.exitCode } : {}),
    previews: {
      stdout: clip(result.previews?.stdout, 4_000),
      stderr: clip(result.previews?.stderr, 4_000),
    },
    stdout: outputStream(result.stdout),
    stderr: outputStream(result.stderr),
    durationMs: number(result.durationMs),
  };
}

function projectVerification(result = {}) {
  return {
    ok: result.ok !== false,
    ...codeFields(result),
    id: clip(result.id, 120),
    status: clip(result.status || "failed", 40),
    source: clip(result.source || "none", 20),
    commands: Array.isArray(result.commands)
      ? result.commands.slice(0, 8).map((item) => ({
          label: clip(item?.label, 160),
          ...(Number.isInteger(item?.exitCode) ? { exitCode: item.exitCode } : {}),
          ...(item?.outputId ? { outputId: clip(item.outputId, 120) } : {}),
          durationMs: number(item?.durationMs),
          ...(item?.code ? { code: clip(item.code, 80) } : {}),
          ...(item?.previews
            ? {
                previews: {
                  stdout: clip(item.previews.stdout, 4_000),
                  stderr: clip(item.previews.stderr, 4_000),
                },
              }
            : {}),
        }))
      : [],
    durationMs: number(result.durationMs),
  };
}

function projectOutput(result = {}) {
  return {
    ok: result.ok !== false,
    ...codeFields(result),
    id: clip(result.id, 120),
    stream: result.stream === "stderr" ? "stderr" : "stdout",
    offset: number(result.offset),
    nextOffset: number(result.nextOffset),
    text: clip(result.text, 16_000),
    hasMore: bool(result.hasMore),
    totalBytes: number(result.totalBytes),
  };
}

export function projectP2ToolResult(name, result) {
  if (!P2_TOOL_NAMES.has(name) || !result || typeof result !== "object") return null;
  switch (name) {
    case "workspace_glob":
      return projectGlob(result);
    case "workspace_grep":
      return projectGrep(result);
    case "workspace_read_lines":
      return projectReadLines(result);
    case "workspace_tree":
      return projectTree(result);
    case "workspace_apply_patch":
      return projectPatch(result);
    case "verification_run":
      return projectVerification(result);
    case "process_run":
    case "process_stop":
      return processFields(result);
    case "process_output":
      return projectOutput(result);
    default:
      return null;
  }
}

export function projectP2TraceArguments(name, args = {}) {
  if (!P2_TOOL_NAMES.has(name)) return null;
  if (name === "workspace_apply_patch") {
    return { tool: name, patchChars: String(args?.patch || "").length };
  }
  if (name === "process_run") {
    return {
      tool: name,
      command: clip(args?.command, 120),
      argCount: Array.isArray(args?.args) ? Math.min(args.args.length, 64) : 0,
      cwd: clip(args?.cwd || ".", 240),
      timeoutMs: number(args?.timeoutMs),
    };
  }
  if (name === "verification_run") {
    return {
      tool: name,
      scripts: Array.isArray(args?.scripts) ? Math.min(args.scripts.length, 8) : 0,
      commands: Array.isArray(args?.commands) ? Math.min(args.commands.length, 8) : 0,
    };
  }
  if (name === "process_output") {
    return {
      tool: name,
      id: clip(args?.id, 120),
      stream: args?.stream === "stderr" ? "stderr" : "stdout",
      offset: number(args?.offset),
      limit: number(args?.limit),
    };
  }
  if (name === "process_stop") return { tool: name, id: clip(args?.id, 120) };
  if (name === "workspace_glob") return { tool: name, pattern: clip(args?.pattern, 240) };
  if (name === "workspace_grep") {
    return {
      tool: name,
      queryChars: String(args?.query || "").length,
      mode: args?.mode === "regex" ? "regex" : "literal",
      glob: clip(args?.glob, 240),
    };
  }
  if (name === "workspace_read_lines") {
    return {
      tool: name,
      path: clip(args?.path, 240),
      startLine: number(args?.startLine),
      maxLines: number(args?.maxLines),
    };
  }
  if (name === "workspace_tree") {
    return {
      tool: name,
      dir: clip(args?.dir, 240),
      depth: number(args?.depth),
      maxEntries: number(args?.maxEntries),
    };
  }
  return { tool: name };
}

export function p2ToolResultLimit(name) {
  if (name === "workspace_read_lines" || name === "workspace_grep") return 24_000;
  if (name === "process_output") return 16_000;
  if (name === "process_run" || name === "verification_run") return 12_000;
  return 4_000;
}
