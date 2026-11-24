/**
 * 桌面执行层 · UIA 桥客户端
 *
 * 为什么是 PowerShell 而不是原生模块：安装包用 `!node_modules/**` 排除了整个
 * node_modules（主进程按「零 npm 运行依赖」设计），引入 nut.js / robotjs 这类
 * 原生模块会重蹈 P4 的覆辙——源码能跑、装完就崩。PowerShell 5.1 + .NET
 * UIAutomation 是 Windows 标配，零依赖。
 *
 * 协议：newline-delimited JSON，一请求一响应。子进程常驻，避免每次动作
 * 付出 ~100ms 的 PowerShell 启动开销。
 *
 * 安全边界（与 uia-bridge.ps1 配套）：
 *   - 不注册全局钩子、不模拟鼠标移动
 *   - 只对调用方指定的窗口做前景激活与按键
 *   - 参数一律走 stdin 的 JSON，从不拼进命令行
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BRIDGE_SCRIPT = join(HERE, "uia-bridge.ps1");

/**
 * 允许操作的应用清单。
 * D1 只放开三个：资源管理器、记事本、Windows PowerShell。
 * 未列出的窗口连快照都会被拒绝——这是「默认拒绝」而不是「禁止若干危险项」。
 */
export const APP_ALLOWLIST = {
  explorer: { className: "CabinetWClass", label: "资源管理器" },
  notepad: { className: "Notepad", label: "记事本" },
  terminal: { className: "CASCADIA_HOSTING_WINDOW_CLASS", label: "Windows PowerShell" },
};

/** 名称里出现这些词就拒绝执行——D1 的粗粒度防线，细粒度留到 D3 的确认点 */
const DANGEROUS_NAME_RE =
  /删除|格式化|清空|卸载|关机|重启|注销|重置|delete|remove|format|uninstall|shutdown/i;

/**
 * G-02：正文与敏感值不写日志。这里只保留长度与形态，不回显内容本身。
 * 桥返回的原始行、控件名、键入文本都可能含用户正文或凭据，一律经此脱敏。
 */
function redact(value) {
  if (value === undefined || value === null) return "<空>";
  const s = String(value);
  return "<" + s.length + "字符:" + (/[\u4e00-\u9fff]/.test(s) ? "含中文" : "ASCII") + ">";
}

export function appClassOf(app) {
  const hit = APP_ALLOWLIST[app];
  if (!hit)
    throw new Error(
      "未授权的应用：" + app + "（D1 只允许 " + Object.keys(APP_ALLOWLIST).join(" / ") + "）",
    );
  return hit.className;
}

/**
 * 校验窗口匹配条件是否落在允许清单内。
 *
 * G-02 安全收口：hwnd 是跨导航锁定同一窗口的可靠方式，但句柄本身无法反查类名，
 * 且 Windows 会复用已关闭窗口的句柄。因此：
 *   1. hwnd 必须搭配 className（真实窗口枚举得到的类），不能只给一个裸句柄；
 *   2. className 必须在允许清单内；
 *   3. 桥侧 Test-Match 在 hwnd 命中后继续校验 className，实现「双绑定」——
 *      即使句柄被复用成另一个应用的窗口，类名不符也会拒绝，不触达目标。
 * 这样「调用方先 windows() 确认过」不再是口头约定，而是两侧共同强制的不变量。
 */
