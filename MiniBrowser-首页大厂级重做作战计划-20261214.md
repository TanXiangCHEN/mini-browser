# Mini Browser 首页大厂级重做 · 作战计划

> 日期：2026-12-14
> 定位：回应《Mini Browser 主页优化方案》与用户裁定「就是要当大厂产品做」
> 口径：**不是推倒重来，是在有约束的成熟工程上做产品级分层演进**
> 现状基线：安装版 0.1.180，`electron/main.mjs` 行数棘轮上限 6157（当前约 6060）

---

## 0. 结论先行

那份方案的方向判断（统一入口、意图路由、本地优先可验证、工作区系统）是对的，但它是按「从零设计一款产品」写的。**Mini Browser 已经是 0.1.180 的成熟工程，方案里一大半「建议新增」的能力其实已经实装并被门禁锁住。** 大厂做法不是重写，而是：

1. **先盘点已实装能力**（本文第 1 节），凡是已有的，只做「表层暴露 / 体验对齐」，绝不重造；
2. **只补真缺口**（本文第 2 节），其中最高价值的是「统一智能输入框 + 意图可见」；
3. **按五阶段推进**（本文第 3 节），每阶段独立可验收、可回滚、不撞工程红线；
4. **全程守契约**（本文第 4 节）：域模块优先、main.mjs 一行接线、行数棘轮不破、隐私红线不碰。

如果只能做一件事，做 **S1 的统一智能输入框**——它恰好是方案自己挑的「最重要改动」，也是本项目「内核已有、表皮没暴露」的典型。

---

## 1. 现状基线盘点（已实装能力地图 · 避免重造轮子）

以下均为本次只读核对确认的事实，不是印象：

| 方案里的「建议」 | 项目现状 | 结论 |
|---|---|---|
| 统一意图路由器 | `src/queryParser.ts` 已有 `scoreIntents` 五键打分（`navigate`/`search`/`local`/`command`/`siteSearch`）+ `论文:`/`scholar:` 前缀最长匹配；编译产物在 `electron/omni/engine.js`（`parseQuery`/`scoreIntents`） | **内核已有**，但未暴露 IPC，渲染层拿不到 → 只做暴露层 |
| 本地优先 / 隐私可验证 | 首屏已有「本地优先 · 零上传」；独立隐私防护面板（标准/强化/隔离三档 + 拦截计数）；`assertOutbound` 在任何 fetch 前抛；域名+载荷双白名单；审计只记归因 | **基本已有** → 复用面板，补「数据流向」视图即可 |
| 学术研究四步工作流 | S 线已实装：四步综述模板、文献库、三级锚点 `pN-bM-sK`、术语表、知网伴随（只读用户已打开页，不抓站） | **已实装** → 不动后端，只优化入口文案 |
| 自动化分层 / 可控 | C 线已实装：planner/reviewer/executor 三层、五层硬闸、驳回回写、经验蒸馏、操作预算 | **已实装** → 只做「普通模式/专业模式」的展示分层 |
| 工作区 / 数据分层 | 多套 store 已分域：`manager/sqlite-store`、`aichat/conv-store`、`automation/store`、`memory/store`、`scholar/store`、`roundtable/sqlite`、`creed/workspace-store` | **已分域** → 「数据分四库」不必重建，做归口说明即可 |
| 组件化设计系统 | UI token 体系已成：蓝 `--brand*`、橙 `--warm*`、`--ai-ink/-2/-3`、`--ai-surface-1/2/3`、`--ai-measure`；L1–L8 视觉升级已落地；`ui:tokens:check` 门禁锁色值/圆角/字号收敛 | **已建立** → 新组件复用 token，不引新体系 |
| 动效可降级 | `liquid-start.js` 起始页唯一 climax 版、零 rAF；AI 首屏八批零 rAF；全站兼容 `prefers-reduced-motion` | **部分已有** → 补一个显式开关即可 |
| 首页模式切换 | `#startPage` 三视图（AI 模式/浏览模式/工作台），`data-start-view` + `mini-browser.start-view.v1` 持久化 | **已有但命名偏技术** → 做显示别名，不动内部 ID |

