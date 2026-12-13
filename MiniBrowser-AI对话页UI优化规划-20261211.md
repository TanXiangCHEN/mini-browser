# MiniBrowser · AI 对话页 UI 优化规划（参考 WorkBuddy）

日期：2026-12-11（同日补充 P5 切换动效 / P6 会话栏空间 / P7 文件预览编辑）
性质：**P1–P7 已全部实装**。P1–P5 已打包为 v0.1.157 安装版真机回读通过；P6（用户选 A 浮层抽屉）/ P7（用户选写回原文件，授权碰主进程）已实装并通过真机回读。未提交 / 未推送（安装包见 release/）。
对标：WorkBuddy 公开产品形态（三区布局、克制输入栏、常驻结果区、有方向的切换过渡），不使用内部未公开信息。

> 口径纪律：**看得见的界面 ≠ 已接线 ≠ 用户用得顺**。P1–P6 只动渲染层与样式；P7 经用户明确授权，新增一条受限的主进程写回通道（白名单 / 冲突检测 / 写前备份 / 原子替换），不放宽既有确认闸。

---

## 0. 结论先行

当前 AI 对话页的"能力"已经很满，但**视觉噪音主要来自三处**：底部输入栏 16 个功能按钮一字排开、结果区是折叠抽屉而非常驻、消息流缺少统一的视觉层级。这三点正好对应 WorkBuddy 的三件事——**克制的输入栏、常驻的结果区、清楚的三区层级**。

调整顺序建议：

| 阶段 | 改造 | 目标 | 成本 |
|---|---|---|---|
| **P1** | 输入栏收敛（✅ 已实装 2026-12-11） | 解决"简明"，见效最快、风险最低 | ~1 天 |
| **P2** | 消息流视觉统一（✅ 已实装 2026-12-11） | 解决"美观" | ~1 天 |
| **P3** | 常驻结果区（✅ 已实装 2026-12-11） | 解决"高级 / 像工作台" | ~1–1.5 天 |
| **P4** | 空态 + 设计 token 固化（✅ 已实装 2026-12-11） | 稳定长期一致性 | ~0.5–1 天 |
| **P5** | 页面与栏目切换动效（本次补充） | 解决"硬切"，让层级可读 | ~1 天 |

若只做一半，做 **P1**：它把"一屏 16 个按钮"变成"一屏 4 个按钮"，是观感提升最大的单点。
**P5** 是本次新增的横切项——不改布局，只把现有"硬切"换成有方向的过渡，可与任阶段并行。

---

## 1. 设计目标与可判定标准

"简明 / 美观 / 高级"必须能验收，否则会漂移：

| 词 | 判定标准 |
|---|---|
| **简明** | 输入区常驻按钮 ≤ 4 个；首屏不出现配置表单；任一时刻主区只有一条视觉焦点 |
| **美观** | 气泡 / 思考 / 计划 / 确认 / 引用 / 产物六类元素共用同一套圆角、间距、边框、动效曲线；明暗双主题各自成立 |
| **高级** | 宽屏下对话与结果并置；留白充足（对话区最大宽度受限，不铺满）；强调色克制（橙仍只点亮 AI） |

---

## 2. 现状盘点（基于真实 DOM 核对）

入口：`app.js` 的 `renderAiChatPanel()`（约 20030 行）。结构如下：

```
.ai-shell
├─ aside.ai-history      左栏：会话/项目群切换、云端/本地、搜索、状态筛选、置顶/最近/分组三段
└─ .ai-main              主区
   ├─ .ai-main-head      头部：侧栏开关/副标题/搜索/压缩/清空/全屏（6 项）
   ├─ .ai-conv-bar / .ai-context-line
   ├─ .ai-quick          4 个快捷 chip（总结本页/提取要点/翻译本页/解释概念）
   ├─ .ai-search / .ai-cli-panel / .ai-palette
   ├─ .ai-log            消息流：.rt-bubble / .ai-bubble / .ai-thinking-row / .ai-plan / .ai-confirm
   └─ .ai-inputbar       输入区（7 层叠加）
      ├─ .ai-cfg / .ai-refs / .ai-workspace / .ai-toggles
      ├─ .ai-composer (textarea)
      ├─ .ai-composer-foot  ← 16 个按钮：@ / 本机任务 / 妙招 / 模型pill / 插件 / 扩展 /
      │                        记忆 / 蒸馏 / 定时 / 产物 / 技能 / 专家 / 用量 / 语音 / 暂停 / 发送
      └─ 7 个 .ai-ext-panel 抽屉（扩展/记忆/定时/产物/技能/专家/用量）
```

核对到的事实与问题：

1. **底部按钮过载**：`.ai-composer-foot` 一行 16 个 `.ai-foot-btn`，功能全在但主次不分，是"不简明"的首要来源。
2. **结果区是抽屉**：`.ai-artifact__*`（app.css 9187+）挂在 `.ai-foot-btn.ai-artifact-btn`，点击才展开，不是 WorkBuddy 那种常驻第三栏。
3. **输入区层级过多**：配置表单、引用条、工作空间条、开关 chips、输入框、工具栏、多个抽屉纵向堆叠，首屏信息密度高。
4. **头部功能密集**：6 个操作并排，压缩/清空属于低频操作却常驻。
5. **已有良好地基**：设计 token 阶梯完善（字号/圆角/间距/动效，`app.css` 7–46 行）；明暗双主题齐备（`--brand` 深 `#4da3ff` / 浅 `#0b6cf0`，`--warm` 深 `#ff8a3d` / 浅 `#d96819`）；曜环 `--font-art`、副标题"一个问题，两种答案。"是独占资产，应保留。

---

## 3. WorkBuddy 可借鉴的三件事（不照搬其云端外壳）