export function assertAllowedWindow(match) {
  if (!match || typeof match !== "object") {
    throw new Error("必须显式指定窗口 className，不允许「任意窗口」操作");
  }
  const hasHwnd = match.hwnd !== undefined && match.hwnd !== null && match.hwnd !== "";
  if (hasHwnd) {
    // 只接受十进制正整数或纯十进制数字字符串；拒绝 "0x10"/"12abc"/科学计数等隐式转换
    const raw = match.hwnd;
    const decimalStr = typeof raw === "string" && /^\d+$/.test(raw);
    if (typeof raw !== "number" && !decimalStr) {
      throw new Error("hwnd 必须是正整数（十进制）");
    }
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0 || n > 0x7fffffff) {
      throw new Error("hwnd 必须是正整数且在 Win32 句柄范围内");
    }
    // 裸句柄直放是 G-02 要堵的核心漏洞：必须同时声明并校验类名
    if (!match.className) {
      throw new Error("hwnd 必须搭配 className：请先用 windows() 枚举并绑定真实窗口类名");
    }
  }
  if (!match.className) {
    throw new Error("必须显式指定窗口 className，不允许「任意窗口」操作");
  }
  if (typeof match.className !== "string") {
    throw new Error("className 必须是字符串");
  }
  const allowed = Object.values(APP_ALLOWLIST).some((v) => v.className === match.className);
  if (!allowed) {
    throw new Error(
      "窗口不在允许清单内：" +
        match.className +
        "（仅允许 " +
        Object.values(APP_ALLOWLIST)
          .map((v) => v.className)
          .join(" / ") +
        "）",
    );
  }
}

/** 控件的可读名称里带危险动词就拒绝 */
export function assertSafeControl(match) {
  if (match?.name && DANGEROUS_NAME_RE.test(String(match.name))) {
    // 不回显控件名原文：它可能就是用户文档里的一段正文
    throw new Error("拒绝执行：控件名包含危险动作（" + redact(match.name) + "）");
  }
}

