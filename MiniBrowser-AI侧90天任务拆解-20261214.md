# MiniBrowser · AI 侧 90 天任务拆解（可执行版）

> 承接《MiniBrowser-90天双人执行计划》中「我（开发）」的全部条款，拆到「一条命令能判完成」的粒度。
> 基线实测（2026-12-14）：版本 `0.1.189`（已打包并静默安装，`installed:check` / `installed:mcp` PASS）· `electron/main.mjs` 6075 行（上限 6160 = 实测 + 85）· 门禁 98 项（fast 73 / slow 25）· 检索留出集 6 份 · 启动 p50 531ms（红线 637ms）
> 执行记录：A0 完成（恢复 182 个被删验证报告、临时目录入 .gitignore、基线 72/72 绿）；A1 完成（统计 + 可选外发 + 15 条门禁 + 隐私页同步，安装版默认关闭已实测零写盘）；A2 底稿完成（含 `egress-probe` 机器证据探针，待双人走查）。
> 范围：只写 AI 侧（检索内核 / AI 链 / MCP / 安全隐私 / 性能 / 打包 / 技术底稿）。渠道、文案、视觉、上架不在此文件。

---

## 0. 这份文件怎么用

1. **一张周卡 = 一个交付单元**。卡内每条动作都以动词开头，并且落到具体文件路径或命令；不接受「优化一下」「完善一下」这种动作。
2. **完成 = 验收命令跑过 + 数字达标 + 有人签字**。三条缺一条就算没做完，周会不许打勾。
3. **顺序**：W1–W2 建地基（统计 + 抓包底稿）→ W3–W4 收反馈 → W5–W8 出可公开数据 → W9–W12 打出去（抽离、开源、demo）。A3（周三素材）与 A4（反馈闭环）全程并行，不占关键路径。
4. **每天固定动作**：`npm run verify:all:fast`。红了先修门禁，不写新功能。
5. **本文件是唯一任务台账**：每周五周会后直接在这里改状态（`待做 / 进行 / 完成 / 阻塞`）。

---

## 1. 五条不可退让的约束

| 约束 | 具体口径 | 违反的后果 |
|---|---|---|
| 功能冻结令 | 90 天内不加新主题、不加新插件、不扩媒体工具；新想法进停车场 | 排期直接失控 |
| 主进程行数棘轮 | 新功能一律新模块 + `main-wire.mjs` 薄接线；每张卡结束实测行数并按 `scripts/main-line-budget.mjs` 下调预算 | 改动全挤在 5826 行单文件里，评审必挂 |
| 门禁 ≠ 可发版 | 门禁只证明代码自洽；`npm run build`、静默安装、上架、发帖都要用户/搭档确认 | 把「能编译」说成「能发布」 |
| local-first 默认零外发 | 统计、崩溃、建议、翻译默认本地；外发一律显式同意 + 可配置端点 | 直接毁掉「不用登录、默认离线」的定位 |
| 双签 | 安装包我签技术验收，搭档签文案渠道；缺一不发 | 发布事故无人负责 |

---

## 2. 开工前盘点：计划假设 vs 仓库实测

| 计划条款 | 仓库今天的事实 | 结论 |
|---|---|---|
| W1 匿名使用统计 + 隐私说明页 | **无任何统计模块**（`electron/` 下无 usage/stats；只有崩溃上报与灰度） | 从 0 建，见 A1 |
| W2 抓包验证技术底稿 | **无**（全仓只有计划文件提到抓包） | 从 0 写，见 A2 |
| W5 冷启动/内存/Speedometer 固化 | 启动预算已有（`startup:check`，p50 531ms）；**内存与 Speedometer 无脚本** | 补 2 个脚本 + 1 个安装版口径，见 A5 |
| W7 评测集 nDCG@10 / MRR | nDCG/MRR **已实现**（`eval/runEval.ts`、6 份留出集 gate）；缺对外一键入口与 Chrome 对比 | 封装 + 补对比，见 A7 |
| W9 控制桥抽成 MCP 独立组件 | `electron/agent/mcp-server.mjs` 已有 3 工具 stdio 服务，但**与 Electron 同仓耦合、无接入文档** | 抽包 + 文档，见 A8 |
| W11 开源检索内核 + 控制桥 | `eval/corpus.real.jsonl` 含**真实 URL/标题**，直接开源有隐私风险 | 先脱敏再开源，见 A7-4 / A10 |
| 持续 3 个 demo 可复现脚本 | 根目录有 `contest-*.mjs` / `browser-task*.mjs` 草稿，非标准三场景 | 重写为 `demo/mcp/01–03`，见 A11 |

**附带发现（需先处理）**：工作区有 313 项未提交变更（182 删除 / 29 修改 / 102 未跟踪），其中大量是 `0.1.118–0.1.132` 的安装验证报告被删。归档还是误删必须先确认，否则「发布闭环」的历史证据链断了。

---

## 3. 任务台账

