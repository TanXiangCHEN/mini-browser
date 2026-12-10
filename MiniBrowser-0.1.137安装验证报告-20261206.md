# MiniBrowser 0.1.137 打包安装验证报告（自动化任务第二期）

日期：2026-12-06
范围：把工作树中自动化任务优化第一期（成员统一 / 管理员风格 / 手动任务 / 时长任选 / 立即终止）与第二期（对话进群 / 模型省钱效率策略 / 桌面 CLI 成员唤醒），连同此前 M7 与项目群「自动化任务」Tab，打包为 0.1.137，静默安装到本机并校验。基线 0.1.136 → 目标 0.1.137。

## 1. 打包

- 打包前只读核对：版本三处一致（buildSeq=136 / version-meta 0.1.136 / latest.json 0.1.136）；工作树 ahead=2，含 M7 + Tab + 第一期 + 第二期未提交改动。
- 旧产物同盘归档（零删除）：`engine/` → `_archive/engine-before-0.1.137-20261206225249`，`release/win-unpacked/` → `_archive/win-unpacked-before-0.1.137-20261206225249`。
- `npm run build` 成功：版本 `0.1.137`，buildSeq 136 → 137；前置安全门禁 14 PASS / 1 WARN / 0 FAIL（唯一 WARN 是上游 Electron 版本巡检网络不可达，改跑 security:check 手动确认）。
- 产物：`release/MiniBrowser-0.1.137-20261206145339-nsis.exe`，149.9 MB（157,233,331 B）。
- SHA-256：`aba24405b82ff702771949ef27c0caf3ab5ad395e341b1bbd9c604c9926ffb18`
- 包清单：191/191 文件与源码一致（185 → 191，新增 chatter / cli-agents / model-policy / members / style / manual-tasks 等第二期与第一期模块）。
- 自动更新闭环：latest.json 已写入 `release/` + 本机两个更新通道（buildSeq=137），安装包稳定副本 2 份，版本标记 2 份。
- 构建噪声 `blocklist.json` 的 `updatedAt` 按历史惯例还原，工作树只保留 `version-meta.json` 的 137 标记。

## 2. 安装

- 安装前发现 4 个运行中的 `omnibox-queryparser.exe`（PID 28872 / 26188 / 37068 / 26960），按项目惯例用 `taskkill //PID <pid>` **不加 /F** 优雅关闭；第一个退出后其余一并退出，确认进程表清空后再安装。
- 安装方式：直接执行 `MiniBrowser-0.1.137-...-nsis.exe /S`（不用 `START /WAIT`，避免假成功），退出码 0。
- 安装**确实落地**（回读已装目录，非仅看退出码）：
  - 已装 `resources/app/electron/version-meta.json` = `0.1.137` / buildSeq 137；
  - `omnibox-queryparser.exe` mtime 更新为 2026-12-06 22:53:32（+0800）；
  - 已装 `app.js` 含 `id="mgrPolicy"` 与 `data-rt-tab="automation"`；
  - 已装 `electron/manager/` 含 `chatter.mjs`、`cli-agents.mjs`、`model-policy.mjs`（第二期模块）。

## 3. 校验

| 校验 | 结果 |
|---|---|
| `npm run package:hash` | **15 PASS / 2 WARN / 0 FAIL**，包内文件哈希 **191/191** 一致；WARN 为 Electron 上游落后 + 安装包未签名（本机自用已知取舍） |
| `npm run update:check` | **9/9**，buildSeq=137，仓库 / 主通道 / 兼容通道 / 运行时选路四处一致，安装包 sha256 吻合 |
| `npm run installed:check` | PASS（零 node_modules、SQLite 首启/重开回读、令牌封存） |
| `npm run installed:desktop` | PASS（桌面控制面静态接线 + 运行时急停 / 审计 / 白名单） |
| `npm run installed:mcp` | PASS（包内 MCP 三工具可发现且只读调用无令牌） |
| `npm run verify:all:fast` | **58/58 ALL_GREEN**（172.6s） |
| `npm run manager:phase2:e2e` | **6/6 ALL_GREEN**（真实 Electron + 真实 roundtable 群写入 + 真实 node 子进程当 CLI 成员，不联网不烧 token；不进 fast 门禁） |
| `npm run manager:check` | 38/38；Manager 单测 89/89 |

## 4. 状态与边界

- 远端 `origin/main` 仍是旧提交，本地 ahead=2；**M7 + 自动化 Tab + 第一期 + 第二期全部未提交、未 push**（用户本次只要求「打包安装」）。
- 安装包未签名（本机自用已知取舍；对外分发需 OV 证书；商店轨 MSIX 由微软认证后重签）。
- 注册表版本回读未执行（`reg.exe` 被安全策略拦截）；版本真相以 `release/buildSeq.json` + 已装 `version-meta.json` + 通道 latest.json 三处一致为准。
- 第二期 CLI 唤醒需项目群已登记 CLI 成员才能生效；模型策略基于模型名启发式，只决定 failover 尝试顺序，不构成价格承诺。
- 本轮未对外发布、未上报崩溃 / 同步后端（URL + token 仍待用户提供）。
