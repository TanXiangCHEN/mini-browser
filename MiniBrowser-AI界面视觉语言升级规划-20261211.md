# MiniBrowser · AI 界面视觉语言升级规划

日期：2026-12-11
方向：**视觉语言升级**（用户已从四个方向中拍板选择此项）
性质：**规划，未实施**。P1–P8 / W1–W3 已收官（记录见 `MiniBrowser-AI对话页UI优化规划-20261211.md`），本规划是下一轮，聚焦"观感"而非"能力"。
对标：WorkBuddy 公开产品形态的**视觉语言**（表面分层、排版节奏、焦点克制），不照搬云端外壳、不用内部未公开信息。
版本基线：当前安装版 v0.1.161（buildSeq=161）。

> 口径纪律：本文所有"现状"来自本机真实代码核对（`app.css` 14090 行 / `app.js` 24547 行 / 现有真机证据），不是印象。
> 每一阶段的验收写"DOM / 计算样式回读"，**不等于真人观感验证**——观感最终要以安装版真机人工看一眼为准。

---

## 0. 结论先行

前面 P1–P8 / W1–W3 把"能力摆出来了"：结果区、工作过程、文档直达、文件写回、会话抽屉都做完了。但你说"距离 WorkBuddy 差很远"——我核对后判断，**差的不是功能，是视觉语言**。

三个可验证的事实：

1. **token 是"尺度齐全、语义靠别名"**：字号/圆角/间距/动效阶梯完整（`app.css` 7–37），但颜色语义 token 全是别名映射（`--ai-surface = --ai-card-solid`、`--ai-bubble-user = --chrome-2`…），没有一套独立的 AI 视觉语言。"高级感"缺少可复用的规范载体。
2. **样式架构在累积债务**：`app.css` 已 14090 行，P1–P8/W 每期都在末尾追加"可整块回滚的覆盖块"。同一个元素的样式散落在多处、靠优先级后盖前。新组件越多，一致性越难维持——这是"越优化越不像"的结构性根因。
3. **排版节奏不统一**：正文行高散落 1.5 / 1.6 / 1.65 / 1.7 / 1.75 多档，气泡正文只有 **12px**（真机回读实测，见第 1.5 节），起始页副标题和空态副标是两句几乎相同的话。观感的"整齐度"从这里漏掉。
   - **⚠️ 回读后修正**：初稿曾推断"气泡 82% 宽屏会铺满"，真机实测**证伪**——`.rt-bubble-main` 实际是 `min(82%, 680px)`，全屏 1238px 主区下气泡封顶 680px，并不会铺满。此项从差距清单移除，L3 的改法随之调整。

**本轮的做法（克制）**：不重写 14090 行 CSS，不删任何旧覆盖块。建立**一套视觉语言规范（token + 规则）+ 一个统一收敛层**，覆盖在最末；旧块保留可回滚，新组件照规范拼，不再抄旧组件。

---

## 1. 现状核对（真实代码）

| 维度 | 真实状态 | 位置 | 问题 |
|---|---|---|---|
| 尺度 token | 字号 11/12/13/14/15/19px、圆角 6/8/12/16/pill、间距 4 基准、动效 120/180/280ms + 统一曲线 | `app.css:7–37` | 齐全，**无需重造** |
| 颜色语义 token | `--ai-surface/-bubble-user/-bubble-ai/-accent-soft` 均为既有变量别名，明暗各一套 | `app.css:7458–7486` | 只有命名，没有"明度分层 / 焦点层级"语义 |
| 品牌资产 | 冷蓝 `--brand` 结构交互色、橙 `--warm` 只点亮 AI、`--font-art` 宋体曜环、副标"一个问题，两种答案。" | `app.css:7441–7464`、`app.js:4921` | 是独占资产，**必须保留**，不推翻 |
| 应用起始页 | `ai-hero` + 曜环 + 副标，另有 `liquid-start.js`（零 rAF 主动画） | `app.js:4921` | 已有 climax，本轮只做**对齐**不重做 |
| AI 对话空态 | `.ai-empty` + 曜环 + 标题"此刻，问我任何事" + 副标 + hint 按钮；被三处覆盖块反复改（5941 / 10267 / 11173 / 13761） | `app.js:17067–17072`、`app.css` 多处 | 起始页与空态副标重复、覆盖块堆叠 |
| 消息流 | `.rt-bubble-main { max-width: min(82%, 680px) }`（覆盖块）；`.rt-bubble` 正文 12px / 行高 1.6 | `app.css:5290–5336` | 正文 12px 偏小、行高多档；**行宽已有 680px 上限，不是问题**（回读证伪） |
| 结果区 | `.ai-result-dock` 停靠/浮层两态；页签「产物 / 过程」 | `app.css:13658+`、`app.js:20864` | 结构已定，只做**表面层级**升级 |
| 样式架构 | 14090 行，逐期末尾覆盖块 | 全文件 | 一致性靠优先级堆叠，不可持续 |

---

## 1.5 真机回读基线（2026-12-11 · 实施前取证）

