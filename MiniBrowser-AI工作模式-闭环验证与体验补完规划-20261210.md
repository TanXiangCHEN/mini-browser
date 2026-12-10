# 迷你浏览器 · AI 工作模式闭环验证与体验补完规划

日期：2026-12-10
基线：P0–P3 已落地并提交（`eb9252d`…`1b0b02d`），`verify:all:fast` 61/61，`update:check` 9/9
本轮性质：**只读核对 + 规划**，未改产品代码、未提交、未打包

---

## 0. 一句话结论

P0–P3 把功能面铺满了，但**验证口径停留在"源码存在 + 静态断言通过"**。本轮只读核对挖出 6 个被静态门禁掩盖的真实缺口——其中 P1-B 风险闸是**半闭环**（用户确认后动作结果不回灌模型）、plan 进度是**静态清单无推进**、整套改动**零真机验证**。下一阶段的重点不是再加工具，而是**把已落地的东西推到"用户真能用、结果可回灌、真机可验收"**。

> 口径纪律（沿用前几轮）：源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收。静态门禁绿灯只证明前两环。

---

## 1. 核对方法（可复现）

只读核对了以下真实代码路径，未依赖记忆：

| 核对对象 | 文件 / 位置 | 发现 |
|---|---|---|
| 确认卡片渲染 | `app.js:16229-16384` | 复用 CLI「本机命令」卡片，浏览器动作无专属措辞 |
| confirm 事件处理 | `app.js:19926-19989` | pending/running/done 卡片状态机完整，但只更新 UI |
| 闸 run 分支 | `wire.mjs:323-364` | browserAction 分支确实调 `runAction(action, params, {turnId})` |
| 风险动作投递 | `wire.mjs:468-491` | `cliGate.submit` 后立即返回 pending 给模型 |
| 闸 execute | `gate.mjs:184-221` | 确认后 `run()` 执行 → `settle` + `emit done`，结果只进 UI 卡片与 `cli_result` |
| 会话 runTool | `session.mjs:1256-1267` | `return await browserActionGate(...)` 拿到 pending 就结束本轮工具 |
| plan 事件 | `session.mjs:1184` | 只 emit 一次 `{type:'plan', steps}`，**无 stepIndex 推进** |
| risky-action eval | `buildCases.mjs:274-279`、`run.mjs:183-184` | mock 闸只返回 pending，断言仅 `gates===1` |
| 版本真相源 | `.gitignore` / `version-meta.json` | `release/` 被忽略，漂移根源是唯一被跟踪的元数据 |

---

## 2. 缺口清单（按严重度排序）

### G1 · P1-B 风险闸是半闭环（安全相关，最高优先）
**证据**：`session.mjs:1259` 提交风险动作后，`browserActionGate`（`wire.mjs:468`）调 `cliGate.submit` 立即返回 `{ok:true, pending:true, id}`；模型拿这个 pending 当工具结果继续推理。用户点确认后，`gate.mjs:436 execute()` 才真正调 `runAction`，结果经 `settle` + `emit done` 只到达 UI 卡片和 `cli_result`，**不回到模型对话循环**。

**后果**：
- 模型不知道用户确认了没、动作成功没。它可能基于"动作还没执行"继续下一步，或在总结里说"已提交待确认"后就停住——两种都不是"确认后接着干"。
- 对比 CLI 模式：`gate.submit` 的 note 明确写"确认后用 `cli_result(id)` 读终态"，模型有主动查结果的路径；浏览器动作这条路径没接上。
- 高风险动作（支付/提交/删除）恰恰最需要"确认后结果可追溯"，现在只有 UI 卡片一眼可见。

**这是 P1-B 的设计缺口，不是 bug**——当时按"复用现有闸、最小改动"实现，闸本身是设备级异步队列，套到同步对话循环上语义不完全匹配。

### G2 · 确认卡片措辞误导（体验，安全感知）
**证据**：`app.js:16271` head 写死 `' 本机命令 · ' + status`；浏览器动作虽然传了 `cmdText="浏览器点击（命中「提交」）"`、`source="browser"`，但卡片不按 source 换措辞，能力标签显示"用户数据写入"。

**后果**：用户在网页上点「提交订单」却看到"本机命令 · 用户数据写入"，语义错位，削弱确认闸的信任感（用户要么误判为危险命令而拒绝，要么习惯性无视）。

### G3 · plan 承诺的"步骤进度"没做（承诺 ≠ 落地）
**证据**：`session.mjs:1184` 只 `emit({type:'plan', steps, turnId})` 一次；`app.js` 的 `.ai-plan` 渲染（`16220-16227`）是静态 `<li>` 列表，无当前步骤高亮、无完成勾选。规划文档 P1-A 验收写的是"UI 渲染步骤进度"。

**后果**：用户看到一张静态清单，不知道模型走到第几步。功能可用，但承诺的"进度"没兑现。

