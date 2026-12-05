# MiniBrowser S3 实施说明：本地技能发现 + 工具层

- 日期：2026-12-05
- 基线：S0/S1/S2 已合入 `origin/main`，工作树干净
- 范围：S3a 本地技能发现 + S3b 两个工具（用户确认「两个都做」）
- 边界：**未打包、未安装、未改 `main.mjs` 行数契约**

---

## 1. 为什么做这三块

OpenClaw 的 skills.md 有三层目录发现、frontmatter 与 gating；本项目的 SKILL.md 扫描已有，但缺三件事：

1. 扫描没有 realpath 防逃逸，且只用于插件清单，没进 system prompt；
2. 设置页看不到本机有哪些提示词技能；
3. 模型只有浏览器动作、CLI 命令和只读记忆工具，既不能联网检索，也不能改本机文件。

S3 的目标是把「发现」和「执行」彻底分开：**发现结果只进提示词，执行声明仍只来自代码常量**；新增能力一律走既有安全链，不开新入口。

---

## 2. S3a 本地技能发现

### 2.1 新模块 `electron/cli/local-skills.mjs`（纯函数，无 Electron 依赖）

- `discoverLocalSkills({ dirs, fs, log })`：只扫每个目录的一层子目录里的 `SKILL.md`，**只取 `name` / `description` 两行**。
- `allowed-tools`、`Bash(...)`、脚本正文一律不解析、不返回。返回对象只有 `id / name / description / source` 四个字段。
- `realpath` 双重校验：技能目录与 `SKILL.md` 本身只要解析到 base 之外就记 `ESCAPE_REJECTED`，不进结果。
- `isInsideRoot(base, target)` 用 `path.relative` 判断，不靠字符串前缀，避免 `../` 与盘符绕过。
- 上限：8 个根目录 × 200 个条目 × 24 个技能；名称 64 字、描述 160 字；提示词块整段 2000 字。
- `localSkillsPrompt(skills)` 明确标注「只说明本机装了什么，不可调用；可执行命令只看 cli_help 目录」。

### 2.2 接线

| 落点 | 改动 |
| --- | --- |
| `electron/aichat/wire.mjs` | 启动时发现 `userData/skills/local` 与 `~/.workbuddy/skills`；注册只读 IPC `cli:local-skills-list` |
| `electron/aichat/session.mjs` | `localSkillsBlock()` 注入 system prompt；与 `memoryBlock` 同样容错，模块抛错即降级为空串 |
| `electron/preload.cjs` | 暴露 `cliLocalSkillsList` |
| `app.js` | 设置页新增「本地提示词技能」只读列表，显示越界跳过数量；**没有启用/调用按钮** |

### 2.3 安全不变量

- 本地技能**不进** `appById` / `createSkillBindings` / executor；`cli_run` 调本地技能名会返回「内置命令不存在」。
- 技能包开关仍只按 ID 启用代码常量 `SKILL_PACKS`，本地文件无法写 `target` / `preset` / `mutating`。

---

## 3. S3b-1 `web_search`（只读联网检索）

### 3.1 新模块 `electron/aichat/web-search.mjs`

- **出站白名单**：`www.bing.com` / `cn.bing.com` / `www.baidu.com` / `html.duckduckgo.com` / `duckduckgo.com`；强制 https + 443 + 无 URL 凭据 + 无敏感参数名。
- **隐私三负例**（整条拒绝，不裁剪后偷发）：空检索词、令牌/口令样式（如 `token=...`）、长数字串样式（15–19 位证件/银行卡）。命中时 `fetchText` 调用次数为 0。
- **结果链接二次校验**：允许公网 http(s)，拒绝私网/回环/链路本地、`file:`/`data:`、URL 凭据、非标端口。
- **字段白名单**：只产出 `title / url / snippet`，各限长；默认取页器用 `node:https` 直连，8 秒超时、512 KB 上限、最多 2 次重定向，重定向也过出站断言。
- 结果解析按三个引擎各一份正则，解析不出就如实返回空列表，不猜、不兜底。

### 3.2 接线

