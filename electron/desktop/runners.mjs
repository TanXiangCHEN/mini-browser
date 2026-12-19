/**
 * D0-04 真实执行器接线：把 D0-01/02 已验证的闭环挂到受控控制器。
 *
 * 安全边界：
 * - 复用 uia-client 的 G-02 允许清单与 Windows 绑定修复，不在主进程另开权限口子。
 * - 每个 runner 自建 UIA client，并注册 onAbort → client.close()，使急停能 kill 桥子进程。
 * - notepad.roundtrip 只接受来自受控 UI 的「隔离临时文件」目标，不接受任意路径。
 * - notepad.demo 是 AI 接线用的执行器：路径与文件名由执行器生成，模型只传正文。
 * - 这里**没有 shell:run**（D0-03：未产品化，PowerShell 仅作 UIA 承载）。
 */

import { createUiaClient, APP_ALLOWLIST } from "./uia-client.mjs";
import { spawn as nodeSpawn } from "node:child_process";
import { listItems } from "./explorer.mjs";
import { notepadRoundTripStandalone } from "./notepad.mjs";
import { runIsolatedNotepadDemo } from "./agent-notepad-runner.mjs";

const ALLOW_CLASSES = new Set(Object.values(APP_ALLOWLIST).map((v) => v.className));

function checkAbort(ctx) {
  if (ctx.signal?.aborted) throw new Error("已急停，动作中断");
}

export function registerRealRunners(controller, opts = {}) {
  const onLog = typeof opts.onLog === "function" ? opts.onLog : () => {};

  // 只读：枚举并过滤到允许清单内的窗口。绝不回传标题正文给 UI——只回传类名与数量。
  controller.registerRunner("windows.snapshot", async (task, ctx) => {
    const client = createUiaClient({ onLog });
    ctx.onAbort(() => {
      void client.close();
    });
    try {
      checkAbort(ctx);
      const { windows = [] } = await client.windows();
      const allowed = windows.filter((w) => ALLOW_CLASSES.has(w.className));
      const byClass = {};
      for (const w of allowed) byClass[w.className] = (byClass[w.className] || 0) + 1;
      ctx.audit("snapshot", { result: "ok" });
      return { total: allowed.length, byClass };
    } finally {
      checkAbort(ctx);
      await client.close();
    }
  });

  // 只读：列出某个资源管理器窗口的项目名。目标窗口必须类名匹配（G-02 双绑定）。
  controller.registerRunner("explorer.list", async (task, ctx) => {
    const client = createUiaClient({ onLog });
    ctx.onAbort(() => {
      void client.close();
    });
    try {
      checkAbort(ctx);
      const window = task.window || { className: APP_ALLOWLIST.explorer.className };
      if (window.className !== APP_ALLOWLIST.explorer.className) {
        throw new Error("目标窗口必须是资源管理器（CabinetWClass）");
      }
      if (window.hwnd !== undefined) {
        if (!Number.isSafeInteger(Number(window.hwnd)) || Number(window.hwnd) <= 0) {
          throw new Error("hwnd 非法");
        }
      }
      const snap = await listItems(client, { window });
      ctx.audit("list", { result: "ok" });
      // 项目名可能含正文，不返回明细给通用 UI 审计通道；只回数量与体积。
      return { count: snap.count, declaredCount: snap.declaredCount ?? null };
    } finally {
      await client.close();
    }
  });

  // 写操作：记事本七步闭环。目标必须是隔离临时文件路径（由 UI 侧受控传入），
  // 且必须在调用前已由 UI 打开；这里只做 UIA 读写回读，不开任意路径。
  controller.registerRunner("notepad.roundtrip", async (task, ctx) => {
    const client = createUiaClient({ onLog });
    ctx.onAbort(() => {
      void client.close();
    });
    try {
      checkAbort(ctx);
      const text = String(task.text ?? "");
      const titlePart = String(task.titlePart || "");
      if (!titlePart) throw new Error("缺少目标窗口标题片段（titlePart），拒绝操作未指定窗口");
      const result = await notepadRoundTripStandalone({
        client,
        text,
        titlePart,
        settleMs: Number(task.settleMs) || 500,
        onLog,
      });
      checkAbort(ctx);
      ctx.audit("roundtrip", { result: "ok" });
      return {
        steps: (result?.steps || []).map((s) => ({ name: s.name, ok: s.ok })),
      };
    } finally {
      await client.close();
    }
  });

  // AI 接线：隔离记事本演示。普通用户/模型都不传路径；执行器自己建临时目录与文件，
  // 写入→回读→保存→磁盘核对后关闭。返回内容只有步骤摘要与是否保留临时目录。
  controller.registerRunner("notepad.demo", async (task, ctx) => {
    const client = createUiaClient({ onLog });
    ctx.onAbort(() => {
      void client.close();
    });
    try {
      checkAbort(ctx);
      const text = String(task.text ?? "");
      if (!text.trim()) throw new Error("缺少要写入临时文件的正文");
      const report = await runIsolatedNotepadDemo({
        client,
        text,
        settleMs: Number(task.settleMs) || 500,
        keepTemp: task.keepTemp === true,
        onLog,
      });
      checkAbort(ctx);
      ctx.audit("demo", { result: "ok" });
      return {
        ok: !!report.ok,
        steps: (report.steps || []).map((s) => ({ name: s.name, ok: s.ok, ms: s.ms })),
        codepoints: report.codepoints || null,
        disk: report.disk || null,
        kept: !!report.kept,
      };
    } finally {
      await client.close();
    }
  });

  return controller;
}

