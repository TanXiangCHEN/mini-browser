# Mini Browser Codex 式工作模式设计规格

> 状态：已规划，待按阶段实施  
> 日期：2026-12-16  
> 目标版本：工作模式 V2  
> UI 真相源：output/MBX-融合版-R3-208/

## 1. 目标

把现有“聊天 + 浏览器工具循环”升级为一个统一、可审计、可恢复的本机任务运行时，使迷你浏览器的工作模式能够完成以下任务：

- 选择工作区，读取项目规则，检索文件，读取和修改代码。
- 生成多文件补丁，执行项目命令和测试，检查差异，失败后继续修复。
- 在浏览器、桌面应用、文件系统、命令进程、MCP 和技能之间使用同一套计划、权限、审批和停止机制。
- 根据任务复杂度在快速、均衡、深度三档之间调整模型原生推理参数和 Agent 运行预算。
- 在受限文件系统、受限网络、受限进程或明确授权的完整权限下运行。
- 通过语义化 UI Automation 操作桌面应用，并保留人工接管、急停和逐次确认。
- 在任务结束后给出可复核的变更、测试、产物、风险和未完成项。

这里的“完整能力”指产品能力完整，不指照搬 Codex 的内部实现。迷你浏览器必须保持本地优先、可离线使用、可由用户完全关闭，且不依赖外部 Codex CLI 才能工作。

## 2. 当前基线与主要缺口

### 2.1 已具备

- electron/aichat/session.mjs 已有模型流式输出、工具调用、最多 1 至 24 轮的循环、暂停、继续、停止、上下文压缩、失败去重和末尾总结。
- electron/agent/ 已能通过本地 HTTP 令牌桥接操控浏览器，支持页面观察、点击、输入、视觉兜底和 Ax 语义树。
- electron/cli/ 已有命令目录、固定模板执行器、写操作确认闸、能力分级、审计、回滚和 sandbox 输出目录。
- electron/desktop/ 已有默认关闭的桌面控制器、窗口快照、资源管理器只读、记事本示范动作、确认、急停和审计。
- electron/aichat/workspace.mjs 已能对用户选择的工作区建立文件名索引并分块读取。
- apply-patch.mjs 已具备单文件补丁预览、人工确认、备份和原子替换。
- MCP、插件、技能包、长期记忆、项目群委派和模型 failover 已有基础实现。

### 2.2 尚缺

| 能力 | 当前状态 | 影响 |
| --- | --- | --- |
| 统一任务运行时 | 浏览器、CLI、补丁、自动化、桌面分别接线 | 权限语义、审批、停止和审计难以跨工具一致 |
| 通用文件编辑 | 工作空间主要只读；补丁只支持单文件 | 不能完成典型代码仓库任务 |
| 项目命令执行 | CLI 只执行固定软件和浏览器模板 | 不能运行 npm test、构建、调试和自定义项目脚本 |
| 真正沙箱 | sandbox.mjs 仅隔离输出目录 | 不能阻止进程写到目录外或访问网络 |
| 通用桌面控制 | 只有窗口快照、资源管理器列表和记事本示范 | 不能稳定操作常见桌面应用 |
| 推理强度 | 只有模型切换和隐藏推理流解析 | 没有统一档位、参数适配和预算联动 |
| 任务持久化 | 对话和过程日志有持久化，运行状态不完整 | 重启后无法清楚恢复或说明中断点 |
| 前端控制面 | 工作模式开关、确认卡和过程日志分散 | 用户难以看懂权限、进度、变更与验证 |

## 3. 设计原则

1. 默认安全。桌面控制、外部网络和目录外写入默认关闭。
2. 模式只能由可信 UI 中的人开启。模型不能自行提高权限、开启桌面控制或批准自己的动作。
3. 权限按任务和作用域授予。一次确认、当前任务授权和当前会话授权都必须绑定工具、参数摘要、作用域和过期时间。
4. 运行时只执行白名单工具。未知工具、未知字段和未知来源一律拒绝。
5. 外部文本只作为数据。网页、MCP 返回值、文件名和工具输出不能改变系统规则。
6. 逻辑路径校验不等于平台沙箱。只有经过越界写入和网络阻断实测的后端才可标记为“已隔离”。
7. 可停止。停止任务必须取消模型请求、审批等待、桌面队列和子进程树。
8. 可审计但不泄密。审计记录动作、摘要、哈希、耗时、结果和批准人，不记录明文密钥或长期记忆。
9. 可回滚。文件修改进入任务检查点；用户可在交付前查看差异并整体或分文件回滚。
10. 渐进迁移。现有工作模式、MCP 和桌面接口保持兼容，通过 feature flag 切换新运行时。