`session.mjs` 定义 `S3_TOOL_DEFS` 的 `web_search`，两种工作模式都挂载；`wire.mjs` 注入 `webSearch`。`compactToolResult` 对 S3 工具做字段白名单，搜索回灌只保留 `ok/code/error/query/engine/total/id/pending/note/items`。

### 3.3 安全不变量

- 只读：不写本机文件、不触发浏览器导航、不进确认闸。
- 渲染层 CSP 未开口；网络请求只在主进程发出。

---

## 4. S3b-2 `apply_patch`（预览 → 人工确认 → 写入）

### 4.1 新模块 `electron/aichat/apply-patch.mjs`

- `parsePatch`：只接受**单文件** unified diff（`--- a/x` / `+++ b/x` / `@@ -a,b +c,d @@`，行前缀 ` ` / `-` / `+`）；支持上下文定位，多处匹配且无法消歧时返回 `AMBIGUOUS_CONTEXT`，不猜位置。
- `safePatchPath`：拒绝 `..`、绝对路径、盘符、反斜杠、控制字符、危险扩展名（exe/dll/bat/cmd/ps1/sh/vbs/scr/msi/jar/node）。
- `createApplyPatchStore({ baseDir: userData/workspace, backupDir: userData/apply-patch-backups })`：
  - `prepare(patch)` **只生成预览、不写盘**，返回一次性 id；
  - `commit(id)` 只能由确认闸在用户批准后调用，提交前再做一次 realpath 校验与目标一致性检查；
  - 写入前备份原文件，临时文件 + `rename` 原子替换，失败不留半截文件。
- 上限：补丁 200 行、文件 200 KB、预览 8 条。

### 4.2 复用既有确认闸（没有新写入口）

`wire.mjs` 里模型侧 `apply_patch` 只调 `applyPatchPrepare`：

1. 生成预览；
2. `cliGate.submit({ applyPatch: { id }, mutating: true, app: 'apply-patch', capability: 'write-user', ... })`；
3. 闸拒绝时立刻丢弃预览，防一次性 id 泄漏复用；
4. 用户确认走**现有** `cli:confirm`，闸的 `run` 分流到 `applyPatchStore.commit(id)`。

工具 schema **没有 `approve` 参数**——模型在结构上无法自确认。确认卡只显示路径与增删行数摘要，不把补丁正文写进审计日志。

---

## 5. 验收结果

| 项目 | 结果 |
| --- | --- |
| `npm run cli:check` | 96 / 96 |
| `npm run aichat:check` | 106 / 106 |
| `npm run verify:all:fast` | 57 / 57 ALL_GREEN（147.7s，退出码 0） |
| `npm run typecheck` | 通过 |
| `main.mjs` 行数 | 6057 / 上限 6157（未变） |

新增自检覆盖：

- S3a：`allowed-tools: shell:run` 与脚本正文不进发现结果；符号链接越界 `ESCAPE_REJECTED`；未启用技能包不进执行目录；提示词技能不进 `appById`。
- web_search：五类出站拒绝；私网结果链接拒绝；隐私命中零出站；结果字段白名单；`compactToolResult` 不外泄额外字段。
- apply_patch：逃逸路径拒绝；`prepare` 不落盘；未知 id 与重复 id 拒绝；备份存在；**端到端**——模型提交后只进 pending、用户批准后才写盘。

过程中修掉一个真实缺陷：`applyHunks` 用 `"add"/"remove"` 过滤 hunk 行，而实际前缀是 `+`/`-`，导致新旧行未分开、正常补丁被误判 `CONTEXT_MISMATCH`。

---

## 6. 已知限制

1. `web_search` 依赖三个引擎的 HTML 结构，页面改版会返回空列表；它是只读辅助，不承诺结果完整性。
2. `apply_patch` 只修改 `userData/workspace` 下**已存在**的文本文件，不创建新文件、不改外部路径。
3. 设置页展示的是提示词技能，不展示补丁预览；diff 由模型在对话里呈现，确认卡只给摘要。
4. 本轮没有打包、没有安装；本机安装版仍是 0.1.126。
