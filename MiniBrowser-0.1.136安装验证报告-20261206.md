# MiniBrowser 0.1.136 打包安装验证报告（项目群「自动化任务」Tab + M7 遗留边界）

日期：2026-12-06
范围：把工作树中 M7（嘉宾匹配 / 跨进程回报 / 多群并发）与「项目群抽屉新增自动化任务 Tab」改动打包为 0.1.136，静默安装到本机并校验。基线 0.1.135 → 目标 0.1.136。

## 1. 打包

- 打包前只读核对：版本三处一致（buildSeq=135 / version-meta 0.1.135 / latest.json 0.1.135）；无运行中的浏览器实例；工作树 ahead=2（M1–M6 + S6–S12c 已提交未 push）。
- 旧产物同盘归档（零删除）：`engine/` → `_archive/engine-before-0.1.136-20261206215422`，`release/win-unpacked/` → `_archive/win-unpacked-before-0.1.136-20261206215422`。
- `npm run build` 成功：版本 `0.1.136`，buildSeq 135 → 136；前置安全门禁 14 PASS / 1 WARN / 0 FAIL（唯一 WARN 是上游 Electron 版本巡检网络不可达，改跑 security:check 手动确认）。
- 产物：`release/MiniBrowser-0.1.136-20261206135520-nsis.exe`，149.9 MB（157,215,521 B）。
- SHA-256：`33cdc26ccf62b6fd24aede477980d1566e9e3e21958f998de8857928f8bea74e`
- 包清单：185/185 文件与源码一致（含本轮新增的 matching / peer-bridge / run-registry 与更新后的 app.js）。
- 自动更新闭环：latest.json 已写入 `release/` + 本机两个更新通道（buildSeq=136），安装包稳定副本 2 份，版本标记 2 份；从源头避免清单漂移复现。
- 构建噪声 `blocklist.json` 的 `updatedAt` 按历史惯例还原，工作树只保留 `version-meta.json` 的 136 标记。

## 2. 安装

- 安装方式：直接执行 `MiniBrowser-0.1.136-...-nsis.exe /S`（按项目惯例不用 `START /WAIT`，避免假成功），退出码 0。
- 安装**确实落地**（回读已装目录，非仅看退出码）：
  - 已装 `resources/app/electron/version-meta.json` = `0.1.136` / buildSeq 136；
  - `omnibox-queryparser.exe` mtime 更新为 2026-12-06 21:55:14（+0800）；
  - 已装 `app.js` 含 `data-rt-tab="automation"`（本轮新增 Tab）；
  - 已装 `electron/manager/` 含 `matching.mjs`（M7 模块）。

## 3. 校验

| 校验 | 结果 |
|---|---|
| `npm run package:hash` | **15 PASS / 2 WARN / 0 FAIL**，包内文件哈希 **185/185** 一致；WARN 为 Electron 上游落后 + 安装包未签名（本机自用已知取舍） |
| `npm run update:check` | **9/9**，buildSeq=136，仓库 / 主通道 / 兼容通道 / 运行时选路四处一致，安装包 sha256 吻合 |
| `npm run installed:check` | PASS（零 node_modules、SQLite 首启/重开回读、令牌封存） |
| `npm run installed:desktop` | PASS（桌面控制面静态接线 + 运行时急停 / 审计 / 白名单） |
| `npm run installed:mcp` | PASS（包内 MCP 三工具可发现且只读调用无令牌） |
| `npm run verify:all:fast` | **58/58 ALL_GREEN**（163.9s） |

## 4. 状态与边界

- 远端 `origin/main` = 0.1.135 的两个提交（`b8333a7` / `f45b9bf`），本地仍 ahead=2；**本轮 M7 + 自动化任务 Tab 改动未提交、未 push**（用户本次只要求「打包安装」，未要求提交）。
- 安装包未签名（本机自用已知取舍；对外分发需 OV 证书；商店轨 MSIX 由微软认证后重签）。
- 注册表版本回读未执行（`reg.exe` 被安全策略拦截）；版本真相以 `release/buildSeq.json` + 已装 `version-meta.json` + 通道 latest.json 三处一致为准。
- 本轮未对外发布、未上报崩溃 / 同步后端（URL + token 仍待用户提供）。
