/**
 * CLI-Anything · 本机软件受控执行器（P2）
 *
 * 安全边界（不可放宽）：
 *   - 可执行文件与参数模板全部来自本文件的固定表，模型只能选「哪个 app / 哪个命令」，
 *     不能给任意 exe、任意参数或任意路径；
 *   - execFile / spawn 一律 shell:false，命令字符串不经 shell 解析；
 *   - @ 引用路径只能由注入的 resolveRef 从本地文件白名单解析，解析不到就拒绝；
 *   - 转换类输出写到隔离沙箱目录，不覆盖用户文件；
 *   - 输出封顶、超时、密钥样式串脱敏。
 *
 * 纯模块：进程启动器由依赖注入，Node 自检用假实现，不 import electron。
 */

import { execFile as nodeExecFile, spawn as nodeSpawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRANSCRIBE_CODE } from "./deps.mjs";

const DEFAULT_TIMEOUT = 20000;
const MAX_OUTPUT = 4000;

/**
 * 解码子进程原始输出：UTF-8 严格解码优先，失败（含非法字节序列）时回退 GBK。
 * 中文 Windows 下系统脚本宿主（PS 5.1）输出系统 ANSI，默认 UTF-8 解码会乱码；
 * 合法 UTF-8（绝大多数 CLI）走第一分支，行为完全不变。两个解码器都是 Node 内置，
 * 无新增依赖、无外部模块。
 */
export function decodeOutput(buf) {
  const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf || ""));
  if (!raw.length) return "";
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    try {
      return new TextDecoder("gbk").decode(raw);
    } catch {
      return raw.toString("utf8");
    }
  }
}

/** 命令模板：exe + args 都是常量；needRef 的参数必须来自白名单解析 */
const TEMPLATES = Object.freeze({
  "notepad.version": {
    exe: "notepad.exe",
    args: [],
    capture: false,
    capability: "read",
  },
  "notepad.open": {
    exe: "notepad.exe",
    args: (t) => [t.file],
    needFile: true,
    capture: false,
    capability: "write-user",
  },
  "libreoffice.version": { exe: "soffice", args: ["--version"], capture: true, capability: "read" },
  "libreoffice.convert": {
    exe: "soffice",
    args: (t) => ["--headless", "--convert-to", t.to || "pdf", "--outdir", t.outDir, t.file],
    needFile: true,
    capture: true,
    capability: "write-sandbox",
  },
  "blender.version": { exe: "blender", args: ["--version"], capture: true, capability: "read" },
  "gimp.version": { exe: "gimp", args: ["--version"], capture: true, capability: "read" },
  // P3 受控只读命令：PowerShell 只作固定脚本的承载，模型只能选「哪条命令」，
  // 不能拼脚本、不能给 exe、不能给路径字面量。脚本零引号（execFile argv 直传，
  // 不经 shell），& { } 块保证第 2 个参数绑定为 $args[0]；needFile 的路径仍走白名单。
  // 只读语义：PowerShell 版本 / 系统信息 / 白名单目录下的文件名（最多 20 项）。
  "shell.version": {
    exe: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "& { $PSVersionTable.PSVersion.ToString() }",
    ],
    capture: true,
    capability: "read",
    timeoutMs: 8000,
  },
  "shell.info": {
    exe: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "& { (Get-CimInstance Win32_OperatingSystem).Caption; $PSVersionTable.PSVersion.ToString() }",
    ],
    capture: true,
    capability: "read",
    timeoutMs: 8000,
  },
  "shell.list": {
    exe: "powershell.exe",
    args: (t) => [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "& { Get-ChildItem -LiteralPath $args[0] -File | Select-Object -First 20 -ExpandProperty Name }",
      t.file,
    ],
    needFile: true,
    readOnly: true, // 只读：@ 仅作入参，不建沙箱目录也不报输出目录
    capture: true,
    capability: "read",
    timeoutMs: 8000,
  },
  // 阶段6 受控技能包：只读系统探查。脚本全文固定，模型只能选「哪一条」，
  // 无 @引用、无参数拼接；每行输出限量，错误由统一捕获回显，不暴露环境变量或凭据。
  "shell.disks": {
    exe: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "& { Get-PSDrive -PSProvider FileSystem | Select-Object -First 12 Name,Used,Free | Format-Table -AutoSize | Out-String -Width 120 }",
    ],
    capture: true,
    capability: "read",
    timeoutMs: 8000,
  },
  "shell.processes": {
    exe: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "& { Get-Process | Sort-Object WS -Descending | Select-Object -First 10 Name,Id,@{n='MB';e={[math]::Round($_.WS/1MB)}} | Format-Table -AutoSize | Out-String -Width 120 }",
    ],
    capture: true,
    capability: "read",
    timeoutMs: 8000,
  },
  "shell.services": {
    exe: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "& { Get-Service | Where-Object { $_.Status -eq 'Running' } | Select-Object -First 20 Name,DisplayName | Format-Table -AutoSize | Out-String -Width 120 }",
    ],
    capture: true,
    capability: "read",
    timeoutMs: 8000,
  },
  "shell.hotfix": {
    exe: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "& { Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 10 HotFixID,InstalledOn | Format-Table -AutoSize | Out-String -Width 120 }",
    ],
    capture: true,
    capability: "read",
    timeoutMs: 8000,
  },
  // 内置插件 Local Whisper：固定转写代码 + 隔离 venv 解释器（由 resolveExe 注入），
  // 不接受页面/模型传 exe 或任意代码；依赖未探测到时命令不暴露给模型。
  "whisper.transcribe": {
    exe: "python",
    exeKey: "whisper",
    args: (t) => ["-c", TRANSCRIBE_CODE, t.file],
    needFile: true,
    capture: true,
    timeoutMs: 120000,
    capability: "write-sandbox",
  },
});