**结论：真正从零新建的，只有「意图识别结果暴露到渲染层」这一条链路。其余都是暴露 / 对齐 / 文案层。**

---

## 2. 差距分析（真缺口，按价值排序）

### 缺口 A（最高）：统一智能输入框的「意图可见」
- 事实：起始页 `#startInput` 旁有 `#startKind` 角标，但 `syncKind()` 只做三分类（引擎 / 关键词搜索 / 直达网址），靠 `parseEnginePrefix` + `normalizeInput` 两个轻量函数；**完全没调用 `scoreIntents`**。
- 事实：意图内核 `parseQuery`/`scoreIntents` 在 `electron/omni/engine.js`，但 `electron/omni/` 下无 wire 域模块，未注册 IPC；`preload.cjs` 只暴露了 `suggestQuery`（联网建议，非本地意图）。
- 要补：新建只读 IPC，把本地意图五键分数暴露给角标；输入时实时显示「检测到：任务/研究/问答/搜索/打开」+ 预计动作，提交时按意图路由。

### 缺口 B（中）：最近访问 → 最近工作
- 事实：`state.history` 只有 `{url,title,time}`；`/最近访问` 列表信息密度低。
- 要补：补页面类型、来源标签、是否属于某任务、能否继续；复用现有 `state.history`，不改数据结构，只加展示字段来源。

### 缺口 C（中）：模式命名的用户化
- 事实：三视图内部 ID 是 `ai`/`browse`/`workbench`，牵连 IPC / 面板 ID / 门禁断言 / 自检脚本。
- 要补：仅改**显示文案**（AI 助手 / 浏览 / 工作区）与副标，内部 ID 一律不动。

### 缺口 D（低）：动效显式开关
- 事实：已有 `prefers-reduced-motion` 兜底，但无用户可控开关。
- 要补：设置里加「动效：完整 / 精简 / 关闭」，落 localStorage，起始页与 AI 首屏读取。

---

## 3. 五阶段作战图

> 每阶段：**目标 → 用户可感变化 → 文件清单 → 关键改动 → 验收口径 → 风险/回滚**。
> 阶段之间串行推进，每阶段结束跑全门禁 + 真机探针 + 打包安装，确认绿了再进下一阶段。

### S1 · 统一智能输入框 + 意图可见（最高优先）

**目标**：让首页 3 秒可懂——输入任何内容，实时看到 Mini Browser 把它识别成什么、将要做什么。

**用户可感变化**：
- placeholder 由「搜索，或输入网址」变为「搜索网页、打开网址、询问问题，或描述一个任务……」
- 输入时角标从「关键词搜索 / 直达地址」升级为「检测到：研究任务 → 打开网页 → 提取内容 → 生成报告」的意图预览条
- 提交按意图路由：网址→打开、关键词→搜索、问题→AI、论文主题→学术、任务→自动化

**文件清单**：
- 新建 `electron/omni/intent-wire.mjs`（域模块，零 electron 依赖的纯函数包装 + `ipcMain.handle` 注册，`assertTrustedSender`）
- `electron/omni/intent-wire.d.mts`（类型声明，可选）
- `electron/main.mjs`：**一行**接线 `setupIntentWire()`（同行塞入现有调用，行数棘轮不破）
- `electron/preload.cjs`：暴露 `intentDetect: (input) => ipcRenderer.invoke('intent:detect', { input })`
- `app.js`：`syncKind()` 升级为异步意图预览（保留原三分类作 IPC 失败回退）；提交路由按 `intent` 分派
- `index.html`：placeholder 文案
- `app.css`：意图预览条样式（复用 `--ai-ink-*`/`--ai-surface-*`/`--brand-soft`，无新 token）
- `scripts/check-intent-wire.mjs`（新域模块自检）+ `scripts/check-app.mjs`（接线断言）
- `scripts/check-ui-tokens.mjs`（预览条样式契约）

