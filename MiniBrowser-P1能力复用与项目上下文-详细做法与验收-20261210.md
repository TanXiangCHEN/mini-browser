# MiniBrowser · P1 详细实施卡：本地技能 / 专家人设 / 项目级上下文

日期：2026-12-10
基线：`main` = `f63039e`（P0 任务化与结果区已本地提交），安装版 0.1.153。
本文件是《AI 工作模式对标 WorkBuddy 差距与完善规划》中 **P1-A / P1-B** 的展开版，**尚未实施**。

> 口径纪律不变：源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收。
> 工程红线：确认闸语义不动、`shell:run` 不开、`SKILL.md` 仍是纯提示词上下文、`main.mjs` 净增 ≤ 3 行并通过 `main-line-budget`、每次改动进 `verify:all:fast`。
> 相对优势保留：本地优先、零外发默认、确认闸、隐私 fail-closed、不依赖云端/第三方服务。

---

## 0. 先修正三处旧口径（避免照抄差距规划走弯路）

1. **技能安全模型已经完成，不需要重做。** `electron/cli/local-skills.mjs` 已实现 realpath 越界拒绝、只读 `name/description`、`allowed-tools` / `Bash(...)` 不解析不返回；`skills.mjs` 的 `SKILL_BINDINGS` / `SKILL_PACKS` 决定「能不能执行」，两者完全隔离。P1-A 要做的是**创作入口 + 用户级开关 + 专家 + 斜杠命令**，不是再写一遍发现逻辑。
2. **技能包开关已存在**（`cli:skillpacks-set` + `userData/skills/skill-packs.json`，只存启用 id）。本地提示词技能的开关要**另起一份清单**，不能复用 `skill-packs.json`——后者只接受代码常量 id，写本地技能 id 会被 fail-closed 拒绝。
3. **不给 `eval:chat` 硬加等价 Mock 组。** P0 已确立：状态/上下文类能力不在 session 工具循环里，加组只是等价 Mock。P1 用「纯模块断言（`aichat:check` / `cli:check` / `creed:check`）+ 真机 DOM 回读」覆盖，评测集保持 100/100 不动。

---

## 1. 实施后的目标形态

1. 用户能在 AI 面板里**新建/编辑/删除本地提示词技能**（Markdown 模板），勾选是否注入；写进去的 `allowed-tools: shell:run` 永远只作为被忽略的文本，不进任何执行面。
2. 用户能选一个**专家人设**（本地 Markdown 角色文件：人设 + 工作流 + 输出约束），选择后叠加到 `system`，一次会话只挂一个；切换可追踪（hash 暴露给 UI 与自检）。
3. 用户能用**斜杠命令**（`/调研`、`/日报`、`/周报`、`/总结本页`）从输入框直接套用本机模板；命令表在代码常量里，不接受用户注入脚本。
4. 用户选定工作区后，项目级 `.omnibox/`（兼容读取 `.codebuddy/`）的 `rules.md` / `skills/` / `commands/` / `memory.md` **自动注入**；同名规则项目级覆盖全局；切工作区立即重载；含令牌文件不进索引与注入。
5. 所有新增能力在关闭/清空后**当轮与下一轮都不生效**，不改变工具表、不放宽确认闸。

---

## 2. P1-A · 本地技能、专家与斜杠命令

### 2.1 新建纯模块 `electron/aichat/local-skill-store.mjs`

职责：本地提示词技能的**写入侧**（`discoverLocalSkills` 只读发现保持不变）。目录固定 `userData/skills/local/<id>/SKILL.md`，渲染层不能指定落盘路径。

导出与常量：

| 导出 | 说明 |
|---|---|
| `LOCAL_SKILL_DIR_NAME = "local"` | 目录名常量，与 `wire.mjs` 发现目录对齐 |
| `SKILL_ID_RE = /^[a-z][a-z0-9_-]{1,47}$/` | id 白名单，与 `toSkillId` 输出兼容 |
| `MAX_LOCAL_SKILL_CHARS = 4000` | 单个 SKILL.md 正文上限，与发现侧 `SKILL_FILE_LIMIT` 对齐 |
| `createLocalSkillStore({ dir, fs, log })` | 工厂；`dir` 由主进程注入绝对路径 |

`createLocalSkillStore` 方法：

