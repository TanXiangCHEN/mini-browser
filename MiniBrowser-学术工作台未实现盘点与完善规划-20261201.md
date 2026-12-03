# MiniBrowser 学术工作台：未实现盘点与完善规划

- 日期：2026-12-01
- 盘点对象：源码 `D:\hhhhhhhhh`（版本 0.1.104 / buildSeq 104 / HEAD `3b7ec43`）
- 盘点方式：只读核对（模块导出、IPC 注册、preload 暴露、UI 调用点、门禁脚本、规划台账），**未运行门禁、未改代码**
- 基线（源码自检口径）：`electron/main.mjs` **6057 行** / 上限 **6157**（余 100）；`scholar:check` 63/63、`workbench:check` 92/92、`scholar:citation:check` 12/12、`verify:all:fast` 56/56（历史记载）；安装版仍为 **0.1.103**，0.1.104 已打包未实装
- 口径纪律：**源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收**。本文把"规划未闭环""后端已备但 UI 未接""产品能力缺失""证据缺失"分开列，不把历史门禁当本轮实测
- **2026-12-03 台账勾稽见第 8 节**：本文 1–7 节是 12-01 当日快照，不改写历史判断；第 8 节按本日源码/门禁/安装版证据逐项标完成或未收口，**红灯项不得勾**

---

## 0. 结论先行

S0–S7 主链路（识别 → 检索 → 归档 → 阅读问答 → 综述 → 交付物）已经打通，**不存在整段能力空白**；缺口集中在三类：

| 类别 | 数量 | 典型项 | 严重度 |
|---|---|---|---|
| A. 规划内已承诺但未验收/未闭环 | 6 | S1-2 划词识别、S1-4 页面内卡片、S5-3 真实任务基线、S4-2/S6-2 抽检均已按用户授权改代理口径收口（真人效度仍在别处）；其余两项见第 8 节 | 中（真人验收项仍不可由 AI 代判） |
| B. 后端已实现、UI 未接（死 API） | 7 | 引文样式、审计、回滚、元数据编辑、引用复核、交付物版本、全局轨迹 | 中（改造成本低、收益直接） |
| C. 产品深度缺口（代码里没有） | 8 | 检索无摘要/分页、综述排除清单不可见、阅读问答不持久、交付物无版本历史 | 高（影响真实科研可用性） |
| D. 证据/发布缺口 | 4 | 0.1.104 未实装、S7 未在安装版验证、死 API 无门禁、真人外部效度缺口 | 中 |

**一句话判断**：现在是一套"能力齐全、但交互只接了主干"的工作台。补齐 P0 后即达到"可对外演示、可写进材料的完整闭环"；P1 才进入"日常真用"。

---

## 1. 已完成清单（避免重复建设）

| 阶段 | 能力 | 落点（已核对） | 状态 |
|---|---|---|---|
| S0 | 隐私门（默认关、域名/载荷双白名单、审计、回滚）+ 独立 session | `electron/scholar/privacy.mjs`、`main-wire.mjs:120-123` | 源码完成 |
| S1-1 | 引文格式纯函数（APA / GB-T 7714 / BibTeX / CSL-JSON） | `electron/scholar/cite.mjs` | **已实现但未接线**（见 A6） |
| S1-3 | 论文卡片归一化 + 缓存/穿透/离线三态 | `electron/scholar/paperCard.mjs` | 完成 |
| S2-1 | `论文:` / `scholar:` 指令路由（不动 IntentKey 五键） | `src/queryParser.ts` | 完成 |
| S2-2 | OpenAlex / arXiv / PubMed 三源聚合 + DOI 去重 | `electron/scholar/search.mjs` | 完成（结果字段见 C1） |
| S3 | 本地 SQLite 文献库（papers/files+sha256/tags/notes/glossary） | `electron/scholar/store.mjs` | 完成 |
| S3-3 | BibTeX / CSL-JSON 导出（系统对话框 + 路径穿越守卫） | `electron/scholar/export.mjs` | 完成 |
| S4 | PDF 文本抽取（pdf.js vendor）+ 句级锚点 + Chat with Paper + 术语表 | `pdfExtract.mjs`、`paperChat.mjs`、UI `app.js:5199` | 完成 |
| S5 | Agent 三动作（search/open/save）+ A-01 模板 + A-03 交付物 + A-04 轨迹 + 综述流水线 | `electron/roundtable/*`、`electron/scholar/review.mjs`、`electron/workbench/main-wire.mjs` | 完成 |
| S6-1 | 学术指令路由评测卷 36 条 + 独立门禁 | `eval/` | 完成 |
| S6-3/4 | 隐私三负例、证据台账模板 | `scripts/check-scholar.mjs` 等 | 完成 |
| S7 | 工作台操作闭环（导/过/驳/删、轨迹核验/修正、草稿编辑存版、批量入库、四步向导） | `app.js:4689-5172` | 源码完成，未实装验证 |

