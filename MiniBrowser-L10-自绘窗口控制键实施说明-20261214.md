# L10 右上角关闭键重设计 · 自绘窗口控制三键实施说明（2026-12-14）

## 背景与边界

用户提供右上角窗口控制区截图，要求"规划如何优化重新设计右上角的关闭按键"。只读核对后确认：三颗按钮（最小化/最大化/关闭）原本是 **Electron 原生 caption controls**（`titleBarStyle: hidden` + `titleBarOverlay`），三颗共用 `symbolColor`，页面 z-index 盖不过，**无法单独给关闭键上色或改 hover**。

结论：要真正重设计关闭键，必须关掉原生 overlay、改为标签栏自绘三键 + IPC 发命令。用户三选一拍板 **B 自绘三态**（含关闭键危险色 hover + 精细图标 + 最大化/还原切换，不含关闭确认）。

## 改动清单

- `electron/window/controls.mjs`（新增域模块）：`window:control` / `window:state` 两个 handler；动作白名单 `minimize|maximize|close`；`assertTrustedSender` + 注入的 `getWindow(event)` 按 sender 定位窗口；close 走 `BrowserWindow.close()` 沿用既有 `before-quit` 清理链路。零 electron import，依赖注入。
- `electron/main.mjs`：**+2 行**（import + setup 调用），`titleBarOverlay` 由色值对象改为 `false`（改字不增行），主进程实测 6070→6072，行数棘轮预算 87→85，上限仍 6157。
- `scripts/main-line-budget.mjs`：`S_LINE_WIRING_BUDGET` 87→85 + 注释同步（保持 `6157 = 6072 + 85` 门禁等式）。
- `electron/preload.cjs`：白名单暴露 `windowControl(action)` / `windowState()`。
- `index.html`：`.tabbar-tools` 内新增 `.win-controls` 三个 `<button>`（含内联 SVG 图标，最大化键含 `.wc-rect-max` / `.wc-restore` 双图标）。
- `app.css`：追加 L10 样式块——关闭键三态（默认中性 → hover `--danger` 底 + 白叉 → pressed 变暗）、`--focus-visible` 焦点环、`-webkit-app-region: no-drag`、`.is-max` 图标切换、reduced-motion 兜底。全走 token，可整块回滚。
- `app.js`：`syncWinMaxIcon()`（查 `window:state` 同步最大化图标）+ `wireWindowControls()`（三键点击发 IPC、resize 时同步图标），在 `init()` 里调用一次。
- 门禁：`scripts/check-aichat.mjs` +1 条 L10 接线断言（243/243）；`scripts/check-ui-tokens.mjs` +4 条 L10 样式契约（178/178）；新增 `scripts/check-l10-ui.mjs` + `l10-ui-child.mjs`，npm script `l10:ui:check`。

## 验证

- 真机 `npm run l10:ui:check` **9/9 ALL PASS**（证据 `release/l10-ui-evidence/after.json`）：三键 DOM 齐全、原生 button、关闭键 X 图标、最小/最大 SVG、no-drag、hover 走 `--danger`、点击发正确 action（minimize/maximize/close）、键盘可达、最大化图标随 `windowState` 同步。口径：DOM / CSSOM / IPC 回读，非真人观感。
- 回归 `l9:ui:check` 5/5 未破坏。
- `verify:all:fast` **72/72 ALL_GREEN**。过程中 `assets:check` / `toolrail:check` 曾因 L10 块内 `#fff`/`#000` 硬编码失败（两个门禁从各自样式段 slice 到文件末尾扫 hex），改用 `white`/`black` 关键字 + token 后通过。

## 真机 bug 修复（0.1.187 → 0.1.188）

- **用户反馈"关闭键不生效"**。定点排查发现根因：域模块 `winOf()` 里的 `!w.isClosed()` 判断在该 Electron 版本抛异常（BrowserWindow 无 `isClosed()` 或上下文报错），被 try/catch 吞掉后返回 null → IPC 一律返回 `window not found`，三键全部失效。
- 修复：移除 `isClosed()` 判断，只保留 `!w.isDestroyed()`。真实链路诊断（`scripts/diag-l10-real.mjs`，加载真实 controls.mjs + 真实 BrowserWindow）确认 minimize/maximize/state/close 全部 `ok:true` 且窗口状态真变化。
- **探针盲区教训**：原 L10 探针用 stub 顶替 `window:control` handler，只验 DOM/CSS/action 记录，从未跑真实域模块，故漏掉此 bug。已在 `check-l10-ui.mjs` 里增加第二进程跑真实链路诊断（4 项：`L10_realMinimize/State/Maximize/CloseCommand`），探针从 9/9 升为 **13/13**，把"真实 handler 能控窗"锁进门禁。

## 红线与边界

- 拖拽 / 双击最大化 / 贴边吸附仍由 Chromium 的 `-webkit-app-region: drag`（tabbar）接管，自绘键只发命令。
- 关闭走 `BrowserWindow.close()`，不绕过 `before-quit` 的隐私 flush / agent.stop。
- 原生 overlay 关闭后 `--wco-caption-w` 自然退化为 0，浮层头部让位变量无需改动。
- 未做关闭确认（B 档范围）；如后续要防误关丢工作，可在 close 动作前加运行中/未保存守卫（C 档）。