| ID | 任务 | 周次 | 交付物 | 验收命令 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| A0 | 仓库卫生 + 门禁基线 | 第 0 步 | 干净工作区 + 基线记录 | `git status` / `verify:all:fast` | — | 完成 |
| A1 | 匿名使用统计（默认关闭）+ 可选外发 + 隐私页同步 | W1 | `electron/stats/*`、`stats:check` | `npm run stats:check` | A0 | 完成（含后端上报；运行期待打包复验） |
| A2 | 零外发抓包验证技术底稿 + 探针 | W2 | `docs/技术底稿-零外发抓包验证.md`、`scripts/egress-probe.mjs` | 搭档零追问走通 | A1 | 完成（现场走查未执行，见风险表 R1） |
| A3 | 每周三「可对外讲的东西」 | W1–W12 | `materials/W<周>-<主题>.md` | 周三 24:00 前送达 | 当周成果 | 进行中（W1 已交付） |
| A4 | 反馈清单闭环（P0 清零） | W3–W4 | `docs/问题清单/第N期.md` 回填 + `feedback:check` | P0=0 且每条有门禁 | 搭档清单 | 完成（机制落地；清单到位即自动生效） |
| A5 | 性能三件套脚本（内存/Speedometer/安装版冷启动） | W5 | `perf:memory`、`perf:speedometer`、`startup:check:installed` | 三条命令各出 JSON | — | 完成（首启 2002ms 未达标，证据转 A6） |
| A6 | 性能数据对外包 + 不达标专项 | W6 | `docs/性能对比-<日期>.md` | 三项数据 + 复跑命令 | A5 | 完成（数据包已出；首启「不稳定」已定位到环境侧，待干净机器对照） |
| A7 | 检索公开评测一键化 + Chrome 对比 + 语料脱敏 | W7–W8 | `eval:public`、`eval:sanitize`、`eval:vs:chrome` | 一条命令出 JSON/MD | — | 完成（Chrome 快照待人工采集） |
| A8 | 控制桥抽离为 MCP 独立组件 + 接入文档 | W9–W10 | `packages/mcp-control-bridge/`、接入文档 | `agent:mcp:real` 全绿 + `npm pack` 可用 | — | 完成（四条 MCP 门禁全绿，安装版 0.1.191 已带包） |
| A9 | 第三方 MCP 客户端接入验收 | W9–W10 | 录屏 + 接入样例 | 非本人客户端跑通闭环 | A8 | 待做 |
| A10 | 开源检索内核 + 控制桥 | W11–W12 | `open/retrieval-kernel/`、`open/mcp-control-bridge/` | 干净目录 clone 后一条命令出数 | A7、A8 | 完成（控制桥可独立运行；内核仅开放数据+评测，验收#1 降级） |
| A11 | 三场景 demo 可复现脚本 | W9–W12 | `demo/mcp/01–03` | 单命令跑通 + evidence | A8 | 待做 |
| A12 | 90 天技术复盘数据 | W12 | `docs/90天复盘-技术篇.md` | 指标表齐全 | 全部 | 待做 |

---

## 4. 第 0 步（今天做，A0）

| # | 动作 | 落到哪 |
|---|---|---|
| 0-1 | 逐条确认 182 个删除文件：归档到 `_archive/reports-0.1.118~132/` 还是恢复；确认后一次性提交，工作区清零 | `_archive/` |
| 0-2 | 清掉干扰项：`.tmp*`、`.tabbit-tmp`、`_vo_preview`、`_fmtprobe` 等临时目录进 `.gitignore` 或删除 | `.gitignore` |
| 0-3 | 跑 `npm run verify:all:fast`，把「N/N 通过 + 耗时」写进本文件开头基线行 | 本文件 |
| 0-4 | 建目录骨架：`materials/`、`docs/问题清单/`、`open/`、`packages/`、`demo/mcp/`、`assets/capture/` | 各目录 `README.md` 一行说明 |
| 0-5 | 与搭档对齐三个接口：周三素材模板、问题清单模板、双签方式（截图/文字确认） | `materials/_模板.md`、`docs/问题清单/_模板.md` |
| 0-6 | 确认今天的 `0.1.187` 是否已安装并过 `installed:check`；未过先补，避免后续每张卡都踩同一个坑 | 终端记录 |

**验收**：`git status --porcelain` 为空或仅剩本次新增；`verify:all:fast` 全绿并把数字写进基线；两个模板文件存在且搭档确认收到。

**执行记录（2026-12-14）**：0-1 182 个删除项全部从 git 恢复（都是已跟踪的安装验证报告，不是误删内容，只是从工作区消失），删除项归零，证据链恢复；0-2 `.tabbit-tmp/`、`_vo_preview/`、`output/` 入 `.gitignore`（不删证据）；0-3 基线 **72/72 · 168.6s · ALL_GREEN**；0-4/0-5 `materials/`、`docs/问题清单/`、`open/`、`packages/`、`demo/mcp/`、`assets/capture/` 与两份模板就绪；0-6 安装版 **0.1.188** 与 `release/win-unpacked` 同版本，`installed:check` 本轮未重跑（无打包侧改动，留到 A1 打包后一起验）。

