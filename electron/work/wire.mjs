/**
 * Work runtime provider used by the AI chat main-process wiring.
 *
 * One run store is shared for the process. Each run gets its own path policy,
 * policy engine and sealed registry because the workspace root is task-scoped.
 */
import * as nodeFs from "node:fs";
import { createPathPolicy } from "./path-policy.mjs";
import { createWorkPolicy } from "./policy.mjs";
import { createRunStore } from "./run-store.mjs";
import { createWorkRuntime } from "./runtime.mjs";
import { createToolDescriptors } from "./tool-descriptors.mjs";
import { createToolRegistry } from "./tool-registry.mjs";

const MAX_TRACKED_RUNTIMES = 100;

/** 工作控制面 IPC 通道：全部经 registerUiHandler 注册，渲染层只从 preload 的 ai 域进入。 */
export const WORK_CHANNELS = Object.freeze([
  "work:start",
  "work:state",
  "work:pause",
  "work:resume",
  "work:stop",
  "work:approve",
  "work:reject",
  "work:rollback",
]);

function valueOf(value) {
  return typeof value === "function" ? value() : value;
}

export function createWorkRuntimeProvider({
  dir,
  protectedRoots = [],
  approval,
  events,
  extensionFactories = [],
  turnFiles = null,
  workGateRunners = new Map(),
  log = () => {},
  fs = nodeFs,
} = {}) {
  let store = null;
  let initialized = false;
  /** runId → { runtime, services, rollback }：控制面按 runId 找 runtime 与回滚入口。 */
  const runtimes = new Map();

  function getStore() {
    if (!store) store = createRunStore({ dir: valueOf(dir), fs, log });
    if (!initialized) {
      initialized = true;
      try {
        store.markInterrupted();
      } catch (error) {
        log("work-runtime 中断恢复失败：" + String(error?.message || error));
      }
    }
    return store;
  }

  function createRuntime({ config, dispatcher, extensions = [] } = {}) {
    if (!config?.workspaceRoot) throw new Error("work-runtime 缺少工作区");
    if (!dispatcher || typeof dispatcher.execute !== "function") {
      throw new Error("work-runtime 缺少工具分发器");
    }
    const pathPolicy = createPathPolicy({
      root: config.workspaceRoot,
      protectedRoots: valueOf(protectedRoots) || [],
      fs,
    });
    const policy = createWorkPolicy({ config, pathPolicy });
    const registry = createToolRegistry({ policy, approval, events, log });
    const runStore = getStore();
    const runtimeServices = {};
    const runtimeExtensions = Array.isArray(extensions) ? extensions.slice() : [];
    for (const factory of extensionFactories) {
      const more = factory({
        config,
        pathPolicy,
        dispatcher,
        registry,
        approval,
        turnFiles,
        workGateRunners,
        runStore,
      });
      if (Array.isArray(more)) runtimeExtensions.push(...more);
      else if (more && typeof more === "object") {
        if (Array.isArray(more.extensions)) runtimeExtensions.push(...more.extensions);
        Object.assign(runtimeServices, more.services || {});
      }
    }
    for (const descriptor of [...createToolDescriptors({ dispatcher }), ...runtimeExtensions]) {
      const registered = registry.register(descriptor);
      if (!registered.ok) {
        throw new Error("work-runtime 工具注册失败：" + registered.error);
      }
    }
    registry.seal();
    const runtime = createWorkRuntime({
      runStore,
      registry,
      approval,
      processRegistry: runtimeServices.processRegistry || null,
      runCleanup: runtimeServices.runCleanup || null,
      events,
      log,
    });
    // begin() 才确定 runId；包装一层把运行实例登记到 provider，供控制面按 runId 路由。
    const entry = {
      runtime: null,
      services: runtimeServices,
      rollback: typeof runtimeServices.rollback === "function" ? runtimeServices.rollback : null,
    };
    const tracked = {
      ...runtime,
      begin(input = {}) {
        const result = runtime.begin(input);
        const runId = String(result?.runId || input?.runId || "");
        if (result && result.ok !== false && runId) {
          runtimes.set(runId, entry);
          while (runtimes.size > MAX_TRACKED_RUNTIMES) {
            runtimes.delete(runtimes.keys().next().value);
          }
        }
        return result;
      },
    };
    entry.runtime = tracked;
    return tracked;
  }

  function getRuntime(runId) {
    return runtimes.get(String(runId || "")) || null;
  }

  function listRuntimes() {
    return [...runtimes.keys()];
  }

  return {
    getStore,
    createRuntime,
    getRuntime,
    listRuntimes,
  };
}

/**
 * 注册工作控制面 IPC。全部走调用方注入的 registerUiHandler（可信来源校验在 uiHandler 内）。
 * 本文件不做任何裸 IPC 注册（不直接触碰 ipcMain），由 test/workControl.test.ts 静态断言。
 */
export function registerWorkHandlers({ registerUiHandler, uiHandler, control } = {}) {
  if (typeof registerUiHandler !== "function") throw new Error("work: 缺少 registerUiHandler");
  if (typeof uiHandler !== "function") throw new Error("work: 缺少 uiHandler");
  if (!control) throw new Error("work: 缺少控制面");
  const handle = (channel, fn) => registerUiHandler(channel, uiHandler(fn));
  handle("work:start", async (input, windowId) => control.start(input, windowId));
  handle("work:state", async ({ runId } = {}, windowId) => control.state(runId, windowId));
  handle("work:pause", async ({ runId } = {}) => control.pause(runId));
  handle("work:resume", async ({ runId } = {}) => control.resume(runId));
  handle("work:stop", async ({ runId } = {}) => control.stop(runId));
  handle("work:approve", async (input) => control.approve(input));
  handle("work:reject", async (input) => control.reject(input));
  handle("work:rollback", async ({ runId } = {}) => control.rollback(runId));
  return [...WORK_CHANNELS];
}
