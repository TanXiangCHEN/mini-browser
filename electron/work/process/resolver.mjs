/** Executable resolution and environment scrubbing for guarded processes. */
import * as nodeFs from "node:fs";
import { posix, win32 } from "node:path";

export const PROCESS_ENV_ALLOWLIST = Object.freeze([
  "PATH",
  "PATHEXT",
  "SystemRoot",
  "ComSpec",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "LANG",
  "LC_ALL",
]);

const ENV_CANONICAL = new Map(PROCESS_ENV_ALLOWLIST.map((key) => [key.toLowerCase(), key]));
const SAFE_COMMAND_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CMD_UNSAFE_ARG_RE = /[\u0000-\u001f\u007f&|<>^%"!]/;

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function apiFor(platform) {
  return platform === "win32" ? win32 : posix;
}

function comparable(value, platform) {
  const text = String(value || "");
  return platform === "win32" ? text.toLowerCase() : text;
}

function envValue(env, key) {
  const target = key.toLowerCase();
  for (const [name, value] of Object.entries(env || {})) {
    if (name.toLowerCase() === target && value !== undefined && value !== null)
      return String(value);
  }
  return "";
}

export function scrubProcessEnvironment(source = process.env) {
  const out = {};
  for (const [name, value] of Object.entries(source || {})) {
    const canonical = ENV_CANONICAL.get(name.toLowerCase());
    if (!canonical || value === undefined || value === null) continue;
    out[canonical] = String(value);
  }
  return out;
}

function sanitizeArgs(args) {
  if (args === undefined) return { ok: true, value: [] };
  if (!Array.isArray(args) || args.length > 64) return fail("BAD_ARGS", "参数必须是有界数组");
  const value = [];
  for (const raw of args) {
    const arg = String(raw ?? "");
    if (arg.length > 4096 || /[\u0000-\u001f\u007f]/.test(arg)) {
      return fail("UNSAFE_ARG", "参数包含控制字符或超过长度上限");
    }
    value.push(arg);
  }
  return { ok: true, value };
}

function findRegularFile(candidate, fs) {
  try {
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return "";
    return fs.realpathSync ? fs.realpathSync(candidate) : candidate;
  } catch {
    return "";
  }
}

function windowsCandidates(name, pathExt, p) {
  const ext = p.extname(name);
  if (ext) return [name];
  const exts = String(pathExt || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean);
  return exts.map((item) => name + item);
}

function resolveOnPath({ command, env, workspaceRoot, platform, fs }) {
  const p = apiFor(platform);
  const names =
    platform === "win32" ? windowsCandidates(command, envValue(env, "PATHEXT"), p) : [command];
  const localBin = p.join(workspaceRoot, "node_modules", ".bin");
  for (const name of names) {
    const found = findRegularFile(p.join(localBin, name), fs);
    if (found) return found;
  }
  const pathValue = envValue(env, "PATH");
  for (const dir of String(pathValue || "").split(p.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const found = findRegularFile(p.join(dir, name), fs);
      if (found) return found;
    }
  }
  return "";
}

function comspecLaunch(script, args, env, platform) {
  const p = apiFor(platform);
  if (args.some((arg) => CMD_UNSAFE_ARG_RE.test(arg))) {
    return fail("COMSPEC_UNSAFE_ARG", "批处理命令参数包含 cmd.exe 控制字符");
  }
  const systemRoot = envValue(env, "SystemRoot");
  const configured = envValue(env, "ComSpec");
  const comspec =
    configured ||
    (systemRoot ? p.join(systemRoot, "System32", "cmd.exe") : "C:\\Windows\\System32\\cmd.exe");
  if (!p.isAbsolute(comspec)) return fail("COMSPEC_UNAVAILABLE", "ComSpec 必须是绝对路径");
  return {
    ok: true,
    kind: "comspec",
    launch: {
      file: comspec,
      args: ["/d", "/c", "call", script, ...args],
      shell: false,
      windowsHide: true,
    },
  };
}

export function resolveProcessCommand({
  command,
  args = [],
  cwd = ".",
  pathPolicy,
  fs = nodeFs,
  env = process.env,
  platform = process.platform,
  trustedExecutables = [],
} = {}) {
  if (!pathPolicy) return fail("BAD_INPUT", "进程解析需要 pathPolicy");
  const rawCommand = String(command || "").trim();
  if (!rawCommand || rawCommand.length > 500 || /[\u0000-\u001f\u007f]/.test(rawCommand)) {
    return fail("UNSAFE_COMMAND", "命令名为空、过长或包含空白/控制字符");
  }
  const sanitized = sanitizeArgs(args);
  if (!sanitized.ok) return sanitized;
  const cwdResult = pathPolicy.classify(cwd || ".", "read");
  if (!cwdResult.ok) return cwdResult;
  if (cwdResult.scope !== "inside") return fail("PATH_PROTECTED", "进程工作目录属于受保护路径");
  let cwdStat;
  try {
    cwdStat = fs.statSync(cwdResult.path);
  } catch {
    return fail("CWD_NOT_FOUND", "进程工作目录不存在");
  }
  if (!cwdStat.isDirectory()) return fail("CWD_NOT_DIRECTORY", "进程工作目录不是文件夹");
  const scrubbed = scrubProcessEnvironment(env);
  const p = apiFor(platform);

  let resolvedPath = "";
  if (p.isAbsolute(rawCommand)) {
    const trusted = new Set(
      (Array.isArray(trustedExecutables) ? trustedExecutables : []).map((item) =>
        comparable(fs.realpathSync?.(item) || item, platform),
      ),
    );
    try {
      resolvedPath = fs.realpathSync ? fs.realpathSync(rawCommand) : rawCommand;
    } catch {
      return fail("COMMAND_NOT_FOUND", "绝对命令不存在");
    }
    if (!trusted.has(comparable(resolvedPath, platform))) {
      return fail("ABSOLUTE_COMMAND_REJECTED", "绝对命令路径未列入主进程信任清单");
    }
  } else {
    if (/\s/.test(rawCommand) || !SAFE_COMMAND_RE.test(rawCommand)) {
      return fail("UNSAFE_COMMAND", "命令必须是简单可执行名");
    }
    resolvedPath = resolveOnPath({
      command: rawCommand,
      env: scrubbed,
      workspaceRoot: pathPolicy.root(),
      platform,
      fs,
    });
    if (!resolvedPath) return fail("COMMAND_NOT_FOUND", "PATH 或工作区工具目录中找不到命令");
  }

  const ext = p.extname(resolvedPath).toLowerCase();
  let launched;
  if (ext === ".cmd" || ext === ".bat") {
    launched = comspecLaunch(resolvedPath, sanitized.value, scrubbed, platform);
    if (!launched.ok) return launched;
  } else if (platform === "win32" && ![".exe", ".com"].includes(ext) && ext) {
    return fail("UNSUPPORTED_EXECUTABLE", "不支持直接启动该文件类型");
  } else {
    launched = {
      ok: true,
      kind: "exe",
      launch: {
        file: resolvedPath,
        args: sanitized.value.slice(),
        shell: false,
        windowsHide: true,
      },
    };
  }
  return {
    ok: true,
    kind: launched.kind,
    resolvedPath,
    cwd: cwdResult.path,
    env: scrubbed,
    launch: launched.launch,
  };
}
