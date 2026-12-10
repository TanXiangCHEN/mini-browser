/**
 * 语音转写常驻 worker（A/B 层）。
 *
 * 目标：Python 进程只启动一次、模型只加载一次（base 约 145MB），此后每次录音直接复用，
 * 把「点停止 → 出字」从数秒冷启动降到一次请求往返。
 *
 * 协议（与 cli/deps.mjs 的 VOICE_WORKER_CODE 对应）：
 *   - 进程启动完成后输出一行 {"ready":true}
 *   - 请求：写入一行 JSON {"file":"<本机音频绝对路径>"}
 *   - 响应：一行 JSON {"ok":true,"text":"..."} 或 {"ok":false,"error":"..."}
 *
 * 安全边界：
 *   - 只接收本机文件路径，不接收任意代码或命令；解释器与代码常量由调用方固定；
 *   - 离线环境变量在 Python 端与进程 env 双重锁定，运行时零联网；
 *   - 进程崩溃 / 启动超时 / 请求超时都会 reject 并允许下一次自动重启；
 *   - 空闲 idleMs 后主动退出，长期不录音不占常驻内存；dispose 幂等。
 *
 * 零 Electron 依赖，spawn / now / onLog 全部可注入，便于纯 Node 自检与单测。
 */
import { spawn as nodeSpawn } from "node:child_process";
import { VOICE_WORKER_CODE } from "../cli/deps.mjs";

const DEFAULT_BOOT_TIMEOUT_MS = 120000; // base 模型首次加载上限，给慢盘留余量
const DEFAULT_REQUEST_TIMEOUT_MS = 240000; // 与冷启动 execFile 的 240s 对齐
const DEFAULT_IDLE_MS = 5 * 60 * 1000; // 空闲 5 分钟回收，避免长期占 145MB

/**
 * @param {object} opts
 * @param {string} opts.py                 隔离 venv 的 Python 解释器绝对路径
 * @param {Function} [opts.spawn]          child_process.spawn 注入点（测试用）
 * @param {Record<string,string>} [opts.env] 附加环境变量
 * @param {Function} [opts.now]            当前时间注入点
 * @param {Function} [opts.onLog]          日志回调
 * @param {number} [opts.bootTimeoutMs]    启动超时
 * @param {number} [opts.requestTimeoutMs] 单次转写超时
 * @param {number} [opts.idleMs]           空闲回收时长
 */
