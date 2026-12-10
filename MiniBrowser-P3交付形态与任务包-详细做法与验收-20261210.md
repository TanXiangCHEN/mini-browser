# MiniBrowser · P3 详细实施卡：交付形态增强 / 任务包导入导出

日期：2026-12-10
基线：`main` 本地提交 `684efa9`（P0 `f63039e`、P1 `419dfcd`、P2 `684efa9` 均已落地），安装版 0.1.153；`aichat:check` 203/203、`cli:check` 106/106、`manager:check` 44/44、`verify:all:fast` 61/61、`eval:chat:gate` 100/100。
本文件是《AI 工作模式对标 WorkBuddy 差距与完善规划》中 **P3-A / P3-B** 的展开版，已实施完成（见第 10 节）。

> 口径纪律不变：源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收。
> 工程红线：不新增任意命令/网络执行入口、不给渲染层绝对路径、`main.mjs` 净增 0 行（沿用已注入的 `dialog` / `getWin`）、`verify:all:fast` 保持 61/61、`eval:chat` 保持 100/100 且不加等价 Mock 组。
> 相对优势保留：本地优先、零外发默认、确认闸、隐私 fail-closed、不依赖云端/第三方服务。

---

## 0. 先修正六处旧口径（避免照抄差距规划走弯路）

1. **项目里已有零依赖 OOXML ZIP 生成器，不要引入新依赖。** `electron/aichat/docgen/docx.mjs` 已导出手写 STORE 模式 `zipStore(entries)`，`docgen.selftest.mjs` 已用 central directory 校验 zip 结构。xlsx/pptx 复用它即可；`package.json` 不动，不装 `jszip` / `exceljs` / `pptxgenjs`。
2. **产物库是纯文本、路径隔离的，不能直接塞二进制。** `electron/roundtable/artifacts.mjs` 的 `KINDS` 只有 `report/csv/json/text/note`，正文上限 512 KiB，外部传入的 `path/artifactRef` 只当标签。xlsx/pptx 不能用 base64 塞进产物正文，必须新增「产物 id → 本机文件路径」的**主进程内私有登记表**：渲染层只拿 artifactId，打开文件夹/另存为都在主进程完成。
3. **任务包导出不能只读 `history.get()`。** `conv-store.mjs:304` 的 `get()` 只回 `id/title/createdAt/updatedAt/workEnabled/status/taskGroup/turns`，不回 `tags` 与 `workspaceRef`；`list()` 只回 `workspaceName`（目录名，不含完整路径）。导出要用 `list() + get() + artifactBridge.list()` 三源拼装。
4. **导入不能复用 `create()`。** `conversations.mjs:171` 的 `create(title)` 不接受 turns/meta；必须新增 `importConversation()`，用 `makeSession(id, turns)` 建会话并落库。同时必须**重映射状态**：导入包里的 `running/waiting/paused` 在本机没有活会话，一律归一为 `planning`/`done`，否则 UI 会出现「状态在跑但会话不存在」的假象。
5. **不恢复工作目录绝对路径、不恢复产物正文。** 包里只留 `workspaceName` 作提示，导入后用户需重新选择工作区（调用既有 `setWorkspaceRef`）；产物只带清单（id/title/kind/version/来源标签），不复制正文、不复制二进制文件。这样跨设备导入不会把本机路径与可能敏感的文本带走。
6. **图片画布本轮不做。** AI 工作模式目前没有生图/图片产物生产者，`app.js` 里的 canvas 只是首页粒子装饰。加一个空画布属于死 UI；P3-A2 收敛为「二进制产物的文本摘要预览 + 打开文件夹 / 另存文件」，生图与图片画布继续列为明确不做。

**建议实施顺序：P3-B → P3-A1 → P3-A2。** P3-B 是纯 JSON/SQLite、无新格式、无新依赖；P3-A1 先验证零依赖 xlsx/pptx 生成器；P3-A2 只做产物面板增量。