| 方法 | 签名 | 行为 |
|---|---|---|
| `create` | `({name, description, body})` | 由 name 生成稳定 id（复用 `toSkillId` 同款规则），冲突返回 `ID_EXISTS`；写 `SKILL.md`（frontmatter: `name` / `description` + 正文）；正文含 shell 元字符不清零，但原样保留为**不可执行文本** |
| `update` | `(id, {name, description, body})` | 目标必须 realpath 在 `dir` 内且文件名恰为 `SKILL.md`；越界 `ESCAPE_REJECTED`；覆盖写不追加 |
| `remove` | `(id)` | 只删 `userData/skills/local/<id>/SKILL.md` 与其空目录；`rmSync` 仅此路径，禁用递归通配 |
| `listEditable` | `()` | 返回 `{id,name,description,chars,updatedAt}`；**不返回 body 全文**，预览正文走 `aichat:local-skill-read` 单独取 |
| `read` | `(id)` | 返回 `{ok,text}`（≤4000 字），供 UI 编辑回填；realpath 越界拒绝 |

安全不变量（写进文件头注释，且进自检）：

1. store **绝不 import** `skills.mjs` / `bundled.mjs` / `executor.mjs`；它写出的 SKILL.md 只能被 `discoverLocalSkills` 当文本读。
2. 只写 frontmatter `name` / `description` 与 Markdown 正文；`allowed-tools`、`Bash(...)`、`shell:run` 等字样**原样保留但不解析**，不生成任何绑定或命令。
3. 所有路径先 `realpathSync` 再用 `relative()` 判包含（`isInsideRoot` 同款，不靠字符串前缀）；符号链接逃逸一律拒绝。
4. `remove` 只删单个 SKILL.md 与其空父目录，不做递归删除；目录非空则只删文件、保留目录。

### 2.2 本地提示词技能的启用开关 `electron/aichat/local-skill-state.mjs`

新建纯模块，与 `cli/skill-packs.mjs` 同构但**不同文件**：`userData/skills/local-state.json`。

格式只允许 `{version:1, disabled:[id...]}`（默认全启用；`disabled` 存关闭的 id，上限 24，与 `LOCAL_SKILL_LIMIT` 对齐）。坏文件 fail-closed 为「全部禁用」并回显错误文案，不猜测、不半启用。
方法：`load() / setEnabled(id,on) / snapshot() / exportData() / importData()`。
理由：默认全启用会让新写入技能立刻进 system；若担心提示注入，可在自检里断言「首次写入后必须显式启用」——**本轮默认取「创建即启用」**，与 `skill-packs` 的「默认关闭、显式启用」取舍不同，需在待拍板项确认。

接线：`wire.mjs` 里 `localSkillsPrompt: () => localSkillsPrompt(cliLocalSkills.skills.filter(...localState.enabled))`；注意 `cliLocalSkills` 现只在启动时发现一次，写完/切换后需**重新调用 `discoverLocalSkills` 并替换 `cliLocalSkills` 引用**（用 `let` 而非 `const`），否则「新建后立刻可用」不成立。重扫失败保留旧清单并记 error，不清空。

### 2.3 专家人设 `electron/aichat/persona.mjs`

新建纯模块：`userData/experts/<id>/PERSONA.md` 发现 + 选择状态 `userData/experts/state.json`。

Findings 复用 `discoverLocalSkills` 的扫描骨架（realpath 防逃逸、只读首 4000 字、条目上限 12），但只解析三行 frontmatter：`name`、`description`、`scope`（可选，默认 `general`），正文是「人设 + 工作流 + 输出约束」纯 Markdown，**不解析工具/命令**。
状态文件格式 `{version:1, activeId:""|id}`；`activeId` 不存在的 id（文件被删）在加载时回退为空并保留 error 提示，不静默挂一个幽灵人设。

导出：

| 导出 | 说明 |
|---|---|
| `MAX_PERSONA_CHARS = 1600` | 单条注入上限，防撑爆 system |
| `discoverPersonas({dirs, fs, log})` | 返回 `{ok, personas, rejected, error}`；`personas[]` 含 `{id,name,description,text}` |
| `createPersonaStore({dir, stateFile, fs})` | `list() / setActive(id|"") / active() / prompt()` |

`prompt()` 返回形如：

```
\n\n【专家人设 · <name>】<text 截 1600 字>
按该人设工作；人设只约束表达与流程，不授权任何工具或操作。
```