export function createVoiceWorker({
  py,
  spawn = nodeSpawn,
  env = {},
  now = Date.now,
  onLog = () => {},
  bootTimeoutMs = DEFAULT_BOOT_TIMEOUT_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  idleMs = DEFAULT_IDLE_MS,
} = {}) {
  let child = null;
  let booted = false;
  let booting = null; // Promise<void>：首次模型加载中
  let bootingResolve = null;
  let bootingReject = null;
  let pending = null; // { resolve, reject, timer }
  let buffer = "";
  let idleTimer = 0;
  let bootDeadline = 0;
  let disposed = false;

  const log = (m) => {
    try {
      onLog("[voice-worker] " + String(m).slice(0, 200));
    } catch {
      /* 日志失败不影响转写 */
    }
  };

  /** 清空一个待应答请求，用于超时 / 崩溃 / 释放时的 fail-closed 收尾。 */
  function failPending(error) {
    if (!pending) return;
    const p = pending;
    pending = null;
    if (p.timer) clearTimeout(p.timer);
    p.reject(error instanceof Error ? error : new Error(String(error)));
  }

  /** 结束当前子进程；不 reject 请求（由调用方按语义决定），只让下一次调用能冷重启。 */
  function killChild(reason) {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = 0;
    }
    const c = child;
    child = null;
    booted = false;
    buffer = "";
    if (bootDeadline) {
      clearTimeout(bootDeadline);
      bootDeadline = 0;
    }
    if (c && !c.killed) {
      try {
        c.kill();
      } catch {
        /* 已退出 */
      }
    }
    if (bootingReject && reason) {
      const reject = bootingReject;
      booting = null;
      bootingResolve = null;
      bootingReject = null;
      reject(new Error(reason));
    }
  }

  /** 空闲回收：无请求时关掉 worker 释放模型内存，下次调用自动重建。 */
  function armIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    if (disposed || !child || idleMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = 0;
      if (!pending && !booting && child) {
        killChild("");
        log("空闲回收，模型已释放");
      }
    }, idleMs);
    if (typeof idleTimer.unref === "function") idleTimer.unref();
  }

  /** 解析一行协议输出；启动就绪与转写应答共用同一条 stdout 流。 */
  function handleLine(raw) {
    const line = String(raw || "").trim();
    if (!line) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      log("忽略非协议输出：" + line.slice(0, 80));
      return;
    }
    if (msg && msg.ready === true) {
      booted = true;
      if (bootDeadline) {
        clearTimeout(bootDeadline);
        bootDeadline = 0;
      }
      if (bootingResolve) {
        const resolve = bootingResolve;
        booting = null;
        bootingResolve = null;
        bootingReject = null;
        resolve();
      }
      armIdle();
      return;
    }
    if (pending) {
      const p = pending;
      pending = null;
      if (p.timer) clearTimeout(p.timer);
      if (msg && msg.ok === true) p.resolve(String(msg.text || ""));
      else p.reject(new Error(String(msg?.error || "语音转写失败").slice(0, 300)));
      armIdle();
    }
  }

  /** 惰性启动：首次 transcribe 时才 spawn，避免未使用语音功能也常驻 Python。 */
  function boot() {
    if (disposed) return Promise.reject(new Error("语音 worker 已释放"));
    if (booted && child) return Promise.resolve();
    if (booting) return booting;
    if (!py) return Promise.reject(new Error("缺少 Python 解释器路径"));
    booting = new Promise((resolve, reject) => {
      bootingResolve = resolve;
      bootingReject = reject;
      let c;
      try {
        c = spawn(py, ["-u", "-c", VOICE_WORKER_CODE], {
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...process.env,
            ...env,
            HF_HUB_OFFLINE: "1",
            HF_HUB_DISABLE_TELEMETRY: "1",
            PYTHONUTF8: "1", // 防止 Windows 默认 GBK stdout 把中文协议内容写坏
            PYTHONIOENCODING: "utf-8",
          },
        });
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      child = c;
      buffer = "";
      bootDeadline = setTimeout(() => {
        if (!booted) {
          killChild("语音模型加载超时");
          failPending(new Error("语音模型加载超时"));
        }
      }, bootTimeoutMs);
      if (typeof bootDeadline.unref === "function") bootDeadline.unref();

      c.stdout?.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let at;
        while ((at = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          handleLine(line);
        }
      });
      c.stderr?.on("data", (chunk) => {
        // faster-whisper 会往 stderr 打日志；只记一行摘要，不把 stderr 当协议流。
        log("stderr: " + String(chunk.toString("utf8").trim()).slice(0, 160));
      });
      c.on("error", (e) => {
        killChild("");
        failPending(new Error(String(e?.message || e)));
      });
      c.on("exit", (code) => {
        if (child === c) {
          killChild("");
          failPending(new Error("语音转写进程退出（code=" + String(code) + "）"));
        }
      });
    });
    return booting;
  }

  /**
   * 转写一个本机音频文件。失败时进程状态会被重置，下一次调用可自动重启重试。
   * @param {string} file 本机绝对路径
   * @returns {Promise<string>} 转写文本（可能为空字符串）
   */
  async function transcribe(file) {
    const path = String(file || "");
    if (!path) throw new Error("音频路径为空");
    if (disposed) throw new Error("语音 worker 已释放");
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = 0;
    }
    await boot();
    if (!child || !child.stdin) throw new Error("语音 worker 未就绪");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        killChild("");
        failPending(new Error("语音转写超时"));
      }, requestTimeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      pending = { resolve, reject, timer };
      try {
        child.stdin.write(JSON.stringify({ file: path }) + "\n", "utf8");
      } catch (e) {
        if (pending) {
          clearTimeout(timer);
          pending = null;
        }
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** 释放 worker：幂等；会 reject 所有在途请求。 */
  function dispose() {
    if (disposed) return;
    disposed = true;
    killChild("");
    failPending(new Error("语音 worker 已释放"));
  }

  /** 只读状态，供门禁 / 诊断使用。 */
  function state() {
    return {
      booted,
      busy: !!pending,
      alive: !!child,
      disposed,
      idleMs,
      bootTimeoutMs,
      requestTimeoutMs,
      startedAt: child ? Number(child.pid || 0) : 0,
    };
  }

  return { transcribe, dispose, state };
}

export default createVoiceWorker;