| WorkBuddy 做法 | 借鉴方式 | 不借鉴部分 |
|---|---|---|
| 三区：任务列表 / 对话 / 结果 | 左栏 + 主区 + 可停靠右栏 | 云端任务、团队协作 |
| 输入框底部居中、按钮极少 | 收敛输入栏，低频能力进"更多" | 分享到微信/企微/文档库 |
| 结果按产物/网页/文件/变更分区 | 现有 artifact 管道升级为四页签 | 上传云端、公开链接 |

---

## 4. 优化方案

### P1 · 输入栏收敛（对应"简明"，最高优先）

**现状 → 改法**：
- 常驻只留 **@ 引用 / 语音 / 模型 pill / 发送** 4 个；其余 12 个按活跃状态分层收进一个"能力"入口（`⋯ 更多`，带角标显示当前启用的扩展数）。
- `.ai-toggles`（@当前页 / 工作模式 / 联网）从三枚 chip 压进输入栏同一行，用图标 + tooltip，不再单独占一层。
- `.ai-cfg` 配置表单折进模型 pill 的下拉，首屏不再出现表单。
- `.ai-refs` 引用只以轻量 chip 附在输入框上沿，可在设置里关。

**落点**：`app.js` `renderAiChatPanel()` + `app.css` `.ai-composer-foot / .ai-foot-btn / .ai-toggles / .ai-cfg`。**零 IPC、零主进程改动**。

**验收**：常驻按钮 ≤ 4；被折叠能力一键可达且带状态提示；`app:check`、`verify:all:fast` 全绿；真机 DOM 回读按钮计数。

> **✅ 实装说明（2026-12-11）**：常驻只留 `@引用 / 模型 pill / 语音 / 发送`（暂停按钮仅运行时临时出现，不占常驻位）；其余 11 项（本机任务 / 妙招 / ⌘模型配置 / 插件 / 记忆 / 蒸馏 / 定时 / 产物 / 技能 / 专家 / 用量）原样搬进 `#aiFootMore`，**id/class/aria 全部保留**，故按 id 的事件绑定零改动、不丢接线。点「⋯ 更多」展开（带启用角标，跟踪 `.on` 能力数），点其中任一能力后自动收起并让位给对应浮层；打开浮层时 `closeAiSidePanels()` 双保险收起更多面板。角标用 `MutationObserver` 跟踪能力 `.on` 态，无启用项时隐藏。
>
> **克制取舍（如实记录）**：`.ai-toggles`（@当前页 / 工作模式 / 联网）是高频状态开关，不是低频能力，保留独立层不移动；`.ai-cfg` 已有折叠摘要（`dataset.collapsed`，点模型 pill 展开），首屏不再糊整张表单，本轮无需再改；`.ai-refs` 默认 hidden、已是轻量 chip。折叠能力"收起而非删除"，符合工程边界。
>
> **验证**：`ui:tokens:check` 65/65（含 7 条 P1 静态契约，已进主门禁）、`aichat:check` 227/227、`app:check` PASS、`main-line-budget` PASS；`verify:all:fast` 61/62（唯一 FAIL 为既有 `.screenshots/p3-hero-1366x768-veil.png` 命名不一致，与本次改动无关）；**真机 DOM 回读**：常驻可见 5 元素（4 能力 + 更多入口）、更多面板 11 项、展开/点击让位均生效。口径：这是结构与交互回读，非真人体验验证。

---

### P2 · 消息流视觉统一（对应"美观"）

**现状 → 改法**：
- 为六类消息元素建立统一基线：用户气泡右对齐弱底、AI 气泡左对齐白卡 + 细边框 + 极淡阴影；thinking / plan / confirm / cite / artifact 共用同一圆角与间距阶梯。
- 保留"橙只点亮 AI"的克制原则，把当前散落的橙色点缀收敛为**单一强调通道**（思考中光标 / 正在执行的计划项），避免多处同时发光。
- 流式光标、thinking 三点、plan 进度统一使用 `--ease-out` 与 `--dur-*`，避免各写各的。
- 对话区设最大宽度（如 760px）居中，长文不铺满宽屏。

**落点**：`app.css` `.rt-bubble / .ai-bubble / .ai-thinking-* / .ai-plan / .ai-confirm / .ai-cite / .ai-log`。

**验收**：明暗双主题逐项对照；六类元素圆角/间距/动效一致；reduced-motion 下动效关闭；`app:check` 全绿。

> **✅ 实装说明（2026-12-11）**：核对时发现**强调色恰好用反了**——用户气泡被旧覆盖染成橙底（app.css 10222）、引用角标也是橙底，而 AI 思考三点 / 计划当前步却是蓝色 `--accent`。本轮用**末尾覆盖块**（可整块回滚，沿用项目"逐层迁移"哲学）把它对调回来：
> 1. 用户气泡去橙 → 中性弱底 `--chrome-2` + 细边框；
> 2. AI 气泡 → `--elev` 白卡 + 细边框 + 极淡阴影（用 `--text` 混透明，明暗各自成立），方向尾巴圆角保留（气泡身份标识，不强行抹平）；
> 3. 引用角标去橙归蓝 `--brand`（引用是来源信息，属结构，不是 AI 能量）；
> 4. 强调通道归位：橙 `--warm` 只点亮"AI 正在发生"——思考三点 + 计划当前步；
> 5. 微交互 transition 统一 `--dur-1` + `--ease-out`（plan 项 / 回退入口）。
>
> **克制取舍**：thinking 三点是 1.1s 呼吸循环，保留原节奏不套 `--dur-1`；对话区限宽现状已由 `.rt-bubble-main` 的 `min(82%,680px)` 达成，不动时间线布局；确认卡 `.ai-confirm` 的暖色是写操作危险等级语义（非装饰），保留。全部落在 `app.css` 末尾覆盖块 + `check-ui-tokens.mjs` 断言，**零 IPC、未动 app.js**。
>
> **验证**：`ui:tokens:check` **70/70**（新增 5 条 P2 契约，已进主门禁）、`aichat:check` 227/227、`app:check` PASS；`verify:all:fast` 61/62（唯一 FAIL 仍是既有截图命名问题）。**真机 computed-style 回读**（一次性探针，跑完删；注入只读节点验证覆盖命中）：用户气泡中性底 `rgb(23,28,36)`、AI 气泡阴影 `0.06` 透明度、引用角标蓝底蓝字、计划当前步暖色 `rgb(255,138,61)`、transition `0.12s`。口径：这是样式计算值回读，非真人观感验证。

