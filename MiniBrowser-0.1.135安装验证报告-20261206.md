# MiniBrowser 0.1.135 打包校验报告（AI 任务管理 Agent M1–M6 + S6–S12c）

日期：2026-12-06
范围：把工作树中 S6–S12c、AI 项目群自动化任务管理 Agent M1–M6、`update:check` 清单漂移修复的全部改动提交、打包并校验。已装/清单基线 0.1.134 → 目标 0.1.135。

## 1. 提交

- 提交前只读核对：无运行中的浏览器/查询解析实例，D 盘可用 190G，工作树 ahead=0（`0fc56e9` 已推送）。
- 工作树共 52 项改动（17 个 tracked 文件 + 35 个新增文件），一次性提交：
  - `b8333a7` `feat: AI项目群任务管理Agent M1-M6 与 S6-S12c 全量落地`
  - `f45b9bf` `build: 0.1.135 构建标记（M1-M6 + S6-S12c 安装包）`
- 提交后工作树 clean，ahead=2；未 push（用户未要求）。

## 2. 构建

- 旧产物同盘归档（零删除）：`engine/` → `_archive/engine-before-0.1.135-20261206164314`，`release/win-unpacked/` → `_archive/win-unpacked-before-0.1.135-20261206164314`。
- `npm run build` 成功：版本 `0.1.135`，buildSeq 134 → 135；前置安全门禁 14 PASS / 1 WARN / 0 FAIL（唯一 WARN 是上游 Electron 版本落后提示）。
- 产物：`release/MiniBrowser-0.1.135-20261206084402-nsis.exe`，149.9 MB（157,208,148 B）。
- SHA-256：`a896b4ed2195e281aa4476596618d9b989ce0c227124474486785d92e0cc6a75`
- 包清单：182/182 文件与源码一致。
- 自动更新闭环：latest.json 已写入 `release/` + 本机两个更新通道（buildSeq=135），安装包稳定副本 2 份，版本标记 2 份；从源头避免上次 133/134 的清单漂移复现。
- 构建噪声 `blocklist.json` 的 `updatedAt` 按历史惯例还原，工作树只保留 `version-meta.json` 的 135 标记（已提交）。

## 3. 校验（全部针对打包产物，未替换本机已装版本）

| 校验 | 结果 |
|---|---|
| `npm run package:hash` | **15 PASS / 2 WARN / 0 FAIL**，包内文件哈希 **182/182** 一致；WARN 为 Electron 上游落后 + 安装包未签名（本机自用已知取舍，对外分发需 OV 证书） |
| `npm run update:check` | **9/9**，buildSeq=135，仓库/主通道/兼容通道/运行时选路四处一致 |
| `npm run installed:check` | PASS（零 node_modules、SQLite 首启/重开回读、令牌封存） |
| `npm run installed:desktop` | PASS（桌面控制面静态接线 + 运行时急停/审计/白名单） |
| `npm run installed:mcp` | PASS（包内 MCP 三工具可发现且只读调用无令牌） |
| `npm run verify:all:fast` | **58/58 ALL_GREEN**（160.0s） |

## 4. 状态与边界

- 远端 `origin/main` = `0fc56e9`，本地 ahead=2，**未 push**；如需同步需用户明确要求。
- 本轮**未执行 NSIS 静默安装**（`/S` 会替换本机已装版本，超出"打包校验"范围）；`installed:*` 三项均针对 `release/win-unpacked` 打包产物回读，等价覆盖安装版接线与首启验证。
- 安装包未签名（本机自用已知取舍；商店轨 MSIX 由微软认证后重签，无需自购 OV；OV sideload 备用路线仍需证书）。
- `reg.exe` 被安全策略黑名单拦截，注册表版本回读未执行；版本真相以 `release/buildSeq.json` + 通道 latest.json 为准。
- 本轮无 OV 签名、无安装、无发布到外部渠道；仅本机通道按 build 流程自动更新。
