/** Per-run semantic desktop tools over the trusted UIA controller. */
import { createAppProfileRegistry, normalizeShortcut } from "./app-profiles.mjs";

const MAX_WINDOWS = 64;
const MAX_NODES = 400;
const MAX_VALUE_CHARS = 4_000;

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function clip(value, max) {
  const text = String(value ?? "");
  return text.length > max ? text.slice(0, max) : text;
}

function snapshotFingerprint(nodes = []) {
  return JSON.stringify(
    nodes
      .slice(0, MAX_NODES)
      .map((node) => [node.type, node.name, node.automationId, node.enabled]),
  );
}

export function createDesktopSemanticService({
  controller,
  profiles = createAppProfileRegistry(),
} = {}) {
  if (!controller || typeof controller.runSemantic !== "function") {
    throw new Error("desktop semantic service 需要 controller.runSemantic");
  }
  const runs = new Map();

  function runState(runId) {
    const id = String(runId || "");
    if (!id) return null;
    let state = runs.get(id);
    if (!state) {
      state = {
        runId: id,
        windows: new Map(),
        elements: new Map(),
        failures: new Map(),
        windowSeq: 0,
        elementSeq: 0,
        handoff: "",
      };
      runs.set(id, state);
    }
    return state;
  }

  function availability() {
    if (controller.isEnabled?.() !== true) return fail("DESKTOP_DISABLED", "桌面操作未启用");
    if (controller.isHalted?.() === true)
      return fail("HANDOFF_REQUIRED", "桌面操作已急停，需要用户接管");
    return null;
  }

  function windowOf(state, windowId) {
    const window = state?.windows.get(String(windowId || ""));
    return window || null;
  }

  function elementOf(state, window, ref) {
    const element = state?.elements.get(String(ref || ""));
    if (!element || element.windowId !== window.windowId) return null;
    return element;
  }

  function rememberSnapshot(state, window, result) {
    state.elements = new Map(
      [...state.elements].filter(([, element]) => element.windowId !== window.windowId),
    );
    const nodes = Array.isArray(result?.nodes) ? result.nodes.slice(0, MAX_NODES) : [];
    return nodes.map((node) => {
      const ref = "e" + ++state.elementSeq;
      const sensitive = profiles.isSensitiveNode(node);
      const element = {
        ref,
        windowId: window.windowId,
        node: { ...node },
        match: {
          ...(node.name ? { name: String(node.name) } : {}),
          ...(node.type ? { type: String(node.type) } : {}),
          ...(node.automationId ? { automationId: String(node.automationId) } : {}),
          ...(node.className ? { className: String(node.className) } : {}),
        },
      };
      state.elements.set(ref, element);
      return {
        ref,
        depth: Number(node.depth) || 0,
        type: clip(node.type, 80),
        name: sensitive ? "[敏感控件]" : clip(node.name, 240),
        automationId: sensitive ? "" : clip(node.automationId, 160),
        enabled: node.enabled !== false,
        sensitive: sensitive || profiles.isDangerousNode(node),
      };
    });
  }

  async function listWindows({ runId, appIds } = {}) {
    const blocked = availability();
    if (blocked) return blocked;
    const state = runState(runId);
    const requested = Array.isArray(appIds) && appIds.length ? new Set(appIds.map(String)) : null;
    try {
      const result = await controller.runSemantic({ op: "windows", actor: "agent" });
      if (!result?.ok) return fail("DESKTOP_LIST_FAILED", result?.error || "窗口枚举失败");
      state.windows.clear();
      state.elements.clear();
      for (const item of (Array.isArray(result.windows) ? result.windows : []).slice(
        0,
        MAX_WINDOWS,
      )) {
        const profile = profiles.forClass(item.className);
        if (!profile || (requested && !requested.has(profile.appId))) continue;
        if (profiles.requiresHandoffWindow(item)) {
          state.handoff = "HANDOFF_REQUIRED";
          continue;
        }
        const windowId = "w" + ++state.windowSeq;
        state.windows.set(windowId, {
          windowId,
          appId: profile.appId,
          profile,
          match: { hwnd: Number(item.hwnd) || undefined, className: profile.className },
          title: clip(item.name, 200),
        });
      }
      return {
        ok: true,
        windows: [...state.windows.values()].map((window) => ({
          windowId: window.windowId,
          appId: window.appId,
          title: window.title,
        })),
        count: state.windows.size,
        handoff: state.handoff,
      };
    } catch (error) {
      return fail("DESKTOP_LIST_FAILED", String(error?.message || error).slice(0, 240));
    }
  }

  async function inspect({ runId, windowId, maxNodes = 120 } = {}) {
    const blocked = availability();
    if (blocked) return blocked;
    const state = runState(runId);
    const window = windowOf(state, windowId);
    if (!window) return fail("STALE_REF", "窗口引用不存在或已过期");
    try {
      const result = await controller.runSemantic({
        op: "snapshot",
        actor: "agent",
        window: window.match,
        maxNodes: Math.max(1, Math.min(Number(maxNodes) || 120, MAX_NODES)),
      });
      if (!result?.ok) return fail("DESKTOP_INSPECT_FAILED", result?.error || "窗口检查失败");
      return {
        ok: true,
        windowId,
        appId: window.appId,
        title: window.title,
        nodes: rememberSnapshot(state, window, result),
        truncated: (result.nodes?.length || 0) >= Math.min(Number(maxNodes) || 120, MAX_NODES),
      };
    } catch (error) {
      return fail("DESKTOP_INSPECT_FAILED", String(error?.message || error).slice(0, 240));
    }
  }

  async function invoke({ runId, windowId, ref } = {}) {
    const blocked = availability();
    if (blocked) return blocked;
    const state = runState(runId);
    const window = windowOf(state, windowId);
    const element = elementOf(state, window, ref);
    if (!window || !element) return fail("STALE_REF", "控件引用不存在或已过期");
    if (state.handoff) return fail("HANDOFF_REQUIRED", "当前窗口需要用户接管");
    if (profiles.isSensitiveNode(element.node) || profiles.isDangerousNode(element.node)) {
      return fail("HANDOFF_REQUIRED", "敏感或破坏性控件必须由用户接管");
    }
    if (!window.profile.controlTypes.includes(String(element.node.type))) {
      return fail("CONTROL_NOT_ALLOWED", "应用 profile 不允许操作该控件");
    }
    try {
      const before = await controller.runSemantic({
        op: "snapshot",
        actor: "agent",
        window: window.match,
        maxNodes: MAX_NODES,
      });
      await controller.runSemantic({
        op: "invoke",
        actor: "agent",
        window: window.match,
        match: element.match,
        which: 1,
        settleMs: 250,
      });
      const after = await controller.runSemantic({
        op: "snapshot",
        actor: "agent",
        window: window.match,
        maxNodes: MAX_NODES,
      });
      const verified =
        Boolean(after?.ok) &&
        snapshotFingerprint(before?.nodes) !== snapshotFingerprint(after?.nodes);
      if (!verified) {
        const count = (state.failures.get(element.ref) || 0) + 1;
        state.failures.set(element.ref, count);
        if (count >= 2) state.handoff = "HANDOFF_REQUIRED";
        if (count >= 2)
          return fail("HANDOFF_REQUIRED", "同一控件连续两次无法验证，转交用户", {
            verified: false,
          });
      } else {
        state.failures.delete(element.ref);
        if (after) rememberSnapshot(state, window, after);
      }
      return { ok: true, windowId, ref, verified, needsInspect: !verified };
    } catch (error) {
      const count = (state.failures.get(element.ref) || 0) + 1;
      state.failures.set(element.ref, count);
      if (count >= 2) state.handoff = "HANDOFF_REQUIRED";
      return fail(
        count >= 2 ? "HANDOFF_REQUIRED" : "DESKTOP_INVOKE_FAILED",
        String(error?.message || error).slice(0, 240),
        {
          verified: false,
        },
      );
    }
  }

  async function setValue({ runId, windowId, ref, value } = {}) {
    const blocked = availability();
    if (blocked) return blocked;
    const state = runState(runId);
    const window = windowOf(state, windowId);
    const element = elementOf(state, window, ref);
    if (!window || !element) return fail("STALE_REF", "控件引用不存在或已过期");
    if (profiles.isSensitiveNode(element.node)) {
      return fail("HANDOFF_REQUIRED", "密码或凭据控件必须由用户接管");
    }
    if (!window.profile.valueSafeTypes.includes(String(element.node.type))) {
      return fail("CONTROL_NOT_ALLOWED", "该控件不在 value-safe 白名单");
    }
    const text = String(value ?? "");
    if (text.length > MAX_VALUE_CHARS) return fail("VALUE_TOO_LONG", "写入内容超过上限");
    try {
      const result = await controller.runSemantic({
        op: "setValue",
        actor: "agent",
        window: window.match,
        match: element.match,
        which: 1,
        value: text,
        settleMs: 200,
      });
      if (!result?.ok) return fail("DESKTOP_SET_FAILED", result?.error || "写入失败");
      const readBack = String(result.readBack ?? "");
      const verified = readBack === text;
      return {
        ok: verified,
        code: verified ? undefined : "VERIFY_FAILED",
        windowId,
        ref,
        verified,
        readBack: verified ? readBack : "",
      };
    } catch (error) {
      return fail("DESKTOP_SET_FAILED", String(error?.message || error).slice(0, 240), {
        verified: false,
      });
    }
  }

  async function key({ runId, windowId, keys } = {}) {
    const blocked = availability();
    if (blocked) return blocked;
    const state = runState(runId);
    const window = windowOf(state, windowId);
    if (!window) return fail("STALE_REF", "窗口引用不存在或已过期");
    const shortcut = normalizeShortcut(keys);
    if (!shortcut || !window.profile.shortcuts.includes(shortcut.label)) {
      return fail("SHORTCUT_NOT_ALLOWED", "快捷键不在应用 profile 白名单");
    }
    try {
      const result = await controller.runSemantic({
        op: "key",
        actor: "agent",
        window: window.match,
        focus: true,
        vk: shortcut.vk,
        mods: shortcut.mods,
        settleMs: 200,
      });
      return {
        ok: result?.ok !== false,
        windowId,
        shortcut: shortcut.label,
        verified: false,
        needsInspect: true,
      };
    } catch (error) {
      return fail("DESKTOP_KEY_FAILED", String(error?.message || error).slice(0, 240), {
        verified: false,
      });
    }
  }

  async function screenshot({ runId, windowId } = {}) {
    const blocked = availability();
    if (blocked) return blocked;
    const state = runState(runId);
    const window = windowOf(state, windowId);
    if (!window) return fail("STALE_REF", "窗口引用不存在或已过期");
    try {
      const result = await controller.runSemantic({
        op: "screenshot",
        actor: "agent",
        window: window.match,
      });
      return result?.ok
        ? { ok: true, windowId, artifactId: String(result.artifactId || "").slice(0, 120) }
        : fail(result?.code || "SCREENSHOT_UNAVAILABLE", result?.error || "窗口截图不可用");
    } catch (error) {
      return fail("SCREENSHOT_UNAVAILABLE", String(error?.message || error).slice(0, 240));
    }
  }

  async function launch({ runId, appId } = {}) {
    const blocked = availability();
    if (blocked) return blocked;
    const profile = profiles.get(appId);
    if (!profile) return fail("APP_NOT_ALLOWED", "应用不在 profile 白名单");
    try {
      const result = await controller.runSemantic({
        op: "launch",
        actor: "agent",
        appId: profile.appId,
      });
      return result?.ok
        ? { ok: true, appId: profile.appId, launched: true }
        : fail("LAUNCH_FAILED", result?.error || "启动失败");
    } catch (error) {
      return fail("LAUNCH_FAILED", String(error?.message || error).slice(0, 240));
    }
  }

  async function result({ id, waitMs = 20_000 } = {}) {
    if (typeof controller.waitFor !== "function")
      return fail("DESKTOP_RESULT_UNAVAILABLE", "结果查询不可用");
    const numeric = Number(id);
    if (!Number.isSafeInteger(numeric) || numeric <= 0)
      return fail("BAD_RESULT_ID", "结果 id 非法");
    const settled = await controller.waitFor(
      numeric,
      Math.max(1, Math.min(Number(waitMs) || 20_000, 30_000)),
    );
    return { ...settled, ok: settled?.ok !== false };
  }

  function releaseRun(runId) {
    return runs.delete(String(runId || ""));
  }

  return {
    listWindows,
    inspect,
    invoke,
    setValue,
    key,
    screenshot,
    launch,
    result,
    releaseRun,
    profiles,
  };
}