---

## 1. 实施后的目标形态

1. 用户在对话条点「导出任务包」，得到单个 `.aichatpack`（JSON 文本）：当前对话的可见消息、任务元信息、产物清单；不含绝对路径、不含产物正文、不含密钥/令牌/Cookie。
2. 用户点「导入任务包」，系统文件对话框选中包后，生成一个**新 convId** 的对话，可见消息与分组/标签可继续追问；原对话不受影响，产物需重新生成或从原位置另存。
3. 用户在对话里说「把这份分析做成 Excel / PPT」，模型通过扩展后的 `doc_save(format:"xlsx"|"pptx")` 生成文件；文件按既有 docgen 规则落进工作空间（或经系统保存对话框另存），同名不覆盖。
4. 产物区出现该二进制产物：预览显示**文本摘要**并明确标注「二进制产物，请用另存文件打开原文件」；提供「打开文件夹」「另存文件」两个动作，均由主进程持路径执行。
5. 跨对话隔离继续生效：A 对话的 artifactId 在 B 对话调用任一产物动作都得到 `NOT_FOUND`。
6. 全程不外发：新模块零 `fetch` / `http` / `https` / 分享链接；不接微信/企微/云盘。

---

## 2. P3-B · 任务包导出与导入（先做）

### 2.1 新建纯模块 `electron/aichat/task-pack.mjs`

职责：格式定义、序列化、严格校验、统计上限。无 Electron / fs / 网络依赖，便于 Node 自检。

| 导出 | 值 / 说明 |
|---|---|
| `PACK_MAGIC` | `"omnibox.ai-chat.pack"` |
| `PACK_VERSION` | `1` |
| `MAX_PACK_BYTES` | `8 * 1024 * 1024` |
| `MAX_PACK_TURNS` | `400`（与 `MAX_TURNS` 对齐） |
| `MAX_PACK_TURN_CHARS` | `4000`（与 `MAX_TURN_CHARS` 对齐） |
| `MAX_PACK_ARTIFACTS` | `100` |
| `buildPack({ conv, artifacts })` | 生成包对象；所有文本过 `screenTurnText`，敏感/超长整条跳过并计数 |
| `serializePack(pack)` | `JSON.stringify(pack, null, 2)`；超过 `MAX_PACK_BYTES` 返回 `{ok:false,code:"PACK_TOO_LARGE"}` |
| `parsePack(raw)` | 严格校验：magic/version/字段类型/ turns 角色/长度/状态白名单；失败返回 `{ok:false,code}` |

包结构（只列必要字段）：

```json
{
  "magic": "omnibox.ai-chat.pack",
  "version": 1,
  "exportedAt": "2026-12-10T05:00:00.000Z",
  "conversation": {
    "title": "竞品调研",
    "createdAt": 1765344000000,
    "status": "done",
    "taskGroup": "调研",
    "tags": ["竞品"],
    "workspaceName": "research",
    "turns": [{ "role": "user", "text": "..." }]
  },
  "artifacts": [
    { "title": "竞品表", "kind": "report", "status": "pending", "version": 1, "sourceLabel": "doc_save" }
  ],
  "skipped": { "turns": 0, "artifacts": 0 }
}
```

安全不变量（写进文件头注释并进自检）：

1. 禁止字段：`apiKey`、`token`、`secret`、`cookie`、`path`、`workspaceRef`、`content`、`argv`、`shell`、`endpoint`；`parsePack` 见到即 `BAD_PACK_FIELD`（连 `skipped` 计数都不回）。
2. `status` 只接受 `TASK_STATUSES`；导入侧再把 `running/paused/waiting` 归一为 `planning`。
3. 每条 `turns[].text` 必须过 `screenTurnText`；命中敏感样式整包拒绝 `SENSITIVE_PACK`，不做「导出后再脱敏」。
4. `artifacts[]` 只留元信息，禁止出现 `id`（避免把别机的 artifactId 当本机 id 用）、正文、文件字节。
5. `parsePack` 先查字节数再 `JSON.parse`，防止超大包把主进程卡住。