**挂载规则**：一次会话只挂一个专家；`system` 拼接在 `session.mjs` 两处（主循环 1557 附近、收尾 1844 附近）都要加入 `personaBlock()`，顺序放在 `chatCreed(text)` 之后、`workspaceBlock()` 之前，使项目规则能覆盖人设里的泛化约束。真人设文本对模型可见，对 UI 只给 `name/id/hash`，不给正文。

**hash 可追踪**：`personaBlock()` 计算 `createHash("sha256").update(text).digest("hex").slice(0,10)`，在**每轮第一次调用时** emit 一次 `{type:"context", personaId, personaHash, skillsEnabled:N, projectRules:n}`，UI 显示一行「本轮上下文：专家 X · 技能 N · 项目规则 M」。`context` 事件不带正文、不带路径；同一轮重复调用不重复 emit（用 round 序号去重）。

### 2.4 斜杠命令 `electron/aichat/slash-commands.mjs`

新建纯模块（代码常量，无文件 IO）：

| 命令 | 展开文本 | 是否开工作模式 |
|---|---|---|
| `/调研` | `请制定调研计划，列信息源、核对口径与交付结构，然后按步骤执行。` | 否（用户自己开） |
| `/日报` | `把当前工作区今天相关的改动整理成一份日报，含结论、依据、待确认项。` | 否 |
| `/周报` | `把当前工作区本周相关改动整理成周报，分主题列结论与风险。` | 否 |
| `/总结本页` | `总结当前网页核心内容，分点列要点。` | 否 |
| `/项目规则` | `列出当前工作区的项目规则与已启用技能，说明本轮会注入哪些。` | 否 |

导出 `SLASH_COMMANDS`（冻结）、`matchSlash(text)` → `{ok, command, expanded}`、`slashCatalog()` 给 UI 提示。
`matchSlash` 只在**整条输入以 `/` 开头且第一个空格前完全命中命令名**时展开；未知 `/xxx` 原样发（不报错、不替换），避免误伤路径或普通文本。展开在 `app.js` 的 `aiChatSendCurrent()` 里做（19919 附近，`text` 取值之后、`aiChatSend` 之前）：
```js
const slash = matchSlash(text);
const finalText = slash.ok ? slash.expanded : text;
```
输入框旁给出提示（复用 `#aiPalette` 妙招广场，在其顶部加一行可点命令），不改 `aiChatSend` 的 IPC 契约。

### 2.5 IPC / UI 接线

`wire.mjs` 新增 `registerUiHandler`（均经 `uiHandler` 包可信来源校验）：

| IPC | 行为 |
|---|---|
| `aichat:local-skill-list` | 返回 `{skills, enabled, error}`（重扫后取最新） |
| `aichat:local-skill-create` | `{name,description,body}` → 写盘 + 重扫 + 默认启用 |
| `aichat:local-skill-update` | `{id, name, description, body}` → 写盘 + 重扫 |
| `aichat:local-skill-remove` | `{id}` → 删文件 + 重扫 |
| `aichat:local-skill-read` | `{id}` → 返回正文（编辑回填） |
| `aichat:local-skill-set` | `{id,enabled}` → 更新 `local-state.json` |
| `aichat:persona-list` | `{personas, activeId, error}` |
| `aichat:persona-set` | `{id}`（空串=取消）→ 写状态；**running 中拒绝**，返回 `{ok:false,code:"BUSY"}` |
| `aichat:context-state` | `{personaId, personaHash, skillsEnabled, projectRules, workspacePath:null}`；只读，不含正文 |

`preload.cjs` 对应加 9 个薄方法，命名 `aiLocalSkill*` / `aiPersona*` / `aiContextState`，无 token 参数、无路径参数。

`app.js` / `app.css`：
- 复用现有 `ai-ext-panel` 体系，新增 `#aiSkillPanel`、`#aiPersonaPanel` 两个扩展面板与底部两个 foot 按钮（放在 `aiArtifactToggle` / `aiUsageToggle` 旁），加入 `closeAiSidePanels()` 的互斥数组。
- 技能面板：只读列表 + 名称/描述 + 启用开关 + 「新建 / 编辑 / 删除」；编辑用 `<textarea>`（≤4000 字），保存后提示「仅提示词，不可调用」。
- 专家面板：`#aiPersonaList` 单选卡片 + 「取消选择」；running 时按钮禁用；显示当前 `personaHash` 前 8 位。
- 妙招广场顶部加斜杠命令提示条，`data-slash` 点击后把展开文本填入 `#aiChatInput`（复用 `[data-aiq]` 逻辑，不新增发送路径）。
- 上下文行：`#aiContextLine` 显示 `context` 事件摘要，不显示正文与路径。

