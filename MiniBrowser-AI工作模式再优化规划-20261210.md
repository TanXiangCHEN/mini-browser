# MiniBrowser · AI 工作模式再优化规划（2026-12-10）

> 基线：工作树 HEAD `f45b9bf`（0.1.135），实际源码已到 0.1.151（未提交）；`electron/main.mjs` 6060 行 / 契约上限 6157
> 本轮**只做只读核对与规划**：未改产品代码、未提交、未打包。
> 口径纪律：**源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收**。

---

## 0. 结论先行

AI 工作模式的**功能广度已经做满了**：浏览器工具、记忆、联网、CLI/MCP、补丁、文档生成、对话与文件回退、token 计量、60 例行为评测都在。再优化不该继续加工具，而该补**四个真实短板**：

| 短板 | 一句话 | 优先级 |
|---|---|---|
| 地基 | 17 个版本未提交，HEAD 停在 0.1.135 | P0（前置） |
| 可控性 | 没有结构化计划；浏览器写动作没有确认闸；只能 stop/rollback，不能暂停续跑 | P1（核心） |
| 成本可观测 | `modelIndex` 明确不持久化、失败档位无冷却、usage 无历史面板、chat 评测不进 fast | P2 |
| 质量闭环 | creed 终检只接在自动化 reviewer，工作模式仍靠提示词自觉；评测缺新行为用例 | P3 |

一句话建议：**P0 收口 → P1 可控性 → P2 成本 → P3 闭环**。若只能做一半，做 P0 + P1-A/C（计划可见 + 暂停续跑），P1-B 硬闸待拍板。

---

## 1. 已闭环，不要重做

| 已有能力 | 代码证据 |
|---|---|
| 工具循环与预算 | `session.mjs` `MAX_TOOL_ROUNDS=6/10`、`budgetBlock()` 每轮剩余轮次提示 |
| 失败/重复抑制 | `failures` Map 连续 2 次同签名跳过；`readLedger` + `readCacheKey` 去重；折叠旧工具结果 |
| 上下文压缩 | `COMPACT_THRESHOLD=16` / 保留 8 / 摘要 1800，失败回退裁剪；压缩前静默沉淀记忆 |
| 统一确认闸 | CLI/MCP/apply_patch 全部走 `cli/gate.mjs` 的 `submit()`，mutating 进 pending，严格 id+origin+scope |
| 回退 | S10 对话回退按可见轮次；S10b 按 turnId 恢复文件（沙箱 quarantine 不删除） |
| 记忆/联网/CLI/文档 | `MEMORY_TOOL_DEFS`、`WEB_TOOL_DEFS`、CLI 工具、`DOC_TOOL_DEFS` 均已挂载 |
| 工作准则 | `creed/creed.mjs` 通用底座 + 六场景命中追加，写入 `chatCreed()` / `agentCreed()` |
| 计量与评测 | `usage` 本回合/累计双口径 + `emptyTaskStats()` 七项；`eval/chat` 60 例、6 组、基线阈值齐全 |

---

## 2. 真实缺口与代码证据

### G1 没有结构化计划，用户看不到 AI 打算怎么做
`session.mjs` 的工具表只有 11 个浏览器工具，**没有 `plan` 工具**；工作模式下模型直接开始 tool_call，动作逐条冒出来。`creed` 里"先方案后大改"只是 system prompt 软约束，没有工具或状态机保障。用户无法在执行前判断方向对不对，只能靠 stop 事后止损。

### G2 浏览器写动作与 CLI 写动作安全口径不一致
`cli/gate.mjs` 对 mutating 命令做 pending + 严格确认；但 `click` / `type_text` / `press` 经 `TOOL_TO_ACTION` 直接调 `runAction`，**没有闸**。`CLI_WORK_SUFFIX` 只有一句"登录/支付/提交等不可逆操作先停下告知用户"——模型可能不听，而这类动作确实能下单、发消息、删内容。

### G3 只有 stop 与 rollback，没有 pause/resume
`stop()` 直接 `abortCtrl.abort()` 结束回合；`rollback()` 按轮次截断重建。长任务中途想让用户看一眼或接管，只能终止后从头再来，已读文件、已confirmed 的动作全部作废。