用户要求"先拿空态和对话气泡回读，看差距在哪"。已用一次性 Electron 探针（跑完即删）采集真实计算样式，证据：`release/l-ui-evidence/baseline.json`。口径：**DOM / computed-style 回读，非真人观感**。采样窗口 1440×900，明暗双主题各一份，另加全屏宽屏态。

**空态（`.ai-empty`）实测**：

| 指标 | 暗色 | 浅色 | 判读 |
|---|---|---|---|
| 标题"此刻，问我任何事" | 宋体 19px / 500 / 字距 2.28px / 行高 30.4px | 同 | 品牌资产，保留 |
| 副标 | 12px 灰 `rgb(139,151,168)`，文案"一个问题，两种答案 — 本地优先，零上传" | 12px `rgb(95,107,124)`，同文案 | **与起始页 `.ai-hero__sub`"一个问题，两种答案。"重复**（`heroSub` 字段已证实）→ L2 成立 |
| 曜环双层 | 蓝 `rgba(77,163,255,.34)` + 橙 `rgba(255,138,61,.34)`，56px | 蓝 `rgba(11,108,240,.26)` + 橙 `rgba(217,104,25,.26)` | 低对比背景已到位，不重做 |

**对话气泡实测**：

| 指标 | 实测值 | 判读 |
|---|---|---|
| 气泡正文 | **12px** / 行高 19.2px / 字重 400（明暗同） | **偏小**——这是"阅读感"最可疑点，L3 从"限宽"改为"字号 + 行高" |
| `.rt-bubble-main` max-width | `min(82%, 680px)` | 全屏 1238px 主区下长文本气泡 = **680px 封顶**，宽度合理，**原假设证伪** |
| 用户气泡 | 暗 `rgb(23,28,36)` / 浅纯白；圆角 `12px 6px 12px 12px`；padding 8px 11px | 中性弱底，P2 去橙已生效 |
| AI 气泡 | 暗 `rgb(33,41,54)` / 浅纯白；圆角 `6px 12px 12px`；`0.06` 极淡阴影 | 方向与阴影符合设计 |
| 消息间距 | `row-gap: 10px` | 偏紧，可纳入 L3 节奏统一 |
| 侧栏态消息区宽度 | 399px（非全屏）；全屏态 1238px | 侧栏态本就窄，不把它当"铺满"证据 |

**回读结论（据此调整本规划）**：
1. ✅ **L2 副标重复实锤** —— 起始页与空态确为两句近似文案，按计划归一。
2. ❌ **L3 原方案"限宽 720px"作废** —— 气泡已封顶 680px、不铺满，改限宽毫无意义；L3 改为**正文 12px→14px + 行高归一 + 消息间距**。
3. ⚠️ **L1 的 `--ai-measure: 720px` 需改** —— 与真机 680px 冲突，改为把既有 `min(82%, 680px)` 收进 token（值不变、观感零变化），不引入 720px 新宽度。
4. 📌 **阴影 / 圆角 / 弱底已到位** —— P2 的克制成果确认有效，L4 不推翻，只做表面明度分层与焦点收敛。

> 诚实声明：以上只证明"计算样式是什么"，不证明"观感差在哪"。12px 是否真的偏小、副标统一后是否更好，仍需安装版真机人工看一眼定夺。

---

## 2. 什么是"视觉语言"，以及怎么判定"像了"

**视觉语言 = 一套名词 + 一套组合规则**，让"好看"变成可复述、可验收的东西：
新做一个组件时，照规范拼即可，不用去旧代码里抄某一处的写法。

分四层，每层都要有可判定标准：

| 层 | 名词（落到 token） | 可判定标准 |
|---|---|---|
| **A 色彩语义** | `--ai-ink` 主文字 / `--ai-ink-2` 次文字 / `--ai-ink-3` 弱文字；`--ai-line` 结构线；`--brand` 交互、`--warm` AI 能量 | 任一新增文本只用这三级之一；整屏橙点 ≤ 1 处（AI 正在发生时） |
| **B 表面层级** | `--ai-surface-0` 底 / `-1` 卡 / `-2` 抬升卡；阴影只给抬升层 | 层级靠**背景明度**区分，不靠"处处画边框"；明暗双主题各自成立 |
| **C 排版节奏** | 正文行高 1.65、标题 1.25、meta 1.4；行宽上限 `--ai-measure`；段间距走 `--sp-*` | 同类文本行高一致；宽屏正文不铺满、有留白 |
| **D 焦点与动效** | 一屏一个焦点；复用 `--view-xfade` / `ai-pane-fade`；reduced-motion 兜底 | 任一屏能指出"焦点在哪"；无新增动效库、无残留透明 |

> 关键取舍：**不推翻既有品牌准则**（蓝=结构、橙=AI、宋体曜环、副标语）。视觉语言升级是给它们一个规范载体，不是换风格。

---

## 3. 分阶段方案

四阶段按顺序推进，L1 是地基、L2 见效最快、L3 解决"整齐度"、L4 解决"高级感"。每阶段独立可回滚、独立验收。

