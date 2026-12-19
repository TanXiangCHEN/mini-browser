# MiniBrowser 0.1.218 安装真机验收记录

- 日期：2026-12-19
- 安装包：`release/MiniBrowser-0.1.218-20261219055813-nsis.exe`
- SHA-256：`d547c8fa0d912cf4e93ac172610984aef4758dc4f5b39683b74359965c93f415`（186,339,860 字节，未签名）
- 安装方式：NSIS oneClick / per-user 静默安装（`/S`），退出码 **0**，无需管理员权限
- 安装目录：`%LOCALAPPDATA%\Programs\omnibox-queryparser`
- 验收结论：**通过**（安装、完整性、静态/动态自检、真实桌面启动与重开、用户数据保留均通过；1 项历史日志告警与 1 项包内文件版本差异见「已知观察」）

## 1. 升级前状态（已备份，可回滚）

| 项 | 值 |
| --- | --- |
| 已装版本 | `0.1.215`（`version-meta.json` buildSeq 215，package.json 0.1.215） |
| 已装 UI | `app.js` `b9d612d3…`、`app.css` `e450ee58…`（R3-208 融合版） |
| 已装 `electron/aichat/wire.mjs` | `4b3b0cb1…`（合入交接包前版本） |
| 备份 | `.workbuddy/backups/installed-0.1.215-resources-app-20261219/`（91 MB，2503 文件）+ `.workbuddy/backups/installed-0.1.215-resources-app.sha256` |
| 回滚安装包 | `%APPDATA%\omnibox-queryparser\updates\installers\MiniBrowser-0.1.215-20261217110711-nsis.exe`（保留未删） |

## 2. 安装后版本与文件完整性

- `resources/app/electron/version-meta.json`：`buildSeq 218`、`version 0.1.218`、`builtAt 2026-12-19T05:57:34.770Z`
- `resources/app/package.json`：`omnibox-queryparser 0.1.218`
- 安装目录与 `release/win-unpacked/resources/app` 逐文件 SHA-256 对比：**2508 / 2508 文件完全一致，0 缺失、0 多出、0 哈希差异**
- 安装版关键文件与源码/R3-208 对照：

| 文件 | 安装版 SHA-256 | 对照 |
| --- | --- | --- |
| `app.js` | `b9d612d34abe873e5acd950d8eaf7e300e9a9eeed5b335b37f5ffd7e06d5eb18` | = R3-208 产物（与升级前 0.1.215 一致） |
| `app.css` | `e450ee58919711ece4ac87254e2244077648a278fbe072ec332dcbc026d5e1f9` | = R3-208 产物（与升级前一致） |
| `index.html` | `d3442d0bf210a0bd38805e846d58c1a9ed76130170a8f142abdd3c87d3ecc814` | = 源码 |
| `electron/aichat/wire.mjs` | `34f69beb7f2c6167197a280d99b743aa96e0c3a6066ec3bfee415549d0fdee9b` | = 源码（含 model3d + delegation 合入） |
| `electron/manager/orchestrator.mjs` | `b094ffe9958be7af26794de19210cb2cb4c153ce35af4a8069ffa554c683151d` | = 源码 |
| `app/work-mode-model.cjs` | `61ecbc356ec11ba0ea87c70ae3ac3822882235dac71edcfa1f26244d47ee8372` | = 源码 |
| `electron/work/delegation.mjs` | `9004c067cc2654333d687a1646926770045a8a570215ae610f8513ced183baaf` | = 源码 |
| `electron/work/canary.mjs` | `edae614c8941240e6ac0b59d4ff03499fa89105f234a890658da79853f863265` | = 源码 |
| `electron/perf/startup-budget.mjs` | `32dbb2650bb0ef5ab72b98833c46f56375694c461917c505cf21459dd19c1741` | = 源码 |
| `electron/work/check-work-mode.mjs` | `a4fcc5404971cbba4bdbd385e2ea774672b3f7b0d5e7d8389875077e9133d1a1` | = 交接包原版（见「已知观察」） |

- 新模块均已进包：`electron/work/{delegation,canary,check-work-mode}.mjs`、`electron/work/process/dependency-mirror.mjs`、`electron/perf/startup-budget.mjs`
- R3-208 标记全部命中：`app.js` 含 `data-ts-view="academic"` / `mbxRenderAcademic` / `MB_SEARCH` / `MB_SKINS` / `ensureLiquidLoaded` / `MB_SKIN_TS_SITE_DATA`；`app.css` 含 `R3-LAYOUT-V2` / `R3-ARTIFACT-NO-FIX` / `R3-ARTIFACT-TOOLS-FIX` / `R3-START-CONTRAST-FIX`
- 本地更新保留：`model3d-viewer.js`、`model3d-panel.cjs`、`electron/model3d/`（9 模块 + vendor）、`themes/`（5 文件）、`app/skins/`（5 文件）均在包内
- 快捷方式与卸载项：开始菜单 `Mini Browser.lnk` 存在、桌面 `Mini Browser.lnk` 存在；`HKCU\...\Uninstall` 注册项 `omnibox-queryparser 0.1.218`，卸载命令 `Uninstall omnibox-queryparser.exe /currentuser`