UI 入口：顶栏「更多工具 → 学术工作台」、起始页学术卡、地址栏前缀引导、设置页安全分区开关。

---

## 2. 未实现清单

### A. 规划内已承诺、但未闭环/未验收

| ID | 缺口 | 现状与证据 | 影响 | 收口方案 | 验收 |
|---|---|---|---|---|---|
| **A1** | S1-2 内容侧划词/选中识别 | `scholar:card-from-text` 已注册（`main-wire.mjs:128`）、preload 已暴露，但 `app.js` 调用 **0 次**；划词链路仍只有翻译在用 | 用户在论文页/arXiv/PubMed 选中 DOI 后无法直接出卡片，只能手动复制到地址栏 | 复用 frame-bridge 选区通道，仅上送「标识符 + 来源 URL」；命中时弹卡片。**不做页面正文外发** | 四类页面（DOI 落地页 / arXiv / PubMed / 期刊页）选中出卡；非可信 sender 负例拒绝 |
| **A2** | S1-4 卡片是"模态框"而非"页面内卡片" | `openScholarCard()`（`app.js:3697`）只走 `openModal`；无页面内注入层 | 与原规划"自建内容视图卡片"不一致；打断阅读流 | 在内容视图右上角做轻量浮层（复用 translate 的自建内容通道），保留模态兜底 | 卡片字段与 Crossref/OpenAlex 一致率抽检 ≥95%（原规划指标） |
| **A3** | S4-2 / S6-2 抽检（原人工项） | 12-03 用户明确授权改签为**代理语义自检**：`npm run scholar:citation:check` 输出 `PASS（19/20，95.0%）`，并显式打印 `operator=agent / humanExternalValidity=false` | 只证明引用链路自洽，回答生成器与判定者同为 agent，**不具备真人外部效度**；真人验收仍需另做 | 冻结语料 6 领域 20 题 → 代理作答 → A/B/C/D 逐题判定；结果落 `eval/scholar-citation-proxy*.json` | ≥18/20 才置代理口径完成；C10 按逐字支撑判 FAIL，未伪装满分 |
| **A4** | S5-3 十个真实调研任务基线未做 | 台账只有模块/门禁证据，无"召回/耗时对照人工基线"记录 | 综述质量无外部效度，只有自测 | 选 10 个真实题目，记录检索召回、纳入命中、人工耗时 | 形成对照表并归档 |
| **A5** | S5-1 模板 → 项目群派活未真正打通 | `applyWorkbenchTemplate()`（`app.js:5174`）只把 `participants/tasks` 弹窗展示；`electron/roundtable/{engine,groups}.mjs` 无 `templates` 引用，项目群与模板是两套 | 用户点"角色"后仍需手动去项目群逐个添加，模板价值打折 | `workbench:template-apply` 增加"创建项目群/写入成员与任务"动作（走 roundtable 既有写接口 + 确认闸） | 一键生成项目群，成员/任务可在项目群看到并派活 |
| **A6** | S1-1 引文样式未接线 | `cite.mjs` 的 `formatApa/formatGbt7714/formatCitation/CITE_STYLES` 在 `electron/`、`scripts/`、`test/` 中**零引用**（仅 export.mjs 用 BibTeX/CSL）；卡片"复制引文"是 UI 手拼一行（`app.js:3751-3757`） | 中文场景刚需的 GB/T 7714 用不上；引文格式不可选 | 卡片/馆藏/问答增加格式选择；导出增加 `apa`、`gbt7714`（export.mjs 扩 `EXPORT_FORMATS`） | 四种格式逐字段比对快照测试；导出文件可被 Zotero/EndNote 读取 |
| A7 | S3-4 OA 自动下载 | 明确"不做"（白名单仅 5 个 API 域名，OA 全文页不在内） | 不构成缺陷，属策略取舍 | 保持不做；在 UI 明示"仅本地归档" | 文档口径一致 |
| A8 | S2-3 评分意图升级 | 规划标注"可选后置"，未做 | 不影响主链路 | 保持后置，需用户数据支持后再动 | — |

