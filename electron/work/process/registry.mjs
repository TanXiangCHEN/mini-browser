/** Per-run guarded process registry with bounded output and tree termination. */
import { randomBytes } from "node:crypto";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import * as nodeFs from "node:fs";
import { basename, dirname, join } from "node:path";
import { createProcessOutputStore } from "./output-store.mjs";
import { resolveProcessCommand } from "./resolver.mjs";
import { createDependencyMirror } from "./dependency-mirror.mjs";
import { effectiveNetworkMode, isNetworkModeSupported } from "../contracts.mjs";

const RUN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const PROCESS_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_PREVIEW_CHARS = 4_000;
const MAX_CONCURRENT = 4;

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function clone(value) {
  return value ? JSON.parse(JSON.stringify(value)) : value;
}

function defaultKillTree(child, { pid, platform = process.platform } = {}) {
  try {
    if (platform === "win32" && pid) {
      const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        shell: false,
        windowsHide: true,
        stdio: "ignore",
      });
      return result.status === 0 || child?.kill?.("SIGTERM") !== false;
    }
    if (platform !== "win32" && pid) process.kill(-pid, "SIGTERM");
    else child?.kill?.("SIGTERM");
    return true;
  } catch {
    try {
      return child?.kill?.("SIGTERM") !== false;
    } catch {
      return false;
    }
  }
}

function statusFor({ killReason, spawnError, exitCode, signal, timedOut }) {
  if (killReason === "timeout" || timedOut) return "timeout";
  if (killReason) return "stopped";
  if (spawnError) return "failed";
  if (signal && exitCode === null) return "failed";
  return exitCode === 0 ? "exited" : "failed";
}