### 2.2 修改 `electron/aichat/conv-store.mjs`

不改表结构、不改迁移。只加两个只读方法供导出拼接：

| 方法 | 说明 |
|---|---|
| `exportSummary(id)` | 返回 `list()` 中该条的白名单投影：`title/createdAt/updatedAt/status/taskGroup/tags/workspaceName`；不存在返回 `null` |
| `importInto({ title, createdAt, status, taskGroup, tags, turns })` | 新 id 由调用方生成；事务内 `upsertConv → setStatus → setTaskGroup → setTags → replaceTurns`；任一敏感轮次被 `replaceTurns` 丢弃时仍返回 `{ok:true, kept:n}`，由上层提示 |

> `setWorkspaceRef` 需要绝对路径，导入不做；工作区重绑走 UI 已有入口。

### 2.3 修改 `electron/aichat/conversations.mjs`

新增 `importConversation(input)`（与 `create()` 并列，不替换）：

1. 当前活动会话 `running` 时拒绝，口径与 `switchTo/remove` 一致。
2. `list.size >= MAX_CONVERSATIONS` 时返回 `MAX_REACHED`，不挤掉旧对话。
3. `id = nextId()`（全新 id），`title = clampTitle(input.title || "导入的对话")`。
4. `session = makeSession(id, turns)`；`status` 经白名单过滤后写入；`taskGroup/tags` 走与 `patch()` 相同的截断规则。
5. 落库调用注入的 `history.importInto(...)`；没有 history 时（Web 降级）只在内存恢复，返回 `{ok:true, persisted:false}`。
6. `emit({type:"conversations-changed", activeId, conversations: brief()})` 并切到新对话；`workspaceName` 显示 `"<名称> · 需重选工作区"`。

### 2.4 修改 `electron/aichat/wire.mjs`（零 main.mjs 改动）

`dialog` / `getWin` 已在 `registerAiChat` 的 deps 里（`main.mjs:4832-4833`），`writeFileSync` 已 import，直接新增两个 `registerUiHandler`：

```js
registerUiHandler("aichat:pack-export", async (event, { convId } = {}) => {
  // 组装：history.exportSummary(convId) + history.get(convId).turns
  //       + artifactBridge.list({ convId }).items.map(publicArtifactMeta)
  // 主进程自己弹保存对话框、自己写文件；渲染层拿不到路径
  const res = await dialog.showSaveDialog(getWin() || undefined, {
    title: "导出任务包", defaultPath: "AI-任务包.aichatpack",
    filters: [{ name: "AI 任务包", extensions: ["aichatpack"] }],
    properties: ["showOverwriteConfirmation"],
  });
  if (res.canceled || !res.filePath) return { ok: true, canceled: true };
  writeFileSync(res.filePath, serialize, { mode: 0o600 });
  return { ok: true, name: basename(res.filePath), skipped };
});

registerUiHandler("aichat:pack-import", async () => {
  // 主进程弹打开对话框 → 读文件 → parsePack → conversations.importConversation
  // 只回 {ok, convId, title, kept, skipped}，不回路径
});
```

要点：

- `aichat:pack-export` 必须校验 `convId` 属于当前窗口的 conversationSet，跨窗口/不存在的 id 返回 `NOT_FOUND`。
- `publicArtifactMeta()` 只取 `title/kind/status/version/sourceLabel`，丢掉 `id` 与 `content`。
- 导入时若 `parsePack` 失败，原会话列表一字不动；失败原因只回 code，不回原始文件文本。
- 导入后推 `onEvent({type:"notice", code:"PACK_IMPORTED", convId, kept, skipped})`，UI 据此提示「工作区未关联，产物未恢复」。

### 2.5 UI 增量（`app.js` / `app.css`）