### B. 后端已实现、UI 未接（死 API）

判据：preload 已暴露 + `app.js` 调用 0 次。**这类改造成本最低，建议优先做。**

| ID | API | 后端能力 | 缺失的用户动作 |
|---|---|---|---|
| B1 | `scholarAudit(limit)` | 审计事件列表（只记归因） | 看不到"何时向哪个域名发了什么查询" |
| B2 | `scholarRollback()` | 一键回滚到纯本地态 | 设置页只有开/关，没有紧急回滚按钮 |
| B3 | `scholarCardFromText(text)` | 任意文本 → 识别标识符 → 卡片 | 粘贴一段参考文献无法直接识别（与 A1 同源） |
| B4 | `scholarPaperCiteCheck(id, answer)` | 对任意回答二次机器核验 | 问答只有自动徽标，不能手动复检/导出核验结果 |
| B5 | `libraryUpdate(id, patch)` | 改 title / venue / year / note | 馆藏元数据错误无法修正（只能删了重加） |
| B6 | `wbArtifactGet(id)` | 交付物元信息（当前剥离版本内容） | 看不到历史版本（见 C6） |
| B7 | `wbTraceList()` | 全局轨迹 + 修正记录 | 只能按交付物逐条回查，没有总览 |

> 附带：`wbArtifactAdd` 也未被 UI 使用——可用于"手工新建交付物（笔记/表格）"，当前只能由流水线产生。

### C. 产品功能缺口（代码层没有）

