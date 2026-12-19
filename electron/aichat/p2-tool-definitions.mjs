/** P2 code-workspace tool schemas. These are separate from the frozen P1 catalog. */

export const P2_WORKSPACE_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "workspace_glob",
      description: "按 glob 在工作区列文件；只读，返回相对路径",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "例如 src/**/*.ts" },
          maxResults: { type: "number", description: "最多 200 条" },
        },
        required: ["pattern"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "workspace_grep",
      description: "在工作区文本文件里检索；只读，返回路径、行、列和短上下文",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "字面或正则检索词" },
          mode: { type: "string", enum: ["literal", "regex"] },
          glob: { type: "string", description: "可选文件过滤 glob" },
          contextLines: { type: "number", description: "前后上下文行，0~3" },
          maxResults: { type: "number", description: "最多 120 条" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "workspace_read_lines",
      description: "按行读取工作区文本文件；返回行号、续读位置和截断状态",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区相对路径" },
          startLine: { type: "number", description: "从 1 开始" },
          maxLines: { type: "number", description: "最多 400 行" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "workspace_tree",
      description: "列出工作区某目录的有限文件树；只读",
      parameters: {
        type: "object",
        properties: {
          dir: { type: "string", description: "工作区相对目录，留空为根" },
          depth: { type: "number", description: "目录深度，1~12" },
          maxEntries: { type: "number", description: "最多 300 项" },
        },
        additionalProperties: false,
      },
    },
  },
];

export const P2_PATCH_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "workspace_apply_patch",
      description: "提交多文件统一补丁预览；写入必须由用户在现有确认卡批准",
      parameters: {
        type: "object",
        properties: {
          patch: { type: "string", description: "标准多文件 unified diff" },
        },
        required: ["patch"],
        additionalProperties: false,
      },
    },
  },
];

export const P2_PROCESS_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "verification_run",
      description: "运行项目验证命令；优先使用 package.json 的 typecheck/test/lint",
      parameters: {
        type: "object",
        properties: {
          scripts: {
            type: "array",
            items: { type: "string" },
            description: "可选 package.json script 名单",
          },
          commands: {
            type: "array",
            items: {
              type: "object",
              properties: {
                command: { type: "string" },
                args: { type: "array", items: { type: "string" } },
              },
              required: ["command", "args"],
              additionalProperties: false,
            },
            description: "可选显式 argv 命令，最多 8 条",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "process_run",
      description: "在工作区受控执行 argv 命令；不是系统级沙箱，执行前需确认",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "PATH 或工作区工具中的可执行名" },
          args: {
            type: "array",
            items: { type: "string" },
            description: "参数数组，不传 shell 字符串",
          },
          cwd: { type: "string", description: "工作区相对目录" },
          timeoutMs: { type: "number", description: "最长 10 分钟" },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "process_output",
      description: "按偏移读取受控进程输出；长输出不重复灌入上下文",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "process_stop",
      description: "停止指定受控进程树",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
];

export const P2_TOOL_DEFS = [
  ...P2_WORKSPACE_TOOL_DEFS,
  ...P2_PATCH_TOOL_DEFS,
  ...P2_PROCESS_TOOL_DEFS,
];

export function selectP2ToolDefinitions({ flags = {}, workspaceReady = false, groups = [] } = {}) {
  const available = new Set(groups);
  const out = [];
  if (flags.workspaceToolsV2 === true && workspaceReady && available.has("workspace")) {
    out.push(...P2_WORKSPACE_TOOL_DEFS);
  }
  if (flags.patchTransactionsV2 === true && workspaceReady && available.has("patch")) {
    out.push(...P2_PATCH_TOOL_DEFS);
  }
  if (flags.processTools === true && workspaceReady && available.has("process")) {
    out.push(...P2_PROCESS_TOOL_DEFS);
  }
  return out;
}
