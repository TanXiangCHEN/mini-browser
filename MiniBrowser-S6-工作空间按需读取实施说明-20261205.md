# MiniBrowser S6 · AI 工作空间按需读取实施说明

日期：2026-12-05  
范围：内置 AI 对话（桌面端）  
状态：源码 + 自检完成；未打包、未安装。

---

## 1. 用户要解决的问题

上一版 S5 只能「@ 引用文件夹」：用户选中文件夹后，程序递归读取夹内文本，把正文塞进这一条消息。问题是：

- 选一次就把最多 40 个文本、192 KB 正文灌进对话，和“只读用户要的那个文件”冲突；
- 模型没有目录索引，不知道该读哪个文件，只能依赖用户再手动 @；
- 没有“工作空间”概念，跨多轮提问时每次都要重新选文件夹。

S6 改成：**选一次工作空间 → 只建立文件名索引 → AI 按用户要求定位 → 分块读取指定文件**。

---

## 2. 怎么用

1. 打开 AI 对话面板，点输入框左下角 **@**。
2. 选 **「设为工作空间…」**，在本机对话框里选一个文件夹。
   - 对话框选不到当前目录时，可用 **「按路径设工作空间…」** 粘贴完整路径。
3. 输入条上方出现工作空间条：显示根目录、文件数、总体积，以及 **「开启工作模式 / 工作模式已开」** 和 **「×」清除** 按钮。
4. 直接提问，例如：
   - “读一下 `src/main.js` 里登录逻辑那段”
   - “工作空间里哪个文件写了 cron 配置？”
   - “列出 `docs` 目录，再总结 `api.md` 的接口约定”
5. AI 会先调用 `workspace_search` / `workspace_list` 定位，再用 `workspace_read` 只读取相关文件；长文件用 `nextOffset` 续读。

> 不需要开启工作模式也能用工作空间：未开工作模式时只挂 3 个工作空间只读工具；开了工作模式则在工作空间工具之外再挂浏览器 / CLI / 记忆 / 联网 / 补丁工具。

---

## 3. 实现要点

### 3.1 主进程：`electron/aichat/workspace.mjs`（新增）

- 用户手选文件夹后才建立索引；根目录落到 `userData/aichat/workspace.json`（仅路径，mode 0600），重启后惰性重建索引。
- 索引只读元数据：相对路径、大小、扩展名；不读正文。上限 **20,000 文件 / 深度 12**。
- 跳过隐藏项、`.git/.svn/.hg/.idea/.vscode/.workbuddy/node_modules/__pycache__`、符号链接；realpath 越界直接拒绝。
- 四个 IPC 全部走 `registerUiHandler`（可信来源校验）：
  - `aichat:workspace-info`
  - `aichat:workspace-pick`
  - `aichat:workspace-set`
  - `aichat:workspace-clear`
- 文件内容读取只给主进程工具层，渲染层拿不到 `workspace_read` IPC。

### 3.2 会话工具层：`electron/aichat/session.mjs`

新增 3 个工具（仅在工作空间存在时挂载）：

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `workspace_search` | 在内存索引里按文件名 / 路径关键词定位 | `query`, `limit≤40` |
| `workspace_list` | 列某目录直接子项（目录优先、文件其次） | `dir`, `limit≤80` |
| `workspace_read` | 分块读取索引内文本文件 | `path`, `offset`, `limit≤3600` |

- `workspaceBlock()` 每轮把短指引写进 system prompt：**先 search/list 定位，再 read 指定文件，不要逐个读完整个工作空间**。
- 工具描述本身也写清流程，模型选工具时就会走“定位→读取”。
- `compactToolResult` 对这三个工具做字段白名单 + 正文限长（3200 字），避免工具结果把上下文撑爆。
- 未开工作模式但有工作空间时，工具表只含这 3 个；端点不支持 tools 时本回合立刻降级，不再空转 6 轮。

### 3.3 接线与 UI

- `electron/aichat/wire.mjs`：注册工作空间模块，把 `info / prompt / list / search / read` 注入每个窗口的会话；选文件夹后回写 @ 最近使用。
- `electron/preload.cjs`：只暴露 `aiChatWorkspaceInfo / Pick / Set / Clear`。
- `app.js`：@ 菜单新增「设为工作空间…」「按路径设工作空间…」；路径输入行复用 `aiMentionPathMode` 区分“引用文件”和“设工作空间”；工作空间条支持开启工作模式、清除。
- `app.css`：新增 `.ai-workspace` 系列样式，沿用现有 token，无硬编码颜色。

---

## 4. 安全边界与取舍

| 项目 | 行为 |
| --- | --- |
| 谁能设置 | 只能用户在本机对话框选择，或手填绝对路径；渲染层不能凭空给路径 |
| 路径越界 | `../`、`..\\`、盘符根、realpath 逃逸一律拒绝 |
| 索引范围 | 隐藏文件、VCS / 依赖目录、符号链接跳过；磁盘根目录不能设为工作空间 |
| 文件正文 | 二进制（NUL）拒绝；疑似密钥 / Cookie 整文件拒绝 |
| 体积 | 单文件 > 4 MB 拒绝；单次读取 ≤ 3600 字，长文件用 `nextOffset` 续读 |
| 权限 | 只读；没有写入、删除、执行命令的工具 |
| 模型可见 | 只拿到索引元数据与被点名文件的正文块；不是“全量文件正文进 prompt” |

“让 AI 读取工作空间全部文件”在这里的准确含义是：**工作空间内所有符合条件的文本文件都可被 AI 按需读取**，而不是一次性全扫进上下文。隐藏文件、依赖目录、二进制与敏感串仍按既有安全口径排除。

---

## 5. 自检结果

- `node scripts/check-aichat.mjs`：**112/112 PASS**
  - 新增：索引全量元数据、文件名检索、分块读取、越界 / 敏感 / 二进制拒绝、清除后拒绝；
  - 新增：未开工作模式时只挂 3 个工具、system 含按需指引、工具结果回灌；
  - 新增：preload / app.js / CSS / wire 接线契约。
- `node scripts/verify-all.mjs --fast`：**57/57 ALL_GREEN**（含 typecheck、安全底座、aichat:check、cli:check、build:check）。

---

## 6. 变更文件

- 新增：`electron/aichat/workspace.mjs`
- 修改：`electron/aichat/local-files.mjs`（导出敏感串筛查与跳过目录集合，供工作空间复用）
- 修改：`electron/aichat/session.mjs`
- 修改：`electron/aichat/wire.mjs`
- 修改：`electron/preload.cjs`
- 修改：`app.js`
- 修改：`app.css`
- 修改：`scripts/check-aichat.mjs`
- 新增：`MiniBrowser-S6-工作空间按需读取实施说明-20261205.md`

---

## 7. 待确认

本次只完成源码与自检，**没有打包、没有安装**。如需在当前机器上用安装版验证，请确认后按 0.1.129 走构建 → 安装 → 回读流程。