```
L1 视觉语言底座 ─→ L2 起始页与空态 ─→ L3 消息流排版节奏 ─→ L4 表面层级与焦点
（token 规范）      （第一眼观感）       （整齐度）             （高级感）
  地基               最快见效            最影响"差很远"         收口
```

### L1 · 视觉语言底座（token 规范）

**现状 → 改法**：
- 在既有主题块（`:root` / `html[data-theme=light]`，`app.css:7441–7487`）补齐**四级语义 token**，明暗各一套：
  - 文字三级：`--ai-ink`（主）/ `--ai-ink-2`（次）/ `--ai-ink-3`（弱），映射到既有 `text / text-2 / text-3` 与 `--ai-muted`，不新造色值。
  - 表面三级：`--ai-surface-0`（面板底）/ `-1`（卡）/ `-2`（抬升卡），映射到既有 `--ai-card-2 / --ai-card / --elev`。
  - 行宽：`--ai-measure: min(82%, 680px)`，**沿用真机既有值**（回读证实已封顶 680px），只把硬编码收进 token，观感零变化。
  - 阴影：`--ai-shadow-1`（极淡，抬升层专用），复用 P2 已用的 `color-mix(in srgb, var(--text) 6%, transparent)`。
- **不改任何现有元素的观感**：本阶段只定义 + 在规范文档里写明用法，值是同变量别名，视觉零变化（沿用 P4 "只命名不改视觉"的成功做法）。

**落点**：`app.css` 主题块 + `scripts/check-ui-tokens.mjs` 新增契约断言。
**验收**：明暗各套同名同构、6–8 条静态契约进主门禁；真机计算样式确认新 token 可读、`app:check` / `ui:tokens:check` 全绿。
**克制取舍**：不删除、不重命名任何旧 token（如 `--ai-surface`），新旧共存，收敛引用放在 L4。

---

### L2 · 起始页与空态（第一眼观感）

**现状 → 改法**：
- **统一副标口径**：起始页 `ai-hero` 副标"一个问题，两种答案。"与空态副标"一个问题，两种答案 — 本地优先，零上传"重复。保留**一句主口径**（推荐起始页原句），空态副标改为**补充信息**（定位语"本地优先 · 零上传"），用 `--ai-ink-3` 弱显示，不抢主标。
- **空态收敛为单一焦点**：标题"此刻，问我任何事"是主标；曜环降为低对比背景（既有 `::before/::after` 已做，核对不叠加）；hint 按钮弱化为一行引导，不再与标题争视觉重量。
- **三处覆盖块归一**：把 `app.css` 5941 / 10267 / 11173 / 13761 四处的 `.ai-empty` 覆盖整理进**一个末尾 L2 块**（旧块保留但被覆盖，可整块回滚），消除"改空态要找四处"的隐患。
- **场景胶囊对齐**：`.ai-quick` 四胶囊与空态之间有消息时/无消息时的显隐关系，统一走 P5 `ai-pane-fade`，不新增动效。

**落点**：`app.js` 空态模板（`17067–17072`）、`app.css` 末尾 L2 覆盖块 + `check-ui-tokens.mjs`。
**验收**：起始页与空态主副标不重复；空态焦点唯一（DOM 回读：`--font-art` 标题 + 弱副标 + 低对比背景）；四胶囊任一态可达且无残留透明；`liquid-start.js` 不被触碰。
**克制取舍**：**不重做起始页主动画**（`liquid-start.js` 零 rAF 的 climax 是既有最优解），只做文字口径与层级对齐。

---

### L3 · 消息流排版节奏（回读后重定：字号 + 行高 + 间距）

> **⚠️ 回读修正**：初稿把"宽屏铺满"当首要问题，真机证伪（气泡已 `min(82%,680px)` 封顶 680px）。真正量到的差距是**正文仅 12px** 与**行高多档**。本阶段据此重定，不再改行宽。

**现状 → 改法**：
- **正文 12px → 14px**：真机实测用户/AI 气泡正文均为 12px（行高 19.2px），在 680px 宽的阅读区里偏小。用末尾覆盖块把 `.rt-bubble` 正文提到 `--fs-base`（14px），这是"阅读感"最直接的提升。
- **行高归一**：正文统一 1.65（14px→23.1px）；标题/meta 各自 1.25 / 1.4。同类文本一个值，不逐处改旧行。
- **段间距**：消息间距实测 `row-gap: 10px` 偏紧，统一走 `--sp-3/--sp-4`（12/16px），流式回答内部段落间距对齐，避免"挤成一块"。
- **字重层级**：正文常规、小标题 600；避免 `font-weight: 700` 造成的"吵"。

**落点**：`app.css` 末尾 L3 覆盖块 + `check-ui-tokens.mjs`；`app.js` 不动；行宽沿用既有 680px（L1 收进 token，不改值）。
**验收**：计算样式回读——气泡正文 14px / 行高 ≈23px；消息间距 12–16px；同类文本行高一致；reduced-motion 无异常；`app:check` 全绿。
**克制取舍**：不改消息语义结构、不改气泡方向尾巴、不改 P2 已确立的"橙只点亮 AI"配色；**不改已合理的 680px 行宽**。**不改数据库与事件流**。