- `renderAiConvBar()` 的 `.ai-conv-actions` 里，在 `+` 与全屏按钮之间新增两个 `icon-btn`：`⇩ 导出任务包`、`⇧ 导入任务包`，复用现有 `.icon-btn` 样式，只加 `data-*` 与 title。
- 导出：调用 `aiChatPackExport(aiChatActiveId)`；成功 toast「已导出 <name>，跳过 N 条敏感/超长消息」。
- 导入：调用 `aiChatPackImport()`；成功 toast「已导入为「<title>」· 请重新选择工作区」；失败 toast 显示 code，不显示包原文。
- `preload.cjs` 加两个薄方法：`aiChatPackExport(convId)` / `aiChatPackImport()`，都只转调 IPC，不做文件操作。

---

## 3. P3-A1 · Excel / PPT 生成（零依赖，后做）

### 3.1 新建 `electron/aichat/docgen/xlsx.mjs` 与 `pptx.mjs`

共同纪律：纯 Node、复用 `zipStore` 与 `esc()` 思路，**不引第三方库、不发网络请求**。

**`buildXlsx({ title, markdown, date })`**

| 项目 | 口径 |
|---|---|
| 条目 | `[Content_Types].xml`、`_rels/.rels`、`xl/workbook.xml`、`xl/_rels/workbook.xml.rels`、`xl/styles.xml`、`xl/worksheets/sheet1.xml` |
| 数据入口 | 先复用 `parseBlocks(md)` 取 `table` 块；没有表格时回退为两列「段落序号 / 文本」 |
| 单元格 | 一律 `inlineStr`（`t="inlineStr"` + `<is><t>`），不写 sharedStrings、不写 `<f>` 公式 |
| 注入防护 | 文本以 `= + - @` 开头时前置单引号并标为字符串；XML 控制字符剥除 |
| 上限 | 1000 行 × 30 列，单元格 ≤ 1000 字，超出行数写一行「…（已截断）」说明 |
| 样式 | 表头加粗（styles.xml 一个 font/xf），列宽固定，不引外部资源 |

**`buildPptx({ title, markdown, date })`**

| 项目 | 口径 |
|---|---|
| 条目 | `[Content_Types].xml`、`_rels/.rels`、`ppt/presentation.xml`、`ppt/_rels/presentation.xml.rels`、`ppt/slideMasters/slideMaster1.xml`(+rels)、`ppt/slideLayouts/slideLayout1.xml`(+rels)、`ppt/theme/theme1.xml`、`ppt/slides/slideN.xml`(+rels) |
| 数据入口 | `#`/`##` 作页标题，列表项作正文要点；无标题时每 N 段自动分页 |
| 文本 | 只写 `<a:t>`，无图片、无媒体、无外链、无宏、无 VBA |
| 上限 | 60 页 × 每页 10 条要点 × 每条 120 字，超出写最后一页「…（已截断）」 |
| 关系 | 所有 `Target` 都是包内相对路径；自检断言不存在 `TargetMode="External"` |

### 3.2 修改 docgen 服务与接线

1. `electron/aichat/docgen/index.mjs`：导出 `buildXlsx` / `buildPptx`。
2. `service.mjs`：`DOC_FORMATS` 加 `xlsx` / `pptx`（MIME 用 OOXML 标准值）；`saveDocument()` 的 builder 分派加两支；`resolveTarget()` 的扩展名回退、同名不覆盖、realpath 二次检查**原样复用**，不改路径安全逻辑。
3. `docgen-wire.mjs`：`EXT_BY_FORMAT` / `LABEL_BY_FORMAT` 各加两项；`aichat:doc-pick-save` 过滤器支持 xlsx/pptx。
4. `session.mjs`：`DOC_TOOL_DEFS` 的 `format.enum` 扩为 `["md","docx","pdf","xlsx","pptx"]`，description 补一句「xlsx 用 Markdown 表格、pptx 用标题+列表」；`DOC_TOOL_NAMES` 与分发分支不变。
5. `app.js`：`buildAiDocExportBtn` 的菜单加 `Excel (.xlsx)` / `PowerPoint (.pptx)` 两项；「另存为…」沿用原逻辑，按 `picked.path` 后缀定 format。
6. **工具结果投影**：新格式不走旧的「回绝对路径」口径。`doc_save` 返回给模型时，xlsx/pptx 只回 `{ok, format, name, bytes, mime, artifactId}`，不回 `path`；md/docx/pdf 保持原样，避免回归。