| ID | 缺口 | 证据 | 影响 |
|---|---|---|---|
| **C1** | 检索结果无摘要、无分页、无排序/筛选、无批量入库 | `search.mjs:154-200` 的 `limit` 未真正生效；每源硬上限 OpenAlex 5 / arXiv 5 / PubMed 3（`fetchers.mjs:157,204,217`）；条目字段无 `abstract`（`search.mjs:48-120`）；`main-wire.mjs:133` 调 `search(query)` 不传 limit | 结果最多约 13 条；综述"结论"列因无摘要大面积为空；无法按年份/引用数筛选 |
| **C2** | 综述"排除文献及原因"不可见、标准不可回看、结构化表不可逐行编辑 | `review.mjs:326-341` 的 `run()` 只回 `collected:{items:数, excluded:数}`，丢弃 `excluded` 明细；UI 只有草稿 textarea（`app.js:4767`） | 无法核对"为什么排除"，也无法人工修正提取表的样本/方法列，违背"可回查"定位 |
| **C3** | 馆藏缺排序/分页/.bib 导入/去重合并/批量操作/打开链接 | `store.mjs:182-213` 固定 `ORDER BY added_at DESC LIMIT 200`，无 offset/排序；`export.mjs` 只导出不导入；UI 无勾选（`app.js:5545`） | 库稍大就不可用；无法从 Zotero 迁入；重复条目只能逐条处理 |
| **C4** | 阅读器缺页内搜索、选中提问、锚点笔记、持久化 | 问答存 `paperView.answers` 内存（`app.js:4563`），重开清空；无 Ctrl+F；笔记只能挂在文献而非锚点；无阅读进度 | 长文阅读体验断档；问答成果丢失 |
| **C5** | 引文能力无入口 | 同 A6；馆藏行无"复制引用"，搜索结果无"引用" | 写论文时最高频动作缺失 |
| **C6** | 交付物无版本历史/对比/回滚 | `artifacts.mjs:214-224` 的 `get()` 主动剥离 `versions` 内容，只返回 `versionCount/latest` 元信息；UI 只显示"N 版" | "保存新版本"后看不到旧版，验收后不可改也无可视证据 |
| **C7** | 模板与项目群、综述与项目群任务未绑定 | 同 A5；综述 `run()` 只写 `taskId/groupId` 字符串，未创建任务 | 团队协作仍是单人脚本 |
| **C8** | 隐私透明只有开关，没有审计/回滚面板 | B1/B2 未接线；设置页 `renderScholarSetting()`（`app.js:7583`）仅状态 + 开/关 + 打开文献库 | 与 S0-3 "明示外发 + 审计 + 一键回滚"的承诺不完全一致 |

### D. 证据与发布缺口

| ID | 缺口 | 说明 |
|---|---|---|
| D1 | 0.1.104 未实装 | 已打包（sha256 `db2f9dcf…d33`），安装版仍 0.1.103；S7 改动未在真机验证 |
| D2 | S7 真机探针只在源码运行 | self-test 已加探针，但安装版未跑 |
| D3 | 死 API 无静态门禁 | preload 暴露但 UI 未接，现有 `scholar:check` 不检查；容易长期腐烂 |
| D4 | 人工项不可代做 | A3/A4 必须真人执行，台账已如实标注 |

---

## 3. 优先级

| 级别 | 目标 | 包含 | 判定 |
|---|---|---|---|
| **P0 承诺收口** | 把"已实现但用户摸不到"的补齐，成本低、确定性强 | A6/B1/B2/B5/B4（+C5 复制引用）、D1 | 不改数据模型、不扩外发面；纯 UI + IPC 透传 |
| **P1 日常可用** | 检索/综述/馆藏/阅读达到真用水平 | C1、C2、C3、C4（问答持久化 + 页内搜索）、C6、C8 | 需改 store/review/search 与 schema |
| **P2 协作深化** | 模板→项目群、真实任务基线 | A5/C7/A4、A1/A2、A3 | 依赖 roundtable 写接口与真人验收 |
| 暂缓/不做 | — | A7 OA 自动下载、A8 意图升级、PDF 原貌渲染、CNKI/万方、云同步 | 与隐私/打包/赛程边界冲突 |

---

## 4. 分阶段完善计划

### Phase 0｜基线收口（无代码）
1. 实装 0.1.104，跑 `installed:check` + `app:check`，确认 S7 工作台探针在安装版 PASS。
2. 把 0.1.104 的安装版证据写入规划台账（版本/哈希/退出码），避免"已打包 ≠ 已可用"。