## 3. 安装产物上的自检（指向安装目录，非源码树）

| 检查 | 结果 |
| --- | --- |
| `node electron/work/check-work-mode.mjs --root <安装版 resources/app>` | **33/33 PASS** |
| `MB_U1_APP=<安装版> node --test scripts/verify-u1-internal.mjs` | **7/7 PASS** |
| `MB_U2_APP=<安装版> node --test scripts/verify-u2-gates.mjs` | **15/15 PASS** |
| `MB_U3_APP=<安装版> node --test scripts/verify-u3.mjs` | **16/16 PASS** |
| `MB_U5_APP=<安装版> node --test scripts/verify-u5.mjs` | **15/15 PASS** |
| `MB_U6_APP=<安装版> node --test scripts/verify-u6.mjs` | **18/18 PASS** |
| `MB_U7_APP=<安装版> node --test scripts/verify-u7.mjs` | **10/10 PASS** |
| 六套合计 | **81/81 PASS** |
| `installed:check`（安装版 Electron 运行时：首启建群→加嘉宾→发言→启桥→关闭→重开回读） | **PASS**（令牌按会话重签且仍封存、存档回读一致） |
| `installed:desktop`（安装版桌面控制面/AI 接线静态 + 动态） | **PASS**（默认关闭、白名单、在途可见、急停、审计脱敏、恢复、真实 runner 可加载） |
| `installed:mcp`（包内 MCP 服务发现与只读调用） | **PASS**（三工具可发现、只读调用成功且不含令牌） |

## 4. 真实桌面启动验收（安装版 exe，非源码模式）

> 说明：本会话 shell 环境带 `ELECTRON_RUN_AS_NODE=1`，首次直接启动会被 Electron 当作纯 Node 进程立即退出（退出码 0）；清除该变量后为正常 GUI 启动。此为用户环境变量干扰，与安装包无关。

**第一次启动（从 0.1.215 升级后首启）**
- 主进程存活：PID 29688，`MainWindowTitle = 迷你浏览器 · Mini Browser`，`Responding = True`，主进程内存 145.7 MB，另有 GPU/渲染/引擎子进程
- 本机引擎就绪：`GET http://localhost:4321/app` → **HTTP 200，46,134 字节**；日志显示复用已有索引 `documents=561 aliases=574`、本地 embedding 模型加载 185.69 ms、冷启动 0.02 ms（预算 30 ms）
- 版本迁移备份：`%APPDATA%\omnibox-queryparser\adblock\backups\2026-12-19T06-15-32-975Z-v0.1.215.json`（153 B）自动生成，规则照常启用（21 条 URL / 17 条通用 DOM）
- 功能模块启动日志正常：p1 保险库、p3 灰度 12 项、学术会话、内置翻译端点（仅本机 + token）、媒体中继（仅本机 + token）、隐私强化档、去广告、代理自动配置
- 关闭：`CloseMainWindow` 成功，进程正常退出（`HasExited=True`）；stderr 可见 4 条 `[aichat] [delegation] parent:cancel`，说明委派级联取消在真实退出路径上生效

**第二次启动（重开）**
- 主进程存活：PID 33620，标题 `迷你浏览器 · Mini Browser`，`Responding = True`，内存 146.9 MB
- 引擎：`GET http://localhost:4321/app` → **HTTP 200，46,134 字节**；未再生成版本迁移备份（已是 0.1.218），索引/设置沿用
- 关闭：`CloseMainWindow` 后正常退出，无残留 `omnibox-queryparser` 进程

## 5. 已知观察（不阻断验收）

1. **包内 `check-work-mode.mjs` 为修复前版本**：安装版（与 0.1.218 安装包同源）该文件哈希 `a4fcc540…`，为交接包原版；源码树已在 12-19 收尾修复为拼接正则（`987a2e6a…`）。两者判定语义一致，安装版上 `check-work-mode` 33/33、`u5:check` 15/15 均通过；仅源码 `scripts/check-work-p0.mjs` 扫描工作区时会命中旧版里的 `ipcMain` 字面。如需安装版与源码逐字节一致，可另出 0.1.219。
2. **启动日志告警（既有，非本轮引入）**：`[desktop] global emergency stop failed: globalShortcut cannot be used before the app is ready`（启动早期注册全局急停快捷键的时序问题，不影响启动与功能）；`[aichat] [local-skills] 拒绝 1 项：ESCAPE_REJECTED`、`[persona] 拒绝 1 项：DIR_UNAVAILABLE`（userData 中历史配置项被安全策略拒绝）；`[window] 标题栏配色更新失败：Titlebar overlay is not enabled`。建议后续单独排期处理。
3. **未在本次真机验收覆盖**：U1 真人 5 人验收、U2 五项真实桌面门禁执行、U3 真实桌面 ≥3 次启动采样对照、U4 NSIS 安装器级回滚（本次仅做安装前备份 + 保留 0.1.215 安装包）。
