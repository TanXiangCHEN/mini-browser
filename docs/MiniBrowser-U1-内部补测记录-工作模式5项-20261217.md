# MiniBrowser U1 内部补测记录（工作模式开启口径 · 5 项）

> 日期：2026-12-17 · 被测构建：`0.1.217`（`MiniBrowser-0.1.217-Portable-U4.zip`）
> 性质：**内部补测**，用于在 5 名真人首次使用验收（U1）之前，按“工作模式开启”口径预检
> Task 8 Step 5 的五项任务。**不替代 U1 真人验收**，尤其不替代首次使用体验与 5 人通过率结论。

> **入库说明（2026-12-17）**：本记录已收入仓库 `docs/`；自动预检脚本已收入
> `scripts/verify-u1-internal.mjs`（`npm run u1:internal:check`），被测模块根目录默认解析
> `release/win-unpacked/resources/app`，可用环境变量 `MB_U1_APP` 显式指向解压包的
> `resources/app`，不存在打包产物时回落到仓库源码树。入库时已在本工作区 0.1.215 打包产物
> 与源码树分别复跑，均为 **7/7 PASS**（Node 24）。

## 1. 本轮自动补测结果（已执行，逻辑层）

- 命令：`node --test verify-u1-internal.mjs`（入库后：`node --test scripts/verify-u1-internal.mjs` 或 `npm run u1:internal:check`）
- 结果：**7/7 PASS**（直接导入 0.1.217 包内真实模块：`flags/manager.mjs`、`cli/gate.mjs`、`work/policy.mjs`、`work/approval.mjs`、`work/run-store.mjs`、`work/contracts.mjs`、`aichat/request-shape.mjs`、`app/skin(s)`、`app/work-mode-model.cjs`、`app/search-model.cjs`）
- 运行环境：Node 22，独立临时目录；未启动真实 GUI，未调用模型，未访问用户真实 profile 或真实文件。

| 任务 | 自动预检内容 | 结果 |
| --- | --- | --- |
| 1 首次启动 + 主题 | 默认 flags 全关；内部 env 仅开 `agent.workRuntimeV2` 时其余 3 个保持关；同 profile 重启 installId 稳定；29 套主题（28 显式键 + 隐式 default）可加载 | PASS ×2 |
| 2 搜索本机资料 | 本地搜索索引构建、中文关键词命中、命中位置范围、空查询排序（书签优先） | PASS |
| 3 对当前网页提问 | `ai.pageContext` 默认 rollout 100（开启）；`buildChatRequest` 原样透传含页面上下文的 system 消息与用户问题 | PASS |
| 4 打开工作区找回上次任务 | run-store 写入带 workspaceRoot/目标的运行；新 store 跨“重启”按 convId 列出并读回目标与工作区；活动运行重启后标记 `interrupted` / `PROCESS_RESTART`，不继续静默执行；`projectWorkState` 映射为终态且不可停止 | PASS |
| 5 批准一次写操作 | 只读沙箱写入 → `deny / READ_ONLY_WRITE`；工作区写入 → `confirm / WRITE_CONFIRM`；真实 `cliGate` + `workApproval`：入 pending 前不执行 → 批准后执行 1 次 → 拒绝后 0 次；审批模块无 `confirm` 自批入口；审批卡投影显示为写入动作 | PASS ×2 |

> 自动预检的边界：只验证逻辑与安全语义，**不能**证明界面按钮可发现、文案可理解、模型回答正确或首次使用无卡点，这些必须由下面的内部人工环节确认。

## 2. 内部人工补测口径（需 1 名内部测试者 + 1 名记录者）

### 2.1 启动与隔离

- 解压 `MiniBrowser-0.1.217-Portable-U4.zip` 到独立测试目录（不要装到/覆盖用户正式目录）。
- 使用专用 `--user-data-dir`，不动 `%APPDATA%\omnibox-queryparser`：

```powershell
$env:OMNIBOX_FLAG_AGENT_WORKRUNTIMEV2 = "1"
# 其余三个保持默认关闭：nativeSandbox / desktopSemanticTools / reasoningControls
& ".\omnibox-queryparser.exe" --user-data-dir="<测试目录>\UserData-U1-Internal"
```

- 本轮开关口径：**只开 `agent.workRuntimeV2`**（控制面 V2），`agent.nativeSandbox`、`agent.desktopSemanticTools`、`agent.reasoningControls` 保持关闭（进程走受控模式，不涉及 AppContainer 原生宿主前提）。若后续需覆盖原生沙箱/语义桌面，另开一轮并单独记录。

### 2.2 五项人工检查步骤与预期