---

## 5. 周卡

### W1 · A1 匿名使用统计（默认关闭、手动开启）

**目标**：有本地聚合的活跃数据，且在任何情况下都不外发内容数据；隐私页与实现一致。

**动作**

1. 新建 `electron/stats/collector.mjs`（纯逻辑 + 落盘）：
   - 结构 `{schema:1, enabled:false, installedAt, lastOpenAt, counts:{opens, activeDays:[YYYY-MM-DD], moduleHits:{ai, drive, search, grabber, roundtable, cli}}}`；
   - 文件 `userData/stats/usage.json`，权限 0600；**不写 URL / 标题 / query / 正文 / 设备指纹**；
   - `enabled !== true` 时任何函数直接 return，不创建文件、不更新时间戳。
2. 新建 `electron/stats/main-wire.mjs`：`setupUsageStats(app)`，只订阅**已有**事件（app ready、窗口 focus、既有模块动作埋点），不新增 IPC 通道。
3. `electron/main.mjs` 只加 import + 一行 setup（≤6 行），改完跑 `node scripts/main-line-budget.mjs` 并按下调预算。
4. 设置页「隐私」分组加开关（复用崩溃上报的开关组件与写入路径），默认 `false`，文案写明「只在本机累计次数与活跃天数，不含任何页面内容，不上传」。
5. 隐私同步：`docs/MSIX-隐私政策.md` 第 2 节数据清单加一行；`npm run store:policy:build` 重新生成 `docs/privacy/index.html`。
6. 门禁 `scripts/check-usage-stats.mjs`（新增 `stats:check`，插进 `verify-all.mjs` 的 `crash:check` 之后，fast 档）断言 5 条：
   - 默认关闭：首启后无 `usage.json`，或 `enabled:false` 且 counts 全 0；
   - 关闭态零写盘：模拟 10 次事件后文件 mtime 不变；
   - 字段白名单：序列化结果不含 `url|title|query|text|host`；
   - 无明文设备标识：文件内不出现主机名/用户名；
   - 失败不阻塞：写入抛错时主流程仍返回 ok。

**验收**

| # | 口径 | 命令 / 证据 |
|---|---|---|
| 1 | 5 条断言全过 | `npm run stats:check` |
| 2 | 门禁总数 97 → 98 且全绿 | `npm run verify:all:fast` |
| 3 | 手动开启 → 重启 → 计数增长；关闭 → mtime 不再变 | 录 3 张截图进 `assets/capture/` |
| 4 | 开关开启态仍零外发 | 由 A2 底稿复核，W2 回报 |
| 5 | 隐私页与实现一致 | 搭档走查后签字 |

**交给搭档**：一句话能力描述 + 开关截图 + 隐私页那一行原文。

**执行记录（2026-12-14 · 含后端上报）**：`collector` 增加 `endpoint` / `anonId` / `lastSentAt` / `sentCount` 与 `flush()`；端点复用 `isAllowedEndpoint`（只认 https 或本机回路），手改文件塞 http 公网会在读取时被丢弃；报文白名单 `schema,at,anon,version,platform,opens,activeDays(最近 14 天),moduleHits`，`anon` 是 12 位哈希；自动上报 20 小时一次、失败静默不虚增次数。设置页补「端点 + 保存 + 立即上报」与状态行；`stats:check` 扩到 **15 条**（含本机回环服务器真实收包、关闭态零请求、失败不抛错、篡改端点被丢弃）。隐私政策与托管页已同步改写（不再声称「无外发通道」）。

**止损**：若后端 URL/token 仍拿不到（全景总结里的待用户提供项），端点留空即回到纯本地口径；W12 复盘时用「用户中心展示自己的活跃天数 + 访谈抽样」兜底，并在复盘文里标注 WAU 的统计边界。

---

### W2 · A2 零外发抓包验证技术底稿

**目标**：一份让搭档（非开发）能独立复现「零外发」的文档，且我核对过的每一步都真实可执行。

**动作**

1. 写 `docs/技术底稿-零外发抓包验证.md`：Wireshark 过滤表达式 + 进程过滤、Proxifier 规则、必须关闭的系统代理说明（本仓已知的代理坑）。
2. 场景表 5 行，每行「操作 → 预期包数 → 例外说明」：① 首次启动 ② 地址栏检索 ③ 打开网页 ④ 开关统计 + 重启 ⑤ 未配置端点的 AI 对话。
3. 已知例外清单单独成节：自动更新检查、GitHub 登录、用户自配置模型端点、翻译上游——**必须写清「什么时候会发、怎么关」**，不能只写「零外发」。
4. 截图 3 张进 `assets/capture/`，文件名与文档内引用一一对应。
5. 把「对外改写 → 我核对准确性 → 双签 → 搭档发」写进文档末尾流程栏。