---

### P3 · 常驻结果区（对应"高级"，对标 WorkBuddy 结果区）

**现状 → 改法**：
- 把 `.ai-artifact` 抽屉升级为**可停靠右栏**：宽屏（≥1200px）默认常驻，窄屏仍走抽屉，用户可切换。
- 四页签：**产物 / 变更 / 引用 / 网页**；复用现有 `aichat:artifact-*` 只读门面与 workbench artifact 库，渲染层不指定落盘路径。
- `apply_patch` 的 diff 在"变更"页签逐条确认，拒绝即回退到 quarantine 原状（沿用既有确认闸）。
- 主区与结果栏之间可拖拽调宽，宽度记本地配置。

**落点**：`app.js` 主区结构 + `app.css` 三栏布局；**复用**现有 artifact 数据管道，不改数据层契约。

**验收**：生成文档 → 产物出现在右栏 → 打开/另存为可用；窄屏降级抽屉；`aichat:check`、`verify:all:fast` 全绿。

> **✅ 实装说明（2026-12-11）**：按克制方案落地「可停靠结果区」，纯渲染层、零 IPC、未动 `main.mjs`：
> 1. **布局**：新增 `.ai-result-dock` 作为 `.ai-shell` 第三列；把产物面板节点**整体搬入**（id 不变，所有按 id 的绑定与 P5 墨条/淡入逻辑不受影响）。宽屏全屏 + 主区 `clientWidth ≥ 900px` 时 `data-dock=on`，dock 变 `flex:0 0 clamp(300px,30%,400px)` 第三列、面板 `position:static` 铺满；否则降级为 `position:absolute` 浮层抽屉。
> 2. **宽度口径**：用 **ai-main 自身宽度**而非窗口宽度判定——侧栏模式下窗口再宽主区也仅约 400px，不该挤成两栏。这是与"起始页三模式"一致的主区感知思路。
> 3. **关闭/恢复**：dock 头部 `×` 收起并写偏好 `mini-browser.ai-result-dock.v1=float`；点产物按钮从停靠态切回浮层；偏好支持 `auto / dock / float` 三态持久化。
> 4. **免被误关**：`closeAiSidePanels()` 在停靠态豁免产物面板——它是常驻第三栏，不是浮层，其它浮层开合不得把它 hidden。
> 5. **浮层不遮挡**：浮层态面板 `bottom` 由 JS 动态同步输入栏 `offsetHeight`，不硬编码。
>
> **克制取舍（如实说明）**：规划里的"四页签（产物/变更/引用/网页）"**本轮未做满**——核对数据层后，`aichat:artifact-list` 只有 `report/csv/json/text/note` 五种 kind、source 含 `apply_patch/doc_save/browser/delegate`；"引用"是消息内联角标 `.ai-cite`（无独立 artifact 数据源），"网页"没有专门投影。**为避免编造空页签，保持现有「产物 / 变更」两页签**（对应真实数据）。"拖拽调宽"也未做——改为 CSS `clamp()` 响应宽度，比手写 pointer 拖拽更稳、零事件负担。四页签/拖拽需先补数据层只读接口，列为后续项。
>
> **验证**：`ui:tokens:check` **75/75**（新增 5 条 P3 契约，已进主门禁）、`aichat:check` 227/227、`app:check` PASS、`main-line-budget` 通过；`verify:all:fast` 61/62（唯一 FAIL 是既有截图命名问题）。**真机 DOM 回读**（一次性探针，跑完删）：结构（dock/面板搬迁/关闭按钮/状态函数齐全）；浮层态 `data-dock=off` + flex-basis 0 + 头部隐藏；停靠态 `data-dock=on` + `display:flex` + 第三列 `clamp(300px,30%,400px)` + 面板 `position:static`；关闭按钮写 `float` 偏好并隐藏面板；产物按钮点击绑定未丢。口径：这是 DOM/计算样式回读，非真人观感验证。

---

### P4 · 空态与设计 token 固化（长期一致性）

**现状 → 改法**：
- 空态重设计：品牌语 + 4 个场景胶囊（现有 `.ai-quick` 升级）+ 可选模板卡；曜环降为低对比背景，不抢焦点。
- 新增一组语义 token：`--ai-surface / --ai-line / --ai-bubble-user / --ai-bubble-ai / --ai-accent-soft`，明暗各一套，落在既有主题块，禁止散落硬编码色值。
- 头部把"压缩 / 清空"收进更多菜单，常驻只留侧栏开关 + 副标题 + 搜索 + 全屏。

**落点**：`app.css` 主题块（7444 / 7463 行附近）+ `app.js` 空态模板与 `renderAiChatPanel()`。

**验收**：新增组件只用 `--ai-*` token；明暗双主题各自成立；`verify:all:fast` 全绿。

