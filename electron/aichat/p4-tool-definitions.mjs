/** Frozen P4 semantic desktop tool schemas. */

export const P4_DESKTOP_READ_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "desktop_list_windows",
      description: "列出白名单应用的桌面窗口；返回每运行有效的窗口引用",
      parameters: {
        type: "object",
        properties: { appIds: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "desktop_inspect",
      description: "检查窗口的语义控件树；返回每运行有效的元素引用",
      parameters: {
        type: "object",
        properties: { windowId: { type: "string" }, maxNodes: { type: "number" } },
        required: ["windowId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "desktop_screenshot",
      description: "截取白名单窗口截图；只返回产物 id",
      parameters: {
        type: "object",
        properties: { windowId: { type: "string" } },
        required: ["windowId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "desktop_result",
      description: "读取一个桌面动作的终态",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
];

export const P4_DESKTOP_WRITE_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "desktop_invoke",
      description: "调用窗口中的受控元素；写操作需用户确认并回读验证",
      parameters: {
        type: "object",
        properties: { windowId: { type: "string" }, ref: { type: "string" } },
        required: ["windowId", "ref"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "desktop_set_value",
      description: "设置 value-safe 控件的值；写后必须回读一致",
      parameters: {
        type: "object",
        properties: {
          windowId: { type: "string" },
          ref: { type: "string" },
          value: { type: "string" },
        },
        required: ["windowId", "ref", "value"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "desktop_key",
      description: "向白名单应用发送 profile 允许的快捷键",
      parameters: {
        type: "object",
        properties: {
          windowId: { type: "string" },
          keys: { type: "array", items: { type: "string" } },
        },
        required: ["windowId", "keys"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "desktop_launch",
      description: "启动 profile 白名单中的桌面应用",
      parameters: {
        type: "object",
        properties: { appId: { type: "string" } },
        required: ["appId"],
        additionalProperties: false,
      },
    },
  },
];

export const P4_TOOL_DEFS = [...P4_DESKTOP_READ_TOOL_DEFS, ...P4_DESKTOP_WRITE_TOOL_DEFS];

export const P4_WRITE_TOOL_NAMES = new Set(
  P4_DESKTOP_WRITE_TOOL_DEFS.map((item) => item.function.name),
);
export const P4_TOOL_NAMES = new Set(P4_TOOL_DEFS.map((item) => item.function.name));

export function selectP4ToolDefinitions({ enabled = false, desktop = "off" } = {}) {
  if (!enabled || !["read", "write-approved"].includes(desktop)) return [];
  return desktop === "write-approved" ? P4_TOOL_DEFS.slice() : P4_DESKTOP_READ_TOOL_DEFS.slice();
}

export function projectP4TraceArguments(name, args = {}) {
  if (!P4_TOOL_NAMES.has(name)) return null;
  if (name === "desktop_list_windows") {
    return {
      tool: name,
      appCount: Array.isArray(args.appIds) ? Math.min(args.appIds.length, 2) : 0,
    };
  }
  if (name === "desktop_set_value") {
    return {
      tool: name,
      windowId: String(args.windowId || "").slice(0, 80),
      ref: String(args.ref || "").slice(0, 80),
      valueChars: String(args.value ?? "").length,
    };
  }
  if (name === "desktop_key") {
    return {
      tool: name,
      windowId: String(args.windowId || "").slice(0, 80),
      keyCount: Array.isArray(args.keys) ? Math.min(args.keys.length, 4) : 0,
    };
  }
  return {
    tool: name,
    windowId: String(args.windowId || "").slice(0, 80),
    ref: String(args.ref || "").slice(0, 80),
    appId: String(args.appId || "").slice(0, 40),
    id: String(args.id || "").slice(0, 80),
  };
}
