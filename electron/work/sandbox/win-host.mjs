/** Node protocol adapter for the optional Windows AppContainer sandbox host. */
import { spawn as nodeSpawn } from "node:child_process";
import * as nodeFs from "node:fs";
import { isAbsolute, win32 } from "node:path";

export const SANDBOX_PROTOCOL_VERSION = 1;
export const SANDBOX_MAX_LINE_BYTES = 64 * 1024;
const MAX_ROOTS = 64;
const MAX_EVENTS = 10_000;

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function cleanString(value, max = 4096) {
  const text = String(value ?? "");
  return text.length <= max && !/[\u0000-\u001f\u007f]/.test(text) ? text : "";
}

function validAbsolute(value, platform) {
  const text = String(value || "");
  if (!text) return false;
  return platform === "win32" ? win32.isAbsolute(text) : isAbsolute(text);
}

function validRoots(value, platform) {
  if (!Array.isArray(value) || value.length > MAX_ROOTS) return false;
  return value.every((item) => validAbsolute(item, platform));
}

export function validateSandboxPlan(plan = {}, { platform = process.platform } = {}) {
  const cwd = String(plan.cwd || "");
  const command = String(plan.command || "");
  if (!validAbsolute(cwd, platform) || !validAbsolute(command, platform)) {
    return fail("BAD_SANDBOX_PLAN", "cwd 与 command 必须是绝对路径");
  }
  if (!Array.isArray(plan.args) || plan.args.length > 64) {
    return fail("BAD_SANDBOX_PLAN", "args 必须是有界数组");
  }
  for (const arg of plan.args) {
    if (cleanString(arg, 4096) !== String(arg ?? "")) {
      return fail("BAD_SANDBOX_PLAN", "参数含控制字符或超长");
    }
  }
  if (!validRoots(plan.readRoots, platform) || !validRoots(plan.writeRoots, platform)) {
    return fail("BAD_SANDBOX_PLAN", "读写根必须是有界绝对路径数组");
  }
  if (!["off", "allowlist", "on"].includes(String(plan.network || ""))) {
    return fail("BAD_SANDBOX_PLAN", "网络模式不合法");
  }
  const env = plan.env && typeof plan.env === "object" && !Array.isArray(plan.env) ? plan.env : {};
  const entries = Object.entries(env);
  if (entries.length > 64) return fail("BAD_SANDBOX_PLAN", "环境变量数量超过上限");
  for (const [name, value] of entries) {
    if (!cleanString(name, 128) || cleanString(value, 16_384) !== String(value ?? "")) {
      return fail("BAD_SANDBOX_PLAN", "环境变量名或值不合法");
    }
  }
  const timeoutMs = Math.max(10, Math.min(Number(plan.timeoutMs) || 120_000, 10 * 60 * 1000));
  const memoryMb = Math.max(64, Math.min(Number(plan.memoryMb) || 1024, 8192));
  const cpuPercent = Math.max(1, Math.min(Number(plan.cpuPercent) || 50, 100));
  const maxOutputBytes = Math.max(
    1024,
    Math.min(Number(plan.maxOutputBytes) || 1024 * 1024, 1024 * 1024),
  );
  return {
    ok: true,
    plan: {
      cwd,
      command,
      args: plan.args.map((arg) => String(arg)),
      env: Object.fromEntries(entries.map(([name, value]) => [String(name), String(value)])),
      readRoots: plan.readRoots.map((item) => String(item)),
      writeRoots: plan.writeRoots.map((item) => String(item)),
      network: String(plan.network),
      timeoutMs,
      memoryMb,
      cpuPercent,
      maxOutputBytes,
    },
  };
}

function attachLines(stream, onLine, onInvalid) {
  let buffered = "";
  stream?.on?.("data", (chunk) => {
    buffered += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (Buffer.byteLength(buffered) > SANDBOX_MAX_LINE_BYTES && !buffered.includes("\n")) {
      onInvalid("PROTOCOL_LINE_TOO_LARGE");
      buffered = "";
      return;
    }
    for (;;) {
      const index = buffered.indexOf("\n");
      if (index < 0) break;
      const line = buffered.slice(0, index).trim();
      buffered = buffered.slice(index + 1);
      if (line) onLine(line);
    }
  });
  stream?.on?.("end", () => {
    const line = buffered.trim();
    buffered = "";
    if (line) onLine(line);
  });
}

function parseLine(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value)
      ? { ok: true, value }
      : fail("HANDSHAKE_FAILED", "宿主事件必须是对象");
  } catch {
    return fail("HANDSHAKE_FAILED", "宿主输出不是合法 JSONL");
  }
}