> **✅ 实装说明（2026-12-11）**：按克制方案落地，纯渲染层、零 IPC、未动 `main.mjs`：
> 1. **token 固化（核心）**：主题块（`:root` + `html[data-theme=light]`）补齐四个语义 token——`--ai-surface`（=`--ai-card-solid`）、`--ai-bubble-user`（=`--chrome-2`）、`--ai-bubble-ai`（=`--elev`）、`--ai-accent-soft`（=`--warm-soft`），明暗各一套、同名同构。P4 覆盖块把 P2 已用的通用变量直引映射为 `--ai-bubble-*` 语义名——**值是同变量别名，视觉零变化**，只是给同一件事一个稳定名字，消除后续漂移。
> 2. **空态收尾**：核对发现历史 P4 块（app.css 11132+）已做 MINI 幽灵字（opacity 0.05 低对比）+ 暖墨迹 + 呼吸 ring + `--font-art` 品牌标题，曜环降对比已完成。本轮只补一行静态品牌副标「一个问题，两种答案 — 本地优先，零上传」（走 `--ai-muted`），**不搬动 `.ai-quick` 四胶囊**——它常驻在消息流上方，是 WorkBuddy 式快捷入口，有消息时仍需可达，搬进空态反而破坏这一点。
> 3. **头部收敛**：压缩 / 清空是低频写操作，收进 `⋯`（`#aiHeadMore`）浮层，常驻 head 只留侧栏开关 + 副标题 + 搜索 + ⋯ + 全屏。两个按钮 **id 原样保留**（`aiChatCompact` / `aiChatClear`），按 id 的事件绑定一行未改；点菜单项自动收起、点外部 / Esc 关闭、与输入栏「更多」互斥、打开其它浮层时 `closeAiSidePanels()` 一并收起。菜单用 P5 的 `ai-pane-fade` 淡入，不引新动效。
>
> **克制取舍（如实说明）**：规划里「可选模板卡」未做——4 个场景胶囊 `.ai-quick` 已是现成的场景入口（总结本页/提取要点/翻译本页/解释概念），再加一层模板卡会与它功能重叠、增加首屏噪音，故保持现状。全程不碰数据层与确认闸。
>
> **验证**：`ui:tokens:check` **82/82**（新增 7 条 P4 契约：四 token 定义/明暗同构/气泡语义映射/头部菜单 id 保留/复用淡入/空态副标/外部关闭，已进主门禁）；`aichat:check` 227/227；`app:check` PASS；`main-line-budget` 通过；`verify:all:fast` 61/62（唯一 FAIL 是既有截图命名问题）。**真机 DOM 回读**（一次性探针，跑完删）：头部菜单 DOM 齐全 + 压缩/清空在菜单内 + 展开播 `ai-pane-fade` + aria 正确 + 点项/Esc 收起；空态副标渲染且色值=`--ai-muted` `rgb(139,151,168)`；用户气泡 `rgb(23,28,36)` / AI 气泡 `rgb(33,41,54)` 与 P2 视觉一致、语义 token 生效。口径：DOM/计算样式回读，非真人观感验证。

---

### P5 · 页面与栏目切换动效（本次新增，横切全局）

> 用户追加需求：页面与各栏目切换效果参考 WorkBuddy。这一项不改布局，只把现在的"硬切"换成有方向的过渡。全部落在渲染层 `app.js` / `app.css`，零 IPC、零主进程改动。

**先说结论：不必从零造轮子。** 仓库里已有一套成熟机制可直接复用：

| 现成资产 | 位置 | 可复用到 |
|---|---|---|
| `start-view-xfade` 交叉淡入（200ms，`--view-xfade` + `--ease-out`） | `app.css` 7633–7648 | 栏目内容切换 |
| `syncModeSwitchInk` 墨条滑动（宽 + translateX） | `app.js` 4640 | 各 tab 的选中指示 |
| `clearPaneInline` 清内联样式兜底 | `app.js` 4675 | 所有动画切换的"清场" |
| `prefers-reduced-motion` 兜底块 | `app.css` 7649+ | 新增动效必须照抄 |

**现状核对（三类切换，问题各不同）**：

1. **起始页三模式**（AI / 浏览 / 工作台）：`applyStartView` 已有交叉淡入 + 墨条滑动，是全仓做得最好的一处 —— P5 的目标是**把这套体验下沉到 AI 面板内部**，不是重做。
2. **AI 面板栏目 tab**（会话↔项目群 `setAiWorkspaceView`、云端↔本地、`ai-search__tab`、`ai-artifact__tab`）：目前只有 `.on` 变色，内容靠 `[hidden]` 硬切，`app.js` 里直接改 class / hidden —— **无过渡、无指示条滑动**。
3. **浮层与侧栏**（7 个 `.ai-ext-panel`、侧栏折叠 `.ai-history.collapsed`）：`.ai-ext-panel` 是 `position:absolute` + `[hidden]` 瞬显瞬隐；侧栏折叠是 `display:none` 硬切（app.css 9755）——**没有进场/退场动画**。

**改法（按 WorkBuddy 的克制动效观感，分三类统一）**：

| 切换类型 | 目标效果 | 时长/曲线 | 落点 |
|---|---|---|---|
| 栏目内容切换（会话/项目群、云端/本地、搜索/产物页签） | 交叉淡入 + 轻微上移（≤6px），复用 `start-view-xfade` 曲线 | `--view-xfade`（200ms） | 新 tab 容器挂 `data-view-pane`，JS 切换时套用现有 `applyStartView` 的 clear→淡入范式 |
| tab 选中指示 | 墨条滑动跟随选中项，复用 `syncModeSwitchInk` 思路 | `--dur-2`（180ms） | `[data-ai-workspace]` / `[data-ai-scope]` / 搜索与产物 tab 统一一条 ink |
| 浮层与侧栏（扩展面板、产物抽屉、侧栏折叠） | 淡入 + 从下/右轻微滑入；侧栏用 `max-width` 过渡替代 `display:none` | `--dur-2` / `--dur-3` | `.ai-ext-panel`、`.ai-history.collapsed`，改用 `opacity + transform` 动画，退场后 `hidden` |