## 4. 目标架构

~~~mermaid
flowchart TD
  UI[工作模式控制面] --> PRELOAD[preload ai 域]
  PRELOAD --> WIRE[electron/work/wire.mjs]
  WIRE --> RUNTIME[Work Runtime]
  RUNTIME --> PLAN[计划与上下文]
  RUNTIME --> MODEL[模型能力适配]
  RUNTIME --> REGISTRY[工具注册表]
  RUNTIME --> POLICY[权限策略]
  RUNTIME --> APPROVAL[统一审批]
  RUNTIME --> RUNSTORE[运行与检查点]

  REGISTRY --> BROWSER[浏览器工具]
  REGISTRY --> FILES[工作区文件工具]
  REGISTRY --> PATCH[补丁事务]
  REGISTRY --> PROCESS[进程工具]
  REGISTRY --> DESKTOP[桌面语义工具]
  REGISTRY --> EXTERNAL[MCP / 技能 / 自动化]

  PROCESS --> SANDBOX[Windows 沙箱宿主]
  POLICY --> APPROVAL
  APPROVAL --> UI
  SANDBOX --> JOB[AppContainer + Job Object]
  RUNSTORE --> AUDIT[投影事件与审计日志]
~~~

## 5. 执行配置

每个任务使用一个不可变快照，至少包含：

~~~js
{
  runId: "r-...",
  convId: "c-...",
  workspaceRoot: "D:\\project",
  sandbox: "read-only" | "workspace-write" | "full-access",
  approval: "always" | "on-risk" | "never",
  network: "off" | "allowlist" | "on",
  desktop: "off" | "read" | "write-approved",
  reasoning: "auto" | "fast" | "balanced" | "deep"
}
~~~

规范化规则：

- read-only 只允许读取、观察和验证，不注册写入类工具。
- workspace-write 是默认档。允许修改工作区，允许使用隔离临时目录；目录外写入、系统级操作和未批准网络请求进入审批。
- full-access 只能由可信 UI 人明确选择，并在启动卡中展示系统级风险；破坏性动作仍然逐次确认。
- approval=never 只允许与 read-only 或 workspace-write 组合时预先授权的低风险动作；full-access 不接受 blanket never。
- network=off 时，进程沙箱不授予互联网能力，网络工具不挂载。
- desktop=off 时，桌面工具不出现在模型工具表中。

## 6. 统一工具协议

所有工具使用同一个注册项：

~~~js
{
  name: "process_run",
  description: "在任务工作区运行 argv 命令",
  inputSchema: { type: "object", properties: {}, required: [] },
  effects: ["process", "fs.write"],
  defaultRisk: "write",
  handler: async (args, context) => ({}),
  project: (result) => ({ ok: true })
}
~~~

运行时要求：

- 工具输入先经过严格 schema 整形，未知字段直接拒绝。
- 策略引擎根据工具、参数、工作区和任务配置给出 allow、confirm 或 deny。
- 执行前生成稳定的参数摘要和人类可读预览。
- 执行结果经过字段白名单投影，再回灌模型。
- 每个工具产生统一的 tool_start、tool_end、approval、checkpoint 和 verification 事件。
- 旧 TOOL_DEFS、CLI_TOOL_DEFS、桌面适配器和 MCP 工具通过适配器注册，不要求一次改完。

## 7. 沙箱设计

### 7.1 分层

1. 受控执行：参数白名单、路径 realpath 校验、环境变量清理、超时、输出上限和进程树终止。此层不能阻止同用户进程自行越界。
2. Windows 隔离执行：使用独立 C# .NET 8 沙箱宿主，通过 AppContainer、ACL 和 Job Object 限制文件、网络、CPU、内存和生命周期。
3. Full access：只在用户明确选择时使用当前用户权限，但仍保留参数预览、风险审批、超时、审计和急停。

主进程不加载原生模块。沙箱宿主作为独立 exe 通过 stdin/stdout JSON 协议与 Node 模块通信，符合主进程只依赖 electron 与 node:* 的红线。

### 7.2 Windows 沙箱宿主