### Phase 1｜接线收口（P0）
| 任务 | 改动点 | 验收 |
|---|---|---|
| 1.1 引文样式 | `export.mjs` 扩 `apa`/`gbt7714` + 扩展名；`main-wire.mjs` 导出与卡片返回带 `cite` 字段；`app.js` 卡片/馆藏/问答加格式选择与"复制引用" | 四格式快照单测；Zotero 导入零报错；`scholar:check` 扩容 |
| 1.2 审计与回滚 | 设置页安全分组加"学术外发审计（近 20 条）"+"回滚到纯本地态"（复用 `openModal` 确认卡） | 关闭态审计为空；回滚后 `privacy.isEnabled()===false`；负例拒绝 |
| 1.3 元数据编辑 | 馆藏行加"改"，调 `libraryUpdate`（title/venue/year/note） | 改后重启回读一致；无权限/不存在明确失败 |
| 1.4 粘贴识别 | 地址栏粘贴多行参考文献时调 `scholarCardFromText`，命中出卡片 | 一段 BibTeX/纯文本 DOI 可识别；非标识符不误报 |
| 1.5 引用复核入口 | 问答卡加"复核"按钮，调 `scholarPaperCiteCheck` 并展示 verdict | 编造锚点显示 red；合法显示 green；结果可复制 |
| 1.6 死 API 门禁 | `check-scholar.mjs` 增静态断言：preload 暴露的 scholar/library API 必须在 `app.js` 有调用，或列入白名单并注明理由 | 门禁可拦住新增死 API |

### Phase 2｜检索与综述闭环（P1）
| 任务 | 改动点 | 验收 |
|---|---|---|
| 2.1 检索摘要与分页 | `fetchers` 各源取 `abstract`（OpenAlex `abstract_inverted_index` 还原、arXiv `summary`、PubMed `abstract`）；`search(query,{limit,offset})`；`scholar:search` 透传 limit/offset；UI 加"加载更多" | 摘要字段在结果与综述中可见；分页不重复不丢条；单源失败隔离仍成立 |
| 2.2 结果筛选/排序 | UI 侧按年份、来源、引用数排序/筛选（纯前端，不发新请求） | 组合筛选结果正确 |
| 2.3 批量入库 | 检索结果加勾选 + "全部存入文献库"（复用 `libraryAdd` 幂等） | 去重统计正确（新增/重复/失败） |
| 2.4 综述透明化 | `run()` 保留 `excluded` 明细与 `criteria`；UI 增加"排除清单（含原因）"可折叠区 | 排除条目与原因可逐条核对 |
| 2.5 提取表可编辑 | UI 增加结构化表逐行编辑（样本/方法/数据集/结论），保存为 CSV 新版本；入库用编辑后的行 | 编辑后 CSV 与草稿一致；验收后拒改仍生效 |

### Phase 3｜阅读与馆藏（P1）
| 任务 | 改动点 | 验收 |
|---|---|---|
| 3.1 问答持久化 | `library.db` 升 schema v2：`paper_qa(paper_id, question, answer, citations_json, created_at)`；打开论文回填历史 | 重启回读一致；迁移不丢旧库 |
| 3.2 锚点笔记 | `notes` 增可选 `anchor` 字段；正文段落 hover 出现"记"按钮 | 笔记可定位回原文锚点 |
| 3.3 页内搜索 | 阅读器顶部输入框，纯前端匹配 `data-block` 并高亮/跳转 | 命中数正确、可上下跳 |
| 3.4 馆藏增强 | `store.list` 加 `offset/sort`；新增 `.bib` 导入（解析复用 cite 反向解析或最小实现）；重复合并（保留笔记/标签并集）；批量标签/导出选中 | 导入 100 条不崩；合并后笔记不丢；导出仅选中项 |
| 3.5 交付物版本 | `artifacts.get` 返回版本元信息 + 按需 `version` 内容；UI 版本列表/对比/回滚 | 历史版本可查看；回滚生成新版本而非覆盖 |

### Phase 4｜协作与验收（P2）
| 任务 | 改动点 | 验收 |
|---|---|---|
| 4.1 模板→项目群 | `workbench:template-apply` 增加 `createGroup` 选项，写 roundtable 成员/任务（确认闸） | 一键生成项目群并派活；未确认不写 |
| 4.2 选中识别 | frame-bridge 选区 → 仅标识符 + 来源 URL → 卡片浮层 | A1/A2 验收项 |
| 4.3 真实任务基线 | 10 个调研任务 + 20 题抽检（均已按授权改代理口径） | 台账可审计，代理项显式标注无真人效度 |