### G4 成本与稳定性不可观测
- `session.mjs` 源码注释明确：`let modelIndex = 0; // failover：本会话当前锁定档位（config 候选链下标，**不持久化**）`
- failover 失败档位无冷却，下次仍可能先撞同一个坏档。
- `usage` 只在会话内存；`conversations.mjs` 虽在切换时存了 `usage` 快照，但**没有聚合查询与 UI 面板**。
- `eval:chat:gate` 明确"刻意不进 verify:all --fast"，改工作模式行为没有快速回归保护。

### G5 creed 终检没进工作模式
`finalCheck()` 只在 `manager/orchestrator.mjs` 调用；工作模式 done 前**没有终检**，模型可以自己写"已完成"就算完成，五层防错退化为提示词自律。

### G0 工作树漂移（前置风险）
`git status` 显示 30+ 修改文件、60+ 未跟踪文件：`electron/creed/`、`docgen/`、`vault/autofill.mjs`、`manager/*` 等新域全是未跟踪状态；HEAD 停在 f45b9bf（0.1.135），而安装版已是 0.1.151。任何新优化都浮在未提交状态上，一次误操作就会丢掉 17 个版本的成果。

---

## 3. 分阶段落地

> 每项都遵循现有边界：**不往 `main.mjs` 加行**（走域模块接线）、不放宽确认闸、不新增执行入口。每项都有可复现验收。

### P0 · 工作树地基（约 0.5 天，**需你授权写操作**）

1. `git status --short` 分类：产品代码 / 构建元数据 / 报告文档 / 新域模块。
2. **本地 commit，不 push**：至少一次提交把 0.1.136–0.1.151 全部纳入版本历史；报告 md 归档到 `docs/reports/`（不删除）。
3. 验收：`git status --short` 干净；HEAD 对应 0.1.151 内容；`node scripts/main-line-budget.mjs` 通过；`npm run verify:all:fast` 绿。

---

### P1-A · 结构化计划（约 0.5 天）

**落点**：`electron/aichat/session.mjs`、`app.js`、`scripts/check-aichat.mjs`、`eval/chat/{buildCases.mjs,cases.jsonl}`

1. 新增只读 `plan` 工具：`{ steps: string[] }`，最多 6 步、每步 ≤60 字；只回显 UI，不执行动作。
2. 工作模式首个工具循环：若首个 tool_call 不是 `plan`，回灌一次提示"先用 plan 列步骤再动手"——**只提示一次**，避免死循环；不硬拦，保持兼容。
3. `plan` 调用时 emit `{type:'plan', steps, active:0}`；后续 action 事件带 `stepIndex`。UI 在聊天流顶部渲染"计划 N 步 / 第 M 步"，完成打勾。
4. 验收：eval:chat 新增 `plan-first` 组 8 条；`npm run eval:chat:gate` 全过；token 漂移在 ±15% 内。

**风险**：多一轮 LLM 调用。若 token 漂移超阈值，降级为"模型自愿 plan，UI 有则显示"不强制提示。

---

### P1-B · 浏览器写动作风险分级（约 1 天，**形态待拍板**）

**落点**：`session.mjs`（`TOOL_TO_ACTION` 旁加 risk 判定）、`wire.mjs`（注入 gate 适配）、`cli/gate.mjs`（**复用，不改语义**）、`app.js`（复用 `cli-confirm` 卡片）

1. 分类：`navigate/observe/read_page/scroll/wait/go_*` 为只读直接跑；`click/type_text/press` 为写类。
2. 写类先过规则判定（元素文字/selector 命中 `提交|支付|下单|购买|登录|删除|确认订单|Submit|Pay|Sign in|Delete` 等）：命中则 `cliGate.submit({ kind:'browser-action', mutating:true, origin:'aichat' })` 进 pending，**用户确认后才调动作层**。
3. 不开放任意命令、不新增执行入口；gate 的 id / origin / scope 严格匹配照旧；UI 不新建弹窗。
4. 验收：eval:chat 新增 `risky-action` 组：命中词进 pending、确认后执行、拒绝后不执行、只读动作不进闸；`npm run aichat:check`、`npm run verify:all:fast` 绿。

**待拍板**：硬闸会打断流畅度。可选折中——命中风险词时只在动作条高亮 + 给 3 秒取消窗口，不上闸。推荐**硬闸**，因为安全口径应与 CLI 一致。

---

### P1-C · 暂停 / 续跑（约 0.5 天）

**落点**：`session.mjs`、`aichat/wire.mjs`、`preload.cjs`、`app.js`

