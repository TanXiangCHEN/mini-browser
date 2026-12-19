/**
 * AI 接线 · 桌面能力适配器
 *
 * 把「模型能调用的桌面动作」收窄成一层薄适配器，底层仍然只有
 * createDesktopController 这一个入口。这里不做任何权限判断的替代品：
 *
 * 1. **不能开启**：enabled 只能由可信 UI 的 desktop:enable 打开；适配器无此方法。
 * 2. **不能确认**：写操作一律由控制器置为 pending，只能由用户在面板点「确认执行」。
 * 3. **不能急停/恢复**：急停必须来自用户，模型不能自己解封。
 * 4. **只读动作可直接提交**：windows.snapshot / explorer.list 免确认，但仍逐条审计。
 * 5. **写操作只入队**：notepad.demo 提交后立即返回 pending + id，模型用 desktop.result
 *    轮询终态；绝不在一次 /act 调用里等待人工确认（那会撞上 30 秒动作超时）。
 * 6. **不回传路径与正文**：返回的 state 去掉 auditFile，只保留计数、动作名与分类文案。
 *
 * 所有目标参数都由本模块生成或白名单校验，模型无法指定任意文件路径、窗口句柄
 * 以外的目标应用，也无法把 className 换成别的窗口类。
 */

import { APP_ALLOWLIST } from "./uia-client.mjs";

/** AI 可提交的动作 → 控制器动作。只读的可以直接跑，写的必须先经用户确认。 */
export const AGENT_DESKTOP_ACTIONS = Object.freeze({
  "desktop.windows": { controllerAction: "windows.snapshot", mutating: false },
  "desktop.explorer": { controllerAction: "explorer.list", mutating: false },
  "desktop.notepad": { controllerAction: "notepad.demo", mutating: true },
});

const MAX_TEXT = 2000;
const EXPLORER_CLASS = APP_ALLOWLIST.explorer.className;

/** 只暴露计数与动作名；绝对路径、审计文件名、待确认目标原文都不出主进程。 */
export function sanitizeDesktopState(s = {}) {
  return {
    enabled: !!s.enabled,
    halted: !!s.halted,
    queueLength: Number(s.queueLength) || 0,
    semanticActive: Number(s.semanticActive) || 0,
    requireConfirm: !!s.requireConfirm,
    current: s.current ? { action: s.current.action, app: s.current.app } : null,
    pending: s.pending
      ? {
          id: s.pending.id,
          action: s.pending.action,
          app: s.pending.app,
          label: s.pending.label,
        }
      : null,
    lastResult: s.lastResult
      ? {
          id: s.lastResult.id,
          action: s.lastResult.action,
          ok: !!s.lastResult.ok,
          kind: s.lastResult.kind,
          message: s.lastResult.message,
        }
      : null,
    actions: Array.isArray(s.actions) ? s.actions.slice() : [],
    actionList: Array.isArray(s.actionList)
      ? s.actionList.map((a) => ({
          action: a.action,
          app: a.app,
          label: a.label,
          mutating: !!a.mutating,
          agentAllowed: a.agentAllowed !== false,
        }))
      : [],
    auditCount: Number(s.auditCount) || 0,
  };
}

function textOf(p = {}) {
  const raw = String(p.text ?? p.value ?? "");
  if (!raw.trim()) throw new Error("desktop.notepad 需要 text：要写入临时文件并回读校验的内容");
  if (raw.length > MAX_TEXT) {
    throw new Error("desktop.notepad 的 text 过长（上限 " + MAX_TEXT + " 字符）");
  }
  return raw;
}

/** 只接受资源管理器的类名与十进制句柄；模型不能借此定位别的应用。 */
function explorerWindowOf(p = {}) {
  const win = p.window;
  if (win === undefined || win === null) return { className: EXPLORER_CLASS };
  if (typeof win !== "object") throw new Error("window 必须是对象");
  const className = String(win.className || "");
  if (className !== EXPLORER_CLASS) {
    throw new Error("desktop.explorer 只接受资源管理器窗口（" + EXPLORER_CLASS + "）");
  }
  const out = { className };
  if (win.hwnd !== undefined && win.hwnd !== null && win.hwnd !== "") {
    const n = Number(win.hwnd);
    if (!Number.isSafeInteger(n) || n <= 0 || n > 0x7fffffff) throw new Error("hwnd 非法");
    out.hwnd = n;
  }
  return out;
}