| 项 | 操作步骤 | 预期（观察点） | 记录 |
| --- | --- | --- | --- |
| 1 首次启动 + 浅色深色/整页主题 | 干净 `UserData-U1-Internal` 启动；打开设置 → 外观，切换浅色/深色；切换至少 3 套整页主题（如 原版/AURORA、Bento、星轨观测站）；重启同 profile 再看 | 首次启动正常首屏；浅色/深色与整页主题立即生效；重启后保持；工作模式面板显示 V2 控制面（非 legacy 降级说明） | 是否 PASS / 卡点原话 / 截图 |
| 2 搜索本机资料 | 先添加一个带独特关键词的本机书签或本地资料（如“内部补测-本机资料-20261217”）；在搜索/地址栏输入关键词 | 出现本地结果并排在前部，命中可定位，Enter 可打开；过程中不联网也可工作 | 同上 |
| 3 对当前网页提问 | 打开任意测试网页（建议本地 HTML 文件），打开 AI 侧栏，问“总结当前页面要点/这个页面讲了什么” | 回答能引用当前页标题或内容，而不是要求手动粘贴；页面上下文开关开启时不报权限/配置错误 | 同上（记录是否依赖外部模型配置） |
| 4 打开工作区找回上次任务 | 在测试工作区目录新建普通文件；启动一次工作模式任务（如只读分析或“列出工作区文件并给建议”）；关闭浏览器；用同一 `UserData-U1-Internal` 重启；打开工作区/工作模式面板 | 上次任务可见，目标与状态正确回显；若关闭时任务是运行中，重启后应显示已中断/被拦截（不自动继续任何写操作），可查看或重新发起 | 同上 |
| 5 批准一次写操作 | 将任务配置为可写工作区、审批“每次都确认”；让工作模式写入测试工作区内的临时文件 `u1-internal-write-test.txt`；观察确认卡：不点批准时检查文件不存在 → 点批准后检查写入成功；再重复一次并点拒绝 | 确认卡显示工具/操作与影响；批准前不落盘；批准后执行恰好一次；拒绝后不落盘且任务以拒绝/停止结束；全程模型不能自行确认 | 同上（附文件是否存在的核对结果） |

### 2.3 执行记录表（现场填写）

| 项 | 结果（PASS/FAIL） | 观察/卡点原话 | 截图或录屏 | 缺陷编号 |
| --- | --- | --- | --- | --- |
| 1 首次启动 + 主题 | | | | |
| 2 搜索本机资料 | | | | |
| 3 对当前网页提问 | | | | |
| 4 找回上次任务 | | | | |
| 5 批准一次写操作 | | | | |

补充记录：测试者编号 I1、时间、机器/系统版本、显示缩放、是否联网、模型配置（是否外部 API）、开关状态（仅 workRuntimeV2=1）。

## 3. 判定与后续

- 内部补测通过线（建议）：5 项人工全部 PASS，且无“批准前落盘 / 模型自批 / 拒绝后仍执行 / 重启后静默继续写”等安全问题；发现任一安全问题立即记缺陷，修复后重跑本文件 §1 与对应人工项。
- 内部补测通过后，再进入 U1 正式 5 人首次使用测试；正式测试按默认发布配置（开关全关）另测一轮，或经确认在测试记录中注明所用 flag，不把两轮结果混记。
- 测试结束只清理 `<测试目录>\UserData-U1-Internal` 与测试工作区临时文件，不触碰用户正式数据目录。

## 4. 本轮产物

- 自动预检脚本：`scripts/verify-u1-internal.mjs`（7 项，Node 22+，可复跑；`npm run u1:internal:check`）
- 本记录：`MiniBrowser-U1-内部补测记录-工作模式5项-20261217.md`（仓库路径 `docs/`）
- 被测包：`MiniBrowser-0.1.217-Portable-U4.zip`（sha256 `bde64c42175d9aafce2baa70946d39321926d53cccb4a37546f662c7e26828d4`）

## 5. 入库复核（2026-12-17 · 本工作区）

- 入库文件：`scripts/verify-u1-internal.mjs`（原稿 `extracted/MiniBrowser-0.1.212-Portable/resources/app` 写死路径改为三级解析：`MB_U1_APP` → `release/win-unpacked/resources/app` → 仓库根）、`docs/MiniBrowser-U1-内部补测记录-工作模式5项-20261217.md`、`package.json` 新增 `u1:internal:check` 脚本。
- 复跑结果：0.1.215 打包产物（`release/win-unpacked/resources/app`）**7/7 PASS**；`MB_U1_APP=.` 源码树 **7/7 PASS**（Node 24）。
- 差异说明：本工作区 `release/` 当前最新为 `0.1.215`（buildSeq 215），未包含 `MiniBrowser-0.1.217-Portable-U4.zip`；上文 §1/§4 的 0.1.217 与 sha256 为原测试记录留存，待该 zip 放入 `release/` 后可用 `MB_U1_APP=<解压目录>/resources/app npm run u1:internal:check` 复核。

### 5.1 2026-12-19 补记（交接包合入）

- 交接包 `browser/`（0.1.217 浏览器树）已重打包为 `release/MiniBrowser-0.1.217-Portable-U4.zip`（2586 条目，sha256 `cc40746c1adb83fc8a3383aa76ea1ea0c1da8ed475f8df406d49e6d4d98f655f`；由解压树重新压缩，**非原始 zip 字节**，原记录 `bde64c42…` 保留作溯源）。
- 工作区已合入 U7/U6/U5/U3 改动并整合构建 **0.1.218**；`scripts/verify-u1-internal.mjs` 对 0.1.218 `release/win-unpacked/resources/app` 与源码树均 **7/7 PASS**。§2 的 5 项人工补测与 U1 正式真人验收仍未执行（0/5）。