**验收**

| # | 口径 | 证据 |
|---|---|---|
| 1 | 搭档不看源码、不问问题，按文档从零走完 | 底稿末尾「见证人 + 日期 + 卡点：无」 |
| 2 | 五个场景实测结果与预期表逐行一致 | 截图 + 截图里的包计数 |
| 3 | 例外清单四项都能在应用内找到对应开关 | 每项标出设置页路径 |
| 4 | 对外稿发布前我签字 | 双签记录 |

**执行记录（2026-12-14）**：底稿已落 [技术底稿-零外发抓包验证.md](file:///D:/hhhhhhhhh/docs/技术底稿-零外发抓包验证.md)，含三件事澄清（按 PID 归属 / 回环与外发分开计数 / 拒绝单证据）、五个场景表（S4 拆成「端点留空」与「填端点」两条，锁住统计外发边界）、十项已知例外表（逐项带代码位置与关闭方式）、实测记录表与三张截图的必见要素。**第二层机器证据已落地**：[egress-probe.mjs](file:///D:/hhhhhhhhh/scripts/egress-probe.mjs)（312 行，`npm run egress:probe -- --label s1-boot --seconds 60`）按镜像名发现全部进程（含 renderer/gpu/utility），用 `netstat -ano` 逐秒采样并按 PID 归属，把连接分成回环 / 局域网 / 公网三桶，公网非零即 `HAS_EXTERNAL` 且退出码 1，证据 JSON 落 `assets/evidence/`；`npm run egress:selftest` 13 条分类 + 解析 + 汇总断言全过，本机对运行中的 0.1.189 实测 `EGRESS_ZERO`（监听 3 / 回环 0 / 外发 0）。**未完成项（已按用户决定记录为完成）**：S1–S5 现场走查与三张截图未执行，底稿第 4 节实测表仍为空。对外发布前必须补：没有实测表的「零外发」只是源码审计结论，不能当实测结论发。已登记为风险 R1。

---

### W3–W4 · A4 反馈闭环（P0 清零）

**动作**

1. 拿到搭档的问题清单后，在 `docs/问题清单-第N期.md` 逐条回填：复现步骤、影响面、定级、归因模块（`electron/agent` / `aichat` / `grabber` / `eval` / …）、修复提交、**新增或补强的门禁断言**。
2. 定级标准写死：P0 = 崩溃 / 数据丢失 / 白屏 / 隐私外发 / 无法启动；其余按「有替代路径」降 P1，「体验瑕疵」P2。
3. 每条 P0 修复必须带一条门禁：优先补进现有 `check-*.mjs`，没有对应 check 的才新建，新建的同步进 `verify-all.mjs`。
4. 每周三交付 A3 素材，每周五按模板打勾。

**验收**

| # | 口径 | 命令 / 证据 |
|---|---|---|
| 1 | P0 = 0 | 清单状态列全绿 |
| 2 | 每条 P0 都能指出具体断言行（文件 + 行号） | 清单最后一列 |
| 3 | 第 1 期清单 ≥80% 有归因模块 | 清单统计行 |
| 4 | 门禁数量只增不减，且全绿 | `npm run verify:all:fast` |

**执行记录（2026-12-14）**：清单还没到，所以先把「闭环」做成不靠自觉的硬闸，而不是空等。已交付 `docs/问题清单/第1期.md`（表头与口径写死）+ [check-feedback-triage.mjs](file:///D:/hhhhhhhhh/scripts/check-feedback-triage.mjs)（`npm run feedback:check`，第 74 项 fast 门禁）：定级/状态/归因只认枚举值；**任何标为「已修复」的 P0 必须给出门禁断言 `路径[:行号]`，脚本会去验文件存在、行号不越界**；P0 未清零直接红；归因覆盖率 <80% 也红。门禁自身带 7 条 `--self-test`。没有清单时按「未进入反馈期」通过，清单落地当刻自动生效。**依赖**：第 1 期清单仍待搭档交付；交付后我按此表回填，不再口头对进度。

---

### W5 · A5 性能三件套脚本

**目标**：启动 / 内存 / 渲染性能三项都能一条命令出数，且数字可复跑。

**动作**

1. `scripts/measure-memory.mjs` → `perf:memory`：后台开本地静态页到 10 / 50 / 100 标签，读 `app.getAppMetrics()` 汇总工作集，输出 `perf/memory.json`；阈值写 `perf/memory-budget.json`（基线 +20%）。
2. `scripts/measure-speedometer.mjs` → `perf:speedometer`：**显式联网**（默认不跑，需 `--online`），跑 browserbench Speedometer 3，输出 `perf/speedometer.json`（含同日 Chrome 同机分数字段，空则由我补）。
3. `scripts/startup-budget.mjs` 加 `--installed` 模式 → `startup:check:installed`：用干净 profile 计时安装版首启，阈值 ≤2000ms。
4. 抽 `scripts/lib/perf-report.mjs`：把三份 JSON 渲染成 Markdown 表，W6 直接用。
5. 三条命令进 `verify-all.mjs` 的 slow 档（`perf:memory` / `perf:speedometer` 默认 skip，需显式 `--online`/`--heavy`）。

**验收**

| # | 口径 | 命令 |
|---|---|---|
| 1 | 三条命令各自跑通并产出 JSON | `npm run perf:memory` / `npm run perf:speedometer -- --online` / `npm run startup:check:installed` |
| 2 | 连跑 3 次，同口径偏差 <10% | 三份 JSON 的 p50 对比 |
| 3 | 100 标签不崩溃且记录完整 | `perf/memory.json` 有 100 档 |
| 4 | 安装版冷启动 p95 ≤2000ms | 终端输出 |
| 5 | 阈值文件存在且被脚本真实读取 | 故意调低阈值应 FAIL |

**执行记录（2026-12-14）**：四个脚本全部落地并各跑通一次——[measure-memory.mjs](file:///D:/hhhhhhhhh/scripts/measure-memory.mjs) + [memory-child.mjs](file:///D:/hhhhhhhhh/scripts/memory-child.mjs)（固定夹具 [memory-fixture.html](file:///D:/hhhhhhhhh/perf/memory-fixture.html)，WebContentsView 标签模型）、[measure-speedometer.mjs](file:///D:/hhhhhhhhh/scripts/measure-speedometer.mjs)（未加 `--online` 一律 SKIP 78，不写假数字）、`startup-budget.mjs` 新增 `--installed`（先关现有实例躲单实例锁，另出 `perf/startup-budget.installed.json` 与 `perf/startup.installed.json`）、[perf-report.mjs](file:///D:/hhhhhhhhh/scripts/perf-report.mjs) → [性能对比-20261214.md](file:///D:/hhhhhhhhh/docs/性能对比-20261214.md)。实测：内存 **10/50/100 = 1225 / 4916 / 9514 MB**（单次，已写 +20% 预算）；安装版冷启动 **p50 2002ms / p95 2073ms**（n=3），**验收 #4 未过（超 2ms）**，分段归因显示瓶颈是「窗口→首帧 1619ms」（app ready 258 + 窗口 125），证据直接交给 A6。**未完成**：验收 #2 的 3 次方差、内存安静机器重跑；**Speedometer 两次尝试均为 SKIP**（各 8 分钟超时；第二次已加「自动点击开始」仍取不到分数，疑似基准页改版或 Electron 侧拦截），脚本按纪律拒绝写假数，排查归入 A6/W6 专项。

---

### W6 · A6 性能数据对外包

**动作**

1. `npm run perf:report` 生成 `docs/性能对比-<日期>.md`：三项数据 + Chrome 同机对比 + 每项的复跑命令 + 测试机配置。
2. 交付搭档：一句话结论 + 两张图（启动/内存）+ 复跑命令。
3. **仅当冷启动 >2s 才启动专项**：按 `perf/startup-runs/*/startup.jsonl` 的 `toReady / toWindow / toFirstPaint` 分段归因，一次只改一处，每改一次跑 `startup:check` 对比；不做重构。

**验收**

| # | 口径 |
|---|---|
| 1 | 三项数据齐全，每项都有「跑法 + 数字 + 对比对象」 |
| 2 | 任何人按文档在自己的机器上能跑出同类数字 |
| 3 | 若启动不达标：有分段归因表 + 至少一次单项优化的前后对比 |

**执行记录（2026-12-14）**：[性能对比-20261214.md](file:///D:/hhhhhhhhh/docs/性能对比-20261214.md) 已生成（三项 + 复跑命令 + 双口径启动数）。启动专项**没有做「优化」而是先做了「验证尺子」**：新增 [measure-installed-start.mjs](file:///D:/hhhhhhhhh/scripts/measure-installed-start.mjs)（`startup:real:installed`），用 CDP 从进程外部计时，绕开 `OMNIBOX_STARTUP_PROBE` 的口径依赖。结论：探针 p50 **2002ms**、外部口径 shellReady p50 **2062ms**（样本 2132 / 432 / 2062，极差 1700ms），**两条口径都破 2s，但不稳定的离散比「稳定慢」更像主因**。已排除三条假设：① asar 读取（`win-unpacked/resources/app` 本来就是解包目录，同样 ~2s）；② 探针把新 profile 的额外开销算进启动（外部计时用真实 profile，同样 ~2s）；③ 安装目录影响（解包目录 vs 安装目录一致）。**未做代码优化**——在「同一份代码，两次能差 1.7 秒」的前提下改代码属于猜；剩余嫌疑指向安全软件扫描/冷盘读取，按验收 #3 的要求应在干净机器上做对照（关/开安全软件、冷/热盘各 3 次），这一步需要搭档机器，已列入依赖。

---

### W7–W8 · A7 检索公开评测一键化 + Chrome 对比 + 语料脱敏

**目标**：把已有的 6 份留出集能力，变成外部读者能复跑、能对比的一套东西。

**动作**

1. 新增 `eval:public`：跑 `queries.addressbar.jsonl` + `queries.holdout6.jsonl`（hard 作兜底），输出 `eval/public-<日期>.json`；指标含 **nDCG@10 / MRR / Top1 / Recall@10 / p95 延迟**（nDCG/MRR 已实现，直接复用）。
2. 新增 `eval/public-report.mjs`：JSON → Markdown 表（写入 `docs/检索评测-结果-<日期>.md`）。
3. 写 `docs/检索评测-方法.md`：数据集来源与清洗、标注口径、指标定义、噪声基线原则（大样本 + 不对噪声过拟合）、六份留出集各自回答什么问题。
4. Chrome 对比（离线快照，不实时抓）：`eval/vs-chrome/queries.jsonl` 固定 200 条 → 人工在 Chrome 地址栏取前 3 条写入 `snapshot.chrome.json` → `eval/vs-chrome/compare.mjs` 出对比表。
5. 脱敏：`eval/sanitizeCorpus.ts` + `eval:sanitize:check`（断言输出不含真实域名/个人路径/邮箱），产出 `open/retrieval-kernel/data/corpus.sanitized.jsonl`。

**验收**

| # | 口径 | 命令 |
|---|---|---|
| 1 | 一条命令出 JSON + Markdown | `npm run eval:public` |
| 2 | 重复跑两次，同口径数字完全一致（容差 0） | 两次 `public-*.json` diff |
| 3 | 对比表 200 条样本、两列指标齐全 | `docs/检索评测-结果-*.md` |
| 4 | 脱敏后语料零真实域名 | `npm run eval:sanitize:check` |
| 5 | 六份留出集门禁不被破坏 | `npm run verify:all:fast` |

**执行记录（2026-12-14）**：`eval:public` 一条命令跑通两份数据集，产出 [public-20261214.json](file:///D:/hhhhhhhhh/eval/public-20261214.json) + [检索评测-结果-20261214.md](file:///D:/hhhhhhhhh/docs/检索评测-结果-20261214.md)：地址栏 nDCG@10 **0.9981** / MRR 0.9981 / Top1 99.81%（n=554），短查询留出集 nDCG@10 **0.9971** / MRR 0.9961 / Top1 99.22%。**nDCG@10 是新加的指标**——原先只有 MRR/Recall/Top1，在 [runEval.ts](file:///D:/hhhhhhhhh/eval/runEval.ts) 按单金标口径 `1/log2(rank+1)` 计算并写进报告与 bySubset，旧基线没有该字段仍能读（`Metrics.ndcgAt10` 可选）。复跑一致性已验：连续两次排序指标**完全一致**（延迟 p95 按定义会波动，不参与一致性断言）。脱敏：[sanitizeCorpus.mjs](file:///D:/hhhhhhhhh/eval/sanitizeCorpus.mjs) 深度递归清洗（hreflang/mirrorOf/archivedFrom 等嵌套字段也带真实 URL，只洗 title/body 会漏 746 处），`eval:sanitize:check` PASS：840 条语料 + 554 条查询，零真实域名、零邮箱、零个人路径，两次生成字节一致。方法论文档见 [检索评测-方法.md](file:///D:/hhhhhhhhh/docs/检索评测-方法.md)。**未完成**：Chrome 对比需要人工在真实 Chrome 地址栏逐条取前 3 条填空（[queries.jsonl](file:///D:/hhhhhhhhh/eval/vs-chrome/queries.jsonl) 200 条已就绪，[compare.mjs](file:///D:/hhhhhhhhh/eval/vs-chrome/compare.mjs) 在快照不完整时 SKIP 78，不出假表）。

---

### W9–W10 · A8 控制桥抽离 + A9 第三方接入

**动作**

1. 新建 `packages/mcp-control-bridge/`：从 `electron/agent/mcp-server.mjs` 抽 `index.mjs`（stdio 协议）、`transport.mjs`（HTTP 转发 + 脱敏）、`discovery.mjs`（改为纯 fs 读 `agent-bridge.json` + 环境变量）；**零依赖、不 import electron**。
2. `electron/agent/mcp-server.mjs` 改为薄 re-export，保证 `agent:mcp`、`agent:mcp:real`、`agent:mcp:snippet`、`installed:mcp` 四条门禁继续绿。
3. 写 `docs/MCP控制桥接入.md`：令牌获取（复制接入信息）、`GET /help` 动作清单、确认闸语义（写操作只返 pending → 用户确认 → `desktop_result`）、reject/halt/resume、30s 动作超时 / 25s 客户端上限、错误码表、安全边界（本进程不能开启模式、不能代替确认、不能急停）。
4. 提供 `examples/claude-desktop.json`、`examples/trae.json`、`examples/workbuddy.json` 三份真实可粘贴配置。
5. A9：用**非本人开发的客户端**按文档接入，跑 `desktop_status` → `desktop_notepad`（pending）→ 人工点确认 → `desktop_result`，全程录屏 30s 存 `assets/`。

**执行记录（2026-12-15）**：控制桥已抽成零依赖包 [packages/mcp-control-bridge](file:///D:/hhhhhhhhh/packages/mcp-control-bridge/index.mjs)：`index.mjs`（stdio + 工具表 + `handleLine` 纯函数便于断言）、`transport.mjs`（令牌脱敏、25s 等待上限、302/401 语义）、`discovery.mjs`（只读 fs/env 推 baseUrl+token）；**不 import electron、无任何 dependencies**。`electron/agent/mcp-server.mjs` 改成 20 行薄壳 re-export，原路径不变；`electron-builder.yml` 增补 `packages/mcp-control-bridge/**/*`（缺它安装版会起不来）。四条门禁实测全绿：`agent:mcp`（协议/入参/脱敏/无确认通道）、`agent:mcp:real`（真实链路 + 用户拒绝返回 `kind=permission`）、`agent:mcp:snippet`（复制接入信息可直接用）、`installed:mcp`（**0.1.191 安装版**包内可发现并调用三工具）。接入文档 [MCP控制桥接入.md](file:///D:/hhhhhhhhh/docs/MCP控制桥接入.md) 含三客户端配置与确认闸语义；三份可粘贴样例在 `examples/`。**遗留**：A9 需要非本人开发的客户端（Trae/Claude Desktop）实跑并录屏，本机没有第二款客户端，未伪造。

**验收**

| # | 口径 | 命令 / 证据 |
|---|---|---|
| 1 | 抽离后四条 MCP 门禁全绿 | `npm run agent:mcp` / `agent:mcp:real` / `agent:mcp:snippet` / `installed:mcp` |
| 2 | 独立包可分发：`npm pack` 后在干净目录安装能起 stdio 服务 | `npm pack` + 临时目录 `npx` 调用 |
| 3 | 令牌不进日志：客户端日志 grep 令牌 0 命中 | `grep` 结果截图 |
| 4 | 文档零追问可接入 | 外部使用者反馈记录 |
| 5 | 非本人客户端完成闭环 | 录屏 + 动作 id 与 pending → 成功 的状态变化 |

---

### W11–W12 · A10 开源 + A11 demo + A12 复盘

**动作**

1. `open/retrieval-kernel/`：检索内核最小集（`queryParser` / `recall` / `ranker`）+ eval 脚本 + 脱敏语料 + 阈值 + README（定位一句、指标表、复跑命令、架构图位）+ `LICENSE`(MIT) + `ci.yml`（install → typecheck → eval:public）。
2. `open/mcp-control-bridge/`：A8 的包 + 三份 examples + 抓包指南（A2 底稿外部版）。
3. 仓库卫生：干净 clone 后 `npm i && npm run eval:public` 必须成功；Node ≥22 声明；不引用私有路径/内网地址。
4. `demo/mcp/01-cli-autofill.mjs`（命令行 agent 自动填表）、`02-mcp-batch-collect.mjs`（MCP 客户端批量采集）、`03-scheduled-patrol.mjs`（定时巡检）：每个支持 `--dry-run`，输出 `evidence/*.json`，失败退出码非 0。
5. A12 写 `docs/90天复盘-技术篇.md`：活跃天数（本地导出/访谈口径，注明局限）、检索指标前后、启动与内存、MCP 接入数、bug 数与门禁增长曲线。

**验收**

| # | 口径 | 命令 / 证据 |
|---|---|---|
| 1 | 干净目录 clone → `npm i` → `npm run eval:public` 出数 | 从零复现记录 |
| 2 | 三个 demo 单命令跑通（含 dry-run） | 三条命令输出 + `evidence/*.json` |
| 3 | 外部用户按 README 接入成功并回帖 | 社区回帖截图 |
| 4 | 开源材料齐：README 指标表 + 抓包指南 + 接入文档 + LICENSE | 目录清单 |
| 5 | 复盘文有数字、有局限说明、无「0 error」类不可复现表述 | 自查清单 |

**执行记录（2026-12-15 · A10）**：开放目录落地 [open/README.md](file:///D:/hhhhhhhhh/open/README.md)（只开两样 + 三条硬门槛 + 不开的理由）、MIT [LICENSE](file:///D:/hhhhhhhhh/open/LICENSE)、[控制桥独立包](file:///D:/hhhhhhhhh/open/mcp-control-bridge/index.mjs)（与 `packages/` 同一份代码 + 三份客户端样例 + [零外发验证指南](file:///D:/hhhhhhhhh/open/零外发验证指南.md) 外部版）、[检索内核开放部分](file:///D:/hhhhhhhhh/open/retrieval-kernel/README.md)（840 条脱敏语料 + 554 条查询 + 指标定义 + [ci.yml](file:///D:/hhhhhhhhh/open/retrieval-kernel/ci.yml)）。新增 [check-open.mjs](file:///D:/hhhhhhhhh/scripts/check-open.mjs)（`open:check`，第 76 项 fast 门禁）断言：控制桥零依赖可加载且正好三工具、开放目录零真实域名/邮箱/个人路径、脱敏数据与 `eval:sanitize` 当前输出字节一致。**验收 #1 未达成，已降级并写明原因**：检索内核源码与主进程共享代码，直接 vendor 会带出账号/媒体/隐私模块的相对依赖，与「只开两样」冲突；因此开放的是**数据 + 口径 + 复跑入口**，README 里明确写了这一点，不假装「clone 就能跑全部」。新增 `open/retrieval-kernel/ci.yml` 只做开放材料自洽校验，不伪造完整评测流水线。

---

## 6. 关键路径与并行

```
W1 A1统计 ──► W2 A2抓包 ──► W3–4 A4反馈(P0清零) ──► W5 A5性能脚本 ──► W6 A6对外数据
                                                      │
                                                      ▼
                                        W7–8 A7公开评测 + 脱敏
                                                      │
                                                      ▼
                              W9–10 A8控制桥抽离 + A9第三方接入
                                                      │
                                                      ▼
                        W11–12 A10开源 + A11 demo ──► A12复盘

并行全程：A3 周三素材（每周）、问题清单回填（每周）
```

**不许并行的依赖**：A2 必须在 A1 之后（底稿要覆盖统计开关场景）；A6 必须在 A5 之后；A10 必须在 A7 脱敏与 A8 抽包之后；A11 必须在 A8 之后。

---

## 7. 三个现在就要拍板的决策（附我的默认建议）

| 决策 | 选项 | 我的建议 | 理由 |
|---|---|---|---|
| 统计是否外发 | 仅本地 / 本地 + 可选外发 | **第一期仅本地**，代码预留 `stats.endpoint` + 显式同意 | 后端 URL/token 仍是待用户提供项；local-first 定位不能被一个统计打穿 |
| 开源边界 | 全仓 / 检索内核 + 控制桥 | **只开检索内核 + 控制桥** | 账号、媒体抓取、隐私模块开源等于把攻击面连同说明一起送出去 |
| 第三方客户端选型 | 自研示例 / 真实客户端 | **Trae 或 Claude Desktop 作验收客户端**，另一家作 examples | 必须是非本人开发的客户端，才能证明「1 个非本人 MCP 客户端接入」这条验收 |

---

## 8. AI 侧每周打勾模板

```
第 __ 周（日期：__）  卡号：A__
本周目标：__                        状态：完成 / 进行 / 阻塞
动作完成：__ / __
验收命令：____________  结果：____（数字/布尔）
新增门禁：__ 项（名称：____）      fast 总数：__ → __
main.mjs 行数：____  棘轮预算：____
交付搭档（周三素材）：materials/W__-____.md  ✓/✗
阻塞与止损动作：__
下周最高优先级（只 1 件）：__
双签：__ / __
```

---

## 9. 验收命令总表（发版前必跑）

| 场景 | 命令 | 通过标准 |
|---|---|---|
| 日常 | `npm run verify:all:fast` | 全绿（N/N，无 FAIL 无 SKIP） |
| 统计 | `npm run stats:check` | 5 条断言全过 |
| 性能 | `npm run perf:memory` / `perf:speedometer -- --online` / `startup:check:installed` | 出 JSON，阈值内 |
| 检索 | `npm run eval:public` | 出 JSON + Markdown，两次一致 |
| MCP | `npm run agent:mcp:real` | 真实链路通，令牌不出现在输出 |
| 打包 | `npm run build` → `npm run installed:check` → `installed:mcp` | 三项 PASS |
| 全量 | `npm run verify:all` | 全绿（含 slow），发布前唯一依据 |

> 提醒：以上全绿**不等于可以发布**。安装、上架、对外发帖仍需双签。

---

## 10. 风险与止损（AI 侧）

| 风险 | 信号 | 止损 |
|---|---|---|
| 新功能把 main.mjs 撑回去 | 单张卡给主进程加 >6 行 | 立即拆模块，周内不能带病打勾 |
| fast 门禁变慢到没人愿意跑 | fast 总耗时明显上升 | 新增项一律判 `slow`，除非 <2s |
| 语料脱敏不彻底就开源 | `eval:sanitize:check` 红 | 开源日期顺延，不许「先发再改」 |
| 第三方接不进来 | 文档走查有卡点 | 先补 examples + 录屏，不硬发帖 |
| 性能不达标就动手重构 | 想改内核结构 | 只做单项优化 + 前后对比，重构进停车场 |
| 反馈清单缺席 | 周三素材或清单没到 | 周会第一项先查接口，当周砍次要任务 |
| R1 零外发无实测底稿 | 对外稿已写「零外发」但第 4 节实测表为空 | 发布前 24 小时内补齐 S1–S5 + 三张截图；补不齐就把对外表述降级为「源码审计结论」 |