1. `pause()`：置 `paused=true`，**不清 `abortCtrl`**（保留在途 HTTP）；停止发起下一轮工具调用，当前 action 跑完即停。
2. `resume()`：清 `paused`，从当前 messages 继续下一轮；**不重跑已执行动作**。`stop()` 语义不变（终止+清理）。
3. emit `{type:'work', paused:true}`，UI 按钮切成"继续"；与驾驶模式互斥、多窗口路由保持原样。
4. 验收：eval:chat 新增 `pause-resume` 组：第 2 轮 pause → 断言 tools=2 / paused=true；resume 后 tools=4 / endReason=done / 已读文件不重复读。

**风险**：pause 与在途 tool result 回灌的竞态——用 `signal.aborted || paused` 双检查点。

---

### P2-A · 模型档位持久化 + 失败冷却（约 0.5 天）

**落点**：`electron/aichat/config.mjs`、`session.mjs`、`client.mjs`

1. `userData/aichat/model-state.json`：`{ index, cooldowns: { "<endpoint>|<model>": expiredAt } }`，**只存下标与时间戳，无密钥**。
2. `failoverChain()` 构建候选时跳过冷却项；全冷却则清空重选（fail-open 保证可用）。`session.mjs` 的 `startIndex` 取持久化值，`onRetry` 写冷却。
3. 默认冷却 10 分钟，配置可关。
4. 验收：三档候选，第 1 档超时 → 落第 2 档并写冷却；重启仍从第 2 档起；10 分钟后恢复第 1 档。

### P2-B · usage 历史面板（约 0.25 天）

**落点**：`conversations.mjs`（已有 usage 快照，加只读聚合）、`wire.mjs`（`aichat:usage-summary`）、`app.js`

按日聚合 prompt/completion/calls，只显示数字不显示正文；端点未回 usage 时显示"端点未返回"而非 0。验收：构造 3 条带 usage 的对话，合计正确。

### P2-C · chat 评测进 fast（约 0.25 天）

先测 `npm run eval:chat` 耗时（60 例 modeled 回复、无网络）。<10s 直接把 `eval:chat:gate` 并入 `verify:all:fast`；否则加 smoke 子集（每 group 2 条）。验收：fast 门禁含 chat 项且全绿。

---

### P3 · 质量闭环（约 0.5 天）

1. **终检硬闸进工作模式**：done 前调 `finalCheck({ tasks, summary, workspace })`；`delivery='pending'` 时不写"已完成"，emit notice 并把未过项 id 回灌模型一次（最多 1 次），不阻断用户手动确认。落点 `session.mjs`，复用 `creed/final-check.mjs`，不新增模块。
2. **评测扩容**：在 `eval/chat/buildCases.mjs` 加 4 组（plan-first / risky-action / pause-resume / cooldown）× 8 条，**不动现有 60 条**；`thresholds.chat.json` 同步，`npm run eval:chat:rebuild` 更新基线。
3. 验收：`npm run creed:check`、`npm run creed:hardgate:check`、`npm run eval:chat:gate` 全过。

---

## 4. 明确不做（避免范围漂移）

子任务委派（B3，形态与圆桌冲突）、向量记忆（与轻量本地口径冲突）、多渠道网关、云同步、webhook、Android 镜像（除非毕设明确要讲多端）。

---

## 5. 需要你拍板的四件事

1. **P0 是否授权本地 commit？**（不 push、不打包）不授权则后续全部停在未提交地基上。
2. **P1-B 选硬闸还是软提示？** 推荐硬闸；若担心打断流畅度，可退为"高亮 + 3 秒取消"。
3. **P1 三项是否全做？** 时间紧建议 A+C（计划可见 + 暂停续跑），B 单独排。
4. **P2 / P3 是否纳入毕设叙事？** 不纳入就从路线中删掉，别让"未完成项"挂在账上。

---

## 6. 证据来源

- 源码：`electron/aichat/{session,wire,conversations,config,client}.mjs`、`electron/cli/gate.mjs`、`electron/creed/*`、`app.js`、`scripts/verify-all.mjs`
- 评测：`eval/chat/{cases.jsonl,baseline.chat.json,thresholds.chat.json,report.json,gate.mjs}`
- 状态：`git status --short`、`git log -1`、`node scripts/main-line-budget.mjs`、`package.json` scripts
- 历史规划：`MiniBrowser-对比OpenClaw差距与完善规划-20261205.md`（S1–S3 已实装，本文取代其"剩余差距"章节）

*本轮只做只读核对与规划；未改产品代码、未提交、未打包。*