**关键改动**：
1. `intent-wire.mjs` 从 `electron/omni/engine.js` 取 `parseQuery`/`scoreIntents`，纯函数输出 `{intent, scores, directives, label, steps}`，不改引擎一行
2. 角标预览做**防抖**（输入 120ms 后请求），IPC 失败静默回退到原 `syncKind()` 三分类——**离线零请求承诺不破**（这是本地 IPC，不是联网）
3. 提交路由复用现有 `handleScholarCommand` / `navigateActiveUrl`，新增问题→AI、任务→自动化的分支，二者已有后端

**验收口径**：
- `node scripts/check-intent-wire.mjs` 自检全绿；`app:check` / `ui:tokens:check` / `verify:all:fast` 全绿（唯一历史红灯截图命名问题除外）
- `main-line-budget` 通过（main.mjs 行数不增或仅 +1）
- 真机探针：输入「C语言是什么」→ 角标显示问答意图；输入「总结这几页生成报告」→ 显示任务意图 + 步骤；输入网址→直达；断网状态全部正常（证明零联网）
- 打包安装 0.1.181，`package:hash` / `update:check` / `installed:*` 全过

**风险/回滚**：IPC 是新通道，失败有回退；`main.mjs` 仅一行接线，回滚删一行即可；预览条是新增 DOM，不动旧结构。

---

### S2 · 最近工作 + 模式命名用户化

**目标**：首页从「站点列表」升级为「工作入口」，模式名从技术词变用户词。

**用户可感变化**：
- 「最近访问」卡片显示页面类型、来源标签、任务归属、「继续上次」
- 模式切换显示「AI 助手 / 浏览 / 工作区」，副标说明各自用途

**文件清单**：`app.js`（最近工作渲染 + 显示别名映射）、`app.css`（卡片层级）、`scripts/check-ui-tokens.mjs`、`scripts/check-app.mjs`

**关键改动**：显示别名用映射表（`ai→AI 助手` 等），**只改 `textContent`，dataset/ID 全不动**；最近工作字段从现有 `state.history` + 任务 store 只读拼装

**验收口径**：`app:check` / `ui:tokens:check` 全绿；真机确认切换模式后持久化 key 不变、IPC 不报错；最近工作卡片字段正确

**风险/回滚**：纯展示层，回滚即还原渲染函数；无数据迁移。

---

### S3 · 隐私数据流向视图（补齐方案第八章）

**目标**：把「本地优先」从宣传语变成可点开验证的面板。

**用户可感变化**：隐私面板新增「本次数据流向下表」——本地处理 / 联网仅搜索词 / 未处理（密码支付）三栏；复用现有面板入口，不新建。

**文件清单**：`app.js`（隐私面板内加一块）、`app.css`、`scripts/check-privacy*.mjs`（如已有则可挂断言）

**关键改动**：数据来自现有隐私状态与审计归因（只记归因、不记正文）；**绝不新增任何 fetch**，`assertOutbound` 红线不动

**验收口径**：隐私面板自检全绿；真机确认面板只读、零联网；`verify:all:fast` 隐私相关项全过

**风险/回滚**：只读视图，无写盘；不动安全闸门。

---

### S4 · 动效开关 + 效率/品牌双态

**目标**：动效服务于效率，不压过核心操作。

**用户可感变化**：设置里「动效：完整/精简/关闭」；频繁使用后首页可切到精简态（更少装饰、更大搜索框）——**但切换由用户手动或显式引导，不搞自动频率猜测**

**文件清单**：`app.js`（设置项 + localStorage `mini-browser.motion.v1`）、`app.css`（精简态样式）、`liquid-start.js`（读取开关，已有 reduced-motion 兜底可扩展）、`scripts/check-ui-tokens.mjs`

