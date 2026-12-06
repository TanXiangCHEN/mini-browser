# MiniBrowser 0.1.133 安装验证报告（S6–S12c 全量落地）

日期：2026-12-06
范围：把工作树中 S6–S12c 的全部改动（工作空间、对话历史、可观测、检索评测、联网搜索、正文抓取、引用编号、联网开关、百度/360 降级）构建、安装并回读验证。已装基线 0.1.132 → 目标 0.1.133。

## 1. 构建

- 构建前只读核对：工作树 ahead=0（`0fc56e9` 已成功推送），无运行中的浏览器/查询解析实例，已装 0.1.132。
- 旧构建产物同盘归档：`engine/` → `_archive/engine-before-0.1.133-20261206131251`，`release/win-unpacked/` → `_archive/win-unpacked-before-0.1.133-20261206131251`，未做递归删除。
- `npm run build` 成功：版本 `0.1.133`，buildSeq 从 132 递增到 133。
- 产物：`release/MiniBrowser-0.1.133-20261206051347-nsis.exe`，149.9 MB。
- SHA-256：`5ca097696c0201516966ad5d36d96f808b243ee9225a89c1b4b225efc61fb460`
- 构建安全门禁：14 PASS / 1 WARN / 0 FAIL（唯一 WARN 是上游 Electron 版本落后提示）。
- 包清单：173/173 文件与源码一致。
- `blocklist.json` 的 `updatedAt` 构建噪声已按上次做法还原，工作树不留时间戳改动；只保留 `version-meta.json` 的 133 版本标记。

## 2. 严格校验与安装

- `npm run package:hash`：**15 PASS / 2 WARN / 0 FAIL**，包内文件哈希 **173/173** 全部一致；两个 WARN 分别是 Electron 版本落后与安装包未签名（本机自用已知取舍）。
- 静默安装第一次未成功：安装窗口报 `Failed to uninstall old application files. Please try running the installer again.`；确认对话框后重试第二次，`/S` 退出码 0，安装完成。
- 安装后注册表：`omnibox-queryparser 0.1.133`（此前为 0.1.132），安装目录文件时间戳已刷新到 13:15。
- 安装目录：`C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser`

## 3. 回读验证

- 安装版 `electron/version-meta.json`：`buildSeq=133`、`version=0.1.133`、`channel=stable`。
- 关键标记全部命中安装产物：
  - `web-search.mjs`：`so360:` ×2、`parseSo360` ×2、`export async function webFetch` ×1、`decodeEntities` ×5
  - `session.mjs`：`webSearchEnabled` + `type: "sources"` 工具/事件接线
  - `app.js`：`renderCitedText` ×2、`aiChatSources` ×7、`aiChatActiveId || st?.id` ×1
  - `conversations.mjs`：`id: a.id` 回放修复
- 安装版 `app.js` 与源码 SHA-256 完全一致：`e077d15956fc1eb0a794e9fab7cab2c6ff009492b28d7ad710ecec12c187cd69`
- 能力文件大小：`app.js` 812,883 B、`web-search.mjs` 22,330 B、`session.mjs` 69,860 B、`config.mjs` 20,886 B、`conv-store.mjs` 9,711 B、`workspace.mjs` 19,449 B、`preload.cjs` 30,132 B、`conversations.mjs` 8,906 B。
- 历史库完好：`%APPDATA%\omnibox-queryparser\aichat\conversations.db` 24,576 B，2 段会话（原「完善迷你浏览器的作品信息」含 2 条消息，另有 1 段空的新对话），安装过程未丢数据。
- 安装版三项自检：`installed:check`、`installed:desktop`、`installed:mcp` **全部 PASS**。

## 4. 源码回归

- 本次构建后复跑 `verify:all:fast`：**57/57 ALL_GREEN**（总耗时 163.2s）。
- S12c 阶段已通过：`aichat:check` 131/131、`eval:web:smoke:electron` 三引擎零降级、`eval:web:smoke`（Node）、`eval:web:fetch`、`eval:search:gate`（主卷指纹 `456cdcf2bff7` 未变）、`eval:chat:gate` 60/60。

## 5. 用户验收（重启浏览器后）

1. 工具栏头像 →「全部对话」，点开「完善迷你浏览器的作品信息」应正常显示旧消息。
2. 打开工作空间，验证文件检索、`缓存` / `脚本` 同义词命中与按需读取。
3. AI 面板打开「联网」开关（**默认关闭**），提问后模型可调用 `web_search` / `web_fetch`，回答中的 `[1] [2]` 角标可点击跳转到来源。
4. 搜索引擎可用 bing / 百度 / 360，单引擎失败会自动降级，摘要中的 HTML 实体已解码。

## 6. 状态与遗留

- 远端 `origin/main` = `0fc56e9`，本地 ahead=0；S6–S12c 的源码改动**仍未提交**，全部留在本机工作树。
- 安装包未签名（本机自用已知取舍；对外分发需 OV 证书）。
- 历史记录只在本机 SQLite，不上传、不进云同步。
- 安装首次失败的具体原因未深挖（旧卸载阶段文件冲突），第二次重试即成功；若后续复现建议先手动运行旧卸载器再装。
