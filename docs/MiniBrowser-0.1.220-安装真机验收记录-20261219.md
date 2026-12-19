# MiniBrowser 0.1.220 构建与安装真机验收记录

- 日期：2026-12-19
- 目的：把 U3 启动性能优化（主进程异步 DPAPI / 启动路径重排 / 自检动态加载等）按 R3 红线出包为 0.1.220，并复跑「按 R3 红线构建 → 安装 → 安装版自检 → U2 三项启动门禁 → 真实桌面启动」全流程。
- 结论：**构建、安装、真机验收、U2 三项启动门禁全部通过**（启动性能由 0.1.219 的 firstPaint p50 2593ms 降至 **565ms**）

## 1. 构建（按 R3 红线流程）

| 步骤 | 结果 |
| --- | --- |
| 源码 15 文件备份 | `.workbuddy/backups/source-before-build-0.1.220-20261219-155810/`（15 文件 + `SHA256SUMS`） |
| 换入 R3-208 | `output/MBX-融合版-R3-208/` 的 `app.js`（`b9d612d3…`）、`app.css`（`e450ee58…`）、`skin-loader.cjs`（`f80dc5e7…`）、`skins/*.cjs`、`themes/*.css` |
| 构建前校验 | `node --check app.js` + 全部 cjs 通过；`check-skins` ALL PASS · 29 套主题；R3 marker 10 项全命中（`data-ts-view="academic"`/`mbxRenderAcademic`/`MB_SEARCH`/`MB_SKINS`/`ensureLiquidLoaded`/`MB_SKIN_TS_SITE_DATA`、`R3-LAYOUT-V2`/`R3-ARTIFACT-NO-FIX`/`R3-ARTIFACT-TOOLS-FIX`/`R3-START-CONTRAST-FIX`） |
| 旧 `release/win-unpacked` | electron-builder 自动重建（脚本归档 `rename` 因跨盘 EXDEV 跳过，未影响产物） |
| 构建 | `node scripts/build.mjs` 退出码 0；包清单 **317/317** 与源码一致；`buildSeq` 219 → **220**；`latest.json` 已发布到 release + 本机通道，保留 3 个可回滚版本 |
| 源码还原 | 15/15 `sha256sum -c` 全部 OK（`app.js` `7c541461…`、`app.css` `48de53ae…`） |

**产物**

- `release/MiniBrowser-0.1.220-20261219075916-nsis.exe`：186,343,324 字节（177.7 MB），sha256 `7824ed4489f6fb6faee75a98a42cd99163388c61924eaf4fcb58c8c61f018e18`，未签名
- `release/win-unpacked` 为 0.1.220；`release/buildSeq.json` = `{"seq":220}`；`release/manifest.json` current = `0.1.220`

## 2. 安装

- 方式：`MiniBrowser-0.1.220-20261219075916-nsis.exe /S` 静默安装（oneClick / per-user），退出码 **0**
- 安装目录：`%LOCALAPPDATA%\Programs\omnibox-queryparser`
- `resources/app/electron/version-meta.json`：`buildSeq 220`、`version 0.1.220`、`builtAt 2026-12-19T07:58:27.067Z`
- `resources/app/package.json`：`omnibox-queryparser 0.1.220`

## 3. 文件完整性

- 安装目录 vs `release/win-unpacked/resources/app`：**2508 / 2508 文件 SHA-256 完全一致**（0 缺失、0 多出、0 差异）
- 关键文件哈希：

| 文件 | 安装版 SHA-256 | 对照 |
| --- | --- | --- |
| `app.js` | `b9d612d34abe873e5acd950d8eaf7e300e9a9eeed5b335b37f5ffd7e06d5eb18` | = R3-208 |
| `app.css` | `e450ee58919711ece4ac87254e2244077648a278fbe072ec332dcbc026d5e1f9` | = R3-208 |
| `index.html` | `d3442d0bf210a0bd38805e846d58c1a9ed76130170a8f142abdd3c87d3ecc814` | = 源码 |
| `app/skin-loader.cjs` | `f80dc5e74aa2daefef89d60664e3991b1941216503ca53cfe74a24059278423f` | = R3-208 |
| `electron/work/check-work-mode.mjs` | `987a2e6a9053979fdff6b4526082d4c4ff925a34139e0e862e041075258de2f3` | = 源码 |
| `electron/main.mjs` | `7d6cd7bfc0fca87e33da4368be81ba846e981fb57cbefe2aa54c391bc6923f39` | = 源码（U3 优化版，6200 行） |
| `electron/roundtable/secrets.mjs` | `08aa72df0ad51b46f78c1fb35faa322f8dac9230e0d678b54688a2decd5ce69a` | = 源码（异步 DPAPI / openAsync） |
| `electron/roundtable/engine.mjs` | `c284fd16ae70381e5254d7ab36cd8335ba6d98e3e5d1235a66691eb4c00e3f04` | = 源码（joinToken 保留 + 密钥预热） |
| `electron/roundtable/groups.mjs` | `c5a856d2df253a52cdc55b7d17b3c8471b38fe4a0b26d28937fbc656a9b75e56` | = 源码（prepare 异步预热） |
| `electron/aichat/config.mjs` | `7cf6e323f74274db2de7f725bb2284069bd257cb6dd34e19223a4178b1efdabf` | = 源码（publicStateAsync） |
| `electron/aichat/wire.mjs` | `2edf7e41f4ffac7fadf2ae142a26d05876df325bab5b25c305edeb365a28bce1` | = 源码（懒记忆/技能、config-get 异步） |
| `electron/scholar/main-wire.mjs` | `cb14de18d93d51273db67da074577af06e0cdd66dbd3f4e79b031156418929f0` | = 源码（文献库惰性 Proxy） |
| `electron/engine/launcher.mjs` | `ec1efd2d91c7652e9ceaf8d6c729c42665b6b121de4db1ecfb71e2e0480571c9` | = 源码（startAfterLoad） |

