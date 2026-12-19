# Mini Browser 首页优化方案 · 逐条落地判定

> 日期：2026-12-15
> 对象：《Mini Browser 主页优化方案》全 26 节
> 方法：每条对照 D:\hhhhhhhhh 现有代码与门禁脚本，给出 A/B/C/D 四档判定，再按风险排成 V1–V4 可执行版本
> 基线：electron/main.mjs 实测 6075 行（棘轮上限 6160，余量 85）；启动 p50 基线 531ms / 红线 637ms

---

## 0. 判定口径

| 档 | 含义 | 代价 |
|---|---|---|
| **A 能直接落** | 现有 DOM/函数/数据里改文案、改渲染、加样式即可 | 单文件，可回滚 |
| **B 要改结构** | 需要新字段、新聚合层、新 store 或新 IPC | 跨文件，要写自检 |
| **C 与门禁冲突** | 现有 check/eval 断言会直接红，必须绕行或同步改门禁 | 需先改契约 |
| **D 已实装** | 能力已在，只差入口暴露或文案对齐 | 几乎零成本 |

**最重要的一条结论（改写上一版计划）**：本仓库已把 `src/queryParser.ts` 打包成浏览器可用的单文件，并以全局 `var MiniQuery` 注入页面（[engine.js](file:///D:/hhhhhhhhh/electron/omni/engine.js)、[index.html#L39](file:///D:/hhhhhhhhh/index.html#L39)），渲染层已经在用它的 `extractDirectives` / `pinyinFields`（[app.js#L4312-L4317](file:///D:/hhhhhhhhh/app.js#L4312-L4317)、[app.js#L4360-L4365](file:///D:/hhhhhhhhh/app.js#L4360-L4365)）。

因此「统一输入框 + 意图识别」**不需要新建 IPC、不需要改 preload、不需要动 main.mjs 一行**——直接在 app.js 里同步调用 `window.MiniQuery.parseQuery` 即可。上一版《首页大厂级重做作战计划》里的 `electron/omni/intent-wire.mjs` + main 接线 + preload 通道这一整条链路可以整段删掉，风险与工期都显著下降。

---

## 1. 门禁红线清单（先钉死，后面逐条引用）

| # | 门禁 | 锁死的东西 | 证据 |
|---|---|---|---|
| R1 | `eval:scholar:gate` | `parseQuery().intents` 必须**恰好五键** `navigate/search/local/command/siteSearch`，绝对地板 1.0、无容差 | [scholarGate.ts#L32](file:///D:/hhhhhhhhh/eval/scholarGate.ts#L32)、[L42-L47](file:///D:/hhhhhhhhh/eval/scholarGate.ts#L42-L47)、[L126-L128](file:///D:/hhhhhhhhh/eval/scholarGate.ts#L126-L128)、[L183-L189](file:///D:/hhhhhhhhh/eval/scholarGate.ts#L183-L189) |
| R2 | `ui:tokens:check` | AI 首屏副标必须是 `<p class="ai-hero__sub">一个问题，两种答案。</p>`（品牌资产不动） | [check-ui-tokens.mjs#L547-L550](file:///D:/hhhhhhhhh/scripts/check-ui-tokens.mjs#L547-L550) |
| R3 | `ui:tokens:check` | 禁硬编码字号/圆角；色值走 token；WCO 安全区变量唯一 | [check-ui-tokens.mjs#L107-L193](file:///D:/hhhhhhhhh/scripts/check-ui-tokens.mjs#L107-L193)、[L234-L252](file:///D:/hhhhhhhhh/scripts/check-ui-tokens.mjs#L234-L252) |
| R4 | `ui:tokens:check` | P1 输入栏 foot/more 两容器 + 11 个低频能力 id 原样保留 | [check-ui-tokens.mjs#L276-L301](file:///D:/hhhhhhhhh/scripts/check-ui-tokens.mjs#L276-L301) |
| R5 | `aichat:check` | `data-start-view="workbench"`、`.start__mode[data-start-view='workbench'].on`、`start__modeswitch-ink` 必须存在 | [check-aichat.mjs#L2916](file:///D:/hhhhhhhhh/scripts/check-aichat.mjs#L2916)、[L2921](file:///D:/hhhhhhhhh/scripts/check-aichat.mjs#L2921)、[L4775](file:///D:/hhhhhhhhh/scripts/check-aichat.mjs#L4775) |
| R6 | `aichat:check` | `applyStartView` 内必须保留 `el.style.opacity='0'`、`clearPaneInline`、`dataset.view = next; clearPaneInline();` 的顺序 | [check-aichat.mjs#L2885-L2907](file:///D:/hhhhhhhhh/scripts/check-aichat.mjs#L2885-L2907) |
| R7 | `aichat:check` | AI 首屏 `ai-hero__promos` / `data-ai-prompt="体验本地任务` / `data-hero-action="new"` 保留 | [check-aichat.mjs#L2867-L2883](file:///D:/hhhhhhhhh/scripts/check-aichat.mjs#L2867-L2883) |
| R8 | `search:guide:check` + `char:glyph:check` | `#startInput` 上的 `input.addEventListener('focus'` 挂点；`startPage.dataset.view !== 'browse'` 与 `input.id !== 'startInput'` 两个守卫 | [check-search-guide.mjs#L102](file:///D:/hhhhhhhhh/scripts/check-search-guide.mjs#L102)、[check-char-glyph.mjs#L91-L92](file:///D:/hhhhhhhhh/scripts/check-char-glyph.mjs#L91-L92) |
| R9 | `perf:check` | 起始页骨架缓存标识 `startPageSig`、`resumeLiquid` 必须保留（缓存命中时不重建 DOM） | [check-perf.mjs#L300-L306](file:///D:/hhhhhhhhh/scripts/check-perf.mjs#L300-L306)、[app.js#L6181-L6195](file:///D:/hhhhhhhhh/app.js#L6181-L6195) |
| R10 | `workbench:check` | 起始页第三态复用四步面板：`renderWorkbenchPanel(body)`、`id="lbScholarWB"`、`openDrawer('workbench')`、`id="wbStartMain"`、`seg('workbench', '工作台')` | [check-workbench.mjs#L73-L87](file:///D:/hhhhhhhhh/scripts/check-workbench.mjs#L73-L87) |
| R11 | `main-line-budget` | main.mjs 上限 6160 行，当前 6075，余量 85 | [main-line-budget.mjs#L33-L36](file:///D:/hhhhhhhhh/scripts/main-line-budget.mjs#L33-L36) |
| R12 | `startup:check` | 启动 p50 红线 637ms（基线 531，容忍 20%） | [startup-budget.json](file:///D:/hhhhhhhhh/perf/startup-budget.json)、[startup-budget.mjs#L267-L296](file:///D:/hhhhhhhhh/scripts/startup-budget.mjs#L267-L296) |

---

## 2. 逐条判定

### 2.1 单一主任务 + 统一智能输入框（方案 §2.1 / §2.2 / §3.2 / §13.1 / §17.1）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 首页已有唯一输入框 | **D** | `#startInput` + `#startForm` 已在浏览首屏（[app.js#L6379-L6385](file:///D:/hhhhhhhhh/app.js#L6379-L6385)），提交走 `handleScholarCommand → normalizeInput → navigateActiveUrl`（[app.js#L6549-L6555](file:///D:/hhhhhhhhh/app.js#L6549-L6555)） |
| 提示语改「搜索网页、打开网址、询问问题，或描述一个任务……」 | **A（受 R8 约束）** | 只改 [app.js#L6383](file:///D:/hhhhhhhhh/app.js#L6383) 的 placeholder 字符串；**不可**改 id、不可删 `focus` 监听 |
| 输入时显示「检测到：X → 步骤 → [开始]」 | **A（这是本次最高性价比改动）** | 现 `syncKind()` 只做三分类（[app.js#L6503-L6526](file:///D:/hhhhhhhhh/app.js#L6503-L6526)）。升级方式：在 `input` 事件里追加调用 `window.MiniQuery.parseQuery({raw, now, locale:'zh-CN', config})`，读取 `intents` 五键 + `signals` + `extractDirectives`，映射为 6 个用户可见类别，写入 `#startKind` 的 `data-kind` 与文案。**不改 queryParser、不加 IPC、不碰 main.mjs** |
| 提交按意图路由（网址/搜索/问答/研究/任务） | **B** | 网址/搜索/研究（`论文:` `scholar:` 前缀）已有；「问答 → AI 侧栏」「任务 → 自动化」需要新分支，但后端都已存在（`aiChatSend`、`automationRun`，[preload.cjs#L597](file:///D:/hhhhhhhhh/electron/preload.cjs#L597)、[#L336](file:///D:/hhhhhhhhh/electron/preload.cjs#L336)） |
| `parseQuery` 的 config 必须三字段齐备 | **A（前置条件，已实施）** | `ParseConfig` 三字段全必填（[queryParser.ts#L28-L31](file:///D:/hhhhhhhhh/src/queryParser.ts#L28-L31)）。缺字段时 `classifyForms` 内部抛错被 `catch` 吞掉（[L179-L182](file:///D:/hhhhhhhhh/src/queryParser.ts#L179-L182)），信号全空 → `www.baidu.com` 判成 search（navigate=0），网址直达失效。已按评测同口径构造并加门禁 |
| 往 scoreIntents 里加第六键 | **C 禁止** | 撞 R1：scholar 门禁断言五键，绝对地板无容差。必须在渲染层另做映射，**不要动 `src/queryParser.ts`** |

### 2.2 顶部导航一级入口（方案 §3.1 / 命名映射）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 三视图已存在（AI/浏览/工作台） | **D** | `data-start-view="ai|browse|workbench"`（[app.js#L6240-L6242](file:///D:/hhhhhhhhh/app.js#L6240-L6242)），持久化 key `mini-browser.start-view.v1`（[app.js#L4913-L4925](file:///D:/hhhhhhhhh/app.js#L4913-L4925)） |
| 改显示名：AI 模式→AI 助手、工作台→工作区 | **A** | 仅改 textContent。R5 只锁 `data-start-view` 属性、`.start__mode` 类与 `start__modeswitch-ink` 元素，**不锁中文文案**（已核对 scripts 全量无「AI 模式/浏览模式」字面断言）。注意整页主题导航胶囊按语义属性写死 px 定宽 + 省略号（[check-ui-tokens.mjs#L852-L858](file:///D:/hhhhhhhhh/scripts/check-ui-tokens.mjs#L852-L858)），别名需**等字数**或同步调整定宽 |
| 顶栏加第 4 个「研究」一级入口 | **B（中风险）** | 需扩 `START_VIEW_KEY` 枚举、`applyStartView` 分支与 pane 渲染，而 `applyStartView` 本身被 R6 逐行锁定。低风险替代：顶栏 = 3 个切视图按钮 + 1 个开抽屉按钮（复用 `openDrawer('workbench')`，R10 已保证） |
| 「当前工作区 ▾」显示 | **B** | 无工作区概念上的当前态；标签组已有（见 2.8），需补一个当前组指示 |

### 2.3 首屏视觉层级 / 品牌态与效率态（方案 §2.4 / §9）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 首屏确实偏重 | **D** | AI 首屏 SVG 光绘 + ghost MINI（[app.js#L6248-L6273](file:///D:/hhhhhhhhh/app.js#L6248-L6273)）；浏览首屏 canvas 液态场 + ghost MINI（[app.js#L6314-L6317](file:///D:/hhhhhhhhh/app.js#L6314-L6317)） |
| 品牌态 / 效率态双态 | **A（受 R9 约束）** | 用 `page.dataset.vibe`（`brand` / `focus`）+ CSS 收敛装饰。**禁止**把新状态塞进 `startPageSig`（[app.js#L6181-L6195](file:///D:/hhhhhhhhh/app.js#L6181-L6195)），否则每次切换整页重建 + 重跑粒子场，直接撞 R9 与掉帧 |
| 三层色阶 / 金色收敛 | **A（受 R3 约束）** | 色值只在 token 定义处改，组件层用 `var(--ai-surface-1/2/3)`；不得新增硬编码色值/圆角/字号 |
| 主标题文案 | **C（部分禁止）** | `ai-hero__sub`「一个问题，两种答案。」被 R2 锁定不可改；`lb__title`「Everything you need, answered.」与 `ai-hero__title`「问网页，也问本机」未被锁，可调整但要同步 `check-ui-tokens` 的相邻断言 |

### 2.4 最近访问 → 最近工作（方案 §2.5 / §13.1）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 现状字段 | **D** | 只有 `{url,title,time}`，渲染取前 6 条（[app.js#L3185-L3190](file:///D:/hhhhhhhhh/app.js#L3185-L3190)、[L6213-L6227](file:///D:/hhhhhhhhh/app.js#L6213-L6227)）；书签同为 `{url,title,time}`（[app.js#L208](file:///D:/hhhhhhhhh/app.js#L208)） |
| 加页面类型 / 来源标签 / 是否收藏 | **A** | 全部可由现有数据推导：收藏 = `state.bookmarks` 命中、来源 = 站内域名/学术页判定、类型 = URL 模式；不改数据结构 |
| 「能否继续上次状态」 | **A** | 已有会话恢复通道（`onSessionRestored`，[preload.cjs](file:///D:/hhhhhhhhh/electron/preload.cjs)）；卡片上的「继续」= 直接 `navigateActiveUrl` |
| 加「所属任务」 | **B** | 需聚合 `aiChatConvList` / `automationList`（均已在 preload 暴露），且必须**空闲后异步**拉取——同步 await 会撞 R12 启动红线 |
| 最近工作的卡片重排 | **A（受 R9 约束）** | 首屏区块顺序可调；若把 `state.history` 字段加进 `startPageSig`（[app.js#L6187](file:///D:/hhhhhhhhh/app.js#L6187)）会提高重建频率，签名只能加稳定字段 |

### 2.5 学术研究四步工作流（方案 §5）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 找文献 / 读论文 / 做笔记 / 写综述 | **D** | 已实装并被门禁锁定：`renderWorkbenchPanel`、`id="wbStartMain"`、`id="lbScholarWB"`（[check-workbench.mjs#L80-L87](file:///D:/hhhhhhhhh/scripts/check-workbench.mjs#L80-L87)） |
| 文献库 / 引用 / 导出 | **D** | 文献库 IPC 全家桶：`library:list/add/update/tag/note/import-bib/duplicates/merge/remove/verify-files/attach-pdf/export`（[main-wire.mjs#L251-L350](file:///D:/hhhhhhhhh/electron/scholar/main-wire.mjs#L251-L350)），另有 `cite.mjs` / `export.mjs` / `pdfExtract.mjs` / `review.mjs` |
| 入口从「抽屉」提升为一级 | **B（中风险）** | 见 2.2 第 3 条，同上 |
| 本地优先提示细化 + 「查看数据流向」 | **A（文案）/ B（明细）** | 静态三栏说明 = 直接落；「本次任务发送了什么数据」需 privacy 审计加字段（现 `note()` 只记类别与次数，[engine.mjs#L309-L356](file:///D:/hhhhhhhhh/electron/privacy/engine.mjs#L309-L356)） |

### 2.6 自动化任务分层（方案 §6 / §13.2 / §14 路径三）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 执行计划可见 | **D** | AI 对话流已渲染 `ai-plan` 步骤清单 + 进度态（[app.js#L19454-L19477](file:///D:/hhhhhhhhh/app.js#L19454-L19477)） |
| 执行前确认 + 权限等级 | **D** | 已有 confirm 条目与 `read / write-sandbox / write-user` 分级（[app.js#L19478-L19486](file:///D:/hhhhhhhhh/app.js#L19478-L19486)）、`dsConfirm` 确认闸（[app.js#L27461](file:///D:/hhhhhhhhh/app.js#L27461)） |
| 暂停 / 取消 / 停止委派 | **D** | `ai-delegate__stop` 已实装（[app.js#L19433-L19450](file:///D:/hhhhhhhhh/app.js#L19433-L19450)） |
| planner/reviewer/executor 三层 | **D** | `electron/manager/executor.mjs` 等（`manager:*:e2e` 系列脚本已在 package.json） |
| 普通模式 / 专业模式展示分层 | **A** | 纯展示：首页入口只给「目标 + 计划摘要 + 确认」，专业细节留在现有面板 |
| 「预计耗时 / 需访问页面数」 | **B** | 现有计划不含耗时估算，需在计划生成时补字段；不可凭空写死数字 |

### 2.7 隐私控制中心（方案 §8 / §22）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 隐私面板 / 三档 / 拦截计数 | **D** | `privacy:get/set-enabled/set-level/set-option/reset-stats/clear-data`（[preload.cjs#L116-L122](file:///D:/hhhhhhhhh/electron/preload.cjs#L116-L122)），三档 `standard/hardened/lockdown`（[policy.mjs#L36-L89](file:///D:/hhhhhhhhh/electron/privacy/policy.mjs#L36-L89)） |
| 「本地处理 / 联网 / 未处理」三栏静态说明 | **A** | 面板内加静态块，无新数据 |
| 「本次任务发送了什么数据」逐条明细 | **B** | 需给审计记录加归因字段（受「只记归因不记正文」红线约束，不得记录正文） |
| 一键删除本地 AI 数据 | **D（部分）** | `privacyClearData`、`aiChatMemoryClear`、`automation:remove` 已有；缺统一入口 |

### 2.8 工作区系统（方案 §15 / §16 / §10）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 标签页分组 | **D** | `createTabGroup / renameTabGroup / removeTabGroup / setTabGroup`，`state.groups` 持久化（[app.js#L1882-L1936](file:///D:/hhhhhhhhh/app.js#L1882-L1936)） |
| AI 会话目录绑定 | **D** | `aiChatWorkspaceInfo/Pick/Set/Clear`（[preload.cjs#L350-L353](file:///D:/hhhhhhhhh/electron/preload.cjs#L350-L353)） |
| 页面状态标签（未读/阅读中/已总结/已引用/归档） | **B** | `state.history` 需扩字段 + 迁移 + 首屏渲染；数据量小，风险低 |
| 自动分组建议（「发现 8 页同主题」） | **B** | 无现成逻辑；先用同域名/同工作区启发式，纯渲染层计算，不引入模型 |
| 页面关系图 | **B（低优先）** | 无基础数据，需先有状态标签与共现统计 |
| 工作区聚合视图（标签+资料+笔记+任务+输出） | **B（最大工程）** | 底层 store 已分域（`scholar/store`、`aichat/conv-store`、`automation/store`、`creed/workspace-store`），**不新建数据库**，只做只读聚合层 |

### 2.9 数据模型（方案 §19 / §20 / §21）

| 条目 | 判定 | 代码事实与落地动作 |
|---|---|---|
| 主进程/渲染/本地服务三层 | **D** | 已是此结构（main + renderer + 各域模块），无需重构 |
| Workspace / PageRecord / Task / TaskStep | **B（有偏差）** | 现有 `automation` 表是 **jobs / runs**（`id/name/plugin/cmd/schedule`，[store.mjs#L143-L151](file:///D:/hhhhhhhhh/electron/automation/store.mjs#L143-L151)），**不是**方案里的 Task/Step。要么映射到 aichat 轮次 + `ai-plan` 步骤，要么新建 `tasks` 表（走域模块 + main 一行接线，受 R11 约束） |
| 工具白名单 / 每任务独立权限上下文 | **B（部分已有）** | confirm 分级已存在；`allowed_tools/blocked_tools` 显式白名单需在任务层补 |
| 首屏 < 1 秒可交互 | **D** | 基线 p50 531ms 已达标（[startup-budget.json](file:///D:/hhhhhhhhh/perf/startup-budget.json)） |
| 索引后台跑 / 推理不阻塞主线程 | **B** | 现无索引进度条；本地检索在 `open/retrieval-kernel` + `aiChatSearch`，首页未接 |
| 本地搜索优先（先本地、再联网） | **B** | 首页输入框未接本地索引；`eval:search:gate` 已在守护工作区搜索质量 |

### 2.10 方向性条目（不产生独立代码改动）

方案 §1、§11（五阶段路线）、§12、§14（三条路径）、§18（AI 交互原则）、§23（10 个功能清单）、§24（定位）、§26（设计判断）：属于产品与架构判断，已并入下面各版本的验收标准，不再单列。

其中两条需要明确：
- **§18「始终说明信息来源 / 区分事实与推断 / 可撤销」**：撤销已有（`aiChatRollback`）、来源标注部分有；「事实 vs 推断」分级无，属 A 档文案层可先落。
- **§14 路径一「搜索后 AI 侧栏给总结」**：侧栏已存在（AI 侧栏按内容区右侧让位，[app.js#L400-L414](file:///D:/hhhhhhhhh/app.js#L400-L414)），缺「共分析 N 个结果」的聚合呈现，属 B 档。

---

## 3. 判定汇总

| 档 | 条数 | 代表条目 |
|---|---|---|
| **A 能直接落** | 13 | 统一输入框文案与意图预览、模式显示别名、最近工作派生字段、隐私三栏、动效档位、品牌/效率态、普通/专业展示分层 |
| **B 要改结构** | 10 | 意图→AI/任务路由分支、研究/任务升为一级、所属任务聚合、页面状态标签、自动分组、数据流向明细、Task/Step 模型、本地搜索优先入口、工作区聚合视图、页面关系图 |
| **C 与门禁冲突** | 4 | 新增第六意图键（R1）、改 AI 首屏副标（R2）、改 `applyStartView` 结构（R6）、重命名 `#startInput`/`startPageSig`（R8/R9） |
| **D 已实装** | 9 | 学术四步、文献库/引用/导出、执行计划与确认闸、三层执行器、隐私面板三档、标签页分组、启动性能达标、三层架构、暂停/取消 |

---

## 4. 可执行版本

> 每版独立可交付、可回滚。上一版通过全部门禁才进下一版。

### V1a · 意图识别接线 + 角标可见（已实施 · 20261215）

> 实施范围：只补 `parseQuery` 的 config 构造与角标展示，**不碰提交分支**。问答/任务路由拆到 V1b 单独验证。

**为什么必须拆**：`ParseConfig` 三字段是 `parseQuery` 必填项。缺字段时 `classifyForms` 内部抛错被 catch 吞掉 → 信号全空 → `www.baidu.com` 被判成 search（navigate=0），网址直达失效。实测三档：

| config 形态 | `www.baidu.com` 判定 |
|---|---|
| 不传 | search 1.00（navigate 0.00） |
| 只给 `enableCalculator` | navigate 1.00 |
| 三字段完整 | navigate 1.00，且 IP / localhost / 内网名 / 品牌词 / 算式 / 学术前缀全部正确 |

**已落地改动**
1. [app.js#L6506-L6527](file:///D:/hhhhhhhhh/app.js#L6506-L6527)：`intentParseConfig()` 构造完整 config（`enableCalculator: true`、`intranetNames: new Set()`、`brandSet` 由常用站点域名派生），按常用站点 URL 签名缓存，避免每次输入重建
2. [app.js#L6528-L6544](file:///D:/hhhhhhhhh/app.js#L6528-L6544)：`detectIntent()` 取意图五键最高分；引擎缺失或异常一律返回 `null`，**回退到原三分类**，不影响既有行为
3. [app.js#L6545-L6583](file:///D:/hhhhhhhhh/app.js#L6545-L6583)：`syncKind()` 增加「学术研究」分支（`论文:`/`scholar:` 提交时排在 `normalizeInput` 之前，原来角标会误显示为关键词搜索），并写 `data-intent` + `title` 展示意图与置信度
4. [app.css#L4136-L4140](file:///D:/hhhhhhhhh/app.css#L4136-L4140)：`data-kind='scholar'` 复用既有 `--ink-2` 规则，零新 token
5. 新增门禁 [check-intent-preview.mjs](file:///D:/hhhhhhhhh/scripts/check-intent-preview.mjs)（14 项，已纳入 `verify:all`）：把「config 缺字段 → 网址退化成搜索」钉成回归，同时断言提交分支未被改动

**验收结果**：`intent:preview:check` 14/14、`ui:tokens` 188/188、`search:guide` 97/97、`char:glyph` 74/74、`aichat` 243/243、`motion` 37/37、`quality` 20/20、`color:contrast` 35/35、`omni:test` 5/5、`perf:check` 21/21 全绿。

**未做（属 V1b）**：提交按意图分流（问答 → AI 侧栏、任务 → 计划确认）、placeholder 改写、模式显示别名、最近访问派生字段。

---

### V1b · 提交按意图分流（下一步，需单独验证）

**改动**
1. 提交分支（[app.js#L6589-L6595](file:///D:/hhhhhhhhh/app.js#L6589-L6595)）加两个分支：问答 → `aiChatSend` 并展开侧栏；任务 → 复用现有 `ai-plan` 渲染入口，**先出计划再确认**
2. 首页 placeholder 改「搜索网页、打开网址、询问问题，或描述一个任务……」（[L6383](file:///D:/hhhhhhhhh/app.js#L6383)，**不可**改 id 与 `focus` 监听）
3. 模式显示别名：`AI 模式→AI 助手`、`工作台→工作区`（[L6240-L6242](file:///D:/hhhhhhhhh/app.js#L6240-L6242)，等字数，只改文案）
4. 最近访问卡片补派生字段：来源标签、是否收藏、「继续」（[L6213-L6227](file:///D:/hhhhhhhhh/app.js#L6213-L6227)）

**不碰**：`src/queryParser.ts`、`electron/main.mjs`、`electron/preload.cjs`、`#startInput` 的 id 与既有 id 结构。

**验收**
```
npm run intent:preview:check
npm run search:guide:check
npm run char:glyph:check
npm run aichat:check
npm run ui:tokens:check
npm run eval:scholar:gate
npm run startup:check
```
真机探针：输入「总结这几页生成报告」→ 出计划再确认；输入网址 → 直达；「C语言是什么」→ 问答；断网全程不报错。

**回滚**：改动集中在起始页渲染与提交回调，回滚即还原两段函数。

---

### V2 · 最近工作 + 工作区聚合（只读，不新建库、不加 IPC）

**目标**：首页从「站点列表」变成「工作入口」（方案 §2.5 / §15 读取侧）。
**前置事实**（已核对 V1b 后的代码）：`state.tabs/groups/bookmarks/history/shortcuts` 全部随 `persistNow()` 落盘（[app.js#L1442-L1462](file:///D:/hhhhhhhhh/app.js#L1442-L1462)），标签组与固定状态重启后仍在；会话列表走 `aichat:conv-list`（[wire.mjs#L1326-L1338](file:///D:/hhhhhhhhh/electron/aichat/wire.mjs#L1326-L1338)）返回带 `pinned/lastViewedAt/taskGroup` 的会话；定时任务走 `automation:list`（[store.mjs#L234-L235](file:///D:/hhhhhhhhh/electron/automation/store.mjs#L234-L235)）。**三类数据都已在手，V2 不需要任何新通道。**

拆成两个可独立验收的版本，先做 V2a（纯展示，零结构改动）。

---

#### V2a · 最近工作卡（已实施 · 20261215）

**改动**
1. `renderStartPage()` 骨架里在「最近访问」之上加 `#lbWork` 区块，容器 `#lbWorkBody` 初始为空，由 JS 首帧后填充；**数据不进 `startPageSig`**（[app.js#L6181-L6195](file:///D:/hhhhhhhhh/app.js#L6181-L6195)）
2. `scheduleRecentWork()`：空闲后（`requestIdleCallback`，无则 `setTimeout 0`）并发拉 `aiChatConvList({})` + `automationList()`，与本地 `state.history` 合流后**只 patch `#lbWorkBody` 的 innerHTML**；数据到达不触发整页重建（守 R9），首屏不 await（守 R12）
3. 三类条目：
   - **继续对话**：会话按 `lastViewedAt || updatedAt` 取前 3 → 点击 `aiChatConvSwitch(id)`
   - **定时任务**：jobs 按 `lastRunAt || createdAt` 前 3 → 点击**打开现有任务面板**，不直接 `automationRun`（复用既有确认闸，不新增一键高危动作）
   - **最近页面**：沿用 `state.history` 前 6，补派生字段：来源标签（域名）、是否收藏（命中 `state.bookmarks`）、「继续」按钮（`navigateActiveUrl`）
4. 刷新策略：起始页切回时若上次拉取 < 60s 则复用缓存，避免每次 `syncStage` 都打 IPC
5. 样式全部复用既有 `lb__sec` / `lb__rec` / token；**新增 class 不得出现硬编码字号与圆角**（守 R3）

**不碰**：`#startInput` / `#startKind` / `#startForm`、`startPageSig` 的既有字段、提交分支、`src/queryParser.ts`、main/preload。

**验收**
```
npm run intent:preview:check     # V1 契约不回退
npm run perf:check               # 起始页缓存不重复重建
npm run ui:tokens:check          # 新样式零硬编码
npm run aichat:check
npm run startup:check            # p50 不破 637ms
npm run verify:all:fast
```
真机探针：断网 + 无会话时卡片显示空态且不报错；有 3 个会话时「继续对话」能切回；切标签再回起始页不重复拉取。

**实施结果**（[app.js#L6170-L6288](file:///D:/hhhhhhhhh/app.js#L6170-L6288) 聚合层、[#L6521-L6535](file:///D:/hhhhhhhhh/app.js#L6521-L6535) 区块、[#L7132-L7148](file:///D:/hhhhhhhhh/app.js#L7132-L7148) 事件委托）
- 新增门禁 [check-recent-work.mjs](file:///D:/hhhhhhhhh/scripts/check-recent-work.mjs) 11 项（已入 `verify:all`）：三源合流、复用既有通道、空闲调度、`startPageSig` 不含工作字段、只写 `el.innerHTML`、60s 缓存、用 `data-work-url` 避开既有 `.lb__rec[data-url]` 绑定、零新样式、任务不直跑
- 门禁：`recent:work:check` 11/11、`intent:preview:check` 20/20、`ui:tokens` 194/194、`perf:check` 21/21、`aichat:check` 243/243、`app:check` PASS
- 真机回读（Electron + 隔离 userData + 临时探针 `.tmp/diag-v2a.mjs`）：`probeSurvived=true`（数据到达未整页重建）；三源合并出行 `conv/job/conv`；点会话 → `convSwitch=["c2"]` 且 AI 侧栏打开；点任务 → 抽屉打开且 `automationRun=[]`（不直跑）；有历史时 url 条目点击走原导航

**回滚**：新增函数与一个空容器，删掉即回到 V1b 状态。

---

#### V2b · 页面状态标签（小结构改动）

**改动**
1. `state.history` 条目加 `status`（`unread/reading/summarized/cited/archived`），**读取时补默认 `unread`，不做写盘迁移**（旧数据天然兼容）
2. 状态写入点复用现有回调：打开页面 → `reading`；AI 总结产出 → `summarized`；学术引用登记 → `cited`；用户点击 → `archived`
3. 渲染：最近访问/最近工作的卡片加状态点；历史面板（已按天分组）加状态筛选
4. 自动分组建议：当前打开标签同域名 ≥5 且都未分组时，卡片上方给一条「归到一组？」→ `createTabGroup()` + 逐个 `setTabGroup()`（[app.js#L1882-L1936](file:///D:/hhhhhhhhh/app.js#L1882-L1936)）；选「暂不处理」写 localStorage 记 24h

**验收**：`intent:preview:check`、`ui:tokens:check`、`aichat:check`、`startup:check`、`verify:all:fast`；真机确认旧 `state.history` 无字段时全部按 `unread` 渲染，刷新后状态保持。

**不做（留给 V4）**：页面关系图、跨页上下文、`Task/TaskStep` 表、任务工作区。

---

### V3 · 隐私可验证 + 动效档位 + 双态（方案 §8 / §9）

**改动**
1. 隐私面板加「本地处理 / 联网仅搜索词 / 未处理（密码支付私密页）」三栏静态说明 + 「数据流向」入口（只读，不新增 fetch）
2. 动效三档：`localStorage` key `mini-browser.motion.v1`（完整/精简/关闭），起始页与液态场读取；默认「完整」= 现状；不引入逐帧循环
3. 品牌态 / 效率态：`page.dataset.vibe` 切换装饰强度，**手动或一次性引导**，不做频率猜测

**验收**：`check-motion`、`check-ui-tokens`、`privacy:*`、`verify:all:fast`；真机确认关闭动效后零 rAF 与 `prefers-reduced-motion` 兜底仍生效

---

### V4 · 任务系统与数据模型（唯一真正的结构改动）

**改动**
1. 新建 `electron/task/` 域模块（`store.mjs` + `main-wire.mjs`），沿用 `errors` 与 `assertTrustedSender` 惯例；`main.mjs` **只加一行**接线（余量 85 行内）
2. `Task { id,title,prompt,status,steps[],permissions }` + `TaskStep { type,description,status,input,output,error }`，SQLite 落本机
3. 首页「描述目标 → 生成计划 → 确认执行」复用现有 `ai-plan` 渲染与 confirm 闸，不重写 UI
4. 普通/专业模式分层展示
5. 任务日志只记归因（沿用 automation `runs` 的字段口径）

**验收**：新域模块零 electron 依赖自检 + `check-app` 接线断言 + `manager:*:e2e` 回归 + `verify:all`

---

## 5. 需要拍板的三个决策

1. **意图映射层放哪**：放进 `app.js`（零新增文件，但 app.js 已 2.8 万行）；还是新建 `app/home-intent.cjs` + `index.html` 一行 `<script>`（更干净，但要过 `check-app` 与 CSP 断言）。
2. **最近工作是否接受异步**：首屏不 await、空闲后补数据（稳守启动红线），还是同步拉取（数据更完整但有 R12 风险）。建议前者。
3. **Task 用不用新表**：新建 `tasks` 表（干净、要接线）；还是复用 aichat 会话作为任务载体（零新表，但「任务」与「对话」语义混在一起）。

---

## 6. 与上一版计划（20261214）的差异

| 项 | 上一版 | 本版依据代码得出的修正 |
|---|---|---|
| 意图识别接入方式 | 新建 `electron/omni/intent-wire.mjs` + preload 通道 + main 一行接线 | **不需要**：`window.MiniQuery` 已注入页面（[index.html#L39](file:///D:/hhhhhhhhh/index.html#L39)），渲染层直接调用 |
| main.mjs 余量 | 「约 6060，余量约 97」 | 实测 **6075**，余量 **85** |
| 意图分类 | 未指出五键约束 | 明确 R1：五键被绝对地板锁死，新意图必须走渲染层映射 |
| 主标语 | 计划要改副标题文案 | R2 锁定 `ai-hero__sub`，只能改 `lb__title` 与 `ai-hero__title` |
| 阶段划分 | S1–S5 按主题分 | 改为 V1–V4 按**风险与门禁耦合度**分，V1 一次交付可感变化 |
| V1 粒度 | 单一阶段 | 拆成 **V1a**（config + 角标展示，已实施）与 **V1b**（提交分流），先把 config 回归钉死再动路由 |
| 意图 config | 未提及 | 实测为必填：缺字段即导致网址直达失效；已加 `intent:preview:check` 门禁（14 项，纳入 `verify:all`） |

---

## 7. 下一步：V5 规划（基线 0.1.193，已打包安装）

基线口径：0.1.193 已提交（`af325f8` / `96e158e`）、已安装、**未推送**（`main...origin/main [ahead 3]`）。V1b–V4（意图预填分流、最近工作卡、页面状态、自动分组、V3 隐私三栏/动效三档/双态、V4 Task 会话复用 + step 表）均已落地，`verify:all:fast` 81/81。

### 7.1 剩余缺口（逐条对代码核过）

| 方案条目 | 现状 | 证据 |
|---|---|---|
| §17.3 本地搜索优先（先本地、再联网） | **不存在**：首页输入框只做本地三分类，本地检索 `aichat:search` 仅在 AI 工作区内使用 | [preload.cjs#L280](file:///D:/hhhhhhhhh/electron/preload.cjs#L280)、[app.js#L22615](file:///D:/hhhhhhhhh/app.js#L22615) |
| §3.1「研究 / 任务」一级入口 | **未升一级**：仍只有 `ai / browse / workbench` 三态 + 抽屉 | [app.js#L6512-L6519](file:///D:/hhhhhhhhh/app.js#L6512-L6519)、[#L6752-L6762](file:///D:/hhhhhhhhh/app.js#L6752-L6762) |
| §2.5 最近工作带「所属任务 / 工作区」 | **缺失**：卡片字段只有 kind/url/title/meta/time/status | [app.js#L6249-L6326](file:///D:/hhhhhhhhh/app.js#L6249-L6326) |
| §17.2 搜索引擎选择器 | **仅前缀**：`!alias` 切引擎 + 设置里改默认，首页无选择器 | [app.js#L119-L135](file:///D:/hhhhhhhhh/app.js#L119-L135) |
| §14.2 AI 侧栏三态（收起/预览/工作） | **只有单状态位** `data-ai-state="idle"`，无三态 | [app.js#L24465](file:///D:/hhhhhhhhh/app.js#L24465) |
| §8 隐私数据流向 | **已有**只读面板 | [app.js#L11450](file:///D:/hhhhhhhhh/app.js#L11450) |
| §15 工作区聚合视图 | **不存在**：AI 工作区只有 chat / groups 两视图 | [app.js#L17973](file:///D:/hhhhhhhhh/app.js#L17973) |
| §14.1「共分析 N 个结果 / 争议点」 | **不存在** | — |
| §16.3 页面关系图、§17 多页面对比 | **不存在** | — |

### 7.2 排期建议

| 版本 | 内容 | 档位 | 为什么排这个位置 |
|---|---|---|---|
| **V5a** | 首页本地搜索优先：输入停顿后就地出本地结果（历史/书签/会话/文献），再给「联网搜索」出口 | B | 原方案「若只选一个改动」的闭环里唯一还缺的一环：统一入口已有、意图已有，就差「先本地」；且 `aichat:search` 现成 |
| **V5b** | 一级入口与归属：顶栏加「研究 / 任务」两个抽屉型入口（**不加第四态**，绕开 R6）；最近工作卡补任务/工作区标签 | A+B | 零 `applyStartView` 改动即可拿到导航收益；归属标签是纯渲染层 |
| **V5c** | 侧栏三态 + 多页面对比 | B | 把 `data-ai-state` 从单状态位扩成 collapsed/preview/work；对比复用页面提取 |
| **V5d** | 工作区聚合视图（标签组+资料+笔记+任务+输出） | B（最大） | 只做只读聚合，沿用 V2a「就地 patch、不进骨架缓存」手法，不新建库 |

### 7.3 V5a 的前置调查（动手前必须先确认）

`aichat:search` 的 `scope` 语义未知：它当前服务于 AI 工作区，是否覆盖「浏览器历史 / 书签 / 文献库 / 笔记」四类，还是要另接检索通道。**这一条不定就不能开工**，否则会退化成「只能搜对话」。

建议做法：先读 `electron/aichat/wire.mjs` 的 `aichat:search` 实现 + `eval/workspace-search/gate.mjs` 的覆盖面，确认索引范围，再决定是复用还是新增 `search:local`（新增则走域模块 + main 一行接线，余量 85 行内）。

### 7.4 V5a 的验收口径（沿用 V1a/V2a 的规矩）

- 就地产出：结果只 patch 独立容器，不进 `startPageSig`；输入 180ms 防抖，提交路径零改动
- 失败降级：本地检索异常/超时 → 静默回退为纯联网搜索，不弹错
- 新增门禁 `check-local-first`：断言防抖、容器隔离、降级分支、不新增裸 `ipcRenderer`、不阻塞提交
- 真机探针：断网输入「创业政策」→ 出本地结果且不报错；点本地结果 → 走既有打开链路；空库 → 显示「本地暂无，联网搜索」出口

### 7.5 顺手要清的两件事（不属于产品版本）

1. **3 个提交未推送**（`65f4ae0` / `96e158e` / `af325f8`）——推不推、何时推需要你定
2. `MiniBrowser-29Themes-0.1.180/` 与 `tmp/` 在 `git status` 里是 `??`，而 `.gitignore` 只覆盖了 `release/`、`.tmp/`（[.gitignore#L3-L10](file:///D:/hhhhhhhhh/.gitignore#L3-L10)）——报告里写的「已排除」与现状不符，需要补规则或删除

### 7.6 V5a 前置调查结论（2026-12-15，只读核查完毕）

**结论：`aichat:search` 覆盖 0/4，四类目标数据源一个都不在里面。**

`aichat:search` 的真实索引范围（[search.mjs#L15-L22](file:///D:/hhhhhhhhh/electron/aichat/search.mjs#L15-L22)）：

| scope | 内容 | 是否含目标四类 |
|---|---|---|
| `conv` | 任务/对话标题 + 可见正文 | 否 |
| `group` | 分组名 | 否 |
| `artifact` | 产物**仅元数据** | 否 |
| `workspace` | 工作区**仅路径** | 否 |

四类数据源的真实位置：

| 目标源 | 客观现状 | 能否本地检索 | 证据 |
|---|---|---|---|
| 浏览器历史 | 只在渲染层 `state.history`，**主进程无 history 通道**（preload 里只有 `aiChatConvHistory` / `automation:history`） | 能，**零 IPC**，渲染层直接过滤 | [preload.cjs#L268](file:///D:/hhhhhhhhh/electron/preload.cjs#L268)、[app.js#L3185-L3190](file:///D:/hhhhhhhhh/app.js#L3185-L3190) |
| 书签 | 只在渲染层 `state.bookmarks` | 能，**零 IPC** | [app.js#L208](file:///D:/hhhhhhhhh/app.js#L208) |
| 文献库 | `library:list({query})` 可检索，但 SQL 只 `LIKE` **title / doi / identifier**，不含摘要与笔记 | 能（限标题级） | [store.mjs#L205](file:///D:/hhhhhhhhh/electron/scholar/store.mjs#L205)、[main-wire.mjs#L253-L256](file:///D:/hhhhhhhhh/electron/scholar/main-wire.mjs#L253-L256) |
| 笔记 | 文献笔记存 `papers.note`，**不进 query 条件** | 不能（需改主进程 SQL） | 同上 |
| AI 记忆（额外发现） | `aichat:memory-recall` 全表 tokenize + 打分，上限 20/默认 8 | 能，但属「偏好/事实」，不是网页 | [store.mjs#L495-L512](file:///D:/hhhhhhhhh/electron/memory/store.mjs#L495-L512) |

**两个必须绕开的坑**：
1. `aichat:search` 在无会话窗口下直接返回 `{ok:false, code:'NO_SESSION'}`（[wire.mjs#L1527](file:///D:/hhhhhhhhh/electron/aichat/wire.mjs#L1527)）——首页调用必须把这种情况当"空结果"降级，不能报错
2. 检索质量门禁 `eval:search:gate`（top1Rate vs baseline）**刻意不在 `verify:all --fast` 里**，走夜测。V5a 只要**不碰** `queryParser` 的评分与排序，就不会惊动它；一旦动了排序逻辑，必须补跑 `npm run eval:search`

**对 V5a 设计的影响（据此收窄范围）**：

- **层 1 · 零 IPC（覆盖 2/4）**：渲染层直接过滤 `state.history` + `state.bookmarks`，毫秒级，无通道、无降级问题
- **层 2 · 复用既有通道（覆盖 2/4）**：`aichat:search({scope:'all'})` 取会话/分组/产物 + `library:list({query})` 取文献标题；两者都做超时兜底
- **不做**：笔记检索（需改 `papers` 表 SQL + 动 scholar 门禁），列入 V5a 明确不做项
- **纪律照抄 `search.mjs`**：只回投影、snippet ≤200、敏感串 fail-closed 整条跳过、单源/总量硬上限、超限标 `truncated` 不静默丢

**据此修正 V5a 的范围**：从「接一条本地检索通道」改为「渲染层两源 + 两条既有通道聚合」，工作量比预估小，且零主进程改动、零 `main.mjs` 行数占用。

### 7.7 V5b 实施记录：顶栏「研究 / 任务」一级入口（已实施 · 20261215）

**做法**：不动 `data-start-view` 三态，在模式条旁挂一组跳转入口——`openDrawer` 直达，绕开 `applyStartView` 的 R6 逐行锁定。

| 改动 | 位置 |
|---|---|
| 顶栏加 `.start__jump` 两条入口（`data-start-jump` 取 `scholar` / `manager`） | [app.js#L6519-L6526](file:///D:/hhhhhhhhh/app.js#L6519-L6526) |
| 点击接 `openDrawer(btn.dataset.startJump)`，不参与三态 | [app.js#L6772-L6775](file:///D:/hhhhhhhhh/app.js#L6772-L6775) |
| 样式走既有 token（`--r-pill` / `--fs-xs` / `--rule` / `--ghost` / `--ink-*`），≤900px 隐藏 | [app.css#L7720-L7742](file:///D:/hhhhhhhhh/app.css#L7720-L7742)、[#L15595-L15598](file:///D:/hhhhhhhhh/app.css#L15595-L15598) |
| 门禁加 3 项（入口接线、三态取值不漂移、样式只用 token + 窄屏隐藏） | [check-recent-work.mjs#L127-L155](file:///D:/hhhhhhhhh/scripts/check-recent-work.mjs#L127-L155) |

**门禁**：`recent:work:check` 14/14、`aichat:check` 243/243、`ui:tokens` 194/194、`intent:preview:check` 20/20、`perf:check` 21/21、`workbench:check` 114/114、`app:check` PASS。

**真机回读**（Electron + 隔离 userData，探针 `.tmp/diag-v5b.mjs`）：
- 两条入口 `count=2`、文案「研究 / 任务」、均可见
- **三态滑块未受影响**：`inkWidth=73` 与当前选中按钮 `activeWidth=73` 相等
- `hasFourthView=false`：没有偷偷加第四态
- 点「研究」→ 抽屉打开，抬头「01 / 04 LOCAL-FIRST SCHOLAR 学术检索」
- 点「任务」→ 抽屉打开，抬头「自动化任务管理者」
- 控制台错误 0 条

**后半：归属标签（已补完）**
- [app.js#L6250-L6258](file:///D:/hhhhhhhhh/app.js#L6250-L6258) 新增 `metaLine()`：拼接去空 + 单项截断 14 字，防 `rr-u` 单行溢出
- [app.js#L6274-L6292](file:///D:/hhhhhhhhh/app.js#L6274-L6292)：会话行 `metaLine(['对话', c.taskGroup, c.workspaceName])`，任务行 `metaLine(['定时任务', j.plugin])`；数据全部来自 conv-store 既有投影（`workspaceName` 是 `workspaceRef` 的 basename，不出绝对路径）
- 复用 `rr-u` 文本位，**零新 DOM、零新样式**
- 门禁加 3 项（归属字段接线、只拼文本不拼 HTML 且类名白名单、截断与去空）→ `recent:work:check` 17/17
- 真机回读 `metas`：`对话 · 创业研究 · 创业资料`、`定时任务 · web-digest`、无归属时只显示 `对话`；`probeSurvived=true` 仍不整页重建

**V5b 全绿**：`recent:work:check` 17/17、`aichat:check` 243/243、`ui:tokens` 194/194、`intent:preview:check` 20/20、`perf:check` 21/21、`workbench:check` 114/114、`app:check` PASS。

### 7.8 V5a 实施记录：首页本地搜索优先（已实施 · 20261215）

**范围**：按 §7.6 调查结论收窄——层 1 渲染层两源（历史/书签，零 IPC）+ 层 2 复用两条既有通道（`aichat:search` 限 `scope=conv`、`library:list`）。**笔记检索明确不做**（要改 `papers` 表 SQL）。零主进程改动、零 `main.mjs` 行数占用。

| 改动 | 位置 |
|---|---|
| `#lbLocal` 容器挂在搜索台下方（静态标记，不进 `startPageSig`） | [app.js#L6679-L6680](file:///D:/hhhhhhhhh/app.js#L6679-L6680) |
| `localSearchRows()` 层 1：书签 3 + 历史 3，URL 去重 | [app.js#L6462-L6485](file:///D:/hhhhhhhhh/app.js#L6462-L6485) |
| `localSearchRemote()` 层 2：会话 2 + 文献 2，全部 `.catch(() => null)` 兜底 | [#L6488-L6515](file:///D:/hhhhhhhhh/app.js#L6488-L6515) |
| `scheduleLocalSearch()` 180ms 防抖、≥2 字、先本地后远程、序号丢弃过期结果、总量上限 9 | [#L6543-L6563](file:///D:/hhhhhhhhh/app.js#L6543-L6563) |
| 事件委托：url→`openUrl`、conv→`openAiChat`+`switchAiConversation`、paper→`openPaperView` | [#L7428-L7442](file:///D:/hhhhhhhhh/app.js#L7428-L7442) |
| 样式仅 2 条规则，走 `--sp-2/--sp-3/--fs-xs/--ink-3` | [app.css#L4266-L4274](file:///D:/hhhhhhhhh/app.css#L4266-L4274) |
| 新增门禁 `local:first:check` 12 项，已入 `verify:all` | [check-local-first.mjs](file:///D:/hhhhhhhhh/scripts/check-local-first.mjs) |

**真机回读**（Electron + 隔离 userData，探针 `.tmp/diag-v5a.mjs`）：
- 输入 1 个字符 → `hidden=true`、0 行（长度门槛生效）
- 输入「模型」→ 容器展开、2 行、`kinds=["conv","paper"]`、meta 为「对话 / 文献」（层 2 两通道生效）
- 回车提交 → `nav=["https://www.bing.com/search?q=模型"]`，**提交路径未受影响**
- 层 1 因隔离 profile 无历史/书签未被触发，由静态门禁覆盖

**门禁**：`local:first:check` 12/12、`intent:preview:check` 20/20、`recent:work:check` 17/17、`ui:tokens` 194/194、`aichat:check` 243/243、`perf:check` 21/21、`app:check` PASS。

**已知边界**：本地结果只匹配标题/URL 子串（不做语义/拼音）；文献只到标题级；笔记不参与。这三条都在 `check-local-first.mjs` 里钉住，后续要放开得先改门禁。

### 7.9 V5c 实施记录：AI 侧栏三态 + 多页对比（已实施 · 20261215）

**范围**：侧栏三态（collapsed / preview / work）+ 侧栏「对比两页」chip。零主进程改动、零新增 IPC、零裸 `ipcRenderer`、`main.mjs` 仍为 6075 行。

**一处设计修正（与 §7 初稿不同）**：初稿把三态写在 `.ai-main[data-ai-state]`，但该属性已被 `syncAiChatMotionState` 占用（idle / thinking / streaming），`app.css` 有 21 处选择器依赖它。混用会让运行动效错乱，因此三态改用独立属性 `data-ai-side`；`collapsed` 仍由 `#chatSide[hidden]` 推导，三态只有一个真相源。门禁专门钉住「不得写入 `data-ai-state`」。

| 改动 | 位置 |
|---|---|
| 三态常量与默认值，注释写明为何不复用 data-ai-state | [app.js#L18119-L18120](file:///D:/hhhhhhhhh/app.js#L18119-L18120) |
| `currentAiSideMode` / `applyAiSideMode` / `setAiSideMode`：只改属性与 aria，不重建面板 | [app.js#L19787-L19824](file:///D:/hhhhhhhhh/app.js#L19787-L19824) |
| `ensureAiSideControls()`：绑在静态 `#chatSide` 上的一次性委托，`data-sideCtl` 幂等 | [app.js#L19826-L19841](file:///D:/hhhhhhhhh/app.js#L19826-L19841) |
| `runAiCompare()`：不足两页只 toast；≥2 页取前 3 条标题+地址拼提问，复用 `aiChatSendCurrent` | [app.js#L19843-L19866](file:///D:/hhhhhhhhh/app.js#L19843-L19866) |
| `openAiChat` / `closeAiChat` 两处同步三态（关侧栏即 collapsed） | [app.js#L19764-L19785](file:///D:/hhhhhhhhh/app.js#L19764-L19785) |
| 头部 `.ai-head-actions` 首位加 `#aiSideMode`（◫，`data-ai-side-act="toggle"`） | [app.js#L24917](file:///D:/hhhhhhhhh/app.js#L24917) |
| 快捷条第 5 个 chip `#aiCompare`「对比两页」 | [app.js#L24939](file:///D:/hhhhhhhhh/app.js#L24939) |
| 预览态仅 2 条样式：隐藏 `.ai-log` 与 `.ai-context-line`，输入区不动 | [app.css#L10065-L10070](file:///D:/hhhhhhhhh/app.css#L10065-L10070) |
| 新增门禁 `ai:side:check` 11 项，已入 `verify:all`（slow:false） | [check-ai-side.mjs](file:///D:/hhhhhhhhh/scripts/check-ai-side.mjs) |

**门禁**：`ai:side:check` 11/11、`local:first:check` 12/12、`intent:preview:check` 20/20、`recent:work:check` 17/17、`ui:tokens` 194/194、`aichat:check` 243/243、`perf:check` 21/21、`app:check` PASS。

**真机回读**（Electron + 隔离 userData，探针 `.tmp/diag-v5c.mjs`）：

| 步骤 | 回读 |
|---|---|
| 打开侧栏 | `side=work`、`aria-pressed=false`、消息流可见、快捷条与输入框可见 |
| 点 ◫ 切 preview | `side=preview`、`aria-pressed=true`、消息流 `display:none`、快捷条与输入框仍在 |
| 再点切回 work | `side=work`、消息流恢复，且 `#aiChatLog` 仍是**同一个 DOM 节点**（未重建） |
| 上下文行有内容时切 preview | 行由可见变 `display:none`，切回 work 恢复（排除初始 `hidden` 的假阳性） |
| 0 个网页标签点「对比两页」 | toast=「至少打开两个标签页才能对比」，`aichat:send` 调用数 0 |
| 开 2 个网页标签再点 | 发送载荷首段=「对比下面这些已打开的标签页：1. example.com — … 2. example.org — …」，两个地址都在 |
| 关闭侧栏 | `#chatSide.hidden=true`、`side=collapsed` |
| 控制台错误 | 0 条 |

**已知边界**：对比只能拿到各页标题与地址，正文仅当前页可用——提示词里如实写明并要求「信息不足说不确定」，不假装读到了别的页正文；最多取前 3 个网页标签（防止提示词无限膨胀）；正在回答时点对比只提示不打断。这四条都在 `check-ai-side.mjs` 或 `runAiCompare` 里钉住，后续放开需先改门禁。

### 7.10 V5d 实施记录：工作区聚合视图（已实施 · 20261215）

**范围**：AI 工作区从 chat / groups 两视图扩成 chat / groups / workspace 三视图。新视图只读汇总五个桶——标签组、资料、笔记、任务、输出。零新 IPC、零新库、零写入、零主进程改动（`main.mjs` 仍 6075 行、`preload.cjs` 仍 609 行、`main.mjs` 里搜不到任何新标识）。

| 改动 | 位置 |
|---|---|
| 第三视图按钮 `data-ai-workspace="workspace"` | [app.js#L24851](file:///D:/hhhhhhhhh/app.js#L24851) |
| 聚合挂载壳 `#aiWsHost` / `#aiWsBody`（头部含刷新与返回） | [app.js#L25046-L25054](file:///D:/hhhhhhhhh/app.js#L25046-L25054) |
| `setAiWorkspaceView` 扩成三值归一，三挂载点互斥让位 | [app.js#L26843-L26886](file:///D:/hhhhhhhhh/app.js#L26843-L26886) |
| 五桶定义与五行取数（组 / 资料 / 笔记 / 任务 / 输出） | [app.js#L26922-L27031](file:///D:/hhhhhhhhh/app.js#L26922-L27031) |
| `renderWorkspaceAgg`：三路独立 catch、按桶记失败、序号丢弃过期回包 | [app.js#L27034-L27086](file:///D:/hhhhhhhhh/app.js#L27034-L27086) |
| `bindWorkspaceAgg`：`#aiWsHost` 一次性委托，行点击接既有入口 | [app.js#L27089-L27112](file:///D:/hhhhhhhhh/app.js#L27089-L27112) |
| 面板重建后恢复视图改为统一走 `setAiWorkspaceView`（删掉原 groups 专用重复块） | [app.js#L25057-L25058](file:///D:/hhhhhhhhh/app.js#L25057-L25058) |
| 样式：`.ai-ws-host` 与 `.ws-agg*`，行复用起始页 `.lb__recent/.lb__rec` | [app.css#L11581-L11695](file:///D:/hhhhhhhhh/app.css#L11581-L11695) |
| 新增门禁 `ws:view:check` 15 项，已入 `verify:all`（slow:false） | [check-workspace-view.mjs](file:///D:/hhhhhhhhh/scripts/check-workspace-view.mjs) |

**顺手修掉一个既有隐患**：`.ai-shell` 自身也带 `data-ai-workspace`（供 CSS 让位），原来的 `querySelectorAll('[data-ai-workspace]')` 会把 shell 一起选中——既给它挂 `.on` 类，又在 render 时给 shell 绑了点击处理器，结果是**点对话主区任意位置都会重跑一遍视图**。第四视图接入后这会变成「点一下就重新拉三条通道」，因此两处选择器都显式限定成 `.ai-workspace-tab[data-ai-workspace]`，并在门禁里禁止裸选择器回归。

**门禁**：`ws:view:check` 15/15、`ai:side:check` 11/11、`aichat:check` 243/243、`ui:tokens` 194/194、`local:first:check` 12/12、`perf:check` 21/21、`app:check` PASS。

**真机回读**（Electron + 隔离 userData，探针 `.tmp/diag-v5d.mjs`）：

| 步骤 | 回读 |
|---|---|
| 打开侧栏（会话视图） | `tabs=["chat*","groups","workspace"]`、聚合区 `display:none`、对话主区可见 |
| 点「工作区」 | `tabs=["chat","groups","workspace*"]`、`wsShown=true`、`mainShown=false` |
| 五桶顺序 | `["groups","library","notes","tasks","outputs"]`，汇总行「资料 12 · 笔记 3 · 任务 2 · 输出 2」 |
| 各桶行数与首行 | 标签组 1（测试组）· 资料 2（论文甲）· 笔记 1（论文甲）· 任务 2（对话甲）· 输出 2（报告甲） |
| 点标签组行 | 折叠组被展开（`collapsed=false`）、激活组内标签（`activeUrl=https://example.com/g`）、视图回落 `chat` |
| 让 `library:list` 返回失败后刷新 | 资料与笔记两桶「读取失败」且计数显示 `—`；**任务 2 / 输出 2 不受影响**，标签组仍正常（零 IPC） |
| 点返回 | 回到会话视图、对话主区恢复、按钮态回到 `chat*` |
| 控制台错误 | 0 条 |

**已知边界**：笔记桶只出「哪篇文献有几条笔记」，不读正文（与 §7.1 的「笔记 deferred」一致，正文仍要点进文献看）；输出桶只列 `source=workbench/doc` 的产物与文档，点开走既有「我的内容」浮层；每桶固定上限 3 行、不做分页；聚合只在切视图时读一次，需手动点 ↻ 刷新。这四条都在 `check-workspace-view.mjs` 里钉住。

### 7.11 V5b/V5c/V5d 打包安装记录（2026-12-15 · 0.1.195）

| 项 | 结果 |
|---|---|
| 安装包 | `release/MiniBrowser-0.1.195-20261215051510-nsis.exe`（150.2 MB） |
| sha256 | `f98bedbc8fbabd96351bd904ceb2e6e432ead4443b2860c24133c54528132f51` |
| 版本来源 | `build.mjs` 自增 buildSeq 194→195，包内 `package.json` 烘成 0.1.195；源码树按设计还原为 0.0.1 |
| 包清单 | 240 个文件 240/240 与源码一致；前置安全门禁 security 14 PASS / 1 WARN（上游 npm 巡检不可达，非代码问题） |
| 静默安装 | `installer.exe /S` 退出码 0，安装目录 `%LOCALAPPDATA%\Programs\omnibox-queryparser` |
| 安装态回读 | `resources/app/electron/version-meta.json` = `0.1.195` / `buildSeq=195`；包内 `package.json` version = 0.1.195 |
| 源码 ↔ 安装态 | `app.js` / `app.css` / `index.html` / `main.mjs` / `preload.cjs` / `version-meta.json` SHA-256 全 SAME；`package.json` DIFF 属预期（打包期临时改版本、源码还原） |
| 安装产物自检 | `installed:check` PASS（零 node_modules、node:sqlite、首启落库与重开回读一致） |
| 启动 | 安装版已启动，4 个 Electron 进程正常 |
| 回滚 | `npm run rollback -- --to 0.1.195`；可回滚 3 个版本（manifest `current=0.1.195`） |

**未做**：`electron/version-meta.json` 已随出包改成 195 但**未提交**，需随下次 commit 一并入库，否则 `update:check` 会报版本漂移；未推送远端。

### 7.4 V5a 实施结论（2026-12-15）

已按上述收窄范围实施，并把对外覆盖率口径修正为「历史/书签/文献 3/4 + AI 工作模式内部复用；笔记明确 deferred」，不宣称 4/4：

- 渲染层 `app.js` 新增历史/书签直筛（零 IPC、书签优先、URL 去重）与网页/文献页签；
- 文献走既有 `library:list({query})`，AI 内部走既有 `aichat:search({scope:'all'})`，两者 450ms 超时兜底、迟回由 `aiSearchSeq` 丢弃；
- `NO_SESSION` / 拒绝 / 异常 / 超时统一空结果，不弹 toast；跨源固定顺序「网页 → 文献 → AI 内部」，不引入跨源评分；
- `main.mjs` 零改动，保持 6075 行；`eval:search:gate` 仍在夜测档，未触碰 `queryParser` 与 scholar SQL；
- 新增 `v5a:search:check`（13 项静态）与 `v5a:ui:check`（10 项真机 UI）并纳入 fast 档，`verify:all:fast` 83/83。

详细见 `MiniBrowser-V5a-跨源搜索实施报告-20261215.md`。