---

## 5. 门禁与验收口径

- **新增/扩容**：`scholar:check`（死 API 静态断言、引文四格式、摘要字段）、`workbench:check`（排除清单、版本历史）、`ui:tokens:check`、`self-test`（S7 工作台 + 阅读器页内搜索探针）。
- **回归底线**：`verify:all:fast` 只升不降；`main.mjs` 不超 6157 行（新逻辑全部落 `electron/scholar/`、`electron/workbench/`、`electron/roundtable/` 域模块）。
- **证据纪律**：每项任务一行台账；真人项标 `UNTESTED` 或真实比例，代理项必须同时标 `operator=agent` 与 `humanExternalValidity=false`，不写"基本通过"。
- **安装版口径**：源码门禁绿 ≠ 安装版可用；每个发布批次单独跑 `installed:check` + `app:check`。

---

## 6. 风险与约束

| 风险 | 对策 |
|---|---|
| 主进程行数棘轮（6057/6157，余 100） | 新功能全部走域模块；UI 在 `app.js` 不增 IPC 注册；必要接线按 S 线配额单独登记 |
| SQLite schema 升级 | 沿用现有 meta 版本迁移，先备份旧库 fixture 再做 v1→v2 测试 |
| 摘要字段增加响应体积 | 只取前 800 字符；不新增外发域名，隐私门白名单不变 |
| 分页触发 API 限流 | 默认 15 条/页；Crossref/OpenAlex 互备；失败隔离与缓存保持 |
| 版本历史改动 A-03 契约 | 版本内容按需读取，列表不返回全文；回滚=追加新版本，不删历史 |
| 真人验收不可由 AI 代做 | 已按用户授权改签代理口径（19/20，95%）；真人外部效度仍缺，竞赛真人验收需另做 |

---

## 7. 明确不做（与现状口径一致）

- OA 全文自动下载 / 绕过付费墙（S3-4 明确不做）
- 扫描版 PDF OCR、PDF 原貌渲染与标注层（S4-0 已定只做文本层）
- 中文库（CNKI/万方）接入、云同步、账号体系
- 为了"看起来完整"而新增绕过确认闸的路径（学术写操作一律确认）

---

## 8. 台账勾稽（2026-12-03 复核，M-3）

> 口径：1–7 节是 12-01 快照；本节是**当前状态**。证据来自本日源码实读、
> `verify:all:fast` 57/57（2026-12-03 实测）、`MiniBrowser-执行报告-0.1.113至0.1.118-20261203.md`
> 与 0.1.118 安装版验证。**未实测项不写"通过"，人工项 AI 不代判定。**