### G4 · 零模型 eval 的结构性盲区（验证覆盖）
**证据**：`eval/chat/run.mjs:183` 的 mock 闸只 `return {ok:true,pending:true,id}`，`buildCases.mjs:279` 断言仅 `gates===1`。整条 "用户确认 → gate.run → runAction 真执行 → 结果回灌" 从没被任何自动化测试覆盖。

**后果**：G1 这种半闭环，静态断言和 92 例 eval 都不可能发现。P0–P3 的"全绿"只覆盖到"进闸"，没覆盖"出闸"。

### G5 · pause/resume 与闸确认的交互未定义（边界）
**证据**：pause checkpoint 在轮次间/工具前/总结前；但闸的 pending 是独立异步队列，用户确认动作不经 checkpoint。

**后果**：暂停期间用户仍可确认已投递的动作——这个行为可能是想要的（允许"暂停后仍放行已确认操作"），也可能是意外的，从未明确，也没测试。

### G6 · 整套 P0–P3 零真机验证（验收）
**证据**：所有验收都是 `aichat:check` / `eval:chat` 等 Node 侧门禁；plan 卡片、暂停按钮、usage 浮层、确认卡片在真实 WebContentsView 上的表现从没跑过。项目已有已知坑："原生 WebContentsView 浮在 UI DOM 之上，浮层必须走 openModal 让位"。

**后果**：UI 交互是否符合"用户真能用"没有证据。尤其新增的浮层（usage 面板）是否触发让位逻辑，未知。

---

## 3. 分阶段落地（每项都有落点 + 做法 + 验收）

> 沿用现有边界：不往 `main.mjs` 加行（走域模块接线）、不放宽确认闸、不新增执行入口。

### P4-A · 风险闸闭环：确认后结果回灌（对应 G1，最高优先）
**落点**：`electron/aichat/wire.mjs`、`electron/aichat/session.mjs`、`electron/cli/gate.mjs`
**做法**（推荐方案 A2，最小且安全）：
1. 在 `browserActionGate` 投递后，**不把 pending 当终态返回模型**；改为订阅该 id 的终态（`gate` 增加一次性 `waitTerminal(id, timeoutMs)` 或复用 `cli_result` 轮询，timeout 建议 5 分钟），`runTool` await 到终态。
2. 把终态 `{ok, code, msg, text}` 作为工具结果回灌模型——模型能基于真实结果继续下一步或如实总结。
3. 拒绝/过期也回灌明确结果（`REJECTED` / `EXPIRED`），模型不再假装动作已做。
4. 保留现有 UI 卡片状态机不变；`cli_result` 路径并存不冲突。
**备选方案 A1**（更简单但体验差）：模型提交后停手，用文字告知用户"去面板确认，确认后我继续"——但这需要跨轮次续跑机制，比 A2 复杂，不推荐。
**验收**：
- `scripts/check-aichat.mjs` 新增静态断言：`browserActionGate` 存在终态等待、`runTool` 回灌终态字段
- 新增 async 测试：mock 闸先 pending、后 resolve 终态，断言工具结果带 `ok/code`，且模型收到后能继续
- `npm run aichat:check`、`npm run cli:check`、`npm run verify:all:fast` 全绿

### P4-B · 确认卡片分来源措辞（对应 G2）
**落点**：`app.js:16229-16384` 的 `kind==='confirm'` 渲染分支、`app.css`
**做法**：head 根据 `entry.source === 'browser'` 显示"网页操作 · 等待确认/已执行"，其他来源保持"本机命令"；能力标签 browser 动作显示"高风险网页操作"；`cmdText` 保留命中词高亮。不新建弹窗，只换措辞与配色。
**验收**：`ui:tokens:check`、`app:check` 通过；新增静态断言（browser 分支存在）；真机截图确认卡片文案。

### P4-C · plan 步骤进度推进（对应 G3）
**落点**：`electron/aichat/session.mjs`、`app.js`、`app.css`
**做法**：
1. 会话维护 `planSteps[] + activeIndex`，每个工具调用完成（含 ok/fail）后 emit `{type:'plan-progress', stepIndex, status}`，不额外烧 token。
2. UI 在 `.ai-plan__list` 上按 stepIndex 高亮当前步、已完成步打勾、失败步标红。
3. plan-progress 事件走现有 `omnibox:aichat-event` 通道；新增 DOM 钩子加 `typeof` 守卫（项目已知沙箱坑）。
**验收**：eval:chat 加 `plan-progress` 组断言 stepIndex 递增；`aichat:check` 静态断言；真机确认高亮推进。

### P4-D · pause 与闸确认的边界明确 + 测试（对应 G5）
**落点**：`electron/aichat/session.mjs`、`electron/aichat/wire.mjs`
**做法**：明确规则并写进注释与提示——**pause 只拦新轮次/新工具，已投递闸的 pending 仍可确认执行**（用户意图优先）；done 事件正常回灌（配合 P4-A）。eval:chat 加 pause+pending 组合用例。
**验收**：`eval:chat:gate`、`aichat:check` 全绿；用例覆盖"暂停期间确认后动作仍执行且结果回灌"。

