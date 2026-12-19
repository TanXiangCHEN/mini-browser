/**
 * Existing first-party tools as P1 runtime descriptors.
 *
 * modelDefinition is the exact schema shown to the model. definition is a strict
 * shadow used by argument shaping and policy; it never changes model-visible JSON.
 */
import * as catalog from "../aichat/tool-definitions.mjs";

function strictSchema(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema;
  const out = { ...schema };
  if (schema.type === "object") {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties || {}).map(([key, value]) => [key, strictSchema(value)]),
    );
    out.additionalProperties = false;
  }
  if (schema.items) out.items = strictSchema(schema.items);
  return out;
}

function toolMeta(name) {
  if (name === "plan") return { effects: ["task.read"], risk: "read" };
  if (["observe", "read_page", "wait"].includes(name)) {
    return { effects: ["browser.read"], risk: "read" };
  }
  if (
    [
      "navigate",
      "click",
      "type_text",
      "press",
      "scroll",
      "go_back",
      "go_forward",
      "reload",
    ].includes(name)
  ) {
    return {
      effects: ["browser.write"],
      risk: "write",
      approvalMode: ["click", "type_text"].includes(name) ? "legacy-gate" : "none",
    };
  }
  if (name.startsWith("memory_")) return { effects: ["external.read"], risk: "read" };
  if (name === "web_search" || name === "web_fetch") {
    return { effects: ["network"], risk: "read" };
  }
  if (name === "apply_patch") {
    return { effects: ["fs.write"], risk: "write", approvalMode: "legacy-gate" };
  }
  if (name.startsWith("workspace_")) return { effects: ["fs.read"], risk: "read" };
  if (name === "doc_save") return { effects: ["fs.write"], risk: "write" };
  if (name === "cli_help" || name === "cli_result") {
    return { effects: ["external.read"], risk: "read" };
  }
  if (name === "cli_run" || name === "cli_batch") {
    return { effects: ["external.write"], risk: "write", approvalMode: "legacy-gate" };
  }
  if (name === "automation_list" || name === "automation_history") {
    return { effects: ["external.read"], risk: "read" };
  }
  if (name.startsWith("automation_")) {
    return { effects: ["external.write"], risk: "write", approvalMode: "legacy-gate" };
  }
  if (name === "delegate") {
    return { effects: ["external.write"], risk: "write", approvalMode: "legacy-gate" };
  }
  return { effects: ["external.read"], risk: "read" };
}

function policyHint(name, args) {
  if (name === "workspace_read") return { readPaths: [String(args.path || "")] };
  if (name === "web_search") {
    const hosts = {
      bing: "www.bing.com",
      baidu: "m.baidu.com",
      so360: "www.so.com",
    };
    return { networkHosts: [hosts[String(args.engine || "bing")] || hosts.bing] };
  }
  if (name === "web_fetch") {
    try {
      return { networkHosts: [new URL(String(args.url || "")).hostname] };
    } catch {
      return { networkHosts: [] };
    }
  }
  return {};
}

function approvalTask(name, args, context) {
  return {
    app: "work-tool",
    cmd: name,
    cmdText: name,
    label: name,
    mutating: true,
    source: "work-runtime",
    capability: "write-user",
    level: "write-user",
    origin: "work:" + String(context?.runId || ""),
    runId: String(context?.runId || ""),
    turnId: String(context?.turnId || ""),
    argv: [name],
  };
}

export function createToolDescriptors({ dispatcher } = {}) {
  if (!dispatcher || typeof dispatcher.execute !== "function") {
    throw new Error("tool descriptors 需要 dispatcher");
  }
  const modelDefinitions = [
    ...catalog.TOOL_DEFS,
    catalog.PLAN_TOOL_DEF,
    ...catalog.MEMORY_TOOL_DEFS,
    ...catalog.S3_TOOL_DEFS,
    ...catalog.WORKSPACE_TOOL_DEFS,
    ...catalog.DOC_TOOL_DEFS,
    ...catalog.AUTOMATION_TOOL_DEFS,
    catalog.DELEGATE_TOOL_DEF,
    ...catalog.CLI_TOOL_DEFS,
    catalog.WEB_TOOL_DEFS[1],
  ];
  const seen = new Set();
  return modelDefinitions
    .filter((modelDefinition) => {
      const name = modelDefinition?.function?.name;
      if (!name || seen.has(name)) return false;
      seen.add(name);
      return true;
    })
    .map((modelDefinition) => {
      const fn = modelDefinition.function;
      const meta = toolMeta(fn.name);
      return {
        definition: {
          name: fn.name,
          description: fn.description,
          parameters: strictSchema(fn.parameters),
          effects: meta.effects,
          risk: meta.risk,
        },
        modelDefinition,
        handler: async (args, context) => dispatcher.execute({ name: fn.name, args }, context),
        project: (result) => result,
        policyHint: (args) => policyHint(fn.name, args),
        approvalMode: meta.approvalMode || "none",
        approvalTask,
      };
    });
}