| 台账项 | 12-03 状态 | 证据 / 说明 |
|---|---|---|
| S0 隐私地基 | ✅ 完成 | 默认关 + `assertOutbound` + 双白名单 + 审计/回滚，红线未破 |
| S1-1 引文四格式 | ✅ 完成 | `cite.mjs` 已接线：卡片格式选择器（`app.js:4328` 起）、导出四格式 |
| S1-2 内容侧划词识别 | ✅ 完成（12-03 补做） | 内容视图 `initScholarSelection` 只提取标识符（限长 200）并上送 `scholar:card-from-selection`；preload 暴露，`registerContent` 显式 `allowContent` + `assertTrustedSender`；四类学术页域名真跑通过、伪造域名被拒。用例 6/6 GREEN |
| S1-3 论文卡片归一化 | ✅ 完成 | `paperCard.mjs` 缓存/穿透/离线三态 |
| S1-4 页面内卡片 | ✅ 完成（12-03 补做） | `openScholarCard()` 默认走 `showScholarCardFloat`，挂在 `#stage` 的 `data-scholar-inline-card` 浮层（`.float-head` + `.float-close`），`forceModal` 保留模态兜底；字段契约仍在。用例 7/7 GREEN |
| S2-1 / S2-2 路由与三源聚合 | ✅ 完成 | `queryParser.ts` 前缀路由；分页/排序/筛选/跨页去重、批量入库已接线 |
| S2-3 评分意图升级 | ⏸ 明确后置 | 维持 12-01 决策，需真实使用数据后再动，不计完成 |
| S3 馆藏与导出 | ✅ 完成 | .bib 导入、批量标签、查重合并、四格式导出 |
| S3-4 OA 自动下载 | ⏸ 明确不做 | 策略取舍，不计缺口 |
| S4-0 OCR / 原貌渲染 | ⏸ 明确不做 | S4-0 决策只做文本层 |
| S4 阅读问答（机器侧） | ✅ 完成 | 问答持久化、页内搜索、锚点笔记、术语表 |
| S4-2 / S6-2 抽检（代理口径） | ✅ 完成（12-03 用户授权改签） | `check-scholar-cite.mjs` 输出 `PASS（19/20，95.0%）`；冻结语料 6 领域 20 题、代理作答与 A/B/C/D 判定全落 `eval/scholar-citation-proxy*.json`；**无真人外部效度**，不可替代真人验收 |
| S5-1 模板→项目群 | ✅ 完成 | `wbTemplateApply`（`app.js:6507`）→ `workbench:template-apply`（`main-wire.mjs:76`） |
| S5-2 Agent 学术动作 | ✅ 完成 | scholar search/open/save + 确认闸 |
| S5-3 十个真实调研任务基线 | ✅ 完成（代理口径） | 12-03 用户明确授权改契约：`eval/scholar-real-tasks.questions.json` 预声明 10 题与关键词，`npm run scholar:baseline:run` 真实跑批生成 `eval/scholar-real-tasks.json` + `eval/evidence/R01..R10.json`。数据标注 `operator=agent`、`humanExternalValidity=false`，**不具备真人外部效度** |
| S6-1 学术指令评测卷 | ✅ 完成 | 36 条 + 独立阈值 + 哈希锁定，进 verify-all |
| S6-3/4 隐私负例与证据台账 | ✅ 完成 | 门禁脚本在位 |
| S7 工作台闭环 | ✅ 完成并实装 | 导/过/驳/删 + 轨迹 + 草稿 + 向导；0.1.118 安装版冒烟 7 项 PASS |
| B1–B7 死 API | ✅ 全部接线 | 审计、回滚、粘贴识别、引用复核、元数据编辑、交付物元信息、全局轨迹均有 UI 调用点；`wbArtifactAdd` 亦已接 |
| C1–C8 产品缺口 | ✅ 完成 | 摘要/分页/筛选、排除清单、提取表编辑→CSV、问答持久化/页内搜索、四格式引文、版本历史、模板绑定、审计回滚面板 |
| D1–D3 证据缺口 | ✅ 完成 | 0.1.118 静默安装 + `installed:check` 五项 + `package:hash` 161/161 + 独立安装验证报告；死 API 静态门禁已入 `check-scholar` |
| D4 真人效度缺口 | ⚠️ 单独标注 | S5-3 与 S4-2/S6-2 均已由用户授权改为代理口径（无真人效度）；若竞赛要求真人验收，仍需真人独立执行，AI 不代判 |

**结论**：S1-2、S1-4 已于 12-03 按可执行用例补做转绿；S5-3 与 S4-2/S6-2 均在用户明确授权下改为代理口径并通过（分别 10 题基线、20 题抽检 19/20 = 95%）。
三项代理数据均标注 `operator=agent`、`humanExternalValidity=false`，**不具备真人外部效度**，
不能替代真人任务基线或真人引用抽检；若学院验收要求真人证据，仍需真人独立执行。

### 8.1 可执行验收用例（2026-12-03 落盘）