**三条硬约束（否则会复发已踩过的坑）**：
- **清内联**：任何淡出写入的 `opacity:0` 必须在切换完成后清掉（照搬 `clearPaneInline`），否则功能区会整块透明消失——`app.js` 4671–4674 已记录这个真实事故。
- **reduced-motion**：新增的每一处动画都要有 `@media (prefers-reduced-motion: reduce)` 兜底，且用 `!important` 覆盖全局 `duration:0.001ms`，避免被钉在起始帧看不到内容。
- **验证手法**：后台窗口 CSS transition 不推进，验证位移须注入 `*{transition:none!important}` 后读 `getBoundingClientRect()`，不要靠等待动画。

**验收**：四类栏目切换各有淡入且无残留透明；墨条跟随选中项；reduced-motion 下内容全部可见；`app:check`、`verify:all:fast` 全绿；真机 DOM 回读切换后无 `opacity:0` 残留。

---

### P6 · 会话栏占用对话空间（✅ 已实装 · 用户选 A 浮层抽屉）

**用户反馈**：图1 左侧会话栏（会话/项目群 + 云端/本地 + 搜索 + 列表）横向占地太大；图2 聊天区里它仍占着对话空间，希望"聊天框不出现这个栏"。

**根因（核对后，不是宽度单点问题）**：
1. `.ai-history` 基础样式 `flex: 0 0 248px`（app.css 8546），全屏 `display:flex`（8555）——248px 是常驻硬占宽。
2. **全屏态故意禁止收起**：`setAiChatFullscreen(true)` 强制 `side.classList.remove('collapsed')`（app.js 16532-16537）；`aiSideFold` 点击时全屏直接 `toast` 拒绝、不折叠（20386-20393）；CSS `body.ai-chat-fullscreen .ai-history__fold { display:none }`（5590）。三条一起把"收起"入口堵死。
3. 从主页发问走 `enterAiChatFullscreen()`（16551）也强制展开侧栏。
4. 已有折叠态 `.ai-shell:has(.ai-history.collapsed) .ai-history { display:none }`（9766）+ `.ai-side-toggle` 展开入口（9840），但只在**非全屏**可用。

**方案（用户已选 A，已实装）**：

| 档 | 改法 | 代价 | 效果 |
|---|---|---|---|
| **A（推荐）浮层抽屉** | 全屏态允许折叠：删掉 3 处强制展开/拒绝，折叠后侧栏 `position:absolute` 浮层覆盖、不占布局宽，点 ☰ 滑出、选中会话后自动收起 | 中（要改 3 处强制逻辑 + 折叠用 absolute 而非 display:none） | 真正"不占对话空间"，符合用户诉求 |
| **B 允许折叠 + 收窄** | 全屏态放开折叠（同 A 前三处），宽度 248px → 200px，折叠仍 `display:none` | 小（纯渲染层，沿用现成 collapsed 机制） | 用户手动收起后对话区变宽；默认仍占 200px |
| **C 仅收窄** | 只把 248px → 200px，保持全屏强制常驻 | 最小（1 行 CSS） | 缓解但未解决"聊天框不出现" |

**硬约束**：
- 折叠态当前是 `display:none` 硬切（9766），浮层化要改 `position:absolute` + 层级，须确认不遮挡消息流/结果区（P3 dock）。
- 全屏强制展开是**有意产品决策**（注释写"侧栏是工作区的一部分，收起会让上半区像被遮挡"），放开前需用户确认能接受改变。
- 三处强制逻辑必须一并改，只改一处会被其它路径重新展开。
- 所有新增过渡照 P5 补 reduced-motion 兜底。
- 改动落在 `app.js`/`app.css` 渲染层；A 档不碰 IPC、不碰 `main.mjs`。

**实装**：进全屏默认 `collapsed`；☰ 展开时额外加 `drawer`（`position:absolute` + 遮罩），选中会话 / 点遮罩 / 点 ‹ 都会收起；三处强制展开逻辑（含主页发问入口）已移除，退出全屏时清 `drawer` 标记但保留用户收起选择。

**验收结果**：`ui:tokens:check` 91/91（含 5 条 P6 契约）、`aichat:check` 229/229、`app:check` PASS；真机 DOM 回读 **11/11 ALL PASS**：折叠与展开两种状态下 `.ai-main` 宽度均等于 `.ai-shell`（1238px，无残留空列），抽屉为 `position:absolute`、遮罩 `display:block`、栏内收起入口可见，选中会话与点遮罩都自动收起。口径为 DOM/计算样式回读，非真人观感。

---

### P7 · 文件预览与编辑（✅ 已实装 · 用户选写回原文件）

**用户诉求**：增加文件预览功能，在适当位置打开并展示文件，文件可编辑。

**现状（核对后）**：
1. 已有预览：`previewAiArtifact(id)`（app.js 18052）→ `<pre id="aiArtifactPreview">`，走 `aichat:artifact-preview` IPC，**只读文本摘要**（limit 4000 字符）；二进制产物只给文本摘要 + "另存文件 / 打开文件夹"。
2. 已有只读文件通道：`aichat:local-read`（96KB 截断、敏感串筛查、路径白名单，用户必须 @ 选过）——是"喂给模型"设计，不适合做编辑器。
3. 已有写通道：`aichat:doc-export`（写指定路径）、`aichat:artifact-save-file`（另存对话框）——都是"另存为新路径"，**没有写回原文件/原产物的通道**。
4. 无 `contenteditable` / textarea 编辑器；产物数据无 `sourcePath`（产物 ≠ 直接映射某个本地文件）。
5. P3 结果区（`.ai-result-dock`）已是天然常驻展示位——"适当位置"首选复用它，不必新造容器。

