import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// E-04：从 main.mjs 外移的本地检索引擎子进程启动逻辑。
// 纯生命周期管理，best-effort：失败只写日志，绝不影响浏览。
// 注入面只有 app 与 setProc（engineProc 是可变引用，必须留在主进程）。

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

const ENGINE_LOG_MAX_BYTES = 512 * 1024;
const ENGINE_STDERR_TAIL = 8 * 1024;

/**
 * 引擎生命周期日志。
 *
 * 装机版是 GUI 进程，stdout/stderr 没有控制台可看 —— 引擎起不来时用户只会看到
 * 「地址栏联想变少」，等于静默降级。这里把启动/退出码/最后一段 stderr 追加到
 * userData/engine.log，出问题时有据可查；日志失败绝不影响浏览。
 */
function engineLog(line, app) {
  try {
    const file = join(app.getPath("userData"), "engine.log");
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`, "utf8");
    if (statSync(file).size > ENGINE_LOG_MAX_BYTES) {
      const kept = readFileSync(file, "utf8").slice(-128 * 1024);
      writeFileSync(file, kept, "utf8");
    }
  } catch {
    /* 日志写入失败不能影响启动 */
  }
}

/** 引擎数据目录：装机版写 userData（程序目录只读），源码模式沿用 demo/.data */
function engineDataDir(app) {
  return app.isPackaged || process.env.OMNIBOX_FORCE_ENGINE === "1"
    ? join(app.getPath("userData"), "engine-data")
    : join(ROOT, "demo", ".data");
}

export function createEngineLauncher({ app, setProc }) {
  function start() {
    if (process.env.OMNIBOX_NO_ENGINE === "1") {
      engineLog(`[skip] OMNIBOX_NO_ENGINE=1 version=${app.getVersion()}`, app);
      return;
    }
    try {
      // Electron 里 process.execPath 是 electron.exe，用 ELECTRON_RUN_AS_NODE=1 以纯 Node 身份跑引擎。
      // 源码模式用 tsx 直接跑 TS；装机版用 build-engine.mjs 预编译的纯 JS 产物（含精简依赖与模型）。
      const packagedEngine = join(ROOT, "engine", "server.mjs");
      const usePackaged = app.isPackaged || process.env.OMNIBOX_FORCE_ENGINE === "1";
      const entry =
        usePackaged && existsSync(packagedEngine)
          ? packagedEngine
          : join(ROOT, "demo", "server.ts");
      const args = entry.endsWith(".mjs") ? [entry] : ["--import", "tsx", entry];
      const env = {
        ...process.env,
        PORT: "4321",
        ELECTRON_RUN_AS_NODE: "1",
      };
      if (entry.endsWith(".mjs")) {
        // 预编译入口：指向随包携带的 worker 与模型，不需要 tsx loader
        env.OMNIBOX_WORKER_FILE = join(ROOT, "engine", "storeWorker.mjs");
        env.OMNIBOX_WORKER_PRECOMPILED = "1";
        env.OMNIBOX_MODEL_DIR = join(ROOT, "engine", "models", "bge-small-zh-v1.5");
      }
      env.OMNIBOX_DATA_DIR = engineDataDir(app);
      const proc = spawn(process.execPath, args, {
        cwd: ROOT,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      setProc(proc);
      const stderrTail = [];
      const pushTail = (text) => {
        stderrTail.push(text);
        while (stderrTail.join("").length > ENGINE_STDERR_TAIL) stderrTail.shift();
      };
      engineLog(
        `[start] version=${app.getVersion()} mode=${entry.endsWith(".mjs") ? "packaged" : "source"} ` +
          `pid=${proc.pid} entry=${entry} data=${env.OMNIBOX_DATA_DIR}`,
        app,
      );
      proc.stdout?.on("data", (b) => process.stdout.write(`[engine] ${b}`));
      proc.stderr?.on("data", (b) => {
        process.stderr.write(`[engine] ${b}`);
        pushTail(String(b));
      });
      proc.on("error", (err) => engineLog(`[error] ${err.message}`, app));
      proc.on("exit", (code, signal) => {
        const tail = stderrTail.join("").trim();
        engineLog(
          `[exit] code=${code ?? "-"} signal=${signal || "-"}` +
            (tail ? `\n--- stderr tail ---\n${tail}` : ""),
          app,
        );
      });
    } catch (err) {
      engineLog(`[error] 启动异常：${err.message}`, app);
      console.warn("[engine] 启动异常：", err.message);
    }
  }

  /**
   * 窗口加载完成后再拉起引擎：同步 spawn（Windows 约 40-60ms）会直接推迟首帧。
   * 4s 兜底：页面加载失败时也不能让检索引擎永远不启动。
   */
  function startAfterLoad(win) {
    let started = false;
    const go = () => {
      if (started) return;
      started = true;
      start();
    };
    win?.webContents?.once("did-finish-load", () => setTimeout(go, 200));
    setTimeout(go, 4000);
  }

  return {
    start,
    startAfterLoad,
    dataDir: () => engineDataDir(app),
    log: (line) => engineLog(line, app),
  };
}