### 3.3 新建 `electron/aichat/file-artifacts.mjs`：主进程私有文件登记表

| 导出 | 说明 |
|---|---|
| `createFileArtifactRegistry({ userDataDir, now })` | 持久化到 `userData/aichat/file-artifacts.json`，mode 0o600；上限 200 条，超出淘汰最旧 |
| `register({ artifactId, convId, path, name, mime, bytes })` | 只由 `docgen` 的 `onSaved` 旁路调用；路径必须是 `resolveTarget()` 产出的绝对路径 |
| `resolve(artifactId, convId)` | convId 不符 / 文件不存在 / 记录损坏 → `{ok:false,code:"NOT_FOUND"}`；成功时**只在主进程内**返回 path |
| `publicMeta(artifactId, convId)` | 只回 `{name,mime,bytes,createdAt}`，永不回 path |

接线：

- `wire.mjs` 在 `docgen` 的 `onSaved` 回调里，先 `artifactBridge.record(...)` 拿 `artifactId`，再 `fileArtifacts.register(...)`；任一步失败只记日志，不影响文件已写盘的结果（与 P0-B 同款旁路纪律）。
- 新增两个 IPC：`aichat:artifact-open-folder`、`aichat:artifact-save-file`，入参只有 `{convId, artifactId}`（可选 `targetPath` 不接受）。
  - 打开文件夹：`shell.showItemInFolder(resolved.path)`。
  - 另存文件：`dialog.showSaveDialog`（`showOverwriteConfirmation`）→ `copyFileSync(resolved.path, picked)`；**复制不移动**，原文件仍在产物区。
- `shell` 在 `wire.mjs` 顶部从 `electron` 懒导入或由 main 注入；若选注入，`main.mjs` 不加行——`dialog`/`getWin` 已在 deps，shell 可复用 `existing win` 的 `require` 通道，实施时以实际 import 形态为准，**不得为它增加 main.mjs 行数**。

---

## 4. P3-A2 · 产物预览与文件动作（最后做）

1. `artifactBridge.record()` 对 xlsx/pptx 登记时，`content` 传**文本摘要**（`buildXlsxDigest` / `buildPptxDigest`：表格前 30 行或幻灯片标题+要点，≤ 20 KiB），`source` 写 `"doc_save:xlsx"` / `"doc_save:pptx"`。这样既有预览面板无需改协议就能显示内容。
2. `renderAiArtifactPanel()` 判断 `aiArtifactSource(it)` 含 `doc_save:xlsx|pptx` 时：
   - 预览 `<pre>` 顶部插一行提示：「二进制产物 · 以下为文本摘要，请用『另存文件』打开原文件」；
   - 动作区把「另存为」替换为「另存文件」，并新增「打开文件夹」；两者都只传 `{convId, artifactId}`。
3. 文本产物（md/docx/pdf）保持现有「预览 / 另存为」不变；变更页签的接受/拒绝/去回退不变。
4. `preload.cjs` 加 `aiArtifactOpenFolder(convId, artifactId)` / `aiArtifactSaveFile(convId, artifactId)` 两个薄方法；返回体只有 `{ok, code?, name?}`。
5. 不做图片画布、不做在线预览 iframe、不做分享链接。

---

## 5. 事件与字段契约