**方案（用户已选完整写回，已实装）**：

**第一步 · 预览增强 + 只读编辑视图（纯渲染层，零 IPC）**
- 复用 P3 结果区：产物行点"预览"→ 在 dock 内展开预览区（现 `<pre>` 升级为带语法高亮的只读视图，仍走现成 artifact-preview 数据）。
- 本地引用文件（@ 选过的）在引用 chip 上点"预览"→ 走 `aichat:local-read` 只读展示。
- 二进制产物：文本摘要 + 醒目的"另存文件打开"入口（已有）。
- 位置：宽屏 dock 右栏；窄屏降级浮层抽屉（沿用 P3）。

**第二步 · 可编辑 + 保存（需新 IPC，必须拍板）**
- 轻量可编辑：在第一步预览区加 `<textarea>`/contenteditable 编辑态，**保存走现有 `aichat:doc-export` 另存为**（用户选路径），零新 IPC、零主进程改动——但**不覆盖原文件**，语义是"另存副本"。
- 完整写回（重）：新增 `aichat:file-write` IPC（白名单路径校验 + 原子写 + 写前备份 + 敏感串筛查 + 走 uiHandler 信任校验），支持"编辑后保存回原文件"。**要碰 `electron/aichat/` 与 preload，且要补门禁**——与 P1–P6 的"零主进程"原则不同，需明确授权才做。

**硬约束与风险**：
- 写回本机文件是高风险能力：必须限用户已 @ 选中的白名单路径、写前备份、原子替换，防止误写系统文件/丢数据。
- 产物是可版本化的内部记录（v1/v2…），"编辑产物"与"编辑本地文件"是两件事，不要混为一谈——建议第一步只做"另存副本"。
- 96KB 截断的 local-read 内容若直接回写会截断原文——**写回不能用它当数据源**，需独立读取全文本的通道（新 IPC）。
- 所有新 UI 走 `--ai-*` token + P5 淡入 + reduced-motion 兜底。

**实装**：
- 渲染层：已 @ 选中的单个本地文件在引用胶囊上出现「预览」；结果区（P3 dock / 浮层）内展开 `.ai-file-view`，只读 `<pre>` → 「编辑」切换 `<textarea>` → 「保存回原文件」（弹确认）→ 写后自动重读刷新 digest；「取消编辑」丢弃草稿，未保存时关闭再确认。
- 主进程：`electron/aichat/local-files.mjs` 新增 `aichat:local-read-full`（**不复用 96 KB 截断通道**）与 `aichat:local-write`；四道闸为白名单、符号链接/编码/大小、读时 SHA-256 冲突检测、备份（`userData/aichat/backups/*.bak`）+ 临时文件原子替换；敏感串先返回 `SENSITIVE`，需渲染层二次确认才带 `allowSensitive` 重试。`main.mjs` 零改动，preload 仅加两个方法。
- 顺带修正：该模块 handler 统一做 `(event, arg)` / `(arg)` 签名归一——真实 `registerUiHandler` 会把 ipc event 当首参透传，归一后 @ 引用与写回在真机和自检里拿到同一个 `{ path }` 形状（`check-aichat.mjs` 229/229 仍通过）。

**验收结果**：`ui:tokens:check` 91/91（含 4 条 P7 契约）、`aichat:check` 229/229（含 2 条 P7 用例：180 KB 全文本不截断、越权拒绝、冲突检测、备份内容正确、敏感二次确认、二进制拒绝）；真机 DOM 回读 **11/11 ALL PASS**：预览正文长度与源文件一致（45000 字）、编辑态出现保存按钮且标「未保存」、写回后文件含验证行且备份 1 份、回到只读态。口径为 DOM/落盘回读，非真人观感。

---

## 5. 分阶段路线与依赖关系

```
P1 输入栏收敛  ─┐
                ├─→ P2 消息流视觉统一 ─→ P3 常驻结果区 ─→ P4 token 固化 ✅ 五阶段全部收官
（✅ 已实装）   ┘        （✅ 已实装）          （✅ 已实装）      （✅ 已实装）

P5 切换动效（横切 ✅ 已实装）：复用起始页现成机制，与 P1–P4 并行收官，
                     未引任何新动效库。

P6 会话栏空间（✅ A 浮层抽屉已实装）：全屏默认收起，☰ 唤出 absolute 浮层，选中会话/点遮罩自动收起；对话区横向始终占满。
P7 文件预览编辑（✅ 完整写回已实装）：结果区预览 + 可编辑 + 写回原文件，用户已授权新增写回通道（实命名 `aichat:local-write`），
                      含白名单 / 冲突检测 / 写前备份 / 原子替换。
```

- P1 可单独上线，不依赖其他阶段，建议先做。
- P3 是最像 WorkBuddy 的一步，但依赖 P2 建立的视觉层级，不宜抢跑。
- P4 可与 P1/P2 并行梳理，最后统一收口。
- P5 是横切增强，复用已有 `start-view-xfade` / `syncModeSwitchInk`，不新增动效体系；建议先做栏目淡入，指示条随 P3 页签一起收口。

---

## 6. 工程边界与通用验收

**必须遵守**：
- 不往 `main.mjs` 加行（P1–P6 全落在渲染层与样式；P7 只扩既有 `local-files.mjs` 模块与 preload，仍满足零加行）。
- 不放宽确认闸、不新增任意命令执行入口；被折叠的能力只是"收起"，不是"删除"。P7 写回必须经用户弹窗确认，敏感串还要二次确认。
- 不引入新 UI 框架 / 重型库；复用现有 token 阶梯。
- 每次改动进 `verify:all:fast`。