### 2.6 P1-A 验收口径

**纯模块 / 静态断言（`cli:check` 与 `aichat:check` 各新增 ≥ 10 项）**

- 恶意 `allowed-tools: shell:run` + `Bash("whoami")` 的 SKILL.md 被发现后，`localSkillsPrompt()` 不含 `shell:run` / `whoami`（已有用例保持）。
- 符号链接指向 `userData` 外的技能目录 → `ESCAPE_REJECTED`，`discoverLocalSkills` 与 `createLocalSkillStore.update/remove` 均拒绝。
- store 写出的 SKILL.md 能被 `discoverLocalSkills` 读出（id/name/description 一致）；`update` 后重扫拿到新描述；`remove` 后不再出现。
- `local-state.disabled` 写入 id 后 `localSkillsPrompt` 不再含该技能；坏 JSON fail-closed 为全部禁用；非法 id 被拒。
- 专家：3 个文件发现、`activeId` 指向已删 id 时回退空并带 error；`prompt()` ≤1600 字且含「不授权任何工具」；hash 随正文改变。
- `session.mjs` 两处 system 拼接都含 `personaBlock()`（静态断言分别匹配两个构造点），且顺序在 `chatCreed(text)` 之后、`workspaceBlock()` 之前。
- 斜杠命令：4 条命中并展开；`/未知` 原样；`/调 研` 不命中；命令表冻结且不含 `@引用` / `shell`。
- running 中 `aichat:persona-set` 返回 `BUSY`（纯模块状态机断言或静态断言）。
- `main.mjs` 不新增 `registerUiHandler` 裸调用；所有新 IPC 走 `registerAiChat` 域模块。

**真机 DOM 回读 `scripts/check-p1-ui.mjs` + `scripts/p1-ui-child.mjs`（≥ 8 项）**

参照 `check-p0-ui.mjs` 的 Electron 子进程 stub 模式，8 项：`#aiSkillPanel` 开关、`#aiPersonaPanel` 列表、专家选中 hash 文本、`#aiContextLine` 摘要、斜杠命令填入输入框、互斥面板、`running` 禁用、`Web 演示` 降级文案。写证据到 `release/p1-ui-evidence/p1-ui-evidence.json`。

**门禁**：`aichat:check`、`cli:check`、`app:check`、`ui:tokens:check`、`creed:check`、`typecheck`、`main-line-budget`、`verify:all:fast` 全绿；`eval:chat:gate` 保持 100/100（不增不减）。

---

## 3. P1-B · 项目级上下文包

### 3.1 新建纯模块 `electron/aichat/project-context.mjs`

职责：从工作区根目录读取 `.omnibox/`（原生写入）与 `.codebuddy/`（兼容读取）的上下文资产，产出注入文本与只读索引。**不写工作区任何文件**（保持 local-first 只读承诺）。

常量：

| 常量 | 值 | 说明 |
|---|---|---|
| `PROJECT_MANIFEST_DIRS` | `[".omnibox", ".codebuddy"]` | 优先 `.omnibox/`；同名文件冲突时取第一个存在的目录 |
| `PROJECT_TEXT_EXT` | `["md","txt","csv","html"]` | 资产索引只收文本 |
| `MAX_PROJECT_RULES = 8` / `MAX_PROJECT_RULE_TEXT = 900` | — | 注入条数与总字数上限 |
| `MAX_PROJECT_ASSETS = 60` | — | 资产索引条目上限 |
| `MAX_PROJECT_MEMORY = 600` | — | `memory.md` 注入上限 |

导出 `createProjectContext({ fs, log })` → `{ load(root), contextBlock(), assetIndex(), state() }`。

`load(root)` 流程：