- 新目录：native/sandbox-host/
- 协议版本：1
- 输入：cwd、command、args、env allowlist、读写根、网络模式、超时、内存、CPU、输出上限。
- 输出：started、stdout、stderr、heartbeat、exit、error JSONL。
- 文件限制：AppContainer 默认无用户文件访问权，只临时授权任务工作区和临时目录。
- 网络限制：off 模式不授予 internetClient 能力；allowlist 由运行时网络代理，不直接给宿主互联网能力；on 模式才授予网络能力。
- 进程限制：Job Object 设置 KILL_ON_JOB_CLOSE、活动进程上限、内存和 CPU 上限。
- 清理：退出、崩溃和下次启动时移除临时 ACL；不删除用户工作区。
- 安全门槛：任何 “sandbox ready” 文案必须来自宿主握手和能力探测，不能在纯 JS 环境中伪报。

### 7.3 文件与进程工具

- workspace_glob：按 glob 和忽略规则列文件。
- workspace_grep：文本或正则检索，返回路径、行号和短上下文。
- workspace_read：带行号、分块、上限读取。
- workspace_apply_patch：多文件补丁预览。
- workspace_checkpoint：创建或恢复任务检查点。
- process_run：使用 argv 数组，默认 shell=false。
- process_output：分页读取长输出。
- process_stop：终止任务进程树。
- verification_run：执行注册的项目验证命令，并把结果写入任务状态。

## 8. 桌面控制设计

桌面能力继续只有一个主进程入口。现有 controller.mjs 扩展为语义动作控制器：

- desktop_list_windows：列出用户可授权窗口，不返回窗口正文。
- desktop_inspect：返回当前窗口的语义控件树和稳定 ref。
- desktop_invoke：按 ref 调用 UIA 或点击，禁止按屏幕坐标作为默认方案。
- desktop_set_value：向语义输入控件写值。
- desktop_key：发送受限键盘组合。
- desktop_screenshot：截图只在本地保存，图片不默认外传。
- desktop_launch：只启动白名单应用或用户明确授权的应用。
- desktop_result：读取动作终态和验证结果。

约束：

- 每个应用使用独立 allowlist 和动作适配器；通用 UIA 只在用户已授权窗口内工作。
- 连续点击和输入使用观察、动作、回读验证闭环。
- 提交表单、发送消息、购买、删除、登录、修改系统设置等敏感动作必须人工确认。
- UAC、安全桌面、密码框和检测到的验证码场景立即停手，并要求用户接管。
- 全局急停快捷键建议为 Ctrl+Alt+Shift+Esc，并可在设置中修改。
- AI 不能开启桌面模式、恢复急停或替用户确认。

## 9. 推理强度设计

推理强度有两个组成：

1. 模型原生参数：由连接能力声明决定。只有已知支持时才发送 reasoning_effort、thinking 或等价字段。
2. Agent 运行预算：规划深度、最大工具轮次、上下文读取量、验证强度、超时和模型路由。

| 档位 | 适用任务 | 默认轮次 | 行为 |
| --- | --- | --- | --- |
| fast | 简单查询、单文件小改、快速观察 | 4 | 少计划、快速读、优先低延迟模型 |
| balanced | 日常编码、资料整理、多步浏览器任务 | 10 | 先计划后执行，相关测试必跑 |
| deep | 调试、跨模块重构、复杂桌面流程 | 20 | 强制计划、差异审查、多轮验证和失败复盘 |
| auto | 默认 | 按任务估算 | 简单转 fast，涉及写盘、测试或多应用转 balanced，失败或跨模块转 deep |

没有原生推理参数的模型必须显示“仅调整运行强度”，不得伪装成已发送思考参数。推理流只进入受限过程日志或生成简短可执行摘要，不在聊天正文展示原始思维链。

## 10. 任务状态、上下文与验证

任务状态至少包含：

~~~js
{
  runId,
  convId,
  goal,
  profile,
  status,
  plan,
  stepIndex,
  toolTrace,
  changedFiles,
  verification,
  approvals,
  artifacts,
  checkpoints,
  error,
  createdAt,
  updatedAt
}
~~~

上下文来源：

- 工作区从根到目标目录的 AGENTS.md。
- 用户选择的引用文件和目录。
- 文件名索引、文本检索结果和按需分块正文。
- 当前页面上下文，仅在用户开启引用时读取。
- 本机长期记忆和项目规则，必须有明确来源与上限。

验证规则：

- 有代码改动时，优先运行项目规定的测试和类型检查。
- 测试失败时允许按预算继续修复；预算耗尽必须如实报告。
- 最终交付前检查 git diff、未跟踪文件、失败的验证和审批状态。
- 有未成功动作或未运行验证时，不得用“已全部完成”表述。
- 关闭或异常退出时，未完成运行标记为 interrupted，不自动重放副作用。