**任一阶段完成需同时满足**：
1. `verify:all:fast`、`app:check`、`aichat:check` 全绿；`node scripts/main-line-budget.mjs` 通过。
2. 真机 DOM 回读（check-p4-ui 或等效）核对按钮计数 / 页签 / 结果栏显隐。
3. 明暗双主题截图对照；focus-visible / aria-label 无回归。
4. 口径诚实：DOM 回读写"结构验证"，不写成"真人体验验证"。

---

## 7. 拍板记录（1–7 项均已确认）

1. **常驻结果区（P3）**：宽屏下默认常驻右栏会不会挤压对话区？是否接受"用户可关闭、窄屏降级抽屉"？
2. **输入栏收敛（P1）**：12 个低频能力收进"更多"后会多一次点击，是否接受？（这是"简明"的必要代价）
3. **默认主题**：AI 页是否要固定浅色为主（更接近 WorkBuddy），还是保持当前跟随系统双主题？
4. **本轮范围**：只做 P1，还是 P1→P2→P3→P4 全做？建议先 P1 验证观感。
5. **P5 切换动效**：是否接受"复用起始页现有淡入/墨条机制、不引入新动效库"的克制方案？墨条是否要覆盖搜索/产物页签（多一处改动）？
6. **P6 会话栏** → 已拍板 **A 浮层抽屉**：接受改变"全屏侧栏是工作区一部分"的既有产品决策，全屏改为默认收起、按需浮层；已实装并真机回读通过。
7. **P7 文件预览/编辑** → 已拍板 **② 写回原文件**：用户明确授权触碰主进程；采用独立全文本通道 + `aichat:local-write`，备份与冲突检测齐全；已实装并真机回读通过。
8. **P8 工作过程可查看**（2026-12-11 新增，用户拍板）：思考范围选 **轨迹 + 推理摘要**（存元数据 + 脱敏推理摘要，不存正文/查询词/密钥）；查看入口 **气泡就地展开 + 结果区「过程」页签都要**；历史范围 **只记新任务**（改动后的新轮次才有记录）。

---

## 9. P8 · 工作过程可查看（2026-12-11 实装）

**目标**：对标 WorkBuddy「点开一次任务，看到它当时怎么想、调了哪些工具、产出了什么」。补齐此前缺口——最终回答有落盘，但计划 / 工具轨迹 / 推理只在当时闪现、不落盘，切走即不可回看。

**数据链路（主进程，新建域模块 `electron/aichat/process-log.mjs`，`main.mjs` 零改动）**：
- 按 `convId/turnId` 存一条工作记录：`{计划步骤, 每次工具调用的名字/轮次/耗时/成功码/结果字数/目标指纹, 推理摘要, 产物 id, 回答字数, 文件变更数, 状态}`。
- 隐私沿用 S9 口径：不存正文、查询词、命令原文、URL query、文件正文、API Key；推理只存脱敏后前 240 字，命中密钥样式整段丢弃；落盘 mode 0o600，每对话最多 60 轮、每轮最多 40 步。
- 事件聚合在 `wire.mjs` 的 `aggregateProcess()`：`user` 开新记录 → `plan`/`reasoning`/`tool_trace`/`artifact` 累积 → `done`/`error`/`abort` 落盘并失效。给 `tool_trace`、`error` 补了 `turnId`。
- 只读通道 `aichat:process-list`（走 `uiHandler` 信任校验），preload 暴露 `aiChatProcessList`；删对话联动清理。

**推理采集（P8-B）**：`client.mjs` 新增 `reasoningDeltaOf`（兼容 `delta.reasoning_content` / `delta.reasoning` / `message.reasoning_content`），流式与整块两路都采；`session.mjs` 用 `collectReasoning` 聚合并即时脱敏、限长 240 字，`done` 前补发尾部；非推理模型无该字段，行为完全不变。

**UI（渲染层）**：
- 每条 AI 回答气泡操作栏加「⌁ 查看工作过程」：点击就地展开时间线（计划 → 执行轨迹 → 推理摘要 → 本次产物），产物按钮跳结果区。
- 结果区 dock 加「产物 / 过程」页签：过程页签按当前任务列出每轮卡片；与产物面板同 dock 内二选一，不影响 P3 停靠/浮层逻辑。
- `done`/`rollback`/切会话后过程缓存失效；复用 P5 淡入 + `--ai-*` token + reduced-motion 兜底。

**验收**：`aichat:check` 231/231（新增 2 项 P8：静态契约 + 纯模块实测）；`ui:tokens:check` 97/97（新增 6 项 P8 契约）；`app:check` PASS、`main-line-budget` PASS；`verify:all:fast` 61/62（唯一 FAIL 仍是既有截图命名，与 P8 无关）。
**真机回读**：新增探针 `scripts/check-p8-ui.mjs` / `scripts/p8-ui-child.mjs`，源码态与打包产物各跑一遍 **9/9 ALL PASS**（页签节点与双向切换、过程时间线渲染、气泡就地展开/收起、降效兜底；证据 `release/p8-ui-evidence/`）。口径=DOM/computed-style 回读，非真人点击或真实模型链路。
**交付**：v0.1.159 安装版 `release/MiniBrowser-0.1.159-20261211123532-nsis.exe`（150.1 MB，sha256 `45401f1973e3183d971a58e0ea86185d7064b7516c38832d686c29f0fac37abf`，未签名）；应再次打包要求重出 **v0.1.160** `release/MiniBrowser-0.1.160-20261211123941-nsis.exe`（150.1 MB，sha256 `53f1bd749f59ce44c04367e768282782ed92307608c277874b5f78cdaf6bd971`，包清单 225/225 一致），已静默安装升级本机（buildSeq=160），安装目录 `app.js` 哈希 `ef2bb700…4504` 与解包产物一致、`process-log.mjs` 随包。未提交、未推送。