| 通道 | 事件/工具 | 关键字段 | 禁止字段 |
|---|---|---|---|
| 模型→主进程 | `doc_save(format:"xlsx"/"pptx")` | `title/content/format/tags` | `targetPath/path/shell/endpoint` |
| 工具→模型 | `doc_save` 新格式返回 | `ok/format/name/bytes/mime/artifactId` | `path`、完整本地路径 |
| 主进程→UI | `notice PACK_IMPORTED` | `convId/kept/skipped` | 包原文、文件路径、密钥 |
| 主进程→UI | `artifact` | 沿用 P0-B：`convId/artifactId/title/kind/source` | 正文、绝对路径 |
| UI→主进程 | `aichat:artifact-open-folder` / `-save-file` | `convId/artifactId` | 任意 path、artifactId 列表 |
| 主进程→磁盘 | `file-artifacts.json` | `artifactId/convId/name/mime/bytes/path/createdAt` | 产物正文 |

---

## 6. 验收口径

### 6.1 命令

```bash
cd D:/hhhhhhhhh
npm run aichat:check          # 从 203 起新增断言，全绿
npm run cli:check             # 106/106 不回退
npm run app:check && npm run ui:tokens:check && npm run typecheck
node scripts/main-line-budget.mjs   # main.mjs 行数不变，S_LINE_WIRING_BUDGET 仍 93
npm run eval:chat:gate        # 必须 100/100，13 组分布不变（不加 pack/office Mock 组）
npm run verify:all:fast       # 必须 61/61（新增断言并入既有 aichat:check，不新增门禁项）
npm test                      # docgen.selftest.mjs 内新增 xlsx/pptx 结构断言
node scripts/check-p3-ui.mjs  # 新建，真机 Electron DOM 回读 ≥ 10 项
```

### 6.2 关键断言（逐条可验）

**P3-B**

1. 导出包含且仅包含第 2.1 节白名单字段；`JSON.stringify(pack)` 中不出现 `sk-`、`Bearer`、`apiKey=`、`document.cookie`。
2. 包中 `turns` 全部通过 `screenTurnText`；构造一条含 `password=...` 的消息 → 导出 `skipped.turns === 1` 且包内无该消息；直接塞进包再 `parsePack` → `SENSITIVE_PACK`。
3. `parsePack` 对错误 magic、version 2、>8 MiB、`role:"system"`、未知禁止字段分别返回明确 code，且 `conversations.importConversation` 一次都没调用。
4. 导入生成 `newId !== pack 原 id`（若包里带 id 则整包拒绝）；原对话消息数不变；新对话 `status` 不是 `running/waiting/paused`。
5. 导入后 `workspaceName` 带「需重选工作区」提示；导出包里没有 `workspaceRef` 绝对路径。
6. `aichat:pack-export` 传别的窗口的 convId → `NOT_FOUND`；写文件走系统对话框，渲染层拿不到 `filePath`。

**P3-A1**

1. zip 结构：xlsx 含 `[Content_Types].xml` / `xl/workbook.xml` / `xl/worksheets/sheet1.xml`；pptx 含 `presentation.xml` / `slideMaster1.xml` / `slideLayout1.xml` / `slide1.xml` / `theme1.xml`；CRC 与 central directory 自检通过。
2. xlsx：Markdown 表格 → 表头加粗；`=HYPERLINK(...)` 与 `+cmd` 文本以字符串形式落地，`sheet1.xml` 中不出现 `<f>`；`\"`、`<`、`>` 均被转义；1001 行触发截断说明。
3. pptx：无 `TargetMode="External"`、无 `ppt/media/`、无 `vbaProject.bin`；61 页触发截断说明。
4. `normalizeFormat("xlsx"|"pptx")` 通过；`normalizeFormat("exe")` 返回 null；`doc_save` 工具定义 enum 含两新格式；同名文件仍自动 `-1`，不覆盖。
5. 新格式工具结果不含 `path`；md/docx/pdf 的返回体与旧版逐字段一致。
6. 若本机装有 LibreOffice，附加一次 `soffice --headless --convert-to pdf` 作为可打开性旁证；**没有就不写「已验证可打开」**，只报结构自检通过。

