# MiniBrowser 0.1.194 · V5a 打包安装真机验证报告

- 日期：2026-12-15
- 版本：0.1.194（buildSeq=194，channel=stable）
- 验证目标：V5a 跨源搜索合流在正式安装包中的落地与运行时行为
- 结论：**全部通过，安装版已启动**

## 1. 安装包

| 项目 | 值 |
| --- | --- |
| 安装包 | `release/MiniBrowser-0.1.194-20261215041319-nsis.exe` |
| 大小 | 150.2 MB |
| SHA-256 | `3c38eb4088765a10e6aa6031aec77a21aac274bcc162528ac8b8a01b201c9aaf` |
| 安装方式 | `/S` 静默安装，exit 0 |
| 安装目录 | `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser` |
| 安装态版本 | 0.1.194 / buildSeq=194（与源码、包内一致） |

构建前归档旧产物：`D:/engine-pre194-1797307953`、`D:/win-unpacked-pre194-1797307953`，避免重复预编译触发批量删除保护。

## 2. 提交记录

| Commit | 内容 |
| --- | --- |
| `c380d2c` | V5a 跨源搜索合流源码 |
| `0c00a48` | 0.1.194 版本元数据（信誉列表、评测报告随包同步） |

未执行 push；工作区仅剩 `MiniBrowser-29Themes-0.1.180/` 与 `tmp/` 两个历史目录，无源码漂移。

## 3. 打包前门禁

- `verify:all:fast`：**83/83 ALL_GREEN**（含新增 `v5a:search:check` 13/13、`v5a:ui:check` 10/10）
- `eval:search:gate` 仍保留在夜测档，未进入 fast
- `main.mjs` 保持 6075 行零改动；无新增 IPC；未触碰 `queryParser`、scholar SQL、`papers.note`

## 4. 包与通道校验

| 检查 | 结果 |
| --- | --- |
| 包清单一致性 | 240/240 文件与源码一致 |
| `package:hash` | 15 PASS / 2 WARN / 0 FAIL（WARN 仅为本机自用未签名） |
| `update:check` | 9/9，buildSeq=194；latest.json、安装包 sha256、稳定副本、运行时双通道全部自洽 |

## 5. 安装态回读

源码与安装目录逐文件 SHA-256 比对，10 个关键文件全部一致：

`app.js`、`app.css`、`index.html`、`electron/main.mjs`、`electron/version-meta.json`、`electron/aichat/conv-store.mjs`、`electron/aichat/wire.mjs`、`electron/preload.cjs`、`electron/selftest/self-test.mjs`、`electron/window/controls.mjs`

安装态验收三项全部 PASS：

- `installed:check`：包内运行依赖与首启/重开回读
- `installed:desktop`：桌面控制面（默认关闭、白名单、急停、审计脱敏）
- `installed:mcp`：MCP 三工具可发现、只读调用无令牌

## 6. V5a 安装态真机 UI 回读（10/10 ALL PASS）

| 检查项 | 结果 |
| --- | --- |
| `V5a_tabs` | 网页/文献页签存在且可切换 |
| `V5a_allSources` | 全部范围返回跨源结果 |
| `V5a_fixedOrder` | 固定顺序「网页 → 文献 → AI 内部」 |
| `V5a_webOnly` | 网页范围只返回历史/书签 |
| `V5a_webZeroIpc` | 网页范围零 IPC 调用 |
| `V5a_libraryOnly` | 文献范围只返回文献库结果 |
| `V5a_noSessionEmpty` | 无会话时 `NO_SESSION` 降级为空结果 |
| `V5a_noSessionNoToast` | 无会话不弹 toast |
| `V5a_timeoutEmpty` | 超时降级为空结果 |
| `V5a_timeoutNoToast` | 超时不弹 toast |

证据：`C:\Users\谭向晨\AppData\Local\Temp\v5a-ui-1797308095227-13800\v5a-ui-evidence.json`

## 7. 窗口控制键安装态回读（13/13 ALL PASS）

`L10_threeButtons`、`L10_nativeButtons`、`L10_closeIsX`、`L10_minMaxIcons`、`L10_noDrag`、`L10_closeHoverDanger`、`L10_ipcActions`、`L10_keyboardFocus`、`L10_maxIconSync`、`L10_realMinimize`、`L10_realMaximize`、`L10_realState`、`L10_realCloseCommand` 全部通过。

## 8. 运行状态

安装版已启动，主窗口 PID **28612**，标题「迷你浏览器 · Mini Browser」。

## 9. 覆盖口径与边界（与 V5a 拍板一致）

- 历史、书签：渲染层直筛，零 IPC，2/4
- 文献库：复用 `library:list({query})`，标题/DOI，1/4
- AI 工作模式内部：复用 `aichat:search({scope:'all'})`，无会话时为空
- 笔记：明确 deferred，不进入 V5a；对外表述为「3/4 + AI 内部复用」，不宣称 4/4

## 10. 证据日志

`.tmp/build-194-pregate.log`、`.tmp/build-194.log`、`.tmp/package-hash-194.log`、`.tmp/update-check-194.log`、`.tmp/installed-check-194-real.log`、`.tmp/installed-desktop-194-real.log`、`.tmp/installed-mcp-194-real.log`、`.tmp/v5a-installed-ui-194.log`、`.tmp/l10-installed-194.log`