---

### L4 · 表面层级与焦点（高级感收口）

**现状 → 改法**：
- **明度分层替代边框堆叠**：结果区 dock / AI 气泡 / 确认卡统一用 B 层 token（surface-0/1/2 + 阴影只给 -2），去掉重复的细边框；明暗双主题各自成立。
- **焦点唯一化核对**：逐屏检查"橙点 ≤ 1"，把当前可能同时发光的点（思考三点 / 计划当前步 / AI 徽标）收敛为**同一时刻只亮一个**，其余降为 `--ai-ink-3`。
- **引用收敛**：把仍散落引用通用变量（`--chrome-2` / `--elev`）的 AI 区样式，统一改为 L1 的 `--ai-*` 语义名（**值不变、观感零变化**，只是消除漂移源）。
- **reduced-motion 与清内联复核**：L1–L4 所有新增 `opacity` 动画按 P5 铁律补兜底，确认无 `opacity:0` 残留。

**落点**：`app.css` 末尾 L4 覆盖块 + `check-ui-tokens.mjs` + `scripts/check-l-ui.mjs`（真机 DOM 探针）。
**验收**：明暗双主题逐屏对照；表面层级读数为三档明度、阴影只在抬升层；`verify:all:fast` 全绿（除既有截图命名 FAIL）；真机 DOM 回读 8–12 项 ALL PASS。
**克制取舍**：**不做样式架构大重写**（那是另一个方向，风险高）；本轮"收敛"只做到"新语言统一覆盖 + 旧块保留"，为后续真正的架构收敛留路，不引爆回归。

---

## 4. 工程边界与通用验收

**必须遵守**（沿用既有契约）：
- `main.mjs` **零加行**（`main-line-budget` 上限 6157，当前 6060）。L1–L4 全落在 `app.css` + 渲染层模板 + token 自检，**零 IPC、零主进程改动**。
- 不引入新 UI 框架 / 动效库；复用 `--ai-*` token、`--view-xfade` / `ai-pane-fade`、reduced-motion 兜底。
- 不放宽任何确认闸；不碰数据层、事件流、隐私网。
- 每阶段改动进 `verify:all:fast`；`verify:all:fast` 当前 61/62，唯一 FAIL 是既有截图命名（`.screenshots/p3-hero-1366x768-veil.png`），与本轮无关，不顺手改。

**任一阶段完成需同时满足**：
1. `ui:tokens:check`、`app:check`、`aichat:check` 全绿；`node scripts/main-line-budget.mjs` 通过。
2. 真机 DOM / 计算样式回读（新增 `check-l-ui.mjs` 或等效）核对关键指标。
3. 明暗双主题对照；focus-visible / aria-label 无回归。
4. 口径诚实：回读写"结构 / 样式回读"，不写成"真人体验验证"。

---

## 5. 拍板点（实施前需确认）

1. **本轮范围**：四阶段全做（L1→L4），还是先做 L2 + L3（最快见效的两项）验证观感？建议先 L1→L3，L4 视观感再定。
2. **副标统一口径**：起始页保留"一个问题，两种答案。"，空态副标改"本地优先 · 零上传"——是否接受？（涉及你已确立的品牌资产）
3. **正文字号**（回读后改题）：气泡正文实测 12px，拟提到 14px、行高归一到 1.65——是否接受？（行宽已是 680px 封顶，不再改；原"720px 行宽"方案已因回读证伪作废）
4. **橙点收敛**：同一时刻只允许一个橙点（AI 正在发生时）——是否接受？（会略减弱多任务并行时的视觉反馈）

---

## 6. 证据来源与口径

**本机源码**：`app.css` token 块（7–37）、主题与语义 token（7441–7487）、`.rt-bubble-main`（5290）、`.rt-bubble`（5325）、`.ai-empty`（5941 / 10267 / 11173 / 13761）、P3 dock（13658+）、P5 动效与 reduced-motion（13507–13552）；`app.js` `renderAiChatPanel()`（20713+）、起始页副标（4921）、空态模板（17067–17072）。
**真机回读证据**：`release/l-ui-evidence/baseline.json`（实施前，一次性探针，明暗双主题 + 全屏宽屏态，跑完即删）、`release/l-ui-evidence/after.json`（实施后验收）。
**WorkBuddy**：官方公开文档与产品公开形态。
**既有规划**：`MiniBrowser-AI对话页UI优化规划-20261211.md`（P1–P8 / W1–W3 已实装记录）。

---

## 7. L1–L3 实施记录（2026-12-11 · ✅ 已实装并通过门禁与真机回读）

**改动文件**（仅渲染层 + 自检，零 IPC、零主进程改动）：
- `app.css`：主题块补 L1 语义 token 明暗两套；末尾追加 L2 空态单一焦点块、L3 排版节奏块（旧覆盖块原样保留，可整块回滚）。
- `app.js`：空态副标由"一个问题，两种答案 — 本地优先，零上传"改为"本地优先 · 零上传"（`renderAiChatLog()` 空态模板）。
- `scripts/check-ui-tokens.mjs`：新增 L1/L2/L3 静态契约断言；`package.json`：新增 `l:ui:check` script。
- 新增常驻探针：`scripts/check-l-ui.mjs` + `scripts/l-ui-child.mjs`（与 P6/P7/P8/W 探针同级，独立复跑，不进 verify:all:fast 基线）。

