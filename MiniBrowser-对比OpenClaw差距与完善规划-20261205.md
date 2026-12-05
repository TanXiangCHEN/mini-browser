# MiniBrowser 对比 OpenClaw：剩余差距与可落地完善规划

> 日期：2026-12-05
> 基线：源码 HEAD `18b7c84`（`origin/main` ahead=0 / behind=0）；安装版 **0.1.126**（buildSeq=126，2026-12-04 打包并安装验证）；`electron/main.mjs` 6057 行 / 契约上限 6157
> 对比对象：本机 `openclaw@2026.3.13`（`E:\OpenClaw\npm_packages\node_modules\openclaw`）+ ClawMaster 2.4.6 桌面运行时
> 本机 OpenClaw 体量：npm 包 **52 skills / 41 extensions / 27 concepts 文档**；桌面运行时 9 个 bundled skills；Node 24.13.1
> 方式：只读核对双方源码、文档与 git 状态；本轮复跑 `verify:all:fast` = **57/57 ALL_GREEN（153.6s）**。**未改产品代码、未打包、未推送、未提交。**
> 口径纪律：**源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收 ≠ 已推送**。

---

## 0. 结论先行

12 月 4 日那份《对比 OpenClaw 差距与完善规划》里列的 4 项「真差距」（技能执行、模型 failover、长期记忆、自动化），在 12 月 4 日的阶段 1—6 中**已全部闭环并进安装版 0.1.126**：failover 有候选链、技能有 4 包 10 命令且走同一确认闸、记忆有 SQLite + 召回/去重/TTL/导入导出、自动化有 once/every + 白名单 + 15 秒轮询。旧清单不要重做。

现在剩下的差距，已经不是「补 OpenClaw 的功能表」，而是三类：

| 类别 | 典型项 | 判断 |
|---|---|---|
| **Agent 交互面缺口** | 模型不能主动查记忆；无 `web_search`/`web_fetch`；无补丁式编辑；无子任务委派 | 真差距，直接影响「像助手一样干活」的体感，值得补 |
| **能力深度缺口** | 自动化只有 once/every 且只在应用运行时触发；记忆不自动沉淀、无 usage 持久化；技能仍是代码常量 | 真差距，但可用安全折中方案低成本补齐 |
| **工程与多端差距** | 工作树有 6 个未提交改动；Android APK 停在 0.1.17（11-22）而桌面已 0.1.126；未签名；README/CI 数字漂移 | 成本最低、最先该收口 |

**一句话建议**：先做 S0 工作树收口（需你授权写操作），再按 S1 记忆工具化 → S2 自动化深度 → S3 技能发现/工具层推进；Android 是否纳入，取决于毕设是否还要讲「多端」。多渠道网关、云同步、远程节点、扩展/DRM、Canvas/语音属于结构性取舍，不建议正面追。

---

## 1. 已闭环，不要重做（0.1.126 代码事实）

| 旧差距 | 现状与证据 | 判定 |
|---|---|---|
| 模型 failover | `aichat/config.mjs:510` `failoverChain()` 按 endpoint+model+keyRef 去重生成候选链；`client.mjs:93` `failoverErrorOf()` 只切超时/网络/5xx/认证/404，额度与限流不切；`session.mjs:517` `modelIndex` 锁定档位；真机双端点切换已验证 | **已闭环** |
| 技能执行 | `cli/skills.mjs` `SKILL_PACKS` 4 包 / 10 命令；`runner.mjs` 固定模板 + 参数白名单；`gate.mjs` 同一确认闸；阶段 6 安装版 11/11 真机闭环 | **已闭环** |
| 长期记忆 | `memory/store.mjs`（685 行）三类记忆、评分召回、去重/更正、TTL、导入导出；`wire.mjs` 4 个记忆 IPC；阶段 5 已进 0.1.125 | **已闭环** |
| 自动化 | `automation/store.mjs`（265 行）once/every、白名单命令、`origin='automation'` 独立队列、15 秒 tick（`wire.mjs:255`）；阶段 4 已进包 | **已闭环** |
| 浏览器自动化 | CDP AX 语义快照 + 视觉兜底，零 Playwright 依赖；真机 9/9、安装版 11/11 | **持平且更轻** |
| 操作安全 | 确认闸 + 能力五级矩阵 + 桌面白名单 + 急停审计 + 令牌回环 + fail-closed 清单 | **领先** |
| 学术工作台 / 隐私防护 | `electron/scholar/` 检索/馆藏/引文/轨迹/知网伴随；`electron/privacy/` 四档防护与诱饵 | **领先（差异化）** |
| 上下文压缩 | `session.mjs:33` 阈值 16 / 保留 8 / 摘要上限 1800，失败回退裁剪 | **持平** |
| 多 Agent | `electron/roundtable/` 多模型圆桌 + MCP + SSE；形态与 OpenClaw subagents 不同 | **形态不同** |