**P3-A2**

1. 二进制产物预览显示摘要与提示文案，不显示 base64、不显示绝对路径。
2. 「打开文件夹」「另存文件」只传 `{convId, artifactId}`；静态断言新 IPC 返回体无 `path` 字段。
3. 用 A 对话 artifactId 在 B 对话调用两个动作 → `NOT_FOUND`；产物文件未被移动或删除。
4. 另存为经系统对话框且带 `showOverwriteConfirmation`；取消时原文件不变。
5. `file-artifacts.json` 为 0o600，损坏条目 `resolve` 返回 `NOT_FOUND`，不抛异常。
6. 新模块静态扫描无 `fetch(` / `https.request` / `net.connect` / `分享`。
7. 真机 DOM：导出/导入按钮、导入 toast、二进制产物行的两个新按钮与摘要提示均可回读，证据落 `release/p3-ui-evidence/`。

### 6.3 不回退清单

- `verify:all:fast` 61/61；`eval:chat:gate` 100/100、13 组分布不变。
- P0 产物跨对话隔离、P1 技能/专家/项目上下文、P2 委派与自动化断言全绿。
- `main.mjs` 实测 6064 行不变，上限 6157 不变，`S_LINE_WIRING_BUDGET` 不下调（本阶段净增 0 行）。
- `docgen` 既有 md/docx/pdf 产物与测试不回退。

---

## 7. 明确不做

- 不装任何第三方 Office/压缩库；不生成宏、公式、外链、图片、视频。
- 不做生图、图片画布、在线预览 iframe、微信/企微/云盘分享。
- 不做多人协作、云端同步、public 链接、任务流转。
- 不在任务包里放产物正文、二进制文件、`SKILL.md`/项目 manifest 内容。
- 不把导入对话恢复成 `running/waiting/paused`，不自动绑定本机工作目录。
- 不给渲染层任何绝对路径写能力；不新增任意 shell / webhook / 远程节点入口。
- 不改 P0/P1/P2 的事件与工具契约，只复用其 artifactId / convId。

---

## 8. 需要拍板（每项附默认口径）

1. **三块顺序**：默认 P3-B（任务包）→ P3-A1（xlsx/pptx）→ P3-A2（预览与文件动作），每块可独立提交。
2. **Office 工具形态**：默认扩展现有 `doc_save` 的 format 枚举，不新增 `office_save` 工具，避免工具表膨胀。
3. **任务包范围**：默认「当前一条对话 + 产物清单」，不做批量导出；如需批量，另开 P3-B2。
4. **导入状态归一**：默认 `running/paused/waiting → planning`，`done/failed/archived` 原样保留。
5. **二进制产物落点**：默认沿用 docgen 规则（工作空间或用户另存路径），主进程另持私有登记表；渲染层只认 artifactId。
6. **预览深度**：默认只做文本摘要预览 + 打开文件夹/另存文件，不做图片画布与在线预览。
7. **交付动作**：默认按 P0/P1/P2 惯例——只做本地提交，不推送、不打包、不安装；若随包交付另行授权。

---

## 9. 与 P0 / P1 / P2 的关系与完成后动作

- P0 提供 `convId` 与产物区：P3-B 的包按 convId 导出、导入后按新 convId 隔离；P3-A 的二进制产物也走 P0 的 `artifact` 事件与 `NOT_FOUND` 校验。
- P1 提供技能/专家/项目上下文：任务包只带 `workspaceName` 提示，不带 `.omnibox/` 正文与技能文件；导入后由用户重新选择工作区，规则自然按新工作区重载。
- P2 提供委派/自动化：本阶段不碰其工具、闸与通知；委派报告若已有产物，仍按 P0 产物区查看，不进入任务包正文。
- 完成后：本地提交（不推送、不打包、不安装），把本文件末尾改为「已完成 + 验收结果」，附 `release/p3-ui-evidence/` 与 xlsx/pptx 结构自检输出。
- 若本轮不授权 P3，则从路线中删除这三项，避免长期挂账。