**实施中的真实发现**：项目只有 `--text` / `--muted` 两个文字色变量，`--text-2` / `--text-3` 从未定义却被部分旧代码引用（悬空变量，非本轮引入）。L1 的文字三级因此把 `--ai-ink-2` 映射到 `--muted`、`--ai-ink-3` 用 `color-mix` 从 `--muted` 再降一档（明暗自适应），不映射到不存在的变量。悬空变量的历史遗留**未在本轮清理**，另记待办。

**验收结果**：
- `ui:tokens:check` **121/121**（新增 19 条 L1/L2/L3 契约）、`aichat:check` **233/233**、`app:check` PASS、`main-line-budget` PASS、`eval:chat:gate` 全绿。
- `verify:all:fast` **61/62**，唯一 FAIL 是既有截图命名（`.screenshots/p3-hero-1366x768-veil.png`），与 L 系列无关（实施前后一致）。
- **真机回读** `npm run l:ui:check` **11/11 ALL PASS**（证据 `release/l-ui-evidence/after.json`）：L1 八个语义 token 真机全部解析出值、`--ai-measure = min(82%, 680px)`；L2 空态副标为定位语、起始页主标语保持、无重复；L3 气泡正文 **12px→14px**、行高 **19.2px→23.1px**、消息间距 **10px→12px**、全屏宽屏仍封顶 **680px**（未引入 720px）。口径：DOM / computed-style 回读，非真人点击或观感验证。

**打包安装版验证（2026-12-11 22:00，用户"打包验证一下，装好给我看"）**：
- 产物 `release/MiniBrowser-0.1.162-20261211135738-nsis.exe`，150.1 MB，sha256 `66f34c45150ee228425381605674b4e8de46dc53c826224aa7c16fffbf3555d0`，未签名（本机自用取舍，分发需 OV 证书），buildSeq=162，已发 latest.json + 版本标记。
- 打包前同盘归档旧 `release/win-unpacked` → `release/.old/win-unpacked-20261211215656`（零删除）。构建安全门禁 14 PASS / 1 WARN（Electron 45.3.2 落后 45.7.0，不升级）；`package:hash` 15 PASS / 2 WARN、包清单 225/225 与源码一致；`update:check` 9/9 全绿。
- **打包产物真机回读 11/11 ALL PASS**：`npm run l:ui:check release/win-unpacked/resources/app`，L1 八 token 解析 / L2 副标定位语 / L3 字号行高间距 / 全屏封顶 680px 全数到位；证据源码态存 `release/l-ui-evidence/after-source.json`、打包态存 `after-packed.json`。
- **静默安装**（NSIS `/S` 返回码 0）：安装目录 `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser`；app.js 哈希 `74e166f4…27a541f`、app.css 哈希 `ecdb27b9…f28`，与解包产物逐字节一致；`installed:check` / `installed:desktop` / `installed:mcp` 三项全 PASS。
- 安装版已启动（4 进程），供人工看观感。启动日志中 cache move 拒绝访问 / extra certs 加载失败均为非致命噪音。
- **未提交 / 未推送**：`electron/version-meta.json` buildSeq=162 随包更新但未 commit，需随源码一并提交。L4（表面层级与焦点）本轮未做，按规划留待观感确认后再定。

---

## 8. L5 交付文档卡片 + 产物登记根因修复（2026-12-11 22:10 · ✅ 已实装并通过门禁与真机回读）

**用户反馈**：截图里 AI 回答（"至此四份文档已成体系……"）下方没有交付文档。

**根因（逐环验证，非 UI 呈现问题）**：
1. `electron/main.mjs:4834` 传 `artifacts: () => wbArtifacts`，但 `wbArtifacts` 是 `setupWorkbench()` 返回的 `{artifacts, trace, review}` 包装对象；
2. `electron/aichat/artifact-bridge.mjs` 的 `zone()` 检查 `typeof value.add === 'function'`，包装对象无 `.add` → 返回 null；
3. 每次 `doc_save` 的产物登记都返回 `ARTIFACT_UNAVAILABLE` 被静默吞掉：产物索引当日 0 条新记录、`aichat/file-artifacts.json` 从未生成、过程日志 `artifactIds` 全空；
4. UI 的交付卡片 / 产物面板都从这张空表取数 → 下方看起来是空的。
   - 反证：用 `createArtifactZone` 独立装配直接调 `record()` 成功，证明桥接层这一行是唯一断点。
   - 历史 W3 探针 7/7 过但没发现，因它只回读渲染层 DOM/事件，未走真实 `doc_save → 登记` 全链路。