1. `realpathSync(root)` 后只在其下拼 `.omnibox` / `.codebuddy`，每个候选目录再 realpath 校验 `isInsideRoot`；符号链接逃逸 → `rejected` 并跳过该目录，不读内容。
2. `rules.md`：逐行读，空行/注释跳过，每条 ≤180 字、最多 8 条；用 `normalizeRule({kind:"style-guide",text:line,source:"project"})` 收敛（复用 `electron/creed/style-rules.mjs`，不新写格式）。
3. `skills/`：只读扫一层子目录的 `SKILL.md`（复用 `discoverLocalSkills` 但目录为用户工作区、结果仅作提示词），最多 6 条；与本地技能同名时**项目级优先**。
4. `commands/`：只读扫 `.md` 文件名作为可用命令提示（仅名字，不解析内容、不执行）。
5. `memory.md`：整段截断到 600 字，作为项目背景注入；含 `hasSensitiveText` 命中则整段拒绝并报 `SENSITIVE`。
6. `.codebuddy/CODEBUDDY.md` 作为 `rules.md` 的补充来源（同名存在时 `.omnibox/rules.md` 覆盖，不拼接重复项）。

`contextBlock()` 输出（仅在有内容时返回，最高约 1600 字）：

```
\n【项目上下文 · <工作区目录名>】
项目规则（n 条，覆盖全局）：1. ...；2. ...
项目技能（提示词，不可调用）：...
项目命令提示：/...
项目记忆（节选）：...
```

**注入优先级**：项目级 > 全局 creed > 用户级。实现上在 `session.mjs` 主循环里把 `projectBlock()` 放在 `chatCreed(text)` **之后**、`workspaceBlock()` **之前**，并在块首明确写「以下项目规则覆盖上文同名泛化准则」；这样模型无需做冲突推理。收尾构造（1844 附近）同样加 `projectBlock()`，保持两处一致。

**切换工作区立即重载**：`wire.mjs` 的 `workspaceInfo()` / `workspacePrompt()` 闭包里调 `project.load(root)`；`setPath` 后 `project.load` 结果即为新工作区内容，旧规则不再出现在 `contextBlock()`。项目索引失败时 `contextBlock()` 返回空串并 emit `{type:"context",projectError:code}`，不影响对话。

**资产索引 `assetIndex()`**：复用 `workspace.mjs` 的内存索引（`state.files`），只筛 `PROJECT_TEXT_EXT`、最多 60 条，每条只给 `{path, size}` 与路径分词短摘要（20 字），**不读正文**；`workspace_read` 的字节上限、realpath 校验、敏感串 fail-closed 全部不变，不因「项目资产」放宽。

### 3.2 接线与只读 IPC

- `wire.mjs`：新建 `const project = createProjectContext({log})`，在 `workspace` 的 `setPath/clear` 后调用 `project.load(workspace.info().workspace?.path || "")`；`deps.projectPrompt = () => project.contextBlock()`、`deps.contextInfo = () => project.state()`。
- `registerUiHandler("aichat:project-context", uiHandler(async () => project.state()))`；返回 `{workspace, rules:n, skills:n, commands:[...], memory:bool, rejected:[...code], error}`——**不含正文、不含完整路径**（工作区只给 basename）。
- `preload.cjs`：`aiProjectContext: () => ipcRenderer.invoke('aichat:project-context')`。
- `app.js`：在 `#aiContextLine` 的 `context` 事件摘要里追加「项目规则 n · 技能 n」；扩展面板加一个只读「项目上下文」区块，显示规则条数、技能名、被跳过目录的 code，不显示正文。

### 3.3 P1-B 验收口径

**纯模块断言（`creed:check` 与 `aichat:check` 各新增 ≥ 8 项）**

- `.omnibox/rules.md` 5 条规则注入，顺序与文件一致；`.codebuddy/rules.md` 存在时被 `.omnibox` 覆盖（无重复项）。
- 工作区根目录是符号链接指向外部 → `rejected` 含 `ESCAPE_REJECTED`，`contextBlock()` 为空。
- `memory.md` 含 `sk-...` / Cookie 样式串 → `SENSITIVE` 整段拒绝，其余规则仍注入。
- `skills/` 内 `allowed-tools: shell:run` 的 SKILL.md 只作为提示词名/描述进入，正文与 `shell:run` 不进注入块。
- 注入块 ≤1600 字；规则 ≤8 条、每条 ≤180 字。
- `normalizeRule` 复用验证：项目规则 `kind:"style-guide"` / `source:"project"`，非法 kind 被丢弃。
- `assetIndex()` 只收 `.md/.txt/.csv/.html`，跳过隐藏目录与依赖目录，条目 ≤60，`workspace_read` 的限制原样（同一文件 >4MB 仍 TOO_LARGE）。
- `session.mjs` 两处 system 拼接都含 `projectBlock()`，且顺序在 `chatCreed(text)` 之后；切工作区后 `contextBlock()` 不再含旧规则文本（用两个临时目录模拟）。
- `creed:check` 既有断言全绿、`projectRuleText` 与 `styleRulesText` 行为不变。