---

## 2. 剩余差距矩阵

### A 类｜建议补（在现有安全边界内，可真机验收）

| 编号 | 维度 | OpenClaw 本机事实 | MiniBrowser 0.1.126 事实 | 判定 |
|---|---|---|---|---|
| **A1** | 记忆工具化 + 压缩前沉淀 | `memory_search` / `memory_get` 两个 agent 工具；接近 compaction 时触发静默记忆写入（`docs/concepts/memory.md:52`） | 记忆只在 system prompt 注入（`session.mjs:501`，上限 1200 字）；**模型无记忆工具**；压缩只做摘要，不写记忆 | 真差距，P0 |
| **A2** | 自动化深度 | cron 支持 `at`/`every`/`cron` 五字段 + IANA 时区、isolated session、webhook delivery、heartbeat（`docs/automation/cron-jobs.md`） | 只有 `once`/`every`；15 秒 tick **仅在应用运行时**；mutating 任务进 pending 等人确认；无 cron 表达式、无运行历史 | 真差距，P0/P1 |
| **A3** | 技能发现广度 | 三级技能目录（bundled / `~/.openclaw/skills` / workspace）、AgentSkills frontmatter、load-time gating、ClawHub（`docs/tools/skills.md`） | `bundled.mjs` 只读扫描 SKILL.md 名称/描述；可执行声明只在代码常量 `SKILL_BINDINGS`/`SKILL_PACKS`；本地清单只是开关 | 有「发现」无「创作/分发」，P1 |
| **A4** | 模型可观测与冷却 | auth profile 轮换、model failover、usage tracking（`docs/concepts/model-failover.md`） | 候选链已做；但 `modelIndex` 只内存不持久化，失败档位无冷却；`usage` 只在会话内存（`session.mjs:516`），不落盘、无面板 | 半闭环，P1 |
| **A5** | 多端版本 | 桌面运行时 + 多渠道入口 | `android-dist/` 最新 APK **v0.1.17（11-22）**；桌面 0.1.126（12-04）；阶段 1—6 在移动端全部缺席 | 用户可感知差距，P0（若只做桌面可降级） |

### B 类｜按需补（有价值，但可排在毕设主线之后）

| 编号 | 维度 | 差距 | 建议形态 | 优先级 |
|---|---|---|---|---|
| **B1** | 联网检索工具 | 模型只有 11 个浏览器工具 + 4 个 CLI 工具（`session.mjs:50`、`cli/catalog.mjs`），没有 `web_search`/`web_fetch`；要查资料得先 navigate 搜索引擎再 observe，费 token 且不稳 | 白名单搜索引擎的只读搜索工具，复用 `assertOutbound`；结果只回标题/URL/摘要 | P2 |
| **B2** | 补丁式编辑 | OpenClaw 有 `apply-patch`/`diffs`；MiniBrowser 写操作只能走已注册 CLI 模板，没有「预览 diff → 确认 → 写入」 | 新增受控 `apply_patch` 工具，diff 先渲染再走 gate；**不开放 `shell:run` 任意命令** | P2 |
| **B3** | 子任务委派 | OpenClaw 有 subagents / agent-send / sessions；圆桌是「多模型并列讨论」，没有主 agent 派子任务 | 在 `roundtable/engine.mjs` 上加 `delegate` 工具，复用 capability router，结果回主会话 | P2 |
| **B4** | 事件驱动 | OpenClaw 有 hooks / webhook / gmail-pubsub；MiniBrowser 只有定时轮询 | 本地事件源（文件变化、页面快照变化）触发已注册技能，仍走 gate | P3 |
| **B5** | 发布卫生 | 工作树 6 个已修改文件（含产品代码 `config.mjs` 方舟预设、`check-aichat.mjs`）；10 份未跟踪报告；7 个 `_engine-backup-*` 目录；README 写「57 项」而 CI job 名写「39 项」；README 版本仍停在 12-03 口径 | 分类提交 / 归档（不删除备份），文档数字对齐 0.1.126 | P0，成本最低 |
| **B6** | 签名与商店 | 安装包未签名（既定决策 A），MSIX/OV 材料已备但未走 | 维持内测；对外分发前再评估 OV/EV | 不现在做 |