export function createWinHost({
  exePath,
  spawn = nodeSpawn,
  fs = nodeFs,
  platform = process.platform,
  probeTimeoutMs = 5_000,
  log = () => {},
} = {}) {
  const helperPath = String(exePath || "");
  let probeResult = null;
  let probePromise = null;
  let running = 0;
  const state = {
    isolated: false,
    kind: "guarded",
    protocolVersion: 0,
    appContainer: false,
    jobObject: false,
    networkCapability: false,
    lastError: "",
  };

  function snapshot() {
    return { ...state, running };
  }

  async function probe() {
    if (probeResult) return { ...probeResult };
    if (probePromise) return probePromise;
    probePromise = new Promise((resolve) => {
      if (platform !== "win32") {
        probeResult = fail("PLATFORM_UNSUPPORTED", "Windows 沙箱宿主只能在 win32 上运行");
        resolve({ ...probeResult });
        return;
      }
      if (!helperPath || !fs.existsSync(helperPath)) {
        probeResult = fail("HELPER_MISSING", "找不到 Windows 沙箱宿主");
        resolve({ ...probeResult });
        return;
      }
      let child;
      let settled = false;
      let event = null;
      let protocolError = "";
      const finish = (extra = {}) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child?.stdin?.end?.();
        } catch {
          /* best effort */
        }
        if (protocolError) probeResult = fail("HANDSHAKE_FAILED", protocolError);
        else if (!event) probeResult = fail("HANDSHAKE_FAILED", "宿主未返回 probe 事件");
        else if (event.protocolVersion !== SANDBOX_PROTOCOL_VERSION) {
          probeResult = fail("HANDSHAKE_FAILED", "宿主协议版本不匹配");
        } else if (event.appContainer !== true || event.jobObject !== true) {
          probeResult = fail("HANDSHAKE_FAILED", "宿主未证明 AppContainer 与 Job Object 能力");
        } else {
          state.protocolVersion = SANDBOX_PROTOCOL_VERSION;
          state.appContainer = true;
          state.jobObject = true;
          state.networkCapability = event.networkCapability === true;
          state.isolated = true;
          state.kind = "isolated";
          state.lastError = "";
          probeResult = {
            ok: true,
            protocolVersion: SANDBOX_PROTOCOL_VERSION,
            appContainer: true,
            jobObject: true,
            networkCapability: state.networkCapability,
            isolated: true,
            ...extra,
          };
        }
        if (!probeResult.ok) {
          state.isolated = false;
          state.kind = "guarded";
          state.lastError = probeResult.code;
        }
        resolve({ ...probeResult });
      };
      const timer = setTimeout(() => {
        protocolError = "宿主 probe 超时";
        try {
          child?.kill?.();
        } catch {
          /* best effort */
        }
        finish();
      }, probeTimeoutMs);
      try {
        child = spawn(helperPath, ["probe"], {
          shell: false,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        protocolError = String(error?.message || error).slice(0, 200);
        finish();
        return;
      }
      attachLines(
        child.stdout,
        (line) => {
          const parsed = parseLine(line);
          if (!parsed.ok) protocolError = parsed.error;
          else event = parsed.value;
        },
        (code) => {
          protocolError = code;
        },
      );
      child.stderr?.on?.("data", () => {});
      child.once?.("error", (error) => {
        protocolError = String(error?.message || error).slice(0, 200);
        finish();
      });
      child.once?.("close", (exitCode) => finish({ exitCode }));
    });
    return probePromise;
  }

  async function run(planInput = {}, sink = () => {}, { signal = null } = {}) {
    const handshake = await probe();
    if (!handshake.ok) return handshake;
    const checked = validateSandboxPlan(planInput, { platform });
    if (!checked.ok) return checked;
    if (signal?.aborted) return fail("ABORTED", "任务已停止");
    let child;
    try {
      child = spawn(helperPath, ["run"], {
        shell: false,
        windowsHide: true,
        env: checked.plan.env,
        cwd: checked.plan.cwd,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      return fail("HELPER_START_FAILED", String(error?.message || error).slice(0, 200));
    }
    running += 1;
    let verified = false;
    let settled = false;
    let childPid = null;
    let exitCode = null;
    let stopped = false;
    let eventCount = 0;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let helperStderr = "";
    let terminalErrorCode = "";
    let terminalErrorMessage = "";
    let resolvePromise;
    const promise = new Promise((resolve) => {
      resolvePromise = resolve;
    });

    const stop = (reason = "stopped") => {
      if (settled) return;
      stopped = true;
      try {
        child.kill?.();
      } catch {
        /* job close still follows helper exit */
      }
      state.lastError = reason === "timeout" ? "SANDBOX_TIMEOUT" : "SANDBOX_STOPPED";
    };
    const settle = (result) => {
      if (settled) return;
      settled = true;
      running = Math.max(0, running - 1);
      signal?.removeEventListener?.("abort", onAbort);
      resolvePromise(result);
    };
    const protocolFailure = (message) => {
      state.isolated = false;
      state.kind = "guarded";
      state.lastError = "HANDSHAKE_FAILED";
      try {
        child.kill?.();
      } catch {
        /* best effort */
      }
      settle(fail("HANDSHAKE_FAILED", message));
    };
    const onAbort = () => stop("aborted");
    if (signal?.addEventListener) signal.addEventListener("abort", onAbort, { once: true });

    attachLines(
      child.stdout,
      (line) => {
        if (settled) return;
        eventCount += 1;
        if (eventCount > MAX_EVENTS) return protocolFailure("宿主事件数量超过上限");
        const parsed = parseLine(line);
        if (!parsed.ok) return protocolFailure(parsed.error);
        const event = parsed.value;
        const type = String(event.type || "");
        if (type === "handshake") {
          if (event.protocolVersion !== SANDBOX_PROTOCOL_VERSION) {
            return protocolFailure("宿主协议版本不匹配");
          }
          verified = true;
          sink({ type: "handshake", protocolVersion: SANDBOX_PROTOCOL_VERSION });
          return;
        }
        if (!verified) return protocolFailure("started 前缺少握手");
        if (type === "started") {
          if (event.isolated !== true || event.appContainer !== true || event.jobObject !== true) {
            return protocolFailure("started 事件没有证明隔离能力");
          }
          childPid = Number(event.pid) || null;
          state.isolated = true;
          state.kind = "isolated";
          sink({ type: "started", pid: childPid, isolated: true });
          return;
        }
        if (type === "stdout" || type === "stderr") {
          let buffer;
          try {
            buffer = Buffer.from(String(event.data || ""), "base64");
          } catch {
            return protocolFailure("输出事件 base64 不合法");
          }
          const cap = checked.plan.maxOutputBytes;
          const current = type === "stdout" ? stdoutBytes : stderrBytes;
          const accepted = buffer.subarray(0, Math.max(0, cap - current));
          const truncated = accepted.length < buffer.length;
          if (type === "stdout") {
            stdoutBytes += accepted.length;
            stdoutTruncated ||= truncated;
          } else {
            stderrBytes += accepted.length;
            stderrTruncated ||= truncated;
          }
          sink({ type, text: accepted.toString("utf8"), bytes: accepted.length, truncated });
          return;
        }
        if (type === "heartbeat") {
          sink({ type, at: Number(event.at) || Date.now() });
          return;
        }
        if (type === "error") {
          terminalErrorCode = String(event.code || "SANDBOX_ERROR");
          terminalErrorMessage = cleanString(event.message, 240);
          sink({ type, code: terminalErrorCode, message: terminalErrorMessage });
          return;
        }
        if (type === "exit") {
          exitCode = Number.isInteger(event.exitCode) ? event.exitCode : null;
          const timedOut = terminalErrorCode === "SANDBOX_TIMEOUT";
          settle({
            ok: !stopped && !timedOut && exitCode === 0,
            status: stopped
              ? "stopped"
              : timedOut
                ? "timeout"
                : exitCode === 0
                  ? "exited"
                  : "failed",
            exitCode,
            pid: childPid,
            isolated: true,
            stdout: { bytes: stdoutBytes, truncated: stdoutTruncated },
            stderr: { bytes: stderrBytes, truncated: stderrTruncated },
            events: eventCount,
            ...(terminalErrorCode && !timedOut ? { code: terminalErrorCode } : {}),
            ...(timedOut ? { code: "SANDBOX_TIMEOUT" } : {}),
          });
          return;
        }
        protocolFailure("未知宿主事件类型：" + type);
      },
      (code) => protocolFailure(code),
    );
    child.stderr?.on?.("data", (chunk) => {
      if (helperStderr.length < 4000) {
        helperStderr += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk || "");
        helperStderr = helperStderr.slice(0, 4000);
      }
    });
    child.once?.("error", (error) => {
      settle(fail("HELPER_START_FAILED", String(error?.message || error).slice(0, 200)));
    });
    child.once?.("close", (code) => {
      if (!settled) {
        // helper 可能只发 error 事件就退出（如 SANDBOX_START_FAILED），要保留它的错误码与原因。
        const failureCode = stopped ? "SANDBOX_STOPPED" : terminalErrorCode || "HELPER_EXITED";
        settle({
          ok: false,
          code: failureCode,
          error: stopped
            ? "sandbox helper stopped"
            : terminalErrorMessage || helperStderr || "sandbox helper exited",
          status: stopped ? "stopped" : "failed",
          exitCode: Number.isInteger(code) ? code : exitCode,
          pid: childPid,
          isolated: state.isolated,
          stdout: { bytes: stdoutBytes, truncated: stdoutTruncated },
          stderr: { bytes: stderrBytes, truncated: stderrTruncated },
          events: eventCount,
        });
      }
    });
    try {
      child.stdin.write(JSON.stringify(checked.plan) + "\n");
      child.stdin.end();
    } catch (error) {
      protocolFailure(String(error?.message || error).slice(0, 200));
    }
    return { ok: true, pid: child.pid, stop, promise, host: snapshot() };
  }

  return { probe, run, snapshot };
}
