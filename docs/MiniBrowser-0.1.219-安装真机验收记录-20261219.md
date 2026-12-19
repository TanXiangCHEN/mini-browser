# MiniBrowser 0.1.219 构建与安装真机验收记录

- 日期：2026-12-19
- 目的：出 0.1.219 收口包，使安装包内 `electron/work/check-work-mode.mjs` 与源码修复版（`987a2e6a…`）逐字节一致，并复跑「按 R3 红线构建 → 安装 → 真机验收」全流程。
- 结论：**构建、安装、真机验收全部通过**

## 1. 构建（按 R3 红线流程）

| 步骤 | 结果 |
| --- | --- |
| 源码 15 文件备份 | `.workbuddy/backups/source-before-build-0.1.219-20261219-142252/`（15 文件 + `SHA256SUMS`） |
| 换入 R3-208 | `output/MBX-融合版-R3-208/` 的 `app.js`（`b9d612d3…`）、`app.css`（`e450ee58…`）、`skin-loader.cjs`（`f80dc5e7…`）、`skins/*.cjs`、`themes/*.css` |
| 构建前校验 | `node --check` 全过；`check-skins` ALL PASS · 29 套主题；R3 marker 10 项全命中（`data-ts-view="academic"`/`mbxRenderAcademic`/`MB_SEARCH`/`MB_SKINS`/`ensureLiquidLoaded`/`MB_SKIN_TS_SITE_DATA`、`R3-LAYOUT-V2`/`R3-ARTIFACT-NO-FIX`/`R3-ARTIFACT-TOOLS-FIX`/`R3-START-CONTRAST-FIX`） |
| 旧 `release/win-unpacked` | 归档至 `.tmp/win-unpacked-0.1.218-20261219-142304` |
| 构建 | `node scripts/build.mjs` 退出码 0；包清单 **317/317** 与源码一致；`buildSeq` 218 → **219**；`latest.json` 已发布到 release + 本机通道，保留 3 个可回滚版本 |
| 源码还原 | 15/15 `sha256sum -c` 全部 OK（`app.js` `7c541461…`、`app.css` `48de53ae…`、`index.html` `d3442d0b…`、`app/skin-loader.cjs` `6884b386…`） |

**产物**

- `release/MiniBrowser-0.1.219-20261219062350-nsis.exe`：186,340,043 字节（177.7 MB），sha256 `aeddb1e4b14e10233295af97b05c9645094f314b25deb9c0860bfbc244b3e793`，未签名
- `release/win-unpacked` 为 0.1.219；`release/buildSeq.json` = `{"seq":219}`；`release/manifest.json` current = `0.1.219`

## 2. 安装

- 方式：`MiniBrowser-0.1.219-20261219062350-nsis.exe /S` 静默安装（oneClick / per-user），退出码 **0**
- 安装目录：`%LOCALAPPDATA%\Programs\omnibox-queryparser`
- `resources/app/electron/version-meta.json`：`buildSeq 219`、`version 0.1.219`、`builtAt 2026-12-19T06:23:13.765Z`
- `resources/app/package.json`：`omnibox-queryparser 0.1.219`
- 注册表卸载项：`omnibox-queryparser 0.1.219`；开始菜单与桌面 `Mini Browser.lnk` 均存在

## 3. 文件完整性

- 安装目录 vs `release/win-unpacked/resources/app`：**2508 / 2508 文件 SHA-256 完全一致**（0 缺失、0 多出、0 差异）
- 关键文件哈希：

| 文件 | 安装版 SHA-256 | 对照 |
| --- | --- | --- |
| `app.js` | `b9d612d34abe873e5acd950d8eaf7e300e9a9eeed5b335b37f5ffd7e06d5eb18` | = R3-208（与 0.1.215/0.1.218 相同） |
| `app.css` | `e450ee58919711ece4ac87254e2244077648a278fbe072ec332dcbc026d5e1f9` | = R3-208（与 0.1.215/0.1.218 相同） |
| `index.html` | `d3442d0bf210a0bd38805e846d58c1a9ed76130170a8f142abdd3c87d3ecc814` | = 源码 |
| `app/skin-loader.cjs` | `f80dc5e74aa2daefef89d60664e3991b1941216503ca53cfe74a24059278423f` | = R3-208 |
| `electron/work/check-work-mode.mjs` | `987a2e6a9053979fdff6b4526082d4c4ff925a34139e0e862e041075258de2f3` | **= 源码修复版（0.1.218 遗留差异已消除）** |
| `electron/work/delegation.mjs` | `9004c067cc2654333d687a1646926770045a8a570215ae610f8513ced183baaf` | = 源码 |
| `electron/work/canary.mjs` | `edae614c8941240e6ac0b59d4ff03499fa89105f234a890658da79853f863265` | = 源码 |
| `electron/work/process/dependency-mirror.mjs` | `2fee4662c8b98bb952bb0deb4b5c2cdd135ca00b24781fb31f822d572dfb69c2` | = 源码 |
| `electron/perf/startup-budget.mjs` | `32dbb2650bb0ef5ab72b98833c46f56375694c461917c505cf21459dd19c1741` | = 源码 |
| `electron/aichat/wire.mjs` | `34f69beb7f2c6167197a280d99b743aa96e0c3a6066ec3bfee415549d0fdee9b` | = 源码（含 model3d + delegation） |

