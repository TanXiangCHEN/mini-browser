# MiniBrowser 0.1.217 发布材料与回滚演练报告（2026-12-17）

> 对应任务：U4（0.1.212 发布材料与回滚演练）—— 因后续已累积修复至 **0.1.217**，本报告以 0.1.217 为当前交付物，0.1.212 作为基线与回滚目标。
> 环境边界：本机只有便携包，没有完整仓库、`release/` 安装器、`docs/`、NSIS 构建与真实桌面安装环境；本报告只记录可实测事实，未用基准数据冒充本轮实测。

## 1. 交付物事实表（实测）

| 项 | 值 |
| --- | --- |
| 版本 | `0.1.217`（`electron/version-meta.json`: buildSeq **217**，builtAt `2026-12-17T06:00:00.000Z`，stable，非商店构建） |
| 便携包 | `MiniBrowser-0.1.217-Portable-U4.zip` |
| 大小 / SHA-256 | **233,902,544 字节**（约 223.1 MiB）/ `bde64c42175d9aafce2baa70946d39321926d53cccb4a37546f662c7e26828d4` |
| `testzip` 校验 | 通过（0 个损坏条目） |
| 文件条目 | 2586 个（0.1.212 基线 2581，+5 个新增模块） |
| `resources/app` 条目 | 2494 个（基线 2489） |
| 相对 0.1.212 差异 | 10 个文件改动（含根 `README.txt`、根 `version` 与 8 个 app 文件）+ 5 个新增 `.mjs`，其余逐字节一致 |
| 相对 0.1.216 差异 | 5 个文件：`README.txt`、`version`、`package.json`、`version-meta.json`、`electron/work/check-work-mode.mjs`（0.1.217 门禁路径修正） |
| 原生沙箱宿主 | `resources/sandbox-host/mbx-sandbox-host.exe` 35,119,497 字节，SHA-256 `d278c00d…`，与 0.1.212 逐字节一致（无源码未改） |
| R3 红线 | `app.js` / `app.css` / `index.html` / `liquid-start.js` / `app/skin-loader.cjs` / `app/skins/*` / `themes/*` 与 0.1.212 逐字节一致，零改动 |
| 签名状态 | 便携绿色包，**未签名**（无 OV 证书；NSIS 安装器未在本环境构建） |
| 主题 | 29 套（注册表显式 28 键 + 隐式 `default` 原版），回滚前后均实测 29 |
| 版本口径 | 根 `version` 文件自 0.1.213 起记录**应用版本** `0.1.217`；基线 0.1.212 的根 `version` 原为 Electron 运行时版本 `45.3.2`（回滚后如实恢复为 `45.3.2`） |

### 1.1 相对 0.1.212 的累积改动清单

- **改动（8 个 app 文件）**：`resources/app/package.json`、`resources/app/electron/version-meta.json`、`resources/app/app/work-mode-model.cjs`、`resources/app/electron/aichat/wire.mjs`、`resources/app/electron/manager/orchestrator.mjs`、`resources/app/electron/work/contracts.mjs`、`resources/app/electron/work/process/registry.mjs`、`resources/app/electron/work/process/tools.mjs`；以及根 `README.txt`、根 `version`。
- **新增（5 个模块）**：`electron/work/delegation.mjs`（U6）、`electron/work/check-work-mode.mjs`（U5，0.1.217 修正）、`electron/work/canary.mjs`（U5）、`electron/work/process/dependency-mirror.mjs`（U7）、`electron/perf/startup-budget.mjs`（U3）。
- **删除**：0 个。

### 1.2 0.1.217 补丁（相对 0.1.216）

- 问题：`check-work-mode.mjs` 的 `runWorkModeCheck`/CLI 直接把 `--root` 传入校验；用相对路径运行（如 `--root extracted/.../resources/app`）时 `normalizeWorkConfig` 返回 `WORKSPACE_NOT_ABSOLUTE`，policy 用例抛 `CONFIG_INVALID`，结果 **32/33**。
- 修复：模块入口对 `root` 执行 `resolve(root)` 后再检查。修复后相对路径与绝对路径均 **33/33 PASS**，门禁检查项与判定口径未变。

## 2. 本版内容（U7 + U6 + U5 + U3 + 0.1.217 门禁路径修正）