**修复（最小、可回滚）**：
- `electron/main.mjs`：`artifacts: () => wbArtifacts?.artifacts`（解包层级，**零增删行**，行数棘轮安全）。
- `scripts/check-aichat.mjs`：断言同步 + 新增根因回归断言（禁止再传包装对象）。
- `app.css` 末尾 L5 块：`.ai-deliverables` / `.ai-deliverable` 卡片样式，全走既有 token。
- `app.js`：
  - `syncLastAiMark()` 给最后一条 AI 回答打稳定标记（`kind==='ai'`、排除 streamEntry/空文本），解决增量追加时双份卡片；
  - `renderAiDeliverables()` 异步拉 `aichat:artifact-list`，渲染文件名 + 「打开」「预览」按钮，直接复用 `openArtifactFile()` / `revealExportedDocument()`；
  - `buildAiAnswerExtras()` / `renderAiChatLog()` / `pushAiChatEntry()` 三处接线刷新；
  - artifact 事件判断从只认 `doc_export` 扩展为 `doc_save | doc_export` 都自动送结果区预览。
- `scripts/check-ui-tokens.mjs`：W3 断言放宽匹配新写法 + 新增 4 条 L5 契约。
- 新增常态化探针 `scripts/check-l5-ui.mjs` + `l5-ui-child.mjs`，npm script `l5:ui:check`。

**验收结果**：
- `ui:tokens:check` **125/125**、`aichat:check` **233/233**、`app:check` PASS、`main-line-budget` PASS、`eval:chat:gate` 全绿；`verify:all:fast` 60/62（FAIL 为既有截图命名 + ui:tokens 在断言同步前的瞬时态，同步后单跑 125/125）。
- **主进程修复链路验证**：按运行时一致的 `() => wbArtifacts?.artifacts` 装配，`record()` 成功、`list()` 取回 1 条（探针产物已清理）。
- **真机回读** `npm run l5:ui:check` **7/7 ALL PASS**（证据 `release/l5-ui-evidence/after.json`）：卡片只挂最后一条 AI 回答、两条产物名显示、打开/预览按钮齐全、点预览切结果区、doc_save 事件自动预览全通。口径：DOM/点击后状态回读，非真人观感。

**边界与待办**：
- 修复只让**新生成**的文档登记；历史这几轮已写盘但未登记的文档（如 `D:/四级/*.docx`）不会自动补登。补登需扫描用户目录写产物区，涉及碰用户文件，默认不做、待用户决定。
- L4（表面层级与橙点唯一化）仍未做，按规划留待观感确认。

**打包安装（2026-12-11 22:49，用户反馈"下面无交付文档"后的修复版）**：
- 产物 `release/MiniBrowser-0.1.163-20261211144713-nsis.exe`，150.1 MB，sha256 `a9a85b9f79155ddc4f7c505875c5b304f523975632ae575a5401ce5dfb6aa6e8`，未签名，buildSeq=163。
- 打包前关 4 个旧实例 + 同盘归档 win-unpacked → `release/.old/win-unpacked-20261211224607`（零删除）。安全门禁 14 PASS/1 WARN（Electron 45.3.2 落后 45.7.0，不升级）；`package:hash` 15 PASS/2 WARN、225/225 一致；`update:check` 9/9。
- **打包产物 L5 回读 7/7 ALL PASS**（源码态 + 打包态证据 `release/l5-ui-evidence/after-packed.json`）。
- 静默安装 `/S` 返回 0；安装目录 app.js `54c700d0…9b3ab9c0` / app.css `13b83f97…de099` 与解包逐字节一致。安装版已启动 4 进程供人工验证：让 AI 新生成一份文档，回答下方应出现「打开/预览」卡片。
- **未提交 / 未推送**，buildSeq=163 待 commit。

---

## 9. L6 结果区富文本预览（2026-12-12 · ✅ 已实装 + 门禁 + 真机 7/7）

**用户诉求**：「优化预览页面，参考 WorkBuddy，不只是 UI 层」——拍板范围为**结果区产物预览**、深度为**主进程富预览接口**。

**差距根因（逻辑层，非 UI）**：产物预览链路 `artifactBridge.preview → artifacts.preview` 只回 `content.slice(0, 8000)` 纯文本（UI 只传 4000），渲染层塞进 `<pre>`；docx/pdf/xlsx 只有文本摘要。没有 markdown 解析，改 CSS 无用。

**修复（新逻辑全在域模块，main.mjs 零改动）**：
- 新增 `electron/roundtable/rich-preview.mjs`：零依赖纯函数，markdown→白名单安全 HTML。先 escape 后生成标签，只产 h1-h6/p/ul/ol/li/table/pre/code/blockquote/strong/em/a/hr/br；链接仅 http/https 且带 `rel=noopener noreferrer`；禁 script/iframe/style/事件属性；上限 128KB。
- `electron/roundtable/artifacts.mjs`（+2 行 import）：`preview()` 保留原 `content/truncated` 给旧调用方，新增 `html`（全文渲染）+ `full` + `fullLength` + `htmlTruncated`，解除 4000 字截断；bridge 透传、IPC/preload 签名不变。
- `app.js`：`aiRichPreviewMode` 记忆每个产物的富文本/原文模式；`previewAiArtifact()` 重写为富文本阅读视图（`.ai-rich__head` 标题+原文切换+打开原文件、`.ai-rich__doc` 富文本、`.ai-rich__raw` 原文、`.ai-rich__tip` 二进制提示）；预览容器 `<pre>`→`<div>`。
- **修复真实 bug**：`aiBinaryArtifact()` 原先只认 `doc_save:(xlsx|pptx)`，裸 `doc_save`（docx/pdf/md 的真实 source）被判普通文本、富预览拿空 html 渲染空白。改为裸 `doc_save` 算「有原文件入口」，仅 xlsx/pptx 走纯摘要（`plainOnly`）——docx/md 现在富文本 + 打开入口两者兼得。
- `app.css` 末尾 L6 块：标题/表格/代码块/列表/引用分层排版，全走既有 token，可整块回滚。