### C 类｜结构性取舍，不建议追

| 项 | 理由 |
|---|---|
| 多渠道网关（20+ 渠道）/ Gateway 常驻 | 追平等于换产品；MiniBrowser 的定位是「浏览器即 AI 入口」 |
| 云同步与账号体系 | local-first 是刻意设计，同步后端默认 offline 不是缺失 |
| 远程节点 / 节点配对 / Tailscale | 需要重做认证、配对、加密，是另一套安全设计 |
| Chrome 扩展 / Widevine DRM | Electron 官方二进制限制，需换 castlabs 构建，收益低 |
| Canvas / 实时语音 | 产品形态不同；Android 端已是承载实验 |
| 引入embedding 做向量记忆 | 会扩大依赖与运行面，与「轻量本地」口径冲突；关键词召回 + scoring 目前够用 |
| 公共技能市场（ClawHub 类） | 需要服务端、审核与信任模型，毕设阶段不划算 |

---

## 3. 具体落地计划

> 每项都落在现有底座上：**不新开执行入口、不放宽确认闸、不往 `main.mjs` 加行**。每项都有可复现验收命令。

### S0｜工作树与口径收口（约 0.5 天，需你授权写操作）

1. 分类处理 6 个已修改文件：
   - 产品代码：`electron/aichat/config.mjs`（方舟预设）、`scripts/check-aichat.mjs` → 单独提交，说明「本地预设改动」。
   - 构建/元数据：`electron/version-meta.json`、`electron/reputation/blocklist.json`、`scripts/build-store.mjs` → 随下次打包提交。
   - 文档：`docs/MSIX-OV-Sideload签名手册.md` → 单独提交。
2. 10 份未跟踪验证报告：能提交的提交，过程性的移入 `docs/reports/archive/`。
3. 7 个 `_engine-backup-*` 目录：**归档到 `_archive/`，不删除**（遵守你的安全边界）。
4. 数字对齐：README 的「57 项」与 CI job 名「39 项」统一；版本口径更新到 0.1.126。
5. 验收：`git status --short` 只剩预期构建产物；`npm run verify:all:fast` 绿；`node scripts/main-line-budget.mjs` 通过。

**需你确认**：是否授权 commit / push / 打包（本轮未执行）。

### S1｜记忆工具化 + 压缩前沉淀（约 1 天，P0）

- 落点：`electron/memory/store.mjs`、`electron/aichat/wire.mjs`、`electron/preload.cjs`、`electron/aichat/session.mjs`、`scripts/check-aichat.mjs`。
- 做法：
  1. store 暴露 `search(query, limit)` / `get(id)` 门面（复用已有 `tokenizeForRecall` + `scoreMemory`）。
  2. wire 注册 `aichat:memory-search` / `aichat:memory-get` IPC，preload 暴露对应 API。
  3. session 增加两个 tool def 与 dispatch；结果走 `compactToolResult` 字段白名单。
  4. 在 `compactMessages()` 前插入一次「静默沉淀」回调：只允许写 preference/project/task，`source='flush'`，敏感串 fail-closed，**不自动把对话正文变记忆**。
- 验收：
  - 构造 200 条记忆，模型用 `memory_search` 命中第 180 条；
  - 压缩后新增 flush 来源记忆，且 UI 可审阅/删除；
  - 令牌/Cookie/指令式导入三负例仍被拒；
  - `npm run aichat:check`、`npm run verify:all:fast` 绿；`main.mjs` 行数不变。
- 风险：中低。不新增外发面，不改闸。

### S2｜自动化深度（约 1 天，P0/P1）