| 编号 | 版本 | 交付内容 | 验证结果 |
| --- | --- | --- | --- |
| U7 | 0.1.213 | `network=allowlist` 契约/UI 明确“暂不支持，回落 off”并运行时归一化下发；依赖镜像硬链接优先 + 指纹增量复用 + 回退/回滚；残留 `mbxsandbox.*` profile 扫描（本机 0 个，未删） | `node --test verify-u7.mjs` → **10/10 PASS** |
| U6 | 0.1.214 | 新增 `delegation.mjs`：权限不升级 / 文件所有权冲突 / 父停止级联 / 并发上限含父 4 / reviewer 不自批；接入 orchestrator 与 aichat wire | `node --test verify-u6.mjs` → **18/18 PASS**（含 orchestrator 集成 2 项） |
| U5 | 0.1.215 | 新增 `check-work-mode.mjs` 静态门禁与 `canary.mjs`（P6 放量顺序、连续 2 周期晋级、安全回归急停、flag 回滚演练状态机） | `verify-u5.mjs` → **15/15 PASS**；`check-work-mode.mjs --root` → **33/33 PASS**（相对/绝对路径均通过） |
| U3 | 0.1.216 | 新增 `startup-budget.mjs`：脏样本清洗、三段（toReady/toWindow/toFirstPaint）P50/P95 分解与占比、红线判定、≥3 样本 2σ 对照 | `verify-u3.mjs` → **16/16 PASS** |
| U4 | 0.1.217 | 修订 `check-work-mode.mjs` CLI 相对路径 root 规范化；发布材料与文件级回滚演练（本报告） | 相对/绝对路径均 **33/33 PASS**；回滚演练 **3/3 PASS** |

## 3. 验证记录

### 3.1 本轮 portable 层实测

- 回归合计 **59/59 PASS**（U7 10 + U6 18 + U5 15 + U3 16）。
- 静态门禁 **33/33 PASS**（相对 `--root` 与绝对 `--root` 各跑一次，均为 33/33、0 failed）。
- 回滚演练 **3/3 PASS**（见 §5）；往返后 `app.js` 哈希与首次安装一致。
- 包结构校验：`testzip` 通过、相对 0.1.212 的 10 改动 + 5 新增清单与设计一致、相对 0.1.216 仅 5 文件变化、R3 零改动、原生宿主 exe 逐字节一致。

### 3.2 基线仓测试（引自规划 §0，**非本轮复跑**）

- vitest 154 文件 / 1298 项通过；`node --test` 109/109。
- `tsc --noEmit` 0 错；ESLint 改动文件 0 错；`security:check --offline` 23 PASS·4 WARN·0 FAIL。
- `verify:all:fast` 94/95；唯一失败 `work:p3:check` 为自动化命令沙箱环境限制（独立桌面会话 6/6）。
- 四个特性开关（`agent.workRuntimeV2`、`agent.desktopSemanticTools`、`agent.nativeSandbox`、`agent.reasoningControls`）rollout 均为 0。

## 4. 启动性能与内存

| 指标 | 数值 | 来源/性质 |
| --- | --- | --- |
| 源码态启动 P50 / P95 | 1937ms / 2162ms | 任务规划 §U3 基线，**非本轮实测** |
| 装机态 0.1.210 P50 / P95 | 2080ms / 2173ms | 任务规划 §U3 基线，**非本轮实测** |
| 窗口→首帧 | 约 1497ms（主瓶颈） | 任务规划 §U3 基线，**非本轮实测** |
| `startup-budget.mjs` 仿真复现 | P50 2078ms / P95 2115ms，FAIL；toFirstPaint 1498ms（72%） | **合成样本仿真**，用于验证判定逻辑，不作为验收数据 |
| 内存占用 | 未测 | 便携包无真实桌面启动采样，不以估算值填报 |

> 结论口径：启动红线（安装态 P50 < 2000ms、目标 ≤ 1800ms；P95 < 2100ms）**仍未达标**；U3 本轮只交付判定与诊断工具，未做无真实采样对照的代码盲改（主瓶颈位于 R3 红线文件内）。

## 5. 回滚演练记录（实测）

- 执行命令：`python rollback_drill_u4.py --old <0.1.212 zip> --new MiniBrowser-0.1.217-Portable-U4.zip`
- 原始证据：`u4-rollback-drill-20261217.json`（生成时间 `2026-12-17T15:05:47+0800`，耗时 16.3s）
- 演练对象：临时安装目录中的 `resources/app` 全树（2494 文件、约 89MB）+ 根 `version`、`README.txt`；演练结束后临时目录已清理。

