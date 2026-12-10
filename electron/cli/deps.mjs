/**
 * CLI-Anything · 内置插件依赖管理
 *
 * 解决「办公四件套 / Local Whisper 依赖未装」：声明式依赖表 + 真实探测 +
 * 受控一键安装。渲染层只能传依赖 id，安装命令全部来自本文件常量，
 * execFile/spawn 一律 shell:false，不接受模型或页面传入的任意命令。
 *
 * 安装是明确的用户动作（点设置页「安装」按钮），不进模型工具面。
 * 纯模块：spawn / probe 可注入，Node 自检用假实现。
 */
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";

const INSTALL_TIMEOUT = 15 * 60 * 1000;

/** 依赖声明：id → 探测规格 / 安装命令（常量）/ 归属插件 / 安装说明 */
export const DEPENDENCIES = Object.freeze({
  libreoffice: {
    id: "libreoffice",
    label: "LibreOffice",
    plugins: ["office-suite"],
    probe: { kind: "version", cmd: "soffice", args: ["--version"] },
    // winget 安装后 PATH 在已运行进程里不会刷新，额外探测常见安装路径。
    exePaths: [
      "C:/Program Files/LibreOffice/program/soffice.exe",
      "C:/Program Files (x86)/LibreOffice/program/soffice.exe",
    ],
    install: {
      cmd: "winget",
      args: [
        "install",
        "--id",
        "TheDocumentFoundation.LibreOffice",
        "--exact",
        "--silent",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--disable-interactivity",
      ],
    },
    hint: "通过 winget 静默安装 LibreOffice（约 300MB），安装后自动重新探测。",
  },
  whisper: {
    id: "whisper",
    label: "本地语音转写（faster-whisper）",
    plugins: ["local-whisper"],
    module: "faster_whisper",
    model: "tiny",
    // av 19+ 移除了 faster-whisper 依赖的 metadata_errors 参数，锁定兼容的 16.x。
    packages: ["faster-whisper", "av==16.*"],
    hint: "在应用数据目录的隔离 venv 安装 faster-whisper 与兼容版 av，并预载 tiny 模型；全程本地，不污染系统 Python。",
  },
});

export function depsRoot(userDataDir) {
  return join(String(userDataDir || "."), "deps");
}

export function venvPython(userDataDir) {
  const root = depsRoot(userDataDir);
  return platform() === "win32"
    ? join(root, "venv", "Scripts", "python.exe")
    : join(root, "venv", "bin", "python");
}

/**
 * faster-whisper 转写脚本：固定代码常量，路径由 @ 白名单解析后作为 argv[1] 传入。
 * 关键：本地模型目录加载 + HF_HUB_OFFLINE=1，运行时零联网（避免代理 502 / 隐私外泄）。
 * 模型目录从隔离 venv 解释器路径推导：venv 在 <depsRoot>/venv，模型在 <depsRoot>/model。
 * 优先级：model-base（本地已有则优先）→ model(tiny) 兜底。
 * 实测 small 对「C语言」这类超短中英混合词无改善、反而产生中文幻觉，故不采用。
 * 运行时只读本地已下载模型，HF_HUB_OFFLINE=1 零联网；模型下载只在安装期走 hf-mirror。
 * VAD 静音过滤 + 关续写 + 高静音阈值，减少幻听与提示词幻觉；OpenCC 做二次简转。
 */
export const TRANSCRIBE_CODE = [
  "import sys, os",
  "sys.stdout.reconfigure(encoding='utf-8')", // Windows 下默认 GBK，Node 按 utf8 读会乱码
  "os.environ['HF_HUB_OFFLINE']='1'",
  "os.environ['HF_HUB_DISABLE_TELEMETRY']='1'",
  "root=os.path.dirname(sys.prefix)",
  "base=os.path.join(root,'model-base')",
  "model_dir=base if os.path.exists(os.path.join(base,'model.bin')) else os.path.join(root,'model')",
  "from faster_whisper import WhisperModel",
  "m=WhisperModel(model_dir, device='cpu', compute_type='int8')",
  "segs,_=m.transcribe(sys.argv[1], language='zh', beam_size=5, vad_filter=True, vad_parameters=dict(min_silence_duration_ms=300), no_speech_threshold=0.9, condition_on_previous_text=False)",
  "text='\\n'.join(s.text.strip() for s in segs)",
  "try:",
  "  from opencc import OpenCC",
  "  text=OpenCC('t2s').convert(text)",
  "except Exception:",
  "  pass",
  "print(text)",
].join("\n");

