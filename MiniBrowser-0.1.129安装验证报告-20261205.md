# MiniBrowser 0.1.129 安装验证报告（S6 工作空间按需读取）

日期：2026-12-05

## 一、本次变更

在 0.1.128 基础上打包进 S6「选择文件夹作为工作空间 + AI 按需读取」：

- 新增 `electron/aichat/workspace.mjs`：文件夹元数据索引（20,000 文件 / 深度 12），
  `workspace_search` / `workspace_list` / `workspace_read` 三步按需读取，分块续读；
- `session.mjs` 注入「先定位再读、不要全夹扫读」的 system 指引，工具结果白名单限长；
- `wire.mjs` / `preload.cjs` / `app.js` / `app.css` 接入 IPC、@ 菜单「设为工作空间…」、
  工作空间条与样式；
- 安全边界：realpath 防逃逸，隐藏/VCS/依赖目录、符号链接、二进制、敏感文件跳过。

**注意**：S6 源码尚未提交（工作树 8 改 + 2 新），`0fc56e9` 仍 ahead=1 未推送。本次安装是按当前工作树状态构建的，用于本机验收。

## 二、构建与安装

| 项目 | 结果 |
| --- | --- |
| 安装包 | `release/MiniBrowser-0.1.129-20261205055311-nsis.exe`，149.9 MB（157,163,972 字节） |
| SHA-256 | `3737bc6de603428b82804ace870ab3cfd4c2e4a0dd4a12cd1e49cb8fc340749f` |
| 构建门禁 | 安全门禁 14 PASS / 1 WARN / 0 FAIL；包清单 172/172 与源码一致 |
| 安装前实例 | 0 个（LEFT=0），无需关闭 |
| 静默安装 `/S` | 退出码 0 |
| 注册表版本 | `omnibox-queryparser 0.1.129` |
| 安装目录 version-meta | `0.1.129 / buildSeq=129 / channel=stable` |
| S6 能力文件落盘 | `workspace.mjs`（14,444 B）、`session.mjs` 含 `workspace_search`/`WORKSPACE_TOOL_DEFS`、preload 含 `aiChatWorkspaceSet` — 全部命中 |
| `installed:check`（指向已安装目录） | PASS（零 node_modules、node:sqlite 后端、首启→关闭→重开回读一致） |
| `installed:desktop` | PASS |
| `installed:mcp` | PASS |

## 三、构建过程说明

沿用既有安全边界：`engine/` 与 `release/win-unpacked/` 在构建前同盘移入 `_archive/`
（`engine-before-0.1.129-20261205135219`、`win-unpacked-before-0.1.129-20261205135219`），
避免触发批量删除保护；未关闭安全机制、未批量删除任何文件。构建重生成的
`blocklist.json` 时间戳噪声已还原，不提交。

## 四、待用户验收

安装后请按以下路径实测：

1. 打开 AI 对话 → 点 `@` → 选「设为工作空间…」选择一个项目目录；
2. 输入条上方出现工作空间条（路径 / 文件数 / 体积），可切换工作模式或清除；
3. 直接问「读一下 `src/main.js` 里登录逻辑那段」「工作空间里哪个文件写了 cron 配置？」；
4. 确认 AI 先按文件名定位、只读点名文件，而不是把整个文件夹全量塞进上下文。