- R3-208 标记 10 项全命中；model3d / proxy / themes / skins 本地更新保留。

## 4. 安装产物自检（指向安装目录）

| 检查 | 结果 |
| --- | --- |
| `node electron/work/check-work-mode.mjs --root <安装版 resources/app>` | **33/33 PASS** |
| 六套 `verify-u1-internal/u2-gates/u3/u5/u6/u7`（`MB_U*_APP=<安装版>`） | **81/81 PASS**（7+15+16+15+18+10） |
| `installed:check` | **PASS**（首启/关闭/重开回读一致、令牌封存） |
| `installed:desktop` | **PASS**（默认关闭/白名单/在途可见/急停/审计脱敏/恢复/runner 可加载） |
| `installed:mcp` | **PASS**（三工具可发现、只读调用不含令牌） |

## 5. 真实桌面启动验收

> 本会话 shell 环境带 `ELECTRON_RUN_AS_NODE=1`，启动前已清除该变量及 `NODE_OPTIONS`、代理环境变量。

**第一次启动（0.1.218 → 0.1.219 升级首启）**
- 主进程 PID 27312，标题 `迷你浏览器 · Mini Browser`，`Responding=True`，内存 144.3 MB
- 引擎：`GET http://localhost:4321/app` → **HTTP 200，46,134 B**；日志显示复用索引 `documents=561 aliases=574`、本地 embedding 加载 117.13 ms、冷启动 0.02 ms（预算 30 ms）
- 版本迁移：自动生成去广告规则备份 `%APPDATA%\omnibox-queryparser\adblock\backups\2026-12-19T06-25-53-095Z-v0.1.218.json`（153 B），规则照常启用（21 条 URL / 17 条通用 DOM）
- 关闭：`CloseMainWindow` 后正常退出（`HasExited=True`），stderr 4 条 `[aichat] [delegation] parent:cancel`

**第二次启动（重开）**
- 主进程 PID 15580，标题 `迷你浏览器 · Mini Browser`，`Responding=True`，内存 143.9 MB
- 引擎：`GET http://localhost:4321/app` → **HTTP 200，46,134 B**；未再生成版本迁移备份（已是 0.1.219）
- 关闭后 `HasExited=True`，残留 `omnibox-queryparser` 进程 **0** 个

## 6. 回滚资产

- 安装包保留：`release/MiniBrowser-0.1.218-…-nsis.exe`（`d547c8fa…`）、`release/MiniBrowser-0.1.215-…-nsis.exe`、`%APPDATA%\omnibox-queryparser\updates\installers\` 内 0.1.215 / 0.1.218 / 0.1.219 均在
- 文件级备份：`.workbuddy/backups/installed-0.1.215-resources-app-20261219/`（2503 文件 + SHA-256 清单）、`.workbuddy/backups/source-before-build-0.1.219-20261219-142252/`（15 文件 + SHA256SUMS）
- 归档：`.tmp/win-unpacked-0.1.218-20261219-142304`（0.1.218 未打包目录）

## 7. 已知观察（不阻断验收，既有问题）

1. 启动日志既有告警：`[desktop] global emergency stop failed: globalShortcut cannot be used before the app is ready`、`[aichat] [local-skills] 拒绝 1 项：ESCAPE_REJECTED`、`[aichat] [persona] 拒绝 1 项：DIR_UNAVAILABLE`、`[window] 标题栏配色更新失败：Titlebar overlay is not enabled`。
2. 未覆盖：U1 真人验收、U2 五项真实桌面门禁、U3 真实性能采样、U4 NSIS 安装器级回滚演练、U10 git 提交/推送、U12 MSIX。