export function createUiaClient(opts = {}) {
  const scriptPath = opts.scriptPath || BRIDGE_SCRIPT;
  const timeoutMs = Number(opts.timeoutMs) || 15_000;
  const onLog = opts.onLog || (() => {});
  const spawnImpl = opts.spawn || spawn;
  const powershell = opts.powershell || "powershell";

  let child = null;
  let seq = 0;
  const pending = new Map();
  let buffer = "";
  let stderrTail = "";
  let closing = false;

  function ensureChild() {
    if (child && !child.killed && child.exitCode === null) return child;
    if (!existsSync(scriptPath)) throw new Error("找不到 UIA 桥脚本：" + scriptPath);
    child = spawnImpl(
      powershell,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, "");
        buffer = buffer.slice(idx + 1);
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          onLog("UIA 桥返回了非 JSON 内容（" + redact(line) + "）");
          continue;
        }
        const entry = pending.get(msg.id);
        if (!entry) continue;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.data);
        else entry.reject(new Error(msg.error || "UIA 操作失败"));
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-2000);
    });

    child.once("error", (e) => {
      const err = new Error("UIA 桥启动失败：" + (e?.message || e));
      failAll(err);
    });

    child.once("exit", (code) => {
      child = null;
      if (closing) return;
      // stderr 可能夹带用户正文/路径，只报长度不回显内容
      const err = new Error(
        "UIA 桥进程退出（code=" +
          code +
          "）" +
          (stderrTail ? "（stderr " + redact(stderrTail.trim()) + "）" : ""),
      );
      failAll(err);
    });

    return child;
  }

  function failAll(err) {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  }

  function call(op, payload = {}) {
    return new Promise((resolve, reject) => {
      let c;
      try {
        c = ensureChild();
      } catch (e) {
        reject(e);
        return;
      }
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("UIA 操作超时（" + timeoutMs + "ms）：" + op));
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      try {
        c.stdin.write(JSON.stringify({ id, op, ...payload }) + "\n");
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error("写入 UIA 桥失败：" + (e?.message || e)));
      }
    });
  }

  async function close() {
    closing = true;
    const c = child;
    child = null;
    failAll(new Error("UIA 桥已关闭"));
    if (!c) return;
    // 桥的主循环在读到 EOF 时会 break，但实测仅 end() 不足以让 PowerShell 5.1
    // 退出：阻塞在 ReadLine 上的进程不会因为 stdin 关闭就立刻返回。
    // 因此先发一条确定的 quit 指令，再给一个短兜底时限，最后才 kill。
    try {
      c.stdin.write('{"op":"quit"}' + String.fromCharCode(10));
    } catch {}
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(() => {
        try {
          if (c.exitCode === null) c.kill();
        } catch {}
        setTimeout(finish, 300);
      }, 600);
      c.once("exit", finish);
    });
    try {
      c.stdin.end();
    } catch {}
  }

  const client = {
    ping: () => call("ping"),
    windows: () => call("windows"),
    snapshot: (window, extra = {}) => {
      assertAllowedWindow(window);
      return call("snapshot", { match: window, ...extra });
    },
    getValue: (window, match, extra = {}) => {
      assertAllowedWindow(window);
      assertSafeControl(match);
      return call("getValue", { window, match, ...extra });
    },
    setValue: (window, match, value, extra = {}) => {
      assertAllowedWindow(window);
      assertSafeControl(match);
      return call("setValue", { window, match, value, ...extra });
    },
    invoke: (window, match, extra = {}) => {
      assertAllowedWindow(window);
      assertSafeControl(match);
      return call("invoke", { window, match, ...extra });
    },
    focus: (window, extra = {}) => {
      assertAllowedWindow(window);
      return call("focus", { window, ...extra });
    },
    key: (window, vk, mods, extra = {}) => {
      assertAllowedWindow(window);
      return call("key", { window, vk, mods, focus: extra.focus === true, ...extra });
    },
    /** 键入字面文本（用于原地重命名这类没有 Edit 控件的场景） */
    type: (window, text, extra = {}) => {
      assertAllowedWindow(window);
      const str = String(text ?? "");
      if (!str) throw new Error("type: 文本为空");
      // SendKeys 把 + ^ % ~ ( ) { } [ ] 当控制字符（例如名字里带 "+" 会变成 Shift）。
      // 这里放行「路径与文件名的常见字符」，并显式挡掉那些控制字符——
      // 不做成白名单是因为路径里必然出现 : \ / 等，白名单会误伤导航。
      if (/[+^%~(){}\[\]]/.test(str)) {
        // 不回显文本原文：可能是文件名 / 文档正文
        throw new Error("type: 文本包含 SendKeys 控制字符（+ ^ % ~ ( ) { } [ ]），" + redact(str));
      }
      return call("type", { window, text: str, focus: extra.focus === true, ...extra });
    },
    /** 写剪贴板（不传 text 则读回当前内容） */
    clipboard: (text, extra = {}) => {
      if (text === undefined) return call("clipboard", {});
      return call("clipboard", { set: String(text), ...extra });
    },
    /** Ctrl+V 到已授权窗口的焦点。G-02：必须有已授权目标，不接受无窗口的全局粘贴 */
    paste: (window, extra = {}) => {
      assertAllowedWindow(window);
      return call("paste", { window, focus: extra.focus === true, ...extra });
    },
    selectAll: (window, extra = {}) => {
      assertAllowedWindow(window);
      return call("selectAll", { window, focus: extra.focus === true, ...extra });
    },
    /**
     * 展开一个工具栏按钮并点击下拉菜单项。
     * 用于资源管理器的「新建 → 文件夹」这类两级操作。
     */
    menu: (window, triggerMatch, itemName, extra = {}) => {
      assertAllowedWindow(window);
      assertSafeControl(triggerMatch);
      if (!itemName) throw new Error("menu: 缺少 itemName");
      if (DANGEROUS_NAME_RE.test(String(itemName))) {
        throw new Error("拒绝执行：菜单项包含危险动作（" + redact(itemName) + "）");
      }
      return call("menu", { window, match: triggerMatch, itemName, ...extra });
    },
    closeWindow: (window, extra = {}) => {
      assertAllowedWindow(window);
      return call("close", { window, ...extra });
    },
    close,
    get alive() {
      return !!child && child.exitCode === null;
    },
  };

  // G-02：原始调用可绕过所有允许清单校验，默认不再暴露。
  // 仅当显式传入 allowRaw:true（自检/协议调试）时才挂上，且标记用途。
  if (opts.allowRaw === true) client.raw = call;

  return client;
}
