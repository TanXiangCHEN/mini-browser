# MiniBrowser U9 文档回填清单与验证记录（2026-12-17）

> 状态：**三份目标文档不在本机**（便携包 `resources/app/` 无 `docs/`；全盘无 `docs/superpowers/plans` 或 `2026-12-15-mini-browser-optimization.md`），
> 无法原地勾选。本文件 = 可直接应用的回填内容 + 验证证据，不改任何验收口径。
> 拿到原文档后，按 §4 对应的行勾选并粘贴备注即可。

---

## 1. 完成证据总表（本轮累积：0.1.213 → 0.1.216）

| 编号 | 任务 | 完成版本 | 状态 | 验证命令 → 结果 | 产物 |
| --- | --- | --- | --- | --- | --- |
| U7 | P3 沙箱收尾（allowlist 语义、依赖镜像缓存、残留 profile 清理） | 0.1.213 | ✅ 便携包层完成（原生宿主层受限，见 §5） | `node --test verify-u7.mjs` → **10/10 PASS** | `MiniBrowser-0.1.213-Portable-U7.zip`、`verify-u7.mjs` |
| U6 | 工作模式 Task 14：多智能体委派 | 0.1.214 | ✅ 模块+接线完成（vitest 路径需完整仓库） | `node --test verify-u6.mjs` → **18/18 PASS** | `MiniBrowser-0.1.214-Portable-U6.zip`、`verify-u6.mjs` |
| U5 | 工作模式 Task 15：E2E 门禁与 canary | 0.1.215 | ✅ 门禁+canary 模块完成（E2E 实跑/放量需桌面与配置下发） | `node --test verify-u5.mjs` → **15/15 PASS**；`node check-work-mode.mjs --root <app>` → **33/33 PASS** | `MiniBrowser-0.1.215-Portable-U5.zip`、`verify-u5.mjs` |
| U3 | 启动性能红线（工具与判定） | 0.1.216 | ◐ 判定/分解工具完成（R3 红线内不可改；真实采样需桌面） | `node --test verify-u3.mjs` → **16/16 PASS**；仿真基线复现 P50 2078 / P95 2115ms，瓶颈 toFirstPaint 1498ms(72%) | `MiniBrowser-0.1.216-Portable-U3.zip`、`verify-u3.mjs`、`startup-budget.mjs` |

### 1.1 本轮涉及的新增/改动模块（相对 0.1.212 原始包：10 改动 + 5 新增）

- **新增**：`electron/work/delegation.mjs`（U6）、`electron/work/process/dependency-mirror.mjs`（U7-②）、
  `electron/work/check-work-mode.mjs`（U5 门禁）、`electron/work/canary.mjs`（U5 放量/回滚）、
  `electron/perf/startup-budget.mjs`（U3）。
- **改动**（10）：`README.txt`、`version`、`resources/app/package.json`、
  `resources/app/electron/version-meta.json`、`resources/app/app/work-mode-model.cjs`、
  `resources/app/electron/aichat/wire.mjs`、`resources/app/electron/manager/orchestrator.mjs`、
  `resources/app/electron/work/contracts.mjs`、`resources/app/electron/work/process/registry.mjs`、
  `resources/app/electron/work/process/tools.mjs`。
- **R3 红线零改动**（app.js / app.css / index.html / liquid-start.js / skin-loader.cjs / themes / skins）。
- 原生 `resources/sandbox-host/mbx-sandbox-host.exe` 与 0.1.212 逐字节一致（无源码，未改）。

### 1.2 基线事实（引自任务规划 §0，供回填引述，非本轮测得）

- 路线图 Task 0–10：已完成并进入 0.1.210 / 0.1.212 构建。
- Codex 式工作模式 Task 1–13：已完成（P0–P5 门禁通过；Task 13 控制面已进 0.1.212）。
- 自动化测试：vitest 154 文件 / 1298 项通过；`node --test` 109/109。
- 快速门禁 `verify:all:fast`：94/95（唯一失败 `work:p3:check` 为命令沙箱环境限制；独立桌面会话 6/6）。
- 类型/Lint/安全：`tsc --noEmit` 0 错；ESLint 改动文件 0 错；`security:check --offline` 23 PASS·4 WARN·0 FAIL。
- 特性开关：`agent.workRuntimeV2`、`agent.desktopSemanticTools`、`agent.nativeSandbox`、`agent.reasoningControls` 均 rollout 0。

---

## 2. 三份目标文档：逐项回填指引

### 2.1 `docs/superpowers/plans/2026-12-16-mini-browser-remaining-tasks-roadmap.md`（Task 0–11 复选框）

| 任务 | 建议 | 备注（回填用） |
| --- | --- | --- |
| Task 0–10 | `- [ ]` → `- [x]` | 已进入 0.1.210 / 0.1.212 构建（见任务规划 §0 基线） |
| Task 11 | **待确认，勿直接勾** | §0 只列到 Task 0–10；请对照任务 11 的原验收结果确认后再勾 |

> 说明：路线图 Task 0–11 原文内容未提供，无法逐 Task 引用原文标题；按编号回填，不改描述与验收口径。