- 落点：`electron/automation/store.mjs`、`electron/aichat/wire.mjs`、`app.js` 的自动化折叠区、`scripts/check-aichat.mjs`。
- 做法：
  1. `schedule.kind` 增加 `cron`（5 字段 + IANA 时区，纯函数解析，不引依赖）。
  2. 启动时扫描 `nextAt <= now` 的过期任务，按 `missedPolicy`（默认 `skip`，可选 `run`）处理并写 `lastStatus='missed'`，避免「关机期间积压、开机连跑」。
  3. 增加 `runs` 历史表与 UI 列表；pending 任务给「去确认」入口，复用 gate 面板。
  4. 保持：任务只能引用已注册技能命令；最短 1 分钟；mutating 到点只进 pending。
- 验收：`0 9 * * 1-5` + `Asia/Shanghai` 连续 3 天命中；应用关闭 2 小时后启动按策略处理；mutating 未确认不执行；自动化自检 + fast 绿。
- 风险：中。仍不做 webhook / 远程节点 / 任意命令调度。

### S3｜技能发现 + 工具层（约 1—2 天，可拆两次提交，P1/P2）

- **S3a 本地技能目录**：`cli/skills.mjs` 增加 `discoverLocalSkills(userData/skills/local)`，只读 SKILL.md frontmatter 的 name/description，作为「提示词技能」进 system prompt；**可执行声明继续只来自代码常量**；`realpath` 防目录逃逸；设置页只读列表。
  - 验收：本地 SKILL.md 写 `allowed-tools: shell:run` 不得进入执行面；越界路径被拒；未启用包不可调用。
- **S3b 工具层（二选一，按毕设叙事取）**：
  - `web_search`：白名单搜索引擎 + `assertOutbound` + 隐私三负例；或
  - `apply_patch`：diff 预览 → 人工确认 → 写入，仍走 gate。
  - 验收：新工具的 token 结果字段白名单；`cli:check` / `aichat:check` 增量断言；fast 绿。

### S4｜Android 只读镜像（约 2 天，真机；若毕设不讲多端则删除）

- 目标：**v0.2.0 只读镜像**，不追求与桌面 0.1.126 功能对等。
- 范围：failover 连接查看、记忆只读、定时任务只读、技能包开关只读；**写操作仍只在桌面确认**。
- 落点：`android-bridge/`、`android-stage0/MiniBrowser-Android/`、`android-dist/`。
- 验收：`npm test`、`bridge:check`、`android:perf:test` 绿；真机回归冷启动 / 白屏 / 超时 / 拷贝四件套；APK SHA-256 与安装报告一致。

---

## 4. 通用验收口径

任一阶段完成后必须同时满足：

1. 源码自检绿：`typecheck` / `verify:all:fast` / 对应域 check；`main.mjs` ≤ 6157 行。
2. 真机可复现：看「快照 → 操作 → 回读验证」闭环，不只看 `ok:true`。
3. 安装版复验：能力必须进安装包并回读版本/文件，才算「用户可用」。
4. 安全边界不退化：确认闸、白名单、令牌回环、审计脱敏逐项核对；`shell:run` 任意命令不开。

## 5. 需要你拍板的三件事

1. **S0 是否授权 commit / push / 打包？** 这是唯一的外部写操作；不授权则本报告保持纯只读交付。
2. **S1—S3 是否按建议顺序？** 若时间紧，建议只做 S0 + S1；S2/S3 留作赛后。
3. **Android（S4）是否纳入本次毕设范围？** 不纳入就从路线中删除，避免 APK 版本差继续被当成「未完成项」。

---

## 6. 证据来源

- 本机：`D:\hhhhhhhhh`（HEAD `18b7c84`、git status、`electron/aichat/*`、`electron/cli/*`、`electron/memory/store.mjs`、`electron/automation/store.mjs`、`app.js`、`.github/workflows/ci.yml`、`android-dist/`）
- 安装版报告：`MiniBrowser-0.1.126安装验证报告-20261204.md`
- 阶段报告：`MiniBrowser-阶段1…阶段6-*-20261204.md`
- 旧对比：`MiniBrowser-对比OpenClaw差距与完善规划-20261204.md`（已过时，本文件取代其「真差距」章节）
- OpenClaw：`E:\OpenClaw\npm_packages\node_modules\openclaw`（`docs/concepts/memory.md`、`docs/tools/skills.md`、`docs/automation/cron-jobs.md` 等）与 `E:\OpenClaw\version.json`

*本轮只做只读核对与规划；未改产品代码、未打包、未安装、未提交、未推送。*
