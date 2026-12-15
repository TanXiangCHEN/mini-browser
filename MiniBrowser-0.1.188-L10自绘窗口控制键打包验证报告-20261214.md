# MiniBrowser 0.1.188 · L10 自绘窗口控制键打包验证报告（2026-12-14）

> 注：首个出包 0.1.187 存在"关闭键不生效"bug（域模块 `isClosed()` 抛异常），已修复并重打 **0.1.188** 安装。本报告对应最终交付 0.1.188。

## 交付

- 安装包：`release/MiniBrowser-0.1.188-20261214134714-nsis.exe`（150.2 MB，未签名）
- SHA-256：`9d095fd17158327c5561f4741fc1efbea61f26f8a0c7c9b35fb73f2f791e276f`
- buildSeq=188，包清单 232/232 与源码一致；已静默安装并启动 4 进程供人工验证。

## 改了什么

右上角三颗窗口按钮原本是 Electron 原生 caption controls（`titleBarStyle: hidden` + `titleBarOverlay`），三颗共用 `symbolColor`，无法单独给关闭键做危险色/hover。本次按用户拍板的 B 档改为**标签栏自绘三键**：

- 关闭键三态：默认中性 → hover 走 `--danger` 红底 + 白叉 → pressed 变暗；精细 SVG 图标；焦点环。
- 最小化 / 最大化还原键：hover 用 `--chrome-2`，最大化后图标切为"还原"。
- 三键 `-webkit-app-region: no-drag`，不抢标题栏拖拽；拖拽 / 双击最大化 / 贴边吸附仍由 Chromium 接管。
- 点击走新 IPC `window:control`（白名单 minimize|maximize|close）+ `window:state`（同步最大化图标）。

关键取舍：主进程 `main.mjs` 只加 2 行（import + setup），逻辑全在新增域模块 `electron/window/controls.mjs`（零 electron import、依赖注入、assertTrustedSender、按 sender 定位窗口、close 走 `BrowserWindow.close()` 沿用 `before-quit` 隐私清理）。行数棘轮预算同步 87→85（`6157 = 6072 + 85`）。

## 文件清单

- 新增：`electron/window/controls.mjs`、`scripts/check-l10-ui.mjs`、`scripts/l10-ui-child.mjs`、本实施说明文档。
- 修改：`electron/main.mjs`（+2 行 + titleBarOverlay false）、`electron/preload.cjs`、`index.html`、`app.css`（L10 样式块）、`app.js`、`scripts/main-line-budget.mjs`、`scripts/check-aichat.mjs`、`scripts/check-ui-tokens.mjs`、`package.json`（`l10:ui:check`）。
- 文档：`MiniBrowser-L10-自绘窗口控制键实施说明-20261214.md`。

## 验证（全部实测）

- `npm run l10:ui:check` 真机 **13/13 ALL PASS**（源码态 + 打包态各一遍，证据 `release/l10-ui-evidence/after.json`、`after-packed.json`）：9 项 UI（三键 DOM / 原生 button / X 图标 / 最小最大 SVG / no-drag / hover `--danger` / 点击发正确 action / 键盘可达 / 最大化图标同步）+ 4 项真实链路（真实 controls.mjs + 真实 BrowserWindow：minimize/maximize/state/close 全 ok 且窗口状态真变化）。口径为 DOM/CSSOM/IPC 回读，非真人观感。
- 回归 `l9:ui:check` 5/5；`check-aichat` 243/243；`check-ui-tokens` 178/178；`verify:all:fast` **72/72 ALL_GREEN**。
- 安装态：六个关键文件（含 controls.mjs）哈希逐字节一致；`installed:check` / `installed:desktop` / `installed:mcp` 全 PASS。
- 打包：`package:hash` 15 PASS/2 WARN（未签名，已知取舍）、`update:check` 9/9。

## 过程说明

- 打包前按历史坑预案把 `engine/`、`win-unpacked/` 同盘归档到 `release/.old/`（零删除），本次打包一次成功。
- `assets:check` / `toolrail:check` 曾因 L10 样式块里 `#fff`/`#000` 硬编码失败（两个门禁从各自样式段 slice 到文件末尾扫 hex），改用 `white`/`black` 关键字 + token 后全绿。
- 本轮**未提交未推送**；`electron/version-meta.json`（buildSeq=187）需随源码一并 commit，否则更新通道漂移。
- 未做关闭确认（B 档范围）。如需防误关丢工作，可在 close 动作前加运行中/未保存守卫（C 档）。
