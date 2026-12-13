# MiniBrowser 0.1.165 · L7 产物预览浮层打包验证报告

日期：2026-12-12  
版本：0.1.165（buildSeq=165）  
安装包：`release/MiniBrowser-0.1.165-20261212042320-nsis.exe`  
sha256：`eb5b6e739ef58b993c57f01cf410b25886e52a68a12ede598ecad998d0f87a2c`  
大小：150.1 MB · NSIS · 未签名（本机自用；分发需 OV/EV 证书）

## 本次改动（对照用户诉求）

用户诉求：「窗口位置和大小也参考 WorkBuddy，重做」。先确认对象为**产物预览浮层**（非主应用窗口），再拍板形态为**可拖拽 + 缩放记忆**。

**根因**：L6 富预览内容质量没问题，但预览是**内嵌在结果区里的小块**（普通态 `max-height:200px` / 富预览 `58vh`），没有独立浮层、没有位置/大小/记忆，与 WorkBuddy 点开文档那种悬浮大窗差一个形态层。

**做法（main.mjs 零改动、渲染逻辑零重写）**：
1. `index.html` 新增独立浮层 `#aiPreviewRoot > #aiPreviewWin`（标题栏 / body / resize 手柄）。不复用 `#modalRoot`——后者被权限提示 / 通用弹窗 / 保险库共用，会被互相清空。
2. `app.js` 的 `contentLayoutNow()` 加 `previewOpen`，浮层打开时隐藏原生 `WebContentsView`（原生层 z-index 无效，必须让位）。
3. **搬运策略**：`previewAiArtifact()` 把已有的 `#aiArtifactPreview` 节点 `appendChild` 进浮层 body，渲染 100% 复用 L6；关闭时按 `aiPreviewReturnHost` 归位回结果区，`pane.hidden` 恢复。L6 探针与结果区完全不受影响。
4. 标题栏 pointerdown/move/up 拖拽、右下角 nwse 缩放；位置尺寸存 `localStorage['mini-browser.ai-preview-frame.v1']` 的 `{x,y,w,h}`（CSS 像素 = DIP，不乘 DPR），**仅松手落盘**；默认居中 `min(1120,vw-80)×min(780,vh-80)`；打开时钳制整窗落在视口内；双击标题栏 / 「复位」按钮回默认帧。
5. × / 点遮罩 / Esc（优先于弹窗抽屉）统一关闭并同步让位。
6. `app.css` 末尾 L7 样式块全走既有 token，带 reduced-motion 兜底，可整块回滚。

## 验收（全部实测）

- `aichat:check` **237/237**（+1 条 L7 接线断言）；`ui:tokens:check` **132/132**（+4 条 L7 契约）；`app.js` 及探针 `node --check` 全过。
- `verify:all:fast` **61/62**：唯一 FAIL 为既有截图命名 `.screenshots/p3-hero-1366x768-veil.png`，L6 版本即存在，与本次无关。
- **真机 `npm run l7:ui:check` 15/15 ALL PASS**（源码态 + 打包态各一遍；证据 `release/l7-ui-evidence/after.json` / `after-packed.json`）：浮层打开、节点搬运、富文本复用、标题同步、默认居中、拖拽 + 落盘、缩放 + 落盘、Esc 关闭 + 节点归位、重开沿用记忆、越界帧钳制、复位居中。口径：DOM / pointer 事件后状态回读，非真人观感。
- 回归 `l6:ui:check` **7/7 ALL PASS**（搬运策略未破坏 L6 任何分支）。
- 打包：安全门禁 14 PASS/1 WARN（Electron 45.3.2 落后 45.7.0，不升级）；包清单 **226/226 全部与源码一致**；`package:hash` 15 PASS/2 WARN；`update:check` 9/9（buildSeq=165 闭环自洽）。
- 安装：NSIS `/S` 返回 0，安装后版本 0.1.165；安装目录 `app.js dcae7822…` / `app.css d8c39926…` / `index.html 5d0214c8…` / `rich-preview.mjs 05829e14…` 与解包逐字节一致；`installed:check` / `installed:desktop` / `installed:mcp` 三项全 PASS。安装版已启动 4 进程供人工验证。

## 打包踩坑与处理（历史坑复现）

1. `build:engine` 的 `rmSync(engine/)`（2916 文件）触发批量删除保护 → 打包前把旧 `engine/` **同盘**移到 `release/.old/engine-20261212122216`（零删除），脚本从空目录重建。
2. `build.mjs` 自动把旧 `win-unpacked` 归档到 tmpdir 时跨盘 EXDEV → electron-builder 清空 `locales`（65 文件）又触发批量删除保护 → 手动把 `release/win-unpacked` **同盘**移到 `release/.old/win-unpacked-20261212122243`，再直接跑 `node scripts/build.mjs`（跳过已成功的 omni/reputation/engine 三步，版本仍为 0.1.165）。

## 边界 / 未做

- 记忆帧按当前窗口客户区钳制；窗口变小后原帧会被压回视口内，不保留「越界前的原尺寸」。
- 浮层是 DOM 层；主应用窗口本身的最小化 / 位置仍由 `state-store.mjs` 管，不在本次范围。用户实测仍发现主窗口曾最小化到屏幕外（x=-16000），属上一个版本遗留的窗口状态，重装已重置，如需根治另立任务。
- L4（表面层级与橙点唯一化）仍未做；历史已写盘未登记的 `D:\四级\*.docx` 未补登（补登需扫用户目录，默认不做）。
- **未提交 / 未推送**：`electron/version-meta.json`（buildSeq=165）及本次全部源码改动待 commit。