## 8.5. W 系列 · 看全工作过程 + 文档直达（2026-12-11 晚，用户反馈"距离 WorkBuddy 差很远、无法看全工作过程、生成文档应直接发给我"）

**根因**：P8 只落盘了元数据骨架（工具名/耗时/成功码/字数/目标指纹），推理只留 240 字摘要——正文从来没落盘，UI 再美化也只能显示骨架。文档导出只 toast "已保存 xxx"，没有送到用户手上。

**拍板**：工作过程=和 WorkBuddy 一样看全（放开正文落盘）；文档交付=结果区预览 + 打开按钮。

### W1 · 正文落盘但不进事件流
- `session.mjs`：`emitTrace` 的 `tool_trace` **继续只带元数据**（S9 事件流隐私契约与 eval EVID 哨兵保持不变）；正文改走独立的 `process_detail` 内部事件，带 `seq` 序号，经 `safeProcessText` 脱敏 + 限长（参数 2000 / 结果 6000 字），命中密钥样式整段 `[已脱敏]`。推理上限 240 → 8000 字。
- `wire.mjs`：`aggregateProcess` 用 `_seq` 把正文回填到对应 step；`onEvent` 对 `process_detail` **只落盘、绝不透传渲染层**（正文不进 UI 的 IPC 通道）。`process-log.mjs` steps 增加 `argText`/`resultText`，推理上限 8000，仍 0o600 + 容量上限 + 白名单落盘。
- **关键取舍**：没有为过门禁改 eval 基线、也没拆隐私网——正文走主进程私有旁路，事件流哨兵继续有效。`eval:chat:gate` 恢复全绿。

### W2 · 时间线展示完整正文
- 每步工具行加「展开详情」按钮，展开后显示 `参数` / `返回` 两个 `<pre>`（限高 220px 可滚动）；推理 > 240 字显示「展开全部思考」可切全文。走 `--ai-*` token + reduced-motion。

### W3 · 文档直达
- 主进程新增 `aichat:artifact-open`（`shell.openPath`，包在 `uiHandler` 信任校验里，只传 artifactId，路径不出渲染层）；preload `aiArtifactOpen`；产物项新增「打开」按钮。
- docgen 的 `onSaved` 给产物 source 加格式后缀（`doc_export:md|docx|pdf|xlsx|pptx`），修复"文档本体已登记但 UI 判定不到二进制、用户拿不到文件"的真实缺陷；`aiBinaryArtifact` 识别全格式。
- 文档生成后 artifact 事件自动切到结果区产物页签 + 展开该文档预览。

**验收**：`aichat:check` 233/233、`ui:tokens:check` 102/102、`app:check` PASS、`main-line-budget` PASS、`eval:chat:gate` 全绿；`verify:all:fast` 61/62（唯一 FAIL 既有截图命名，无关）。
**真机回读**：新增探针 `scripts/check-w-ui.mjs` / `w-ui-child.mjs`，源码态与打包产物各 **7/7 ALL PASS**（步骤详情展开、思考全文展开、打开按钮渲染与通道调用、导出自动预览；证据 `release/w-ui-evidence/`）。口径=DOM/computed-style 回读，非真人点击或真实模型链路。
**交付**：v0.1.161 安装版 `release/MiniBrowser-0.1.161-20261211133136-nsis.exe`（150.1 MB，sha256 `32b104b08e76f10b261ba36538f6ff4aabe46dbf51491446842cc5a2cf6a497e`，包清单 225/225 一致，未签名），已静默安装升级本机（buildSeq=161），安装目录 `app.js` 哈希 `34f000e9…2a59` 与解包产物一致。未提交、未推送。

## 8. 证据来源

**本机源码**：`app.js` 的 `renderAiChatPanel()`（约 20030 行）、`applyStartView` / `clearPaneInline`（4666–4684）、`syncModeSwitchInk`（4640）、`setAiWorkspaceView`（21718）；`app.css` 的 token 块（7–46）、主题块（7444 / 7463）、`start-view-xfade` 与 reduced-motion（7633–7654）、`.ai-artifact__*`（9187+）、`.ai-ext-panel`（9168）、`.ai-history.collapsed`（9755）、`.ai-composer-foot`（9962+）、`.rt-bubble`（5244+）；既有 `MiniBrowser-AI工作模式对标WorkBuddy差距与完善规划-20261210.md`（能力层，本规划是其 UI 层的延续）。

**WorkBuddy**：官方公开文档与产品公开形态（Overview / Create-Task / Results）。

*P1–P8 已全部实装并通过门禁。P1–P5 已打包为 v0.1.157 安装版真机回读通过；P6 / P7 按用户拍板实装后另出 v0.1.158 安装版（`release/MiniBrowser-0.1.158-20261211081256-nsis.exe`，150.1 MB，sha256 `e5d47fec608eaa1964d62b6967aa9973cdde560d706ecd4445fad862e6bfd8f9`，未签名），源码态与打包产物真机回读均 **11/11 ALL PASS**（证据 `release/p6p7-ui-evidence/`）。P8 工作过程可查看已按用户拍板实装，通过静态门禁与真机回读（源码态 + 打包产物各 9/9），已打包为 v0.1.159、并按要求重出 v0.1.160 安装版升级本机。`verify:all:fast` 61/62，唯一 FAIL 是既有截图命名不一致（`.screenshots/p3-hero-1366x768-veil.png`），与本次改动无关。未提交、未推送。*