### P4-E · 真机冒烟验证（对应 G6，阻塞项）
**落点**：打包 → 安装 → 真机操作 → 取证报告
**做法**：完成 P4-A/B/C 后，打包 0.1.152+ 安装版（**需用户授权**），真机逐项走：
1. plan 清单出现且步骤随执行高亮
2. 触发一个风险词动作 → 确认卡片文案正确 → 确认后动作真执行且结果回到对话
3. 暂停/续跑按钮真机可用
4. usage 浮层不遮挡 AI 面板（验证 WebContentsView 让位）
5. 每条截图 + 结论写入 `MiniBrowser-0.1.152-闭环验证报告-20261210.md`
**验收**：报告落盘、5 项全 PASS；任一 FAIL 回退修复。

### P4-F · 版本漂移防复发（对应本轮 update:check 修复的教训）
**落点**：`scripts/build.mjs` 或 `scripts/verify-all.mjs`、`electron/version-meta.json`
**做法**：把"打包必须写 version-meta.json 并由 git 跟踪"固化为门禁——build 脚本出包时强制重写该文件（使每次出包必然产生 tracked 改动，无法漏提交）；verify:all 加一条"version-meta 与 latest 一致"断言（update:check 已覆盖，确认进 fast 即可，无需重复）。
**验收**：干跑一次 build dry-run 确认 version-meta 被重写；`verify:all:fast` 保持绿。

---

## 4. 明确不做（沿用前几轮边界）

- 不加新工具（浏览器工具、CLI 工具数量不动）
- 不做子任务委派、多 agent 编排
- 不做向量记忆 / 云同步 / webhook / 多渠道网关
- 不把终检升级为语义层"答案是否正确"判断（保持机械规则、不烧 token）
- 不改确认闸的安全模型（严格 id/token、分级授权、审计一个不动）

---

## 5. 需要你拍板

1. **P4-A 方案选 A2（终态等待回灌，推荐）还是 A1（提交后停手）？** A2 体验好但要给闸加一次性等待能力；A1 简单但模型拿不到结果。
2. **P4-E 真机打包是否授权？** 涉及打包 + 安装 + 可能覆盖本机 0.1.152 安装态。不授权则本轮只做 P4-A/B/C/D/F 的源码 + 静态验收，真机留到下次。
3. **P4 是否全做，还是只做 P4-A + P4-E（闭环 + 真机，最核心两项）？**
4. **是否纳入毕设叙事？** 若纳入，"可控性 + 可观测 + 可验证"是一条完整主线，建议 P4 全做并出报告。

你定完这四项，我按阶段动手，每项都用 `aichat:check` / `eval:chat:gate` / `verify:all:fast` 逐项验收，真机项单独取证。

---

## 6. 执行记录（2026-12-10 当日完成）

用户拍板：**A2、授权打包、P4 全做**。全部落地。

| 阶段 | 结果 | 关键实现 |
|---|---|---|
| P4-A | 完成 | `gate.waitTerminal(id,timeout,signal)` 复用现成 waiters/settle；wire 投递后 await 终态回灌；session TOOL_FIELDS 补终态字段 |
| P4-B | 完成 | 确认卡片 source=browser 显示「网页操作」 |
| P4-C | 完成 | planState + plan-progress 逐步骤高亮；eval 加 8 例（总 100 例 13 组） |
| P4-D | 完成 | abort 经 signal 立即解除等待并 reject pending；pause 不解除 |
| P4-F | 完成 | build 出包后检测 version-meta 未提交并告警（真实打包已验证生效） |
| P4-E | 完成 | 打包 0.1.153 + 静默安装 + 真机 UI 回读 5/5 + 安装态三件套 |

**验收**：`verify:all:fast` 61/61、`aichat:check` 154/154、`cli:check` 96/96、`eval:chat` 100/100、`update:check` 9/9、真机 UI 回读 5/5、installed:check/desktop/mcp 全 PASS。

**两处规划与真相的偏差（已按实际修正）**：
1. P4-F 规划假设"build 不写 version-meta"——实际 `build.mjs:230` 每次出包已重写，真正根因是"写了没 commit"。故改为出包后告警提示提交，而非重复重写。
2. P4-E 规划的"真人点击验证"——受限于无 GUI 操作能力，改为"真机 DOM 回读"（真 Electron 进程注入事件回读 DOM），覆盖 4 类 UI 渲染，但 pause 点击 IPC/模型时序未覆盖，报告如实标注。

**交付**：安装包 `release/MiniBrowser-0.1.153-20261210033256-nsis.exe`（150MB，sha256 `d8d76ca2…02dec`，209/209 一致）；报告 `MiniBrowser-0.1.153-P4闭环验证打包报告-20261210.md`；源码提交 `875dbc7`。未 push。
