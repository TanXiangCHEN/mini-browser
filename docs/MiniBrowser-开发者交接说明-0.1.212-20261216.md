# Mini Browser 开发者交接说明（0.1.212 · 2026-12-16）

## 1. 交付物

| 项 | 值 |
| --- | --- |
| 版本 | `0.1.212`（buildSeq 212） |
| 安装包 | `release/MiniBrowser-0.1.212-20261216153855-nsis.exe` |
| 安装包 SHA-256 | `e01d9fa6f2345c1a8a8ddb14ea5989e3a5ed0d7287e65d4558b300a14719bd1b` |
| 安装包大小 | 186,271,286 字节（约 177.6 MB），未签名 |
| 包清单 | 298/298 文件与换入 R3-208 后的源码逐字节一致 |
| 便携包 | `release/MiniBrowser-0.1.212-Portable.zip`（本说明所在 zip，解压即用） |
| 运行时 | Electron 45.3.2 / Chromium 156 / Node >= 22 |
| 源码基线 | `package.json` 0.0.1（构建时临时注入版本号）；R3 UI 真相源 `output/MBX-融合版-R3-208/` |
| 已安装版（本机） | 0.1.210（本次未执行安装，避免覆盖用户已装版本） |

## 2. 本包内容

- `release/win-unpacked` 完整程序（不含 `debug.log`）：`omnibox-queryparser.exe`、Electron 运行时、`resources/app`（含 `app/work-mode-model.cjs`、`app/work-mode-view.cjs`、`app/omnibox-facade.cjs`、`app/skins/*`、`themes/*`、`electron/work/*` 等全部模块）、`resources/sandbox-host/mbx-sandbox-host.exe`。
- `Start MiniBrowser.bat` 启动脚本与 29 套主题的说明文档/总览图（沿用 0.1.180 模板）。
- `README.txt`：面向使用者的说明（启动、主题、数据目录、注意事项）。
- `开发者交接说明-0.1.212-20261216.md`：本文件。
- `未完成任务规划-20261216.md`：全部未完成任务的优先级、依赖与验收口径。

## 3. 相对上一版的变化

相对 0.1.211（今天 14:34 构建）新增：

- **Codex 式工作模式运行时（P0–P5）**：统一工具注册表、策略引擎、运行状态持久化、审批泛化、补丁事务与验证、受控进程执行、Windows AppContainer 原生沙箱宿主、语义桌面工具、模型推理能力适配（`electron/work/*`、`electron/aichat/reasoning.mjs`、`request-shape.mjs`、`electron/desktop/semantic*.mjs`、`resources/sandbox-host/*`）。
- **Task 13 工作模式控制面**：preload `ai` 域新增 9 个方法（`workStart/workState/workPause/workResume/workStop/workApprove/workReject/workRollback/onWorkEvent`，顶层仍 12 键）；主进程 `electron/work/control.mjs`；渲染层四区面板（`app/work-mode-model.cjs`、`app/work-mode-view.cjs`，R3-208 `app.js/app.css` 内 `MB_WORK_MODE`、`.wm-*` 样式）。
- 包内文件数 270 → 298；`index.html` 引入工作模式两个脚本；`preload.cjs` 平铺旧键 382 → 391（棘轮同步）。

相对 0.1.195（上一次便携 zip）：合入了 0.1.196–0.1.212 全部内容，包括 R3 融合版（26+ 主题、学术工作台、起始页 V2）、Task 1–10（质量门禁、29 主题按需加载、多标签休眠、可访问性收敛、跨页对比与本地资料检索、IPC 门面收口）以及本节的 P0–P5 与 Task 13。

## 4. 特性开关（默认全部关闭）

以下开关 rollout 为 0，需在设置/内部覆盖中显式开启后才会启用：