### 2.2 `docs/superpowers/plans/2026-12-16-codex-like-work-mode.md`（工作模式主计划）

| 任务 | 建议 | 备注（回填用） |
| --- | --- | --- |
| Task 1–13 | `- [ ]` → `- [x]` | P0–P5 门禁通过；Task 13 控制面已进 0.1.212 |
| Task 14 多智能体委派 | `- [x]` | U6，0.1.214：`electron/work/delegation.mjs`（五条规则）+ orchestrator/wire 接线；`verify-u6` 18/18 PASS；注：vitest `workDelegation` 与 `manager:check` 需完整仓库 |
| Task 15 E2E 门禁与 canary | `- [x]` | U5，0.1.215：`check-work-mode.mjs` 33/33 PASS；`canary.mjs`（P6 顺序/2 周期晋级/急停/回滚演练）15/15 PASS；注：注册进 `verify-all`、Electron/桌面 E2E、实际放量需完整仓库与真实桌面 |
| p0 / p1 文档 45/55 项未勾 | 按原编号 → `- [x]` | 对应 Task 1–13 已完成（§0） |
| p2–p5 | 保持已勾，不动 | — |

### 2.3 `2026-12-15-mini-browser-optimization.md`（14 项未勾）

- 按 §0：这 14 项「对应工作已完成但未回填」→ 14 项全部 `- [ ]` → `- [x]`。
- 备注可写：验证证据见「自动化测试 vitest 154/1298、node --test 109/109、verify:all:fast 94/95、tsc 0 错、security 23/4/0」。
- 逐项标题未提供，按原编号勾选，不改验收口径。

---

## 3. 交付报告更新（可直接粘贴到 `docs/MiniBrowser-最终交付说明与验收报告-20261216.md`）

> **2026-12-17 增补（0.1.213–0.1.216）**
> - U7（0.1.213）：`network=allowlist` 契约/UI 显式标注“暂不支持，回落 off”并运行时归一化；npm 运行时依赖镜像改硬链接优先+指纹增量复用；扫描 `%LOCALAPPDATA%\Packages` 125 子项，`mbxsandbox.*` 命中 0（无可删目标，未删任何目录）。
> - U6（0.1.214）：新增 `electron/work/delegation.mjs`（权限不升级 / 文件所有权冲突 / 父停止级联 / 并发含父 4 / reviewer 不自批），additive 接入 orchestrator 与 aichat wire；`verify-u6` 18/18。
> - U5（0.1.215）：新增 `check-work-mode.mjs`（静态门禁 33/33）与 `canary.mjs`（P6 放量状态机 + 回滚演练）；`verify-u5` 15/15。
> - U3（0.1.216）：新增 `startup-budget.mjs`（）三段分解/红线判定/噪声带对照；`verify-u3` 16/16；仿真基线复现 2078/2115ms，瓶颈 toFirstPaint 1498ms(72%)。
> - 累计回归 59/59；原生 exe 逐字节一致；R3 红线零改动。

---

## 4. 如何应用（给我文档后我原地改）

1. 提供以下任一份：三份 md 文件本身，或它们所在完整仓库路径。
2. 我按 §2 的对照表原地把 `- [ ]` 改成 `- [x]` 并在行尾追加 `（已验证：<命令/结果>）`，不改任何任务描述与验收口径。
3. 如需脚本化：在仓库根执行前先备份，逐文件替换复选框行；行号以文档实际为准（本文档不臆造行号）。

---

## 5. 边界与保留（回填时如实标注，勿写成“全部达标”）

- **U7**：原生宿主（`mbx-sandbox-host.exe` 35MB 编译产物）无源码，真正的域名 allowlist 实现与宿主 profile 增量同步无法在便携包完成；`work:p3:check` 在自动化命令沙箱固定 exit=5，需真实桌面会话复跑；残留 profile 在用户原构建机上仍需按“警告+确认+回收站”流程清理（本机 0 个）。
- **U6**：`test/workDelegation.test.ts`（vitest）与 `npm run manager:check` 依赖完整仓库，本轮用 `node:test` 等价覆盖。
- **U5**：`verify-all.mjs` 的 fast/slow 注册、Electron E2E 夹具、桌面 E2E（记事本/UIA 哨兵/敏感保存 pending/急停）、P6 实际放量（internal→10%→25%→100%）均需完整仓库/真实桌面/服务端下发。
- **U3**：主瓶颈「窗口→首帧 ~1497ms」细分埋点在 R3 红线文件内；真实基线需在真实桌面会话跑 `startup:real:installed` / `OMNIBOX_STARTUP_PROBE` ≥3 次；本轮只交付判定与诊断工具，未做无对照的盲改。
- **其余未完成项**：U1（真人验收需 5 名测试者）、U2（完整档 GUI/启动门禁需稳定桌面）、U4（发布材料与回滚演练需安装环境）、U8（OV 签名证书）、U10（Git 提交推送需确认）、U11（约 198 个历史文件格式化，可选）、U12（MSIX 店铺账号）、U13（问题清单需用户反馈）。