**关键改动**：开关落 localStorage，改动效前先读；精简态 DOM 用 class 切换，不重建粒子场

**验收口径**：真机验证三档切换生效、reduced-motion 兜底仍在；零 rAF 约束不破（开关只控制是否初始化，不引入逐帧循环）

**风险/回滚**：新增可选项，默认「完整」= 现状；回滚只需移除读取点。

---

### S5 · 工作区系统深化（方案第二阶段，最大工程）

**目标**：标签页分组 + 任务工作区 + 跨页上下文，把「工作区」做成真实产品能力。

**文件清单**：新建 `electron/workspace/` 域模块（沿用现有 `creed/workspace-store` 与多 store 分域惯例）、`app.js`、`app.css`、新自检脚本 + 真机探针

**关键改动**：**复用现有 `creed/workspace-store.mjs` 的目录隔离与多套 store**，不新建数据库；新增的只是「工作区聚合视图」与跨页上下文读取

**验收口径**：域模块零 electron 依赖自检；真机验证跨页上下文只读、不越权；`verify:all:fast` 全绿

**风险/回滚**：这是五阶段里唯一接近「大改」的一阶，放最后做，前四阶稳定后再启动；每步保留回滚点。

---

## 4. 工程契约红线（全程不可破）

1. **主进程行数棘轮**：`electron/main.mjs` 上限 6157（当前约 6060），新逻辑一律拆域模块；每阶段接线只允许同行塞入，不新增独立行。
2. **域模块零 electron 依赖**：新域模块（`intent-wire` / `workspace`）用依赖注入，像 `electron/scholar/*.mjs` 一样可独立自检。
3. **IPC 安全**：所有新 `ipcMain.handle` 必须 `assertTrustedSender`；内容视图不暴露新 API。
4. **隐私红线**：本地优先零请求承诺——意图识别走本地 IPC，不是联网；`assertOutbound` 在任何 fetch 前抛；不新增任何外发。
5. **UI token 收敛**：新样式只用既有 token，`ui:tokens:check` 锁色值/圆角/字号；不引新动效库。
6. **gated 交付**：每阶段跑 `verify:all:fast` + 对应真机探针 + 打包安装 + `package:hash`/`update:check`/`installed:*`，全绿才进下一阶段。
7. **local-first 一致性**：未登录全功能可用是卖点，任何新能力不得引入登录依赖。

---

## 5. 验收总表（节奏）

| 阶段 | 版本 | 门禁 | 真机探针 | 打包 |
|---|---|---|---|---|
| S1 统一输入框 | 0.1.181 | intent-wire + app + ui:tokens + verify:all:fast | 意图识别探针（含断网） | NSIS + 三项校验 |
| S2 最近工作 + 命名 | 0.1.18x | app + ui:tokens | 展示层探针 | NSIS + 三项校验 |
| S3 隐私流向 | 0.1.18x | 隐私自检 | 只读零联网探针 | NSIS + 三项校验 |
| S4 动效开关 | 0.1.18x | ui:tokens | 三档切换探针 | NSIS + 三项校验 |
| S5 工作区深化 | 0.1.18x | 域模块自检 + verify:all:fast | 工作区探针 | NSIS + 三项校验 |

> 已知历史红灯：`.screenshots/p3-hero-1366x768-veil.png` 截图命名问题（L6 版本即在，与本次无关），每阶段 `verify:all:fast` 会显示 61+/62，属既有噪声。

---

## 6. 现在的状态

- 本文是**计划文档**，本轮不改任何代码。
- 已核对的现状事实写进第 1、2 节，可直接照着干，不需要再探测。
- 待用户拍板从哪一阶段开工。**建议从 S1 起**——它是方案自己挑的最高价值改动，也最能验证「大厂级重做」是否真的改善首页理解速度。