**验收**：
- `aichat:check` **236/236**（新增 3 条 L6 断言：markdown 渲染 / 安全转义 / 接线 + main 零改动 + 裸 doc_save 回归）；`ui:tokens:check` **128/128**（新增 3 条 L6 排版契约）；`app:check` PASS；`main-line-budget` PASS（main.mjs 零增行）；`eval:chat:gate` 全绿（产物正文下发未破坏隐私哨兵）；`verify:all:fast` 61/62（唯一 FAIL 为既有截图命名问题，与本次无关）。
- 真机 `npm run l6:ui:check` **7/7 ALL PASS**（证据 `release/l6-ui-evidence/after.json`）：富文本 DOM（h1/表格/代码块/列表/粗体）、原文切换、全文 8722 字不再截断、xlsx 二进制摘要+打开入口。口径：DOM/点击后状态回读，非真人观感。
- 新增常态化探针 `scripts/check-l6-ui.mjs` + `l6-ui-child.mjs`，npm script `l6:ui:check`。

**边界**：富文本只覆盖 AI 产物实际会产出的 markdown 语法（非完整 CommonMark）；xlsx/pptx 仍只有文本摘要（需打开原文件看真表）；docgen 的 docx/pdf 正文是 markdown 原文，富预览渲染的是这份正文摘要，完整排版需点「打开原文件」。

**打包安装（2026-12-12 12:08，富预览版）**：
- 产物 `release/MiniBrowser-0.1.164-20261212040712-nsis.exe`，150.1 MB，sha256 `564fcc48e75c19e83cda2ffb4749945e50b19d6748e0602a1a876f9ef8b6c38f`，未签名（本机自用），buildSeq=164。包清单 226/226（比上版多 1 = 新增 rich-preview.mjs）。
- 打包前同盘归档 win-unpacked → `release/.old/win-unpacked-20261212120635`（零删除）。安全门禁 14 PASS/1 WARN（Electron 45.3.2 落后 45.7.0，不升级）；`package:hash` 15 PASS/2 WARN；`update:check` 9/9。
- **打包产物 L6 回读 7/7 ALL PASS**（源码态 + 打包态证据 `release/l6-ui-evidence/after-packed.json`）。
- 静默安装 `/S` 返回 0；安装目录 app.js `ba423847…0672` / app.css `10ffab6e…231b` / rich-preview.mjs `05829e14…5c1` 与解包逐字节一致；`installed:check` / `installed:desktop` / `installed:mcp` 三项全 PASS。安装版已启动 4 进程供人工验证。
- **未提交 / 未推送**，buildSeq=164 待 commit。

---

## 10. L7 产物预览浮层 · 可拖拽 / 缩放 / 记忆（2026-12-12 · ✅ 已实装 + 门禁 + 真机 15/15）

**用户诉求**：「窗口位置和大小也参考 WorkBuddy，重做」——先确认对象为**产物预览浮层**（非主应用窗口），再拍板形态为**可拖拽 + 缩放记忆**（三选一里最重的一档）。

**差距根因**：L6 的富文本渲染内容是好的，但预览是**内嵌在结果区里的小块**（`#aiArtifactPreview`，普通态 `max-height:200px` / 富预览 `58vh`），不是独立浮层；无位置、无大小、无记忆，和 WorkBuddy 点开文档那种「悬浮大窗」差一个形态层。

**重做方案（克制度：复用为主，不重写渲染、不碰主进程）**：
- **独立浮层容器**：`index.html` 新增 `#aiPreviewRoot > #aiPreviewWin`（bar / body / resize 手柄）。**不复用 `#modalRoot`**——后者被权限提示 / 通用弹窗 / 保险库共用，打开产物预览时会被顺手清空。
- **让位登记**：`contentLayoutNow()` 加 `previewOpen`，浮层打开时隐藏原生 `WebContentsView`，否则 DOM 浮层会被网页盖住（本项目原生层 z-index 无效的已知坑）。
- **搬运策略**：`previewAiArtifact()` 把结果区已有的 `#aiArtifactPreview` 节点 `appendChild` 进浮层 body，**渲染逻辑 100% 复用 L6**，既不重写 markdown，也不破坏 L6 探针。关闭时按 `aiPreviewReturnHost` 归位回结果区，`pane.hidden` 恢复。
- **位置/尺寸记忆**：`localStorage` key `mini-browser.ai-preview-frame.v1` 存 `{x,y,w,h}`（CSS 像素 = DIP，不乘 DPR）。默认居中、上限 `min(1120,vw-80) × min(780,vh-80)`；打开时 `aiPreviewClampFrame()` 钳制整窗落在视口内（拔外接屏后不跑飞）；标题栏拖拽 + 右下角 nwse 缩放，**仅 pointerup 落盘**、拖动中不写存储；双击标题栏 / 「复位」按钮回默认帧。
- **关闭入口**：× 按钮、点遮罩、Esc（优先级高于弹窗/抽屉），统一走 `closeAiPreviewFloat()` 并 `applyContentViewLayout()`。
- 全走既有 token（`--chrome-2` / `--ai-surface-1` / `--ai-line` / `--ai-ink-*` / `--r-lg` / `--fs-*`），无硬编码色值、无新动效库、带 reduced-motion 兜底；L6 样式块原样保留可整块回滚。