- R3-208 标记 10 项全命中；model3d / proxy / themes / skins 本地更新保留。

## 4. 安装产物自检（指向安装目录）

| 检查 | 结果 |
| --- | --- |
| `node electron/work/check-work-mode.mjs --root <安装版 resources/app>` | **33/33 PASS** |
| 六套 `verify-u1-internal/u2-gates/u3/u5/u6/u7`（`MB_U*_APP=<安装版>`） | **81/81 PASS**（7+15+16+15+18+10） |
| `installed:check` | **PASS**（首启/关闭/重开回读一致、令牌封存） |
| `installed:desktop` | **PASS**（默认关闭/白名单/在途可见/急停/审计脱敏/恢复/runner 可加载） |
| `installed:mcp` | **PASS**（三工具可发现、只读调用不含令牌） |

## 5. U2 三项启动门禁（安装版 0.1.220，真实桌面）

> 本会话 shell 环境带 `ELECTRON_RUN_AS_NODE=1` / `NODE_OPTIONS` / 代理变量，启动前已用 `env -u` 清除。

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| `startup:check` | `node scripts/startup-budget.mjs` | **PASS**：samples 563/597/599/546/680，p50 **597ms** / p95 664ms vs 红线 637ms（基线 531ms +20%）；分段 ready 238 / window 68 / toFirstPaint 283 |
| `startup:check:installed` | `node scripts/startup-budget.mjs --installed --runs 3` | **PASS**：samples 819/718/910，p50 **819ms** / p95 901ms vs 绝对红线 2000ms；分段 ready 409 / window 76 / toFirstPaint 333 |
| `startup:real:installed` | `node scripts/measure-installed-start.mjs --runs 4` | **PASS**：shellReady 545/519/556/525ms（p50 **535ms**），firstPaint 576/542/796/554ms（p50 **565ms**）vs 红线 2000ms |

- 对比 0.1.219：`startup:check:installed` p50 2305 → **819ms**；`startup:real:installed` firstPaint p50 2593 → **565ms**；`startup:check` p50 837 → **597ms**。
- 证据：`perf/startup.json`、`perf/startup.installed.json`、`perf/startup.real.json`；日志 `.tmp/u2-final-startup-source.log`、`.tmp/u2-final-startup-installed.log`、`.tmp/u2-final-startup-real2.log`。
- 注：`perf/startup-budget.installed.json` 仍不存在（未写基线，避免用新基线掩盖历史回归），安装口径只做绝对红线判定。

## 6. 真实桌面启动验收（安装版 0.1.220）

**第一次启动**
- 主进程 PID 996，标题 `迷你浏览器 · Mini Browser`，`Responding=True`，内存 140.4 MB
- 引擎：`GET http://localhost:4321/app` → **HTTP 200，46,134 B**；日志显示复用索引 `documents=561 aliases=574`、本地 embedding 加载 104.03 ms、冷启动 0.09 ms（预算 30 ms）
- 关闭：`CloseMainWindow` 后正常退出（`HasExited=True`），残留 `omnibox-queryparser` 进程 **0** 个

**第二次启动（重开）**
- 主进程 PID 15644，标题 `迷你浏览器 · Mini Browser`，`Responding=True`，内存 141.6 MB
- 引擎：`GET http://localhost:4321/app` → **HTTP 200，46,134 B**；复用已有索引（561/574）
- 关闭后 `HasExited=True`，残留进程 **0** 个

## 7. 回滚资产

- 安装包保留：`release/MiniBrowser-0.1.219-…-nsis.exe`（`aeddb1e4…`）、0.1.218、0.1.215 均在；`%APPDATA%\omnibox-queryparser\updates\installers\` 同步保留
- 文件级备份：`.workbuddy/backups/source-before-build-0.1.220-20261219-155810/`（15 文件 + SHA256SUMS）、`.workbuddy/backups/installed-0.1.215-resources-app-20261219/`（2503 文件 + SHA-256 清单）
- 回滚预演：`npm run rollback -- --to 0.1.219`

## 8. 已知观察（不阻断验收，既有问题）

1. 启动日志既有告警：`[desktop] global emergency stop failed: globalShortcut cannot be used before the app is ready`、`[aichat] [persona] 拒绝 1 项：DIR_UNAVAILABLE`、`[window] 标题栏配色更新失败：Titlebar overlay is not enabled`、`[aichat] [delegation] parent:cancel`（关闭时 4 条）。
2. 测量环境提示：外部 CDP 真实启动测量在窗口被遮挡/桌面空闲时可能遇到 rAF 节流（样本作废，`firstPaint` 极大）；重跑即可，非产品问题。
3. 未覆盖：U1 真人验收、U10 git 提交/推送、U12 MSIX。