| 步骤 | 动作 | 版本回读 | 主题 | 新增模块 | 与目标 zip 全树差异 | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 安装 0.1.217 | package 0.1.217 / meta 217 / root `0.1.217` / README 含 0.1.217 | 29 | 5/5 存在 | 0 | PASS |
| 2 | 回滚到 0.1.212 | package 0.1.212 / meta 212 / root `45.3.2`（基线原值）/ README 含 0.1.212 | 29 | 0/5（已清除） | 0 | PASS |
| 3 | 重装 0.1.217 | package 0.1.217 / meta 217 / root `0.1.217` | 29 | 5/5 恢复 | 0 | PASS |

- 同步操作计数：回滚覆盖 8 个改动 app 文件、删除 5 个新增模块；重装写入 13 个文件、删除 0 个；往返后 `app.js` SHA-256 与首次安装一致。
- **演练边界（如实声明）**：这是**文件级便携包 app 树**演练，不是 NSIS 安装器执行，不写注册表/开始菜单/桌面快捷方式，不含 0.1.211 安装包回滚目标（本机没有 0.1.211 产物），也不是真实桌面会话上的安装态验收。安装器级完整回滚演练仍需在完整仓库 + Windows 桌面上执行 `release/MiniBrowser-0.1.211-…-nsis.exe`。

## 6. 报告口径与 manifest 对齐

- `release/manifest.json` 不在便携包内，本机也没有完整仓库的 `release/` 目录，**无法核对报告与 manifest 是否一致**；本报告所有数字均由实际 zip 文件计算得出（大小、SHA-256、条目数、差异清单、exe 哈希）。
- 完整仓库可用时，请以 `release/manifest.json` 的 `version`、`sha256` 与包清单为准复核本报告 §1 后，再归档到 `docs/MiniBrowser-最终交付说明与验收报告-20261216.md`。

## 7. 已知限制与未完成项

- **U1**：真人验收 0/5 与 11 类人工场景未执行（需用户组织）。
- **U2**：完整档 `verify:all` 5 项 GUI/启动门禁未在稳定桌面复测。
- **U4 剩余**：NSIS 安装器级安装 → 回读 → 回滚 0.1.211 → 再装回，需安装器与真实桌面。
- **U8**：安装包未签名，需 OV 证书后 `build:signed` 与 `signtool verify`。
- **U10**：Git 提交/推送未做，需完整仓库与用户确认。
- **U11**：约 198 个历史文件格式化未清理（可选，需完整仓库与 Prettier 配置）。
- **U12**：MSIX 商店上架未开始（需账号，可选）。
- **U13**：问题清单第 1 期为空模板，待真实反馈。
- **原生层**：`mbx-sandbox-host.exe` 无源码，allowlist 真正实现与宿主 profile 增量同步待完整仓库；`work:p3:check` 需真实桌面复跑。
- **U9**：三份目标规划文档不在本机，回填清单已交付，原地勾选待提供文档。

## 8. 可粘贴到交付报告 / 交接说明的摘要

> **2026-12-17 发布材料（U4，0.1.217）**
> - 当前交付物：`MiniBrowser-0.1.217-Portable-U4.zip`，233,902,544 字节，SHA-256 `bde64c42175d9aafce2baa70946d39321926d53cccb4a37546f662c7e26828d4`；2586 条目（相对 0.1.212：+5 新增、10 改动；相对 0.1.216：5 文件），R3 红线零改动，原生宿主 exe 逐字节一致，未签名。
> - 便携包测试：U7/U6/U5/U3 回归 59/59 PASS；`check-work-mode` 33/33 PASS（相对/绝对 `--root` 均通过）；0.1.217 修复 `check-work-mode` 相对路径 `WORKSPACE_NOT_ABSOLUTE` 导致 32/33 的问题。
> - 回滚演练（文件级）：0.1.217 安装回读 → 回滚 0.1.212 → 重装 0.1.217 全部 PASS，逐文件差异 0，往返 `app.js` 哈希一致；安装器级与 0.1.211 回滚待完整仓库/真实桌面。
> - 启动红线仍未达标（基线装机态 P50 2080ms > 2000ms；本轮未实测，仅仿真复现判定）；内存未测。
> - 已知限制详见本报告 §7。

## 9. 产物

- 本报告：`MiniBrowser-0.1.217-发布说明与回滚演练-20261217.md`
- 便携包：`MiniBrowser-0.1.217-Portable-U4.zip`（累积 U7+U6+U5+U3 + 0.1.217 门禁路径修正）
- 演练脚本：`rollback_drill_u4.py`（标准库，可复跑）
- 演练原始证据：`u4-rollback-drill-20261217.json`