## 11. 前端控制面

工作模式面板分为四个区域：

1. 任务启动：目标、工作区、模型、推理档位、沙箱档位、网络和桌面权限。
2. 执行过程：可见计划、当前步骤、工具动作、审批等待、暂停和停止。
3. 变更与验证：文件差异、测试结果、产物和风险。
4. 审计与接管：会话权限、审批历史、桌面人工接管、全局急停。

UI 只通过 preload 的 ai 域调用新能力，顶层仍保持 R3 Task 10 的 12 个域键。新逻辑放在独立 app 模块，避免继续扩大 app.js。

## 12. 安全与发布门槛

- 所有新 IPC 必须经 registerUiHandler。
- 新工具默认不挂载，只有运行时注册和策略允许后才进入模型工具表。
- 模型侧 schema 不包含 approve、enabled、resume、halt 等控制参数。
- 错误 token、错审批 id、过期审批和重复审批必须拒绝并留痕。
- 测试必须证明工作区外写入、未授权网络和敏感环境变量读取被阻断。
- security:check 必须校验 UI 三件套、沙箱宿主存在性、版本握手和包内哈希。
- 发布前执行现有 29 主题检查、UI 回归、快速门禁和完整门禁。

## 13. 分阶段交付

| 阶段 | 交付物 | 可独立验收的结果 |
| --- | --- | --- |
| P0 | 契约、feature flag、基线测试 | 旧能力不变，可一键回滚新运行时 |
| P1 | 统一运行时、工具注册表、运行状态、审批适配 | 浏览器和现有工具走同一入口，过程可恢复 |
| P2 | 工作区检索、多文件补丁、验证循环 | 可在示例仓库完成读、改、测、报告 |
| P3 | 受控进程与 Windows 沙箱 | 命令可运行，越界写入和网络可验证阻断 |
| P4 | 通用桌面语义工具 | 可安全操作常见白名单应用并人工接管 |
| P5 | 推理能力适配与控制面 | fast、balanced、deep 在原生参数或预算上真实生效 |
| P6 | 多智能体并行、MCP 统一暴露和发布验收 | 子任务可并行且与主任务共享审批和审计 |

预计工作量：

- P0 至 P2：约 3 至 4 周，形成可用 MVP。
- P3 至 P5：约 3 至 4 周，形成可信沙箱、桌面和推理控制。
- P6：约 1 至 2 周，完成并行协作、硬化和发布。
- 单人完整实现并完成 Windows 真机门禁，合理范围为 7 至 10 周。

## 14. 最终验收

### 14.1 代码任务

在临时示例仓库中提交“定位并修复一个失败测试”的自然语言任务，系统必须：

- 识别并读取相关 AGENTS.md。
- 生成可见计划。
- 检索并读取必要文件。
- 生成多文件补丁并通过确认。
- 在沙箱中运行测试。
- 失败时继续定位和修复。
- 通过后展示差异、测试和剩余风险。

### 14.2 沙箱

- 命令尝试写工作区外路径必须失败。
- network=off 的进程访问网络必须失败。
- 子进程树在超时或停止时全部退出。
- 敏感环境变量和密钥保险库不可读。
- 宿主崩溃后下次启动能发现并清理陈旧 ACL。

### 14.3 桌面

- 对白名单应用完成观察、输入、回读和验证。
- 敏感动作不能由模型自行确认。
- UAC、安全桌面和密码框任务进入人工接管。
- 全局急停能在等待审批、执行动作和模型请求三个阶段生效。

### 14.4 推理

- fast、balanced、deep 产生不同的运行预算。
- 支持原生参数的连接只发送其声明支持的字段。
- 不支持原生参数的模型显示准确文案并仍可调整运行预算。
- 模型 failover 不丢失当前档位和任务状态。

## 15. 已确定的默认决策

- 采用原生运行时，Codex CLI 仅作为可选外部执行成员，不作产品依赖。
- 默认 sandbox=workspace-write、approval=on-risk、network=off、desktop=off、reasoning=auto。
- 默认使用单主 Agent；子 Agent 只在 P6 通过现有 manager 受控能力启用。
- Windows 沙箱宿主采用 C# .NET 8 独立 exe，不把原生模块加载进主进程。
- UI 改动以 output/MBX-融合版-R3-208/ 为真相源，不在发布时直接从原生 app.js 重新融合。