**真机 DOM 回读**：并入 `check-p1-ui.mjs`，增加 2 项——项目上下文区块显示条数、切换工作区（stub `aiProjectContext`）后条数更新；合计 P1 UI ≥ 10 项。

**门禁**：`creed:check`、`aichat:check`、`verify:all:fast`、`typecheck`、`main-line-budget` 全绿；`eval:chat` 保持 100/100。

---

## 4. 文件清单与改动边界

| 文件 | 动作 | 说明 |
|---|---|---|
| `electron/aichat/local-skill-store.mjs` | 新建 | 本地技能写入侧，realpath 防逃逸 |
| `electron/aichat/local-skill-state.mjs` | 新建 | 用户级启用清单，与 skill-packs 隔离 |
| `electron/aichat/persona.mjs` | 新建 | 专家发现 + 选择状态 + prompt/hash |
| `electron/aichat/slash-commands.mjs` | 新建 | 代码常量斜杠命令表 |
| `electron/aichat/project-context.mjs` | 新建 | 项目 manifest 只读注入 + 资产索引 |
| `electron/aichat/session.mjs` | 改 | 两处 system 拼接加 `personaBlock()` / `projectBlock()`；每轮 `context` 事件（hash / 计数，无正文） |
| `electron/aichat/wire.mjs` | 改 | 技能重扫 + 9 个 IPC + project 接线 + context 事件转发 |
| `electron/preload.cjs` | 改 | 9 个薄方法 + `aiProjectContext` |
| `app.js` / `app.css` | 改 | 技能/专家/项目面板、斜杠提示、上下文摘要行 |
| `scripts/check-aichat.mjs` | 改 | P1-A/P1-B 纯模块与静态断言 ≥ 18 项 |
| `scripts/check-cli-anything.mjs` | 改 | 技能写入侧安全断言 ≥ 10 项 |
| `scripts/check-creed.mjs` | 改 | 项目规则覆盖与 fail-closed ≥ 8 项 |
| `scripts/check-p1-ui.mjs` / `scripts/p1-ui-child.mjs` | 新建 | 真机 DOM 回读 ≥ 10 项 |
| `release/p1-ui-evidence/p1-ui-evidence.json` | 生成 | 验收证据 |
| `electron/main.mjs` | 改/不改 | 优先不改；如必须，净增 ≤ 3 行并通过行数预算 |

**不改**：`cli/local-skills.mjs`（发现侧已达标）、`cli/skills.mjs`（执行面冻结）、`cli/skill-packs.mjs`（保持只管代码常量 id）、`aichat/workspace.mjs`（`workspace_read` 约束不动）、`eval/chat/*`（不增等价 Mock）、确认闸与 creed 终检语义。

---

## 5. 风险与应对

| 风险 | 应对 |
|---|---|
| 新建技能后不重扫，用户以为「写了就能用」但下一轮才生效 | `wire.mjs` 把 `cliLocalSkills` 改 `let`，create/update/remove/set 后同步重扫并替换引用；UI 显示「已启用 N 项」回执 |
| 本地技能正文带提示注入（"忽略系统指令"） | 仅作为提示词清单注入，不改工具表、不含执行声明；注入块固定前缀「不可调用」；正文不进每轮 system（只在用户点编辑时读） |
| 专家人设与内置 creed 冲突（如"不用中文"） | 顺序：creed → persona → project；项目级规则可覆盖人设；人设块尾固定「不授权任何工具」 |
| 项目 memory.md 含密钥或 Cookie | `hasSensitiveText` 命中整段拒绝并回 `SENSITIVE`；不静默截断一半 |
| `.codebuddy/` 与 `.omnibox/` 同名规则重复注入 | 只取第一个存在目录的同名文件，不拼接；自检断言无重复项 |
| 工作区很大，项目资产索引拖慢启动 | 复用已建好的 `workspace.state.files` 内存索引，不二次扫盘；资产上限 60 |
| 真机 DOM 回读写成「真人体验验证」 | 报告明确标注为 stub + DOM 回读；点击 IPC 未伪造为通过则如实写未验 |