/** 默认等待 20 秒；给模型留出「轮询终态」而不是一次动作挂死。 */
const DEFAULT_WAIT_MS = 20000;

export function createDesktopAgent(deps = {}) {
  const controller = deps.controller;
  if (
    !controller ||
    typeof controller.run !== "function" ||
    typeof controller.waitFor !== "function"
  ) {
    throw new Error("AI 桌面适配器缺少受控控制器");
  }

  function state() {
    return sanitizeDesktopState(controller.snapshot());
  }

  function unavailable() {
    const s = controller.snapshot();
    if (s.halted) return "桌面操作已急停：需要用户在桌面面板点「恢复」，AI 不能自行解封";
    return "桌面操作未启用：请让用户在「桌面操作」面板打开开关（AI 不能自行开启）";
  }

  async function submit(agentAction, task, waitMs) {
    const def = AGENT_DESKTOP_ACTIONS[agentAction];
    if (!def) throw new Error("未接线的桌面动作：" + agentAction);
    const s = controller.snapshot();
    if (!s.enabled || s.halted) {
      return { ok: false, action: agentAction, error: unavailable(), desktop: state() };
    }
    // actor 只用于审计归属，不能绕过 requireConfirm。
    const accepted = controller.run({ ...task, action: def.controllerAction, actor: "agent" });
    if (!accepted.ok) {
      return { ok: false, action: agentAction, error: accepted.error, desktop: state() };
    }
    if (accepted.pending) {
      // 写操作不在这里等待确认：人工确认时间不可控，会把 /act 的 30 秒超时撞穿。
      return {
        ok: true,
        action: agentAction,
        pending: true,
        id: accepted.id,
        controllerAction: def.controllerAction,
        note: "已提交待用户确认；确认后可用 desktop.result（id=" + accepted.id + "）读取结果",
        desktop: state(),
      };
    }
    const settled = await controller.waitFor(accepted.id, waitMs);
    return {
      ...settled,
      action: agentAction,
      controllerAction: def.controllerAction,
      desktop: state(),
    };
  }

  return {
    /** 只读：桌面模式状态与允许清单（不含路径、令牌、审计文件）。 */
    status() {
      return { ok: true, action: "desktop.status", desktop: state() };
    },

    /** Semantic P4 entry: execution only; enable/approve/stop remain trusted-UI-only. */
    async semantic(task = {}) {
      const s = controller.snapshot();
      if (!s.enabled || s.halted) {
        return { ok: false, action: "desktop.semantic", error: unavailable(), desktop: state() };
      }
      if (typeof controller.runSemantic !== "function") {
        return {
          ok: false,
          action: "desktop.semantic",
          error: "语义桌面桥不可用",
          desktop: state(),
        };
      }
      try {
        return await controller.runSemantic({ ...task, actor: "agent" });
      } catch (error) {
        return {
          ok: false,
          action: "desktop.semantic",
          error: String(error?.message || error),
          desktop: state(),
        };
      }
    },

    /** 只读：已授权窗口的数量与类名分布，不返回标题正文。 */
    windows(p = {}) {
      return submit("desktop.windows", {}, Number(p.waitMs) || DEFAULT_WAIT_MS);
    },

    /** 只读：资源管理器当前目录的条目数；不返回文件名。 */
    explorer(p = {}) {
      return submit(
        "desktop.explorer",
        { window: explorerWindowOf(p) },
        Number(p.waitMs) || DEFAULT_WAIT_MS,
      );
    },

    /**
     * 写操作：在受控临时目录里新建文本 → 记事本写入 → 回读 → 保存 → 重开再读。
     * 模型只提供 text；文件路径、窗口标题、应用类名全部由执行器生成。
     */
    notepad(p = {}) {
      return submit("desktop.notepad", { text: textOf(p) }, Number(p.waitMs) || DEFAULT_WAIT_MS);
    },

    /** 等待某个已提交动作的终态（用于人工确认之后的回读）。 */
    async result(p = {}) {
      const id = Number(p.id);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error("desktop.result 需要正整数 id");
      const settled = await controller.waitFor(id, Number(p.waitMs) || DEFAULT_WAIT_MS);
      return { ...settled, action: "desktop.result", desktop: state() };
    },
  };
}
