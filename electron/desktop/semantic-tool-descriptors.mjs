/** Registry descriptors for P4 semantic desktop tools. */
import {
  P4_DESKTOP_READ_TOOL_DEFS,
  P4_DESKTOP_WRITE_TOOL_DEFS,
  P4_WRITE_TOOL_NAMES,
} from "../aichat/p4-tool-definitions.mjs";

function definitionFor(item) {
  const name = item.function.name;
  const write = P4_WRITE_TOOL_NAMES.has(name);
  return {
    modelDefinition: item,
    definition: {
      name,
      description: item.function.description,
      parameters: item.function.parameters,
      effects: [write ? "desktop.write" : "desktop.read"],
      risk: write ? "write" : "read",
    },
    approvalMode: write ? "await" : "none",
    approvalTask: write
      ? (args) => ({
          app: "desktop-semantic",
          cmd: name,
          cmdText: name + " " + String(args.windowId || args.appId || ""),
          label: "桌面语义操作：" + name,
          mutating: true,
          source: "local",
          capability: "write-user",
          level: "write-user",
          reason: "桌面操作必须由用户确认",
          argv: [args.windowId, args.ref, args.appId].filter(Boolean).map(String).slice(0, 4),
        })
      : undefined,
    policyHint: (args) => ({
      desktopTarget: {
        appId: String(args.appId || args.windowId || "allowlist").slice(0, 80),
        windowId: String(args.windowId || "all").slice(0, 120),
        action: name,
      },
    }),
  };
}

function project(result = {}) {
  const out = { ok: result.ok === true };
  for (const key of [
    "code",
    "error",
    "windowId",
    "appId",
    "title",
    "verified",
    "needsInspect",
    "artifactId",
    "shortcut",
    "status",
    "readBack",
    "count",
    "handoff",
    "launched",
  ]) {
    if (result[key] !== undefined) out[key] = result[key];
  }
  if (Array.isArray(result.windows)) {
    out.windows = result.windows.slice(0, 64).map((window) => ({
      windowId: String(window?.windowId || "").slice(0, 80),
      appId: String(window?.appId || "").slice(0, 40),
      title: String(window?.title || "").slice(0, 200),
    }));
  }
  if (Array.isArray(result.nodes)) {
    out.nodes = result.nodes.slice(0, 400).map((node) => ({
      ref: String(node?.ref || "").slice(0, 80),
      depth: Number(node?.depth) || 0,
      type: String(node?.type || "").slice(0, 80),
      name: String(node?.name || "").slice(0, 240),
      automationId: String(node?.automationId || "").slice(0, 160),
      enabled: node?.enabled !== false,
      sensitive: node?.sensitive === true,
    }));
  }
  return out;
}

export function createDesktopSemanticToolDescriptors({ service } = {}) {
  if (!service) throw new Error("desktop semantic descriptors 需要 service");
  const handlers = {
    desktop_list_windows: (args, context) =>
      service.listWindows({ runId: context.runId, appIds: args.appIds }),
    desktop_inspect: (args, context) =>
      service.inspect({ runId: context.runId, windowId: args.windowId, maxNodes: args.maxNodes }),
    desktop_invoke: (args, context) =>
      service.invoke({ runId: context.runId, windowId: args.windowId, ref: args.ref }),
    desktop_set_value: (args, context) =>
      service.setValue({
        runId: context.runId,
        windowId: args.windowId,
        ref: args.ref,
        value: args.value,
      }),
    desktop_key: (args, context) =>
      service.key({ runId: context.runId, windowId: args.windowId, keys: args.keys }),
    desktop_screenshot: (args, context) =>
      service.screenshot({ runId: context.runId, windowId: args.windowId }),
    desktop_launch: (args, context) => service.launch({ runId: context.runId, appId: args.appId }),
    desktop_result: (args) => service.result({ id: args.id }),
  };
  return [...P4_DESKTOP_READ_TOOL_DEFS, ...P4_DESKTOP_WRITE_TOOL_DEFS].map((item) => ({
    ...definitionFor(item),
    handler: async (args, context = {}) => handlers[item.function.name](args, context),
    project,
  }));
}