**验收**：
- `aichat:check` **237/237**（新增 1 条 L7 接线断言：独立容器 / 让位登记 / 拖拽缩放记忆 / 关闭归位 / main 零改动）；`ui:tokens:check` **132/132**（新增 4 条 L7 契约）；`app.js` / 各探针 `node --check` 全过。
- 真机 `npm run l7:ui:check` **15/15 ALL PASS**（证据 `release/l7-ui-evidence/after.json`）：浮层打开、节点搬运、富文本复用、标题同步、默认居中、拖拽 + 落盘、缩放 + 落盘、Esc 关闭 + 节点归位、重开沿用记忆、越界帧钳制、复位居中。口径：DOM / pointer 事件后状态回读，非真人观感。
- 回归 `npm run l6:ui:check` **7/7 ALL PASS**（搬运策略未破坏 L6 富预览任何分支）。
- 新增常态化探针 `scripts/check-l7-ui.mjs` + `l7-ui-child.mjs`，npm script `l7:ui:check`。

**边界**：记忆帧按当前窗口客户区钳制，窗口变小后原帧会被压回视口内（不保留「越界前的原尺寸」）；浮层是 DOM 层，主应用窗口本身的最小化 / 位置仍由 `state-store.mjs` 管，不在本次范围。

---

## 11. L8 浮层态「产物与变更」面板可拖动 / 头部关闭（2026-12-12 · ✅ 已实装 + 门禁 + 真机 11/11）

**用户诉求**：截图指出「产物与变更」列表面板「这个应该能我拖动和关闭」——指**列表面板本身**（带产物/变更 tab、预览/另存为按钮那个），不是 L7 点预览后弹出的内容浮层。

**差距根因**：浮层态下 `#aiArtifactPanel` 被 CSS 钉死在右下角（`position:absolute; right; bottom`），只能靠底部工具栏 ▤ 再点一次关闭——面板自身既不能拖、也没有 × 按钮。

**重做方案（克制：复用 L7 钳制/松手落盘口径，不碰主进程、不动产物渲染管道）**：
- **可拖动**：浮层态把面板 `.ai-ext-head` 当拖拽把手（`cursor:move` + `touch-action:none`），pointer 事件委托绑在静态容器 `#aiArtifactPanel`（面板内容每次 render 重建，头部不能一次性绑——顶层 wire 拿不到动态节点，必须在 `renderAiArtifactPanel()` 末尾补绑，函数内幂等）；拖动中只改 inline left/top，松手才落盘。
- **可关闭**：头部新增 × 按钮，抽 `closeAiArtifactFloat()` 让 ▤ / 结果区 × / 头部 × 三处收起口径统一。
- **位置记忆**：localStorage `mini-browser.ai-artifact-float.v1` 存 `{left,top}`（相对 .ai-shell），打开时钳制进视口，双击头部清记忆回 CSS 默认右下角锚定。
- **范围**：仅浮层态（`data-dock!=='on'`）；停靠三列态是布局列（有自己的 × 关闭），JS 守卫跳过拖拽、CSS 隐藏头部 × 并复位把手——保持不变。

**验收**：
- `aichat:check` **238/238**（+1 条 L8 接线断言）；`ui:tokens:check` **136/136**（+4 条 L8 契约）；`node --check` 全过。
- 真机 `npm run l8:ui:check` **11/11 ALL PASS**（证据 `release/l8-ui-evidence/after.json`）：面板打开、头部×挂载、拖拽落盘、× 关闭、重开沿用记忆、越界钳制、双击复位、停靠态不拖。口径：DOM / pointer 事件后状态回读，非真人观感。
- 回归 `l7:ui:check` 15/15、`l6:ui:check` 7/7 均未破坏。
- 新增 `scripts/check-l8-ui.mjs` + `l8-ui-child.mjs`，npm script `l8:ui:check`。

**边界 / 坑**：
- 面板内容异步渲染（await IPC）——探针必须先点开 + sleep 再读头部，否则拿到 render 前空壳。
- 窄态 shell（~399px）里宽面板（~383px）水平活动空间几近于零，拖拽 left 会被正确钳到 8px；真机全屏宽窗口空间充足。