/**
 * 常驻语音转写 worker：进程启动时加载一次模型，之后按「一行 JSON 请求 → 一行 JSON 响应」复用。
 * 目的：消除每次录音都冷启动 Python + 加载 145MB base 模型的数秒等待。
 * 协议：启动完成输出 {"ready":true}；请求 {"file":"..."}；响应 {"ok":true,"text":...} 或 {"ok":false,"error":...}。
 * 安全边界与冷启动一致：HF_HUB_OFFLINE=1、固定解释器、固定代码常量、只接收本地文件路径。
 */
export const VOICE_WORKER_CODE = [
  "import sys, os, json",
  "sys.stdout.reconfigure(encoding='utf-8')", // Windows 默认 GBK：协议输出强制 utf8
  "os.environ['HF_HUB_OFFLINE']='1'",
  "os.environ['HF_HUB_DISABLE_TELEMETRY']='1'",
  "root=os.path.dirname(sys.prefix)",
  "base=os.path.join(root,'model-base')",
  "model_dir=base if os.path.exists(os.path.join(base,'model.bin')) else os.path.join(root,'model')",
  "from faster_whisper import WhisperModel",
  "m=WhisperModel(model_dir, device='cpu', compute_type='int8')",
  "cc=None",
  "try:",
  "  from opencc import OpenCC",
  "  cc=OpenCC('t2s')",
  "except Exception:",
  "  pass",
  "sys.stdout.write(json.dumps({'ready':True})+chr(10))",
  "sys.stdout.flush()",
  "for line in sys.stdin:",
  "  line=line.strip()",
  "  if not line: continue",
  "  try:",
  "    req=json.loads(line)",
  "    path=str(req.get('file',''))",
  "    segs,_=m.transcribe(path, language='zh', beam_size=5, vad_filter=True, vad_parameters=dict(min_silence_duration_ms=300), no_speech_threshold=0.9, condition_on_previous_text=False)",
  "    text=chr(10).join(s.text.strip() for s in segs)",
  "    if cc is not None: text=cc.convert(text)",
  "    sys.stdout.write(json.dumps({'ok':True,'text':text})+chr(10))", // ASCII 转义兜底，不再依赖 stdout 编码
  "  except Exception as e:",
  "    sys.stdout.write(json.dumps({'ok':False,'error':str(e)[:300]})+chr(10))",
  "  sys.stdout.flush()",
].join("\n");

/**
 * @param {object} deps
 * @param {Function} deps.userDataDir  () => 应用数据目录（函数，避免构造期快照）
 * @param {Function} deps.probe        async (spec) => boolean（复用 createProbe）
 * @param {Function} [deps.spawn]      node:child_process.spawn 注入点
 * @param {Function} [deps.log]
 * @param {number}   [deps.timeoutMs]  安装超时，默认 15 分钟
 */
