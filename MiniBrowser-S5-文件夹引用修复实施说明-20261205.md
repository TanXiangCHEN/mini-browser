# MiniBrowser S5 · 本地文件夹引用修复实施说明

日期：2026-12-05  
范围：修复「@ 引用只能上传本地文件、选不了文件夹内容」的体验问题。

## 一、问题定位

桌面版本来就注册了 `aichat:local-pick` 的 `openDirectory` 分支，`@` 菜单里也有「选择本地文件夹」这一项。实测主进程链路能返回 `kind:'folder'` 条目，但存在两个实际问题：

1. **文件夹只把一层目录名交给模型**：`aichat:local-read` 对目录只返回 `entries`（文件名列表），会话层拼出的是「一层内容：a.txt、src/」，夹内正文完全没进对话。用户看到的结果就是「选了文件夹，但什么都没上传」。
2. **Windows 文件夹选择框在部分环境里只能「进入」目录、不能直接确认当前目录**，没有绕开路径的入口。

## 二、改动内容

### 1. 文件夹递归文本读取（`electron/aichat/local-files.mjs`）

- 新增导出 `readFolderText(abs)`，对用户明确选中的目录做有界递归读取：
  - 单文件 ≤ 96 KB（沿用 `MAX_TEXT_BYTES`）；
  - 累计 ≤ 192 KB（`MAX_FOLDER_FILES = 40` 个、`MAX_FOLDER_BYTES = 192 * 1024`、深度 ≤ `MAX_FOLDER_DEPTH = 4`）；
  - 隐藏文件（`.` 开头）、VCS / 依赖 / IDE 缓存目录、二进制（含 NUL）一律跳过；
  - 符号链接全部跳过，并对 `realpath` 结果做夹内包含校验，防止逃逸读取；
  - 命中令牌 / Cookie / 密钥样式串的文件整文件跳过，不拼残缺密文。
- 文件夹选择器改为 `["openDirectory", "multiSelections"]`，可一次选多个目录。
- `aichat:local-read` 对目录现在同时返回 `entries`、`files`（`{name, text}`）、`bytes`、`truncated`。
- 新增 `aichat:local-add`：用户手填绝对路径的兜底入口，仍先 `existsSync` + 类型校验后才进本进程白名单。

### 2. UI 与会话层

- `electron/preload.cjs` 暴露 `aiChatLocalAdd`。
- `app.js`：
  - `@` 菜单新增「按路径引用…」，展开输入框，回车 / 点「引用」都能添加；
  - 「选择本地文件夹」提示改为「读取夹内文本，累计 192 KB 内」；
  - 文件夹胶囊显示 `名称 · N 个文本 · X KB`；
  - 发送时把 `files` / `bytes` 一起传给会话层。
- `electron/aichat/session.mjs`：文件夹引用块现在包含一层目录项 + 每个文本文件的相对路径与正文，末行标注截断状态。
- `app.css`：新增 `.ai-mention__path` 行样式。

## 三、安全不变量（未放宽）

- 仍然只有用户亲手选择或手填的路径才会被读取；渲染层不能凭空给路径读到白名单外内容。
- 模型侧**没有**新增读取本地文件 / 文件夹的工具；文件夹正文只能由 UI 在用户引用后随消息发送。
- 敏感串、隐藏文件、符号链接、超大文件均有 fail-closed 处理。
- 一次性读取有硬上限，不会把整个目录树塞进 prompt。

## 四、验证

| 项目 | 结果 |
| --- | --- |
| `npm run aichat:check` | 108/108 通过 |
| `npm run typecheck` | 通过 |
| `npm run verify:all:fast` | 57/57 ALL_GREEN（151.7s） |
| `node scripts/main-line-budget.mjs` | 通过，6057 行 |

新增自检覆盖：`openDirectory` + `multiSelections` 断言、递归读取夹内正文、敏感串整文件跳过、隐藏文件 / 符号链接跳过、累计字节上限、手动路径添加与不存在路径拒绝、UI 与会话层接线。

## 五、使用方式

桌面端打开 AI 对话 → 点输入栏左下角 `@` → 二选一：

- 「选择本地文件夹」：在 Windows 文件夹框里选中目标目录（可多选）→ 引用胶囊出现后即可发送；
- 如果文件夹框无法确认当前目录：点「按路径引用…」→ 粘贴完整路径 → 回车。

两种情况都会读取夹内小型文本文件正文，超过上限的部分明确标注截断。