const SECRET_RE = /(sk-[a-z0-9_-]{6,}|api[_-]?key\s*[:=]\s*\S+)/gi;
function mask(s) {
  return String(s || "").replace(SECRET_RE, (m) => m.slice(0, 3) + "***");
}

/**
 * @param {object} deps
 * @param {Function} deps.resolveRef  (@token) => absolute path | null —— 只认白名单
 * @param {Function} deps.execFile    可选，node:child_process.execFile 的注入点
 * @param {Function} deps.spawn       可选，node:child_process.spawn 的注入点
 * @param {Function} deps.resolveExe  (exeKey) => absolute path | null —— 模板 exe 覆盖（如隔离 venv）
 * @param {Function} deps.log
 */
export function createLocalRunner({
  resolveRef,
  execFile,
  spawn,
  resolveExe,
  log,
  timeoutMs = DEFAULT_TIMEOUT,
  makeTempDir,
} = {}) {
  if (typeof resolveRef !== "function") throw new Error("local runner 需要 resolveRef");
  const logger = typeof log === "function" ? log : () => {};
  const exec = typeof execFile === "function" ? execFile : nodeExecFile;
  const spawnFn = typeof spawn === "function" ? spawn : nodeSpawn;
  const temp =
    typeof makeTempDir === "function" ? makeTempDir : () => mkdtempSync(join(tmpdir(), "mb-cli-"));

  function parseFlags(argv) {
    const flags = {};
    const pos = [];
    for (let i = 0; i < argv.length; i++) {
      const t = String(argv[i]);
      if (t.startsWith("--")) {
        const eq = t.indexOf("=");
        const key = (eq < 0 ? t.slice(2) : t.slice(2, eq)).replace(/-([a-z])/g, (_, c) =>
          c.toUpperCase(),
        );
        flags[key] = eq < 0 ? true : t.slice(eq + 1);
      } else if (t.startsWith("@")) {
        pos.push(t); // @token，稍后统一走白名单解析
      } else {
        pos.push(t);
      }
    }
    return { flags, pos };
  }

  async function capture(exe, args, ms = timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        resolve(v);
      };
      let child;
      try {
        child = exec(
          exe,
          args,
          { timeout: ms, maxBuffer: MAX_OUTPUT * 2, windowsHide: true, encoding: "buffer" },
          (err, stdout, stderr) => {
            const both = Buffer.concat([
              Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout || "")),
              Buffer.isBuffer(stderr) ? stderr : Buffer.from(String(stderr || "")),
            ]);
            const raw = decodeOutput(both);
            const text = mask(raw).slice(0, MAX_OUTPUT);
            if (err && !text.trim())
              return finish({
                ok: false,
                code: err.code || "EXEC_FAILED",
                msg: mask(String(err.message)).slice(0, 200),
              });
            finish({ ok: true, text: text.trim() || "(无输出)" });
          },
        );
        child?.on?.("error", (e) =>
          finish({
            ok: false,
            code: "SPAWN_ERROR",
            msg: mask(String(e?.message || e)).slice(0, 200),
          }),
        );
      } catch (e) {
        finish({
          ok: false,
          code: "SPAWN_ERROR",
          msg: mask(String(e?.message || e)).slice(0, 200),
        });
      }
    });
  }

  function detach(exe, args) {
    try {
      const child = spawnFn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
      child?.unref?.();
      return { ok: true, text: "已在用户桌面打开：" + exe };
    } catch (e) {
      return { ok: false, code: "SPAWN_ERROR", msg: mask(String(e?.message || e)).slice(0, 200) };
    }
  }

  /** 执行一条已入闸的命令。task = { app, cmd, argv } */
  async function run(task) {
    const key = String(task?.app || "") + "." + String(task?.cmd || "");
    const tpl = TEMPLATES[key];
    if (!tpl) return { ok: false, code: "UNKNOWN_LOCAL_COMMAND", msg: "没有这个本机命令：" + key };
    const { flags, pos } = parseFlags(task.argv || []);

    let file = null;
    if (tpl.needFile) {
      const token = pos.find((x) => String(x).startsWith("@"));
      if (!token) return { ok: false, code: "MISSING_REF", msg: "该命令需要一个 @ 引用的本机文件" };
      file = resolveRef(String(token).slice(1));
      if (!file)
        return {
          ok: false,
          code: "REF_NOT_ALLOWED",
          msg: "该 @ 引用不在本机白名单内，请重新选择文件",
        };
    }
    // 只读模板（如 shell.list）虽带 @ 引用，但不产出沙箱文件，不建/不报输出目录。
    const outDir = tpl.needFile && !tpl.readOnly ? temp(task?.source, task?.id) : null;
    let args;
    try {
      args =
        typeof tpl.args === "function"
          ? tpl.args({ file, to: flags.to, outDir })
          : tpl.args.slice();
    } catch (e) {
      return { ok: false, code: "BAD_ARGS", msg: mask(String(e?.message || e)).slice(0, 200) };
    }
    // exe 仍来自模板常量；exeKey 只允许注入的 resolveExe 覆盖为受控解释器路径。
    // 覆盖返回空说明隔离 venv 未建，回落模板自带的常量 exe（系统 python）。
    let exe = tpl.exe;
    if (tpl.exeKey && typeof resolveExe === "function") {
      exe = resolveExe(tpl.exeKey) || tpl.exe;
    }
    logger("[cli-runner] " + exe + " " + args.map((a) => (a === file ? "<ref>" : a)).join(" "));
    const result = tpl.capture
      ? await capture(exe, args, tpl.timeoutMs || timeoutMs)
      : detach(exe, args);
    if (outDir && result.ok) result.text += "\n输出目录（本机沙箱）：" + outDir;
    return result;
  }

  return { run, templates: TEMPLATES };
}