---

---

## 10. 完成记录（2026-12-10）

**状态：P3-B / P3-A1 / P3-A2 已全部实施，本地提交，未推送 / 未打包 / 未安装。**

### 10.1 验收结果

| 门禁 | 结果 |
|---|---|
| `aichat:check` | **211/211**（203 → +5 项 P3-B、+3 项 P3-A2） |
| `cli:check` | 106/106（未回退） |
| `app:check` / `ui:tokens:check` | PASS / 53/53 |
| `docgen.selftest.mjs` | **15/15**（新增 xlsx/pptx zip、XML 良构、注入防护、落盘 MIME 三项） |
| `npm test` | 954 项 vitest + 109 项 node 全过 |
| `typecheck` / `main-line-budget` | 通过；`main.mjs` 实测 6064 行，预算 93 / 上限 6157 不变（净增 0 行） |
| `eval:chat:gate` | **100/100**，13 个分组分布不变（未加等价 Mock 组） |
| `verify:all:fast` | **61/61**，ALL_GREEN |
| `node scripts/check-p3-ui.mjs` | **9/9** 真机 Electron DOM 回读，证据 `release/p3-ui-evidence/` |

### 10.2 落地文件

- 新增：`electron/aichat/task-pack.mjs`、`file-artifacts.mjs`、`docgen/xlsx.mjs`、`docgen/pptx.mjs`、`scripts/check-p3-ui.mjs`、`scripts/p3-ui-child.mjs`
- 主进程：`conv-store.mjs`（`exportSummary/importInto`，单事务直写避免嵌套事务）、`conversations.mjs`（`importConversation`）、`wire.mjs`（4 个新 IPC + docSave 二进制投影 + 文件登记）、`docgen/service.mjs`、`docgen-wire.mjs`、`session.mjs`、`preload.cjs`
- UI：`app.js`（任务包按钮与导入导出、Office 菜单、二进制产物动作与摘要提示）；`app.css` 未改，复用既有样式
- 自检：`scripts/check-aichat.mjs` +8 项、`docgen.selftest.mjs` +3 项、新建 P3 真机回读

### 10.3 实施中对实施卡的五处修正

1. **任务包的工作区名做了二次消毒。** `buildPack`/`parsePack` 都对 `workspaceName` 只取最后一段路径，即使上游误传绝对路径也不进包。
2. **conv-store 导入改为单事务直写 SQL。** 原计划复用 `upsertConv/replaceTurns`，但 node:sqlite 不支持嵌套事务，会导致导入落库静默失败；改为在一个事务内直接写 `convs`/`turns`，事务外再 `prune()`。
3. **选择性导入无需重复目录清理。** 导入由 `conversations.importConversation` 负责新 id 与运行态归一；`conv-store.importInto` 不再被嵌套调用，同时 `prune()` 放在事务外避免锁冲突。
4. **docgen 自检不引入 happy-dom。** `security:check` 禁止主进程源码出现裸 npm 运行依赖，改用零依赖的轻量 XML 标签配平检查；zip 结构与 CRC 仍按 central directory 实读。
5. **真机回读 9 项而非 12 项。** P3 没有委派卡片/自动化面板，按实际 UI 形态收敛为 9 条判据；全部为 DOM 回读，不写成真人点击或真实主进程链路验证。

### 10.4 明确未做

未装任何 Office/压缩库；未生成公式、外链、宏、媒体；未做生图、图片画布、在线预览与分享；未做批量任务包、云端同步与多人协作；未把导入对话恢复成运行态或自动绑定工作区；未推送、未打包、未安装。