- `agent.workRuntimeV2`：工作运行时 V2 与控制面（关闭时控制面显示 `data-work-mode="legacy"` 降级说明，旧“工作模式”开关行为不变）。
- `agent.nativeSandbox`：Windows AppContainer 隔离沙箱（关闭时进程工具走 guarded 模式）。
- `agent.desktopSemanticTools`：语义桌面工具。
- `agent.reasoningControls`：推理档位适配（fast / balanced / deep）。

## 5. 已验证

- `vitest run`：154 文件 / 1298 项通过；`node --test` 段 109/109。
- `tsc --noEmit` 0 错；ESLint 改动文件 0 错；Prettier 新建/改动脚本干净。
- `security:check --offline`：23 PASS · 4 WARN · 0 FAIL（构建前置 `--gate` 通过）。
- `skins:check` 29 套主题 ALL PASS；`app:check` PASS；`v5a:ui:check` 15/15；`aichat:check` 243/243。
- `work:p1` 10/10、`work:p2` 10/10、`work:p4` 7/7、`work:p5` 8/8。
- `verify:all:fast`：94/95（唯一失败 `work:p3:check` 为自动化命令沙箱内 AppContainer 子进程 `exit=5` 的环境限制；独立桌面会话复跑为 `[work-p3] 6/6 checks passed`）。
- 构建后源码树已按备份逐字节还原（15/15 哈希一致，`app.js` 回到 `bf62035d…`、`app.css` 回到 `de97089e…`、`index.html` 回到 `96c30676…`）。

## 6. 已知限制与未完成项

- 真人验收未执行（Task 8 的 5 人测试 0/5；Task 11 的 11 类人工场景未签字）。
- 完整档 `verify:all` 中 5 项 GUI/启动门禁需在稳定桌面环境复测；启动 P50/P95 当前未达红线。
- `work:p3:check` 需在真实桌面会话运行，自动化沙箱内固定失败。
- 沙箱 `network=allowlist` 当前等同 `off`；`mbxsandbox.*` 残留 profile 未清理；依赖镜像复制较慢。
- 安装包未签名（分发前需 OV 证书）。
- `git` 未提交：`main` 领先 `origin/main` 6 个提交，工作树含大量未提交改动；`electron/version-meta.json` 已更新为 0.1.212，需随包提交。
- 完整清单与排期见 `未完成任务规划-20261216.md`（仓库内 `docs/MiniBrowser-未完成任务规划-20261216.md`）。

## 7. 重新出包（必须遵守 R3 红线）

1. 备份根目录 `app.js`、`app.css`、`index.html`、`liquid-start.js`、`app/skin-loader.cjs`、`app/skins/*.cjs`、`themes/*.css` 并记录 SHA-256。
2. 把 `output/MBX-融合版-R3-208/` 的 `app.js`、`app.css`、`skin-loader.cjs`、`skins/*.cjs`、`themes/*.css` 换入根目录对应位置（保留根目录 `app/skins/registry.cjs`）。
3. `node --check app.js` 与全部 cjs；`node scripts/check-skins.mjs`；marker 校验；`node scripts/check-security.mjs --gate`。
4. 移走旧 `release/win-unpacked`（须同盘移动，否则 `EXDEV` 会导致 electron-builder 清理被 safe-delete 拦截）。
5. `node scripts/build.mjs`（不要直接 `npm run build`）。
6. 按备份逐字节还原源码并校验哈希。
7. 安装态验收：版本 / `app.js`、`app.css` 哈希 / R3 与工作模式 marker / 29 主题 / 回滚演练。

## 8. 回滚

- 可回滚安装包：`release/MiniBrowser-0.1.211-20261216063510-nsis.exe`（sha256 `00ed48ad…`）、`release/MiniBrowser-0.1.210-20261216045706-nsis.exe`（sha256 `9b1f78f5…`）。
- 静默安装：`Start-Process "<路径>\MiniBrowser-0.1.211-20261216063510-nsis.exe" -ArgumentList "/S" -Wait`。
- 源码级回滚：工作树大量改动未提交，不得 `git reset --hard` / `git checkout --`，按备份逐文件核对。