export function createSemanticBridge({
  onLog = () => {},
  uiaFactory = (options) => createUiaClient(options),
  spawn = nodeSpawn,
  screenshot = null,
} = {}) {
  let client = null;

  function ensureClient() {
    if (!client) client = uiaFactory({ onLog });
    return client;
  }

  async function closeClient() {
    const current = client;
    client = null;
    if (current) await current.close();
  }

  async function run(task = {}, context = {}) {
    if (context.signal?.aborted) throw new Error("已急停，语义桌面动作中断");
    const uia = ensureClient();
    const abort = () => {
      void closeClient();
    };
    context.signal?.addEventListener?.("abort", abort, { once: true });
    try {
      switch (task.op) {
        case "windows":
          return { ok: true, ...(await uia.windows()) };
        case "snapshot":
          return {
            ok: true,
            ...(await uia.snapshot(task.window, {
              maxNodes: Number(task.maxNodes) || 120,
              maxDepth: Number(task.maxDepth) || 10,
            })),
          };
        case "invoke":
          return {
            ok: true,
            ...(await uia.invoke(task.window, task.match, {
              which: Number(task.which) || 1,
              settleMs: Number(task.settleMs) || 200,
            })),
          };
        case "setValue":
          return {
            ok: true,
            ...(await uia.setValue(task.window, task.match, String(task.value ?? ""), {
              which: Number(task.which) || 1,
              settleMs: Number(task.settleMs) || 200,
            })),
          };
        case "key":
          return {
            ok: true,
            ...(await uia.key(
              task.window,
              Number(task.vk),
              Array.isArray(task.mods) ? task.mods : [],
              {
                focus: task.focus !== false,
                settleMs: Number(task.settleMs) || 200,
              },
            )),
          };
        case "launch": {
          const appId = String(task.appId || "");
          const executable =
            appId === "notepad" ? "notepad.exe" : appId === "explorer" ? "explorer.exe" : "";
          if (!executable)
            return { ok: false, code: "APP_NOT_ALLOWED", error: "应用不在启动白名单" };
          const child = spawn(executable, [], {
            detached: true,
            stdio: "ignore",
            windowsHide: false,
            shell: false,
          });
          child.unref?.();
          return { ok: true, launched: true, appId };
        }
        case "screenshot":
          if (typeof screenshot !== "function") {
            return { ok: false, code: "SCREENSHOT_UNAVAILABLE", error: "窗口截图适配器不可用" };
          }
          return await screenshot(task.window, context);
        default:
          return { ok: false, code: "UNKNOWN_SEMANTIC_OP", error: "未知语义桌面操作" };
      }
    } finally {
      context.signal?.removeEventListener?.("abort", abort);
    }
  }

  async function stopAll() {
    await closeClient();
    return { ok: true };
  }

  return { run, stopAll, close: stopAll };
}