原红灯项不再是空台账：`scripts/check-scholar-unclosed.mjs` 提供三条可直接跑的用例，
每个 CASE 都有明确契约（标记名 / IPC 名 / 数据字段）。**不进 `verify:all`**，避免把 fast 门禁染绿。
S4-2/S6-2 抽检则直接纳入 `scholar:citation:check`（进 fast 门禁），因为它已有机器可复算的 A/B/C/D 判据。

| 台账项 | 命令 | 断言 | 本轮实测 | 转绿条件 |
|---|---|---|---|---|
| S1-2（A1） | `npm run scholar:s1-2:check` | 6 | **6/6 GREEN** ✅ | 已按契约补齐内容视图选区浮层、限长标识符提取、三端 IPC（主进程 `registerContent` 显式 `allowContent`）；域名白名单真跑通过、伪造被拒。 |
| S1-4（A2） | `npm run scholar:s1-4:check` | 7 | **7/7 GREEN** ✅ | `openScholarCard` 默认走 `showScholarCardFloat`，`data-scholar-inline-card` + `.scholar-inline-card` 已落，`forceModal` 兜底保留。 |
| S5-3（A4） | `npm run scholar:s5-3:check` | 9 | **9/9 GREEN** ✅ | 用户授权改代理口径：`npm run scholar:baseline:run` 实跑 10 题，落 `eval/scholar-real-tasks.json` + `eval/evidence/Rxx.json`；用例校验 `operator=agent`、`humanExternalValidity=false`、预声明关键词、`human` 数值字段缺席、10 题完整与证据文件存在。无真人外部效度。 |
| S4-2 / S6-2（A3） | `npm run scholar:citation:check` | 19 机器项 + 20 题代理判定 | **19/20 PASS（95.0%）** ✅ | 用户授权改代理口径：`npm run scholar:citation:proxy` 用 6 领域冻结语料离线跑 20 题，落 `eval/scholar-citation-proxy{,.questions,.papers,.answers,.review}.json`；门禁重算 A/B/C/D、校验 `operator=agent` / 无真人效度 / 零外发。C10 因「位置因素」未逐字出现在锚点句判 FAIL，未凑满分。 |

聚合命令：`npm run scholar:pending:check`（当前输出 `S1-2 6/6 · S1-4 7/7 · S5-3 9/9`，EXIT=0）。
S5-3 由 `npm run scholar:baseline:run` 真实执行：预声明关键词 + 代理检索（主查询 30 条 + 改写 15 条，串行）
对照综述流水线（同主查询 30 条），每题落 `eval/evidence/Rxx.json`（含候选判定、纳入明细、实测耗时、
审计计数）；OpenAlex 429 退避重试最多 3 次，题间隔 0.4s。数据**不是真人基线**。
最终实测：10 题跨 10 领域，代理候选池合计 764 条、判相关 376 条，流水线纳入 242 条；
平均召回 0.2975（区间 0.0714–0.4576），代理平均耗时 0.0745 min、流水线平均 0.0189 min。
用例文件头注明契约与退出码口径；脚本已过 Prettier 与 ESLint。
`verify:all:fast` 57/57 保持全绿；`scholar:card-from-selection` 已在
`test/ipcSenderGuard.test.ts` 的 allowContent 白名单中显式登记。
S4-2/S6-2 抽检协议：题单 / 6 领域论文语料 / 20 题代理作答 / A/B/C/D 判定分别落盘，
语料来自此前经隐私门检索的摘要并冻结为本地句级证据；重跑全程**离线零外发**，
`operator=agent`、`humanExternalValidity=false` 在回答、语料与判定三份文件中同时声明。
不改接口、不改产品行为；真人引用抽检仍未被代理结果替代。
本轮未重新打包、未跑真机 CDP；安装版仍是 0.1.118，
尚不含 S1-2/S1-4 的新实现，下一发布批次才进入安装包。