export function createProcessRegistry({
  workspaceRoot,
  pathPolicy,
  outputStore,
  outputRoot,
  fs = nodeFs,
  spawn = nodeSpawn,
  killTree = defaultKillTree,
  env = process.env,
  platform = process.platform,
  sandboxHost = null,
  sandbox = null,
  trustedExecutables = [],
  maxConcurrent = MAX_CONCURRENT,
  maxOutputBytes = MAX_OUTPUT_BYTES,
  maxPreviewChars = MAX_PREVIEW_CHARS,
  createId = () => "p" + randomBytes(8).toString("hex"),
  now = Date.now,
  log = () => {},
} = {}) {
  if (!workspaceRoot || !pathPolicy) throw new Error("process registry 缺少 workspace/pathPolicy");
  const output =
    outputStore ||
    createProcessOutputStore({
      root:
        outputRoot ||
        (() => {
          throw new Error("process registry 缺少 outputRoot");
        })(),
      fs,
      maxBytes: maxOutputBytes,
    });
  const concurrency = Math.max(
    1,
    Math.min(Number(maxConcurrent) || MAX_CONCURRENT, MAX_CONCURRENT),
  );
  const previewLimit = Math.max(
    1,
    Math.min(Number(maxPreviewChars) || MAX_PREVIEW_CHARS, MAX_PREVIEW_CHARS),
  );
  const processes = new Map();
  const activeByRun = new Map();
  let sequence = 0;

  function activeCount(runId) {
    return activeByRun.get(runId)?.size || 0;
  }

  function publicState(record) {
    if (!record) return null;
    return clone(record.state);
  }

  function resultFor(record) {
    const state = record.state;
    return {
      ok: state.status === "exited" && state.exitCode === 0,
      id: state.id,
      runId: state.runId,
      status: state.status,
      exitCode: state.exitCode,
      signal: state.signal,
      durationMs: Math.max(0, Number(state.endedAt || now()) - state.startedAt),
      command: state.command,
      args: state.args.slice(),
      previews: {
        stdout: record.previews.stdout,
        stderr: record.previews.stderr,
      },
      stdout: {
        bytes: state.stdoutBytes,
        truncated: state.stdoutTruncated,
        outputId: state.id + "-stdout",
      },
      stderr: {
        bytes: state.stderrBytes,
        truncated: state.stderrTruncated,
        outputId: state.id + "-stderr",
      },
      isolation: state.isolation,
      ...(state.errorCode ? { code: state.errorCode } : {}),
    };
  }

  function finish(
    record,
    { exitCode = null, signal = null, spawnError = null, backendResult = null } = {},
  ) {
    if (record.done) return;
    record.done = true;
    clearTimeout(record.timeout);
    record.signal?.removeEventListener?.("abort", record.onAbort);
    record.state.exitCode = Number.isInteger(backendResult?.exitCode)
      ? backendResult.exitCode
      : Number.isInteger(exitCode)
        ? exitCode
        : null;
    record.state.signal = signal ? String(signal) : "";
    record.state.status = backendResult?.status
      ? String(backendResult.status)
      : statusFor({
          killReason: record.killReason,
          spawnError,
          exitCode: record.state.exitCode,
          signal,
          timedOut: record.killReason === "timeout",
        });
    record.state.endedAt = now();
    if (backendResult?.code) record.state.errorCode = backendResult.code;
    else if (spawnError) record.state.errorCode = record.failureCode || "SPAWN_FAILED";
    else if (record.killReason === "timeout") record.state.errorCode = "PROCESS_TIMEOUT";
    else if (record.killReason) record.state.errorCode = "PROCESS_STOPPED";
    else if (record.state.status === "failed") record.state.errorCode = "PROCESS_FAILED";
    const active = activeByRun.get(record.state.runId);
    active?.delete(record.state.id);
    if (active && !active.size) activeByRun.delete(record.state.runId);
    record.resolve(resultFor(record));
  }

  function terminate(record, reason) {
    if (record.done || record.killReason) return record.killReason === reason;
    record.killReason = reason;
    try {
      if (record.backend?.stop) record.backend.stop(reason);
      else
        killTree(record.child, {
          pid: record.state.pid,
          reason,
          runId: record.state.runId,
          platform,
        });
    } catch (error) {
      log("process kill failed: " + String(error?.message || error));
      try {
        record.child?.kill?.("SIGTERM");
      } catch {
        /* close/error should settle if available */
      }
    }
    return true;
  }

  function preview({ runId, command, args = [], cwd = ".", timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const runKey = String(runId || "");
    if (!RUN_ID_RE.test(runKey)) return fail("BAD_RUN_ID", "runId 不合法");
    const resolved = resolveProcessCommand({
      command,
      args,
      cwd,
      pathPolicy,
      fs,
      env,
      platform,
      trustedExecutables,
    });
    if (!resolved.ok) return resolved;
    const timeout = Math.max(10, Math.min(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS));
    return {
      ok: true,
      command: String(command || ""),
      args: args.map((item) => String(item)),
      cwd: resolved.cwd,
      kind: resolved.kind,
      timeoutMs: timeout,
      label: [String(command || ""), ...args.map((item) => String(item))].join(" ").slice(0, 240),
    };
  }

  // U7-②：依赖镜像改为「硬链接优先 + 指纹增量复用」，避免每次逐字节全量复制。
  // 镜像失败时不再静默沿用旧运行时：cli 不可达就返回 null，走 SANDBOX_NPM_UNAVAILABLE。
  const dependencyMirror = createDependencyMirror({
    fs,
    log,
    randomId: () => process.pid + "-" + randomBytes(3).toString("hex"),
  });

  function ensureNpmRuntime(resolvedPath) {
    if (!sandbox?.dependenciesRoot) return null;
    const source = join(dirname(resolvedPath), "node_modules", "npm");
    const nodeExecutable = join(dirname(resolvedPath), "node.exe");
    if (!fs.existsSync(source) || !fs.existsSync(nodeExecutable)) return null;
    fs.mkdirSync(sandbox.dependenciesRoot, { recursive: true });
    const target = join(sandbox.dependenciesRoot, "npm");
    const cli = join(target, "bin", "npm-cli.js");

    const staged = dependencyMirror.ensure({ source, target, entry: "bin/npm-cli.js" });
    if (!staged.ok || !fs.existsSync(cli)) return null;

    const binRoot = join(sandbox.dependenciesRoot, "bin");
    fs.mkdirSync(binRoot, { recursive: true });
    const stagedNode = join(binRoot, "node.exe");
    if (!fs.existsSync(stagedNode)) {
      // node.exe 本体同样优先硬链接：与源同盘时零拷贝，失败回退字节复制。
      try {
        fs.linkSync(nodeExecutable, stagedNode);
      } catch (error) {
        const code = String(error?.code || "");
        if (["EXDEV", "EPERM", "EACCES", "EMLINK", "ENOSYS", "EINVAL"].includes(code)) {
          fs.copyFileSync(nodeExecutable, stagedNode);
        } else throw error;
      }
    }
    const nodeCmd = join(binRoot, "node.cmd");
    if (!fs.existsSync(nodeCmd)) {
      fs.writeFileSync(nodeCmd, `@ECHO OFF\r\n"${stagedNode}" %*\r\n`, "utf8");
    }
    return { nodeExecutable: stagedNode, cli, binRoot };
  }

  async function run({
    runId,
    command,
    args = [],
    cwd = ".",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal = null,
  } = {}) {
    const runKey = String(runId || "");
    if (!RUN_ID_RE.test(runKey)) return fail("BAD_RUN_ID", "runId 不合法");
    if (signal?.aborted) return fail("ABORTED", "任务已停止");
    if (activeCount(runKey) >= concurrency)
      return fail("PROCESS_LIMIT", "当前运行的并发进程已达上限");
    const resolved = resolveProcessCommand({
      command,
      args,
      cwd,
      pathPolicy,
      fs,
      env,
      platform,
      trustedExecutables,
    });
    if (!resolved.ok) return resolved;
    let id = String(createId() || "");
    if (!PROCESS_ID_RE.test(id) || processes.has(id)) {
      id =
        "p" +
        now().toString(36) +
        "-" +
        (++sequence).toString(36) +
        "-" +
        randomBytes(4).toString("hex");
    }
    const prepared = output.prepare({ runId: runKey, processId: id });
    if (!prepared.ok) return prepared;
    const timeout = Math.max(10, Math.min(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS));
    const state = {
      id,
      runId: runKey,
      pid: null,
      status: "running",
      command: String(command || ""),
      args: args.map((item) => String(item)),
      cwd: resolved.cwd,
      startedAt: now(),
      endedAt: null,
      exitCode: null,
      signal: "",
      errorCode: "",
      timeoutMs: timeout,
      stdoutBytes: 0,
      stderrBytes: 0,
      stdoutTruncated: false,
      stderrTruncated: false,
      isolation: sandboxHost && sandbox?.enabled ? "sandbox-pending" : "guarded",
    };
    let resolveRun;
    const promise = new Promise((resolve) => {
      resolveRun = resolve;
    });
    const record = {
      state,
      child: null,
      done: false,
      killReason: "",
      timeout: null,
      signal,
      onAbort: null,
      previews: { stdout: "", stderr: "" },
      failureCode: "",
      resolve: resolveRun,
    };
    processes.set(id, record);
    const active = activeByRun.get(runKey) || new Set();
    active.add(id);
    activeByRun.set(runKey, active);

    const collectOutput = (stream, chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ""), "utf8");
      const appended = output.append({ runId: runKey, processId: id, stream, chunk: buffer });
      if (!appended.ok) return;
      if (stream === "stdout") {
        state.stdoutBytes = appended.bytes;
        state.stdoutTruncated = appended.truncated;
      } else {
        state.stderrBytes = appended.bytes;
        state.stderrTruncated = appended.truncated;
      }
      if (record.previews[stream].length < previewLimit) {
        record.previews[stream] += buffer
          .toString("utf8")
          .slice(0, previewLimit - record.previews[stream].length);
      }
    };

    if (sandboxHost && sandbox?.enabled) {
      try {
        const scratchRoot = join(sandbox.scratchRoot, runKey, id);
        fs.mkdirSync(scratchRoot, { recursive: true });
        let sandboxFile = resolved.launch.file;
        let sandboxArgs = resolved.launch.args;
        let dependenciesRoot = sandbox.dependenciesRoot || "";
        let sandboxPath = resolved.env.PATH || "";
        const resolvedName = basename(resolved.resolvedPath || "").toLowerCase();
        if (String(command || "").toLowerCase() === "npm" || resolvedName === "npm.cmd") {
          const npmRuntime = ensureNpmRuntime(resolved.resolvedPath);
          if (!npmRuntime) {
            record.failureCode = "SANDBOX_NPM_UNAVAILABLE";
            finish(record, { spawnError: new Error("无法准备隔离 npm 运行时") });
            return promise;
          }
          sandboxFile = npmRuntime.nodeExecutable;
          sandboxArgs = [
            "--preserve-symlinks",
            "--preserve-symlinks-main",
            "-e",
            "process.argv.splice(1,0,'npm');require(" + JSON.stringify(npmRuntime.cli) + ")",
            ...args.map((item) => String(item)),
          ];
          dependenciesRoot = sandbox.dependenciesRoot;
          sandboxPath = npmRuntime.binRoot + (sandboxPath ? ";" + sandboxPath : "");
        } else if (resolvedName === "node.exe" || resolvedName === "node") {
          sandboxArgs = ["--preserve-symlinks", "--preserve-symlinks-main", ...sandboxArgs];
        }
        const readRoots = new Set([...(sandbox.readRoots || [workspaceRoot]), scratchRoot]);
        // dependenciesRoot 在首次 npm 运行时才创建；宿主会拒绝不存在的读根（read ACL Win32 2）。
        if (dependenciesRoot && fs.existsSync(dependenciesRoot)) readRoots.add(dependenciesRoot);
        // 外层兜底计时器：宿主自己的墙钟超时从子进程 started 才开始计时，而镜像准备
        // （尤其首次拷贝 npm 运行时）可能要数秒；固定 timeout+5s 会在准备阶段误杀成 stopped。
        const armBackstop = (ms) => {
          clearTimeout(record.timeout);
          if (record.done) return;
          record.timeout = setTimeout(() => terminate(record, "timeout"), ms);
        };
        const handle = await sandboxHost.run(
          {
            cwd: resolved.cwd,
            command: sandboxFile,
            args: sandboxArgs,
            env: {
              ...resolved.env,
              PATH: sandboxPath,
              TEMP: scratchRoot,
              TMP: scratchRoot,
              npm_config_cache: join(scratchRoot, "npm-cache"),
              npm_config_update_notifier: "false",
              NODE_OPTIONS: "--preserve-symlinks --preserve-symlinks-main",
            },
            readRoots: [...readRoots],
            writeRoots: [...new Set([...(sandbox.writeRoots || [workspaceRoot]), scratchRoot])],
            // U7-①：宿主只认 off/on；allowlist 显式回落为 off，杜绝「声明白名单实则断网」。
            network: effectiveNetworkMode(sandbox.network),
            timeoutMs: timeout,
            memoryMb: sandbox.memoryMb || 1024,
            cpuPercent: sandbox.cpuPercent || 50,
            maxOutputBytes: maxOutputBytes,
          },
          (event) => {
            if (event?.type === "started") {
              state.pid = Number(event.pid) || state.pid;
              state.isolation = event.isolated === true ? "isolated" : "sandbox-pending";
              armBackstop(timeout + 5_000);
            } else if (event?.type === "stdout" || event?.type === "stderr") {
              collectOutput(event.type, String(event.text || ""));
            }
          },
          { signal },
        );
        if (!handle?.ok) {
          record.failureCode = handle?.code || "SANDBOX_UNAVAILABLE";
          finish(record, { spawnError: new Error(handle?.error || "sandbox unavailable") });
          return promise;
        }
        record.backend = handle;
        state.pid = Number(handle.pid) || state.pid;
        if (!record.timeout) armBackstop(timeout + 30_000);
        record.onAbort = () => terminate(record, "aborted");
        signal?.addEventListener?.("abort", record.onAbort, { once: true });
        const backendResult = await handle.promise;
        if (backendResult?.isolated === true) state.isolation = "isolated";
        finish(record, { backendResult });
        return promise;
      } catch (error) {
        record.failureCode = "SANDBOX_START_FAILED";
        finish(record, { spawnError: error });
        return promise;
      }
    }

    try {
      const child = spawn(resolved.launch.file, resolved.launch.args, {
        cwd: resolved.cwd,
        env: resolved.env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        detached: platform !== "win32",
      });
      record.child = child;
      state.pid = Number(child.pid) || null;
      child.stdin?.end?.();
      child.stdout?.on?.("data", (chunk) => collectOutput("stdout", chunk));
      child.stderr?.on?.("data", (chunk) => collectOutput("stderr", chunk));
      child.once?.("error", (error) => finish(record, { spawnError: error }));
      child.once?.("close", (code, closeSignal) =>
        finish(record, { exitCode: code, signal: closeSignal }),
      );
      record.timeout = setTimeout(() => terminate(record, "timeout"), timeout);
      record.onAbort = () => terminate(record, "aborted");
      if (signal?.addEventListener) {
        signal.addEventListener("abort", record.onAbort, { once: true });
      }
      return promise;
    } catch (error) {
      finish(record, { spawnError: error });
      return promise;
    }
  }

  function stop(id, runId = "", reason = "用户停止") {
    const record = processes.get(String(id || ""));
    if (!record) return fail("PROCESS_NOT_FOUND", "找不到这个进程");
    if (runId && record.state.runId !== String(runId))
      return fail("PROCESS_RUN_MISMATCH", "进程不属于当前运行");
    if (record.done)
      return { ok: true, id: record.state.id, status: record.state.status, ignored: true };
    terminate(record, reason === "timeout" ? "timeout" : "stopped");
    return { ok: true, id: record.state.id, status: "stopping" };
  }

  function stopRun(runId, reason = "任务停止") {
    const runKey = String(runId || "");
    const active = [...(activeByRun.get(runKey) || [])];
    let stopped = 0;
    for (const id of active) {
      if (stop(id, runKey, reason).ok) stopped += 1;
    }
    return { ok: true, runId: runKey, stopped };
  }

  function state(id, runId = "") {
    const record = processes.get(String(id || ""));
    if (!record || (runId && record.state.runId !== String(runId))) return null;
    return publicState(record);
  }

  function list(runId = "") {
    return [...processes.values()]
      .filter((record) => !runId || record.state.runId === String(runId))
      .map((record) => publicState(record));
  }

  function readOutput({ runId, id, offset = 0, limit } = {}) {
    const outputId = String(id || "");
    const stream = outputId.endsWith("-stderr") ? "stderr" : "stdout";
    const processId = outputId.endsWith("-stderr")
      ? outputId.slice(0, -"-stderr".length)
      : outputId.endsWith("-stdout")
        ? outputId.slice(0, -"-stdout".length)
        : outputId;
    const record = processes.get(processId);
    if (!record || record.state.runId !== String(runId || "")) {
      return fail("PROCESS_NOT_FOUND", "找不到当前运行的进程输出");
    }
    return output.read({ runId, id: processId, stream, offset, limit });
  }

  function isolationMode() {
    return sandboxHost && sandbox?.enabled
      ? sandboxHost.snapshot?.().isolated === true
        ? "isolated"
        : "sandbox-pending"
      : "guarded";
  }

  return {
    preview,
    run,
    stop,
    stopRun,
    state,
    list,
    readOutput,
    activeCount,
    isolationMode,
    sandboxSnapshot: () => {
      const declared = sandbox?.enabled ? sandbox.network || "off" : "off";
      return {
        mode: isolationMode(),
        network: declared,
        // U7-①：额外回显真实生效模式，供 UI / 审批 / 审计辨识 allowlist 回落。
        networkEffective: sandbox?.enabled ? effectiveNetworkMode(declared) : "off",
        networkSupported: isNetworkModeSupported(declared),
        host: sandboxHost?.snapshot?.() || null,
      };
    },
    output,
  };
}