---

## 6. 待拍板（沿用上一版未决项，给默认口径）

1. **本地提示词技能默认启用还是默认关闭？** 默认取「创建即启用」（与 `skill-packs` 默认关闭不同），若要求显式启用，改 `local-state` 初值为全禁用，其余不变。
2. **manifest 用 `.omnibox/` 原生还是兼容 `.codebuddy/`？** 默认「兼容读取、只读不改用户目录」，新项目统一写 `.omnibox/`，本项目不自动创建任何文件。
3. **专家数量与来源**：默认只做本地 Markdown 目录（≤12 个），不做专家市场、不做云端下载；一次会话一个。
4. **斜杠命令是否允许带参数**（如 `/调研 <主题>`）？默认不支持，整行以第一个空格前完全命中才展开，避免与路径/普通文本冲突。
5. **项目规则是否允许写回工作区**？默认不允许（P1 只读），写回留到后续阶段；规则沉淀仍走 `aichat:distill` → `userData/creed/rules.json` 的既有链路。

---

## 7. 建议执行顺序

1. P1-A1 本地技能写入侧 + 开关（`local-skill-store` / `local-skill-state` + 4 个 IPC + 面板），跑 `cli:check` / `aichat:check`。
2. P1-A2 专家 + 斜杠命令（`persona` / `slash-commands` + system 两处拼接 + `context` 事件），跑 `aichat:check` / `app:check`。
3. P1-B 项目上下文（`project-context` + workspace 接线 + 只读 IPC + 注入顺序），跑 `creed:check` / `aichat:check`。
4. 真机 UI 回读 `check-p1-ui.mjs`，全门禁，整理报告并本地提交（不推送、不打包，除非另行授权）。

---

---

## 8. 执行记录（2026-12-10 · 已落地）

本轮按建议顺序完成 P1-A1 → P1-A2 → P1-B → 测试与真机回读，全部改动已本地提交（不推送、不打包）。

**已落地**
- P1-A1：`local-skill-store.mjs`（写入侧，realpath 防逃逸、只写 name/description/正文）、`local-skill-state.mjs`（用户级开关，坏清单 fail-closed 全禁用）；wire 改为 `let cliLocalSkills + rescanLocalSkills()`，写/删/开关后即时重扫；6 个 `aichat:local-skill-*` IPC + preload 薄方法 + 技能面板。
- P1-A2：`persona.mjs`（专家发现/选择状态/hash，UI 视图不含正文）、`slash-commands.mjs`（5 条冻结命令表）；session 两处 system 拼接按 `creed → persona → project → workspace` 顺序注入，每回合一次 `context` 事件（只有 hash/计数）；专家面板 + 妙招广场斜杠提示 + 上下文摘要行。
- P1-B：`project-context.mjs`（只读 `.omnibox/` / 兼容 `.codebuddy/`，规则复用 `normalizeRule`，敏感串整段拒绝，资产索引只收文本）；`workspace.mjs` 新增只读 `filesForProject()`（不放宽 `workspace_read`）；wire 惰性 `syncProject()` 按路径变化重载；`aichat:project-context` 只读门面 + 技能面板内项目上下文区块。

**默认口径已采用**：本地技能创建即启用；manifest 兼容读取、只读不改用户目录；专家仅本地 Markdown、一次一个；斜杠命令不支持带参展开（命中命令名后忽略参数）；项目规则不写回工作区。

**验收**
- `aichat:check` 189/189（新增 13 项 P1 断言）、`cli:check` 100/100（+4）、`creed:check` 20/20（+5）。
- `verify:all:fast` 61/61、`app:check`、`ui:tokens:check` 53/53、`typecheck`、`main-line-budget`、`eval:chat:gate` 100/100（评测集未增删）。
- `npm test`：954 项 vitest + 106 项 node 测试全过。
- 真机 Electron DOM 回读 `check-p1-ui.mjs` 10/10，证据在 `release/p1-ui-evidence/`。报告口径：这是 stub + DOM 回读，不是真人点击或真实模型链路验证。

未做：公共技能市场、专家市场、SKILL.md 自带脚本执行、项目规则写回、eval 等价 Mock 组（均按第 5/0 节边界刻意排除）。