export function createDependencyManager({
  userDataDir,
  probe,
  spawn,
  log,
  timeoutMs = INSTALL_TIMEOUT,
} = {}) {
  const dir = typeof userDataDir === "function" ? userDataDir : () => String(userDataDir || ".");
  const ask = typeof probe === "function" ? probe : async () => false;
  const spawnFn = typeof spawn === "function" ? spawn : nodeSpawn;
  const logger = typeof log === "function" ? log : () => {};
  const running = new Map();

  async function exec(cmd, args, opts = {}) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        resolve(v);
      };
      let child;
      try {
        child = spawnFn(cmd, args, {
          shell: false,
          windowsHide: true,
          cwd: opts.cwd,
          env: opts.env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        child.stdout?.on?.("data", (b) => {
          out += String(b);
          if (out.length > 2000) out = out.slice(-2000);
        });
        child.stderr?.on?.("data", (b) => {
          out += String(b);
          if (out.length > 2000) out = out.slice(-2000);
        });
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
          finish({ ok: false, code: "INSTALL_TIMEOUT", msg: "安装超时" });
        }, timeoutMs);
        child.on("error", (e) => {
          clearTimeout(timer);
          finish({ ok: false, code: "INSTALL_FAILED", msg: String(e?.message || e).slice(0, 200) });
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          finish({
            ok: code === 0,
            code: code === 0 ? "OK" : "INSTALL_FAILED",
            msg: out.trim().slice(-300) || "安装结束",
          });
        });
      } catch (e) {
        finish({ ok: false, code: "INSTALL_FAILED", msg: String(e?.message || e).slice(0, 200) });
      }
    });
  }

  /** 语音依赖探测：venv 解释器 + 本地模型文件就位即就绪（import 冷启动会超 probe 超时） */
  async function whisperReady() {
    const py = venvPython(dir());
    const model = join(depsRoot(dir()), "model", "model.bin");
    if (existsSync(py) && existsSync(model)) return true;
    // 兼容系统 whisper.exe / 系统 python 已装 faster_whisper 的机器
    if (await ask({ kind: "where", target: "whisper.exe" })) return true;
    return ask({ kind: "version", cmd: "python", args: ["-c", "import faster_whisper"] });
  }

  async function installed(id) {
    const key = String(id || "").toLowerCase();
    if (key === "libreoffice") {
      const spec = DEPENDENCIES.libreoffice;
      // soffice --version 冷启动常超 probe 超时、单实例冲突还会挂起，
      // 先用文件存在性判定 winget 的常见安装路径（winget 装完文件即就位）。
      for (const p of spec.exePaths) if (existsSync(p)) return true;
      if (await ask(spec.probe)) return true;
      return false;
    }
    if (key === "whisper") return whisperReady();
    return false;
  }

  /** 产品内状态：只回布尔与说明，不回路径/版本串，避免泄露本机布局 */
  async function state() {
    const out = [];
    for (const d of Object.values(DEPENDENCIES)) {
      out.push({
        id: d.id,
        label: d.label,
        installed: await installed(d.id),
        inProgress: running.has(d.id),
        plugins: d.plugins.slice(),
        hint: d.hint,
      });
    }
    return { entries: out, venvReady: !!(await installed("whisper")) };
  }

  /** 安装：只认白名单 id，命令来自 DEPENDENCIES 常量；同 id 不并发 */
  async function install(id) {
    const key = String(id || "").toLowerCase();
    const def = DEPENDENCIES[key];
    if (!def) return { ok: false, code: "UNKNOWN_DEP", msg: "没有这个依赖" };
    if (running.has(key)) return { ok: false, code: "INSTALL_BUSY", msg: "正在安装中" };
    if (await installed(key)) return { ok: true, code: "ALREADY_INSTALLED", msg: "已安装" };
    running.set(key, true);
    logger("[deps] install " + key);
    try {
      let r;
      if (key === "libreoffice") {
        r = await exec(def.install.cmd, def.install.args);
      } else {
        const root = depsRoot(dir());
        const py = venvPython(dir());
        const bootstrap = await exec("python", ["-m", "venv", join(root, "venv")]);
        if (!bootstrap.ok) return bootstrap;
        r = await exec(py, [
          "-m",
          "pip",
          "install",
          "--disable-pip-version-check",
          ...DEPENDENCIES.whisper.packages,
        ]);
        if (r.ok) {
          // 下载 tiny 模型到 deps/model（本地目录），运行时走 HF_HUB_OFFLINE 完全离线。
          // 本机若已有从补丁提取的 model-base，代码会优先用它；新机器只下 tiny，避免 320MB 额外下载。
          const modelDir = join(root, "model");
          const dl = await exec(
            py,
            [
              "-c",
              "from huggingface_hub import snapshot_download;" +
                "snapshot_download('Systran/faster-whisper-tiny',local_dir=__import__('sys').argv[1]);" +
                "print('model ok')",
              modelDir,
            ],
            { env: { ...process.env, HF_ENDPOINT: "https://hf-mirror.com" } },
          );
          if (!dl.ok) logger("[deps] 模型下载未完成：" + dl.msg);
        }
      }
      return { ...r, id: key, installed: await installed(key) };
    } finally {
      running.delete(key);
    }
  }

  /** 模板 exe 覆盖：venv 建好就用它，否则回落到系统 python（模板常量） */
  function resolveExe(key) {
    if (String(key) !== "whisper") return null;
    const py = venvPython(dir());
    return existsSync(py) ? py : null;
  }

  return { state, installed, install, resolveExe, venvPython: () => venvPython(dir()) };
}
