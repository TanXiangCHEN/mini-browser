# MiniBrowser · AI 工作模式「质感」世界级升级规划

日期：2026-12-13
性质：**规划，未实施**。只规划、不改一行代码。
版本基线：当前安装版 v0.1.167（buildSeq=167，含 K1–K3 配色升级）。

本轮 Q 系列（Q = Quality，质感专项）回答的是第三层问题：

| 已完成轮次 | 解决的问题 | 文档 |
|---|---|---|
| P1–P8 / W1–W3 | 能力"摆出来"（结果区、过程、文档、工作模式） | `MiniBrowser-AI对话页UI优化规划-20261211.md` |
| L1–L8 | 视觉语言（token 尺度、排版节奏、表面命名、浮层形态） | `MiniBrowser-AI界面视觉语言升级规划-20261211.md` |
| K1–K3 | 配色（OKLCH 中性阶、品牌/能量阶梯、对比度） | `MiniBrowser-AI工作模式配色世界级升级规划-20261213.md` |
| **Q1–Q5（本轮）** | **质感（光影、材质、动效、精度）** | 本文 |

> 口径纪律：本文所有"现状"均来自本机真实代码核对（`app.css` 14563 行 / `liquid-start.js` 2341 行 / 现有真机回读证据），不是印象。
> 阴影/高光是装饰层，没有 WCAG 对比度约束；但**每一项改动仍须真机回读 + 安装版人眼拍板**，脚本只能证明"计算样式落地"，不能证明"好看"。

---

## 0. 结论先行

同样一套颜色，有的产品看起来像精密仪器，有的像塑料玩具。差别不在色号，在四个物理世界的隐喻：

1. **光（Light）**——光从哪来、阴影有几层、高光在哪条边。
2. **材质（Material）**——表面对光的反应：磨砂、玻璃、哑光、拉丝。
3. **时间（Motion）**——元素如何进入、响应、离开：节奏与编排。
4. **精度（Precision）**——1px 描边、数字对齐、字距、光学对齐。

**当前真实状态（三条硬证据）**：

1. **没有光影阶梯**：全局只有一条 `--shadow: 0 12px 34px ...`（`app.css:92` / `:145`），AI 气泡干脆 `box-shadow: none`（`:11000`）。所有表面共用一个阴影，深浅全靠明度差——这是"平"的根源。
2. **高光/磨砂只在学术区**：specular 高光 `inset 0 1px 0` 与 `backdrop-filter` 集中在 `[data-workbench]`（`:11461` / `:11617` 等 5 处），**AI 工作区 0 处**。同样是卡片，学术区像玻璃仪器，对话区像纸片。
3. **动效有曲线无编排**：统一 `--ease-out` 和三档时长齐全（`:29–32`），但没有入场 stagger、没有按压微反馈；排版没有 `tabular-nums` / `text-wrap`——数字抖动、标题孤行。

**一句话给决策者**：K 系列让颜色"对"了，Q 系列要让它"有实体感"。这不是再换色，是给界面加上光、材质、时间和精度——世界级 UI 最后 10% 的差距几乎都在这里。

---

## 1. 现状核对（真实代码）

### 1.1 光影：单阴影、无阶梯

| 位置 | 现状 | 问题 |
|---|---|---|
| `--shadow`（`:92` 深 / `:145` 浅） | `0 12px 34px rgba(...)` | 全局**唯一**阴影，不分 elevation 层级 |
| `--ai-shadow-1`（`:7475` / `:7508`） | `0 1px 6px color-mix(--text 6%)` | 仅一条极淡阴影，未成体系 |
| `.ai-log .rt-bubble-main`（`:11000`） | `box-shadow: none` | 对话气泡完全无光影，最该有实体感的地方最平 |
| 学术区 `--sw-elev-1/2`（`:11462–11463`） | ambient + direct 双层 | **先例已存在**，只是没推广到 AI 区 |

**结论**：不是没有能力做光影，是能力被锁在学术区。AI 区需要的是把这套成熟做法提为全局 token 并接入。

### 1.2 材质：玻璃质感区委划不均

| 位置 | 现状 |
|---|---|
| `[data-workbench] --sw-glass / --sw-glass-blur`（`:11453–11464`） | 半透明玻璃 + `blur(18px) saturate(1.3)` + specular，成熟 |
| `backdrop-filter` 全站 8 处 | 5 处学术区、1 处浏览器 toolbar（`:776`）、1 处遮罩（`:1481`）、1 处杂项——**AI 对话/结果区 0 处** |
| specular 高光 | 仅学术区有（`:11461` 深 / `:11481` 浅），AI 区 0 处 |

**结论**：玻璃语言是"局部资产"，未成为全局视觉语法。但——**不建议把毛玻璃铺进长对话流**（见拍板点 3：可读性 + 性能），只在浮层/结果区克制使用。

### 1.3 动效与精度：有零件无编排

| 维度 | 现状 | 缺口 |
|---|---|---|
| 缓动曲线 | `--ease-out: cubic-bezier(.22,1,.36,1)` + 三档 `--dur-*` | 齐全，无需重造 |
| 入场编排 | 无 stagger；面板切换靠 `ai-pane-fade` | 多元素同时出现，无节奏 |
| 按压反馈 | 无 `active` 微缩放/位移 | 点击"没手感" |
| 数字排版 | 无 `font-variant-numeric: tabular-nums` | 计时/计数/百分比宽度跳动 |
| 文字换行 | 无 `text-wrap: balance / pretty` | 标题孤字、正文末行孤行 |
| 字体栈 | PingFang SC 打头（`:203`） | 已合格，不改 |

### 1.4 硬边界（本轮绝不碰）

- **配色语义**（K 系列）、**排版节奏与 680px 行宽**（L 系列）——本轮不改值。
- `liquid-start.js`（零 rAF 起始页 climax）——**不碰**，动效升级只在 CSS 层。
- `--font-art` 宋体曜环、副标语、蓝=结构 / 橙=AI 能量——品牌资产不动。
- `main.mjs` 零加行、零 IPC、零数据层；不引入动效库 / UI 框架。

---

## 2. "世界级质感"的可判定标准

不是"我觉得高级"，而是五条能查的规矩：

| # | 标准 | 判定方法 |
|---|---|---|
| 1 | **光影分层** | 任一表面能说出属于哪级 elevation；抬升层阴影含 ambient + direct **两层**，不是单条 |
| 2 | **高光同向** | 所有抬升层有且仅有一条**同方向**（顶部偏左）specular 高光；明暗主题各自成立 |
| 3 | **动效克制可中断** | 新动效 ≤280ms、只动 `transform/opacity`、有 reduced-motion 兜底、**无 rAF**、流式追加不排队 |
| 4 | **排版精度** | 所有数字 `tabular-nums`；标题 `balance`；正文无孤行 |
| 5 | **性能护栏** | 长对话流 `backdrop-filter` 计数 = 0；新动效不触发 layout（`will-change` 克制） |

**为什么要"同向高光"**：真实世界只有一个光源。高光方向不一致，大脑会立刻读出"这是拼贴的假界面"——这是"廉价感"最常见的来源，也是最容易用规范消除的。

---

## 3. 光影与材质系统提案（值来自学术区成熟先例）

### 3.1 Elevation 阶梯（Q1 核心）

沿用学术区 `--sw-elev-*` 的 ambient + direct 双层结构，提为全局。阴影基色明暗分流（深色 `#000`、浅色深蓝 `30,50,80`），与学术区 `:11462–11463` / `:11482–11483` 同源：

```css
:root, html[data-theme='dark'] {
  --shadow-rgb: 0, 0, 0;                 /* 深色：纯黑加深 */
  --el-1: 0 1px 2px rgba(var(--shadow-rgb), .28),
          0 2px 6px rgba(var(--shadow-rgb), .36);
  --el-2: 0 2px 4px rgba(var(--shadow-rgb), .32),
          0 8px 20px rgba(var(--shadow-rgb), .40);
  --el-3: 0 4px 8px rgba(var(--shadow-rgb), .36),
          0 16px 40px rgba(var(--shadow-rgb), .46);
  --specular: inset 0 1px 0 color-mix(in srgb, var(--text) 14%, transparent);
}
html[data-theme='light'] {
  --shadow-rgb: 30, 50, 80;              /* 浅色：深蓝黑，避免死灰 */
  --el-1: 0 1px 2px rgba(var(--shadow-rgb), .10),
          0 2px 6px rgba(var(--shadow-rgb), .07);
  --el-2: 0 2px 8px rgba(var(--shadow-rgb), .14),
          0 12px 30px rgba(var(--shadow-rgb), .10);
  --el-3: 0 4px 12px rgba(var(--shadow-rgb), .18),
          0 20px 48px rgba(var(--shadow-rgb), .14);
  --specular: inset 0 1px 0 rgba(255, 255, 255, .92);
}
```

> 明度不硬编码 HEX，用 `rgba(var(--shadow-rgb), α)` + `color-mix` 派生，明暗同源。数值区间参考学术区先例与 Material 3 / Linear 的克制阴影，落地时以真机为准微调 α。

### 3.2 表面层级分配（谁能用哪一级）

| 表面 | elevation | specular | 理由 |
|---|---|---|---|
| 对话气泡（用户/AI） | `--el-1` | 有 | 贴着底面的纸片，轻微浮起即可 |
| 结果区 dock / 产物面板 | `--el-2` | 有 | 抬升层，需明确"浮在对话之上" |
| 确认卡 | `--el-2` | 有 | 写操作需强调，抬升一级 |
| 浮层（L7 预览 / L8 面板） | `--el-3` | 有 | 最上层，阴影最重 |
| 顶栏 / 侧栏底色 | 无 | 无 | 结构面，不该浮 |

**纪律**：平层靠明度区分（K 已完成），阴影只给抬升层——避免"处处画阴影"的廉价感。

---

## 4. 分阶段落地（Q1 → Q5）

```
Q1 光影阶梯 ─→ Q2 表面精修 ─→ Q3 动效编排 ─→ Q4 排版精度 ─→ Q5 门禁+拍板
（实体感关键）   （玻璃/描边）    （手感/节奏）    （细节）       （客观护栏+人眼）
   可回滚          可回滚           可回滚          可回滚         可回滚
```

### Q1 · 光影阶梯（Elevation & Light，实体感关键）

- **改法**：在 app.css 末尾覆盖块定义 3.1 的 `--el-1/2/3` + `--specular` + `--shadow-rgb`（明暗两套），按 3.2 分配表给 AI 气泡 / 结果区 / 确认卡 / 浮层接入。**只加 token + 改 box-shadow 来源，不动任何 DOM/结构**。
- **落点**：`app.css` 末尾 Q1 覆盖块；引用点 `:11000`（气泡）、`:13690`（dock）、`:6047`（确认卡）、L7/L8 浮层块。
- **验收**：真机回读各表面 `box-shadow` = 对应 `--el-*` 且含两层；specular 明暗各一条、方向一致；`ui:tokens:check` 新增契约。
- **回滚**：删 Q1 覆盖块。
- **克制**：学术区 `--sw-elev-*` 原样保留（本轮不动它，避免双轨打架）；不把阴影铺到结构面。

### Q2 · 表面精修（Surface Finish）

- **改法**：
  - specular 高光随 Q1 接入所有抬升层（顶部 1px，同向）。
  - 边框 hairline 统一：`--border/--border-strong` 改走 `color-mix` 派生，深浅同范式，减少 DPR 发虚。
  - 玻璃质感**只给结果区 dock 与浮层**（`backdrop-filter: blur(12px) saturate(1.2)` + 半透明底），**对话流 0 处**。
- **落点**：`app.css` 末尾 Q2 覆盖块；backdrop-filter 新增点限于 dock / 浮层选择器。
- **验收**：对话流 `backdrop-filter` 计数 = 0（性能护栏）；浮层玻璃读数正确；明暗双主题对照。
- **回滚**：删 Q2 覆盖块。
- **克制**：**不把毛玻璃铺进长文本对话**——糊、掉帧、降低可读性；只做"点状"玻璃。

### Q3 · 动效编排（Motion Choreography）

- **改法**：
  - **入场 stagger**：消息列表首次加载 / 模式切换时，气泡按序渐入（`opacity + translateY(4px)`，每条错开 ~30ms，上限 6 条后同时出现）；**流式追加不 stagger**（避免刷屏变慢）。
  - **按压反馈**：按钮 `:active` 微缩 `scale(.98)`；可点卡片 hover `translateY(-1px)` + 阴影升一级。
  - 全部复用 `--ease-out` / `--dur-*`，`prefers-reduced-motion` 兜底 `transition:none`。
- **落点**：`app.css` 末尾 Q3 覆盖块；如需 stagger 索引用 `:nth-child` 上限 6，不写 JS。
- **验收**：新动效 ≤280ms、只动 transform/opacity、reduced-motion 下静止；无 rAF；`app:check` 全绿。
- **回滚**：删 Q3 覆盖块。
- **克制**：**不碰 liquid-start.js**；不引入 stagger JS 库；不做"弹跳/回弹过度"的活泼动效——保持克制的减速收尾。

### Q4 · 排版精度（Typographic Precision）

- **改法**：
  - `font-variant-numeric: tabular-nums` 用于计时、计数、百分比、文件序号（全局或按 token 类）。
  - `text-wrap: balance` 用于标题（曜环标题、区块头、卡片标题）；`text-wrap: pretty` 用于正文段落（Chromium 已支持）。
  - 字号/行宽/字体栈一律不改（L 系列已定）。
- **落点**：`app.css` 末尾 Q4 覆盖块。
- **验收**：真机回读数字元素 `font-variant-numeric` = `tabular-nums`；标题 `text-wrap` = `balance`；无孤行回归。
- **回滚**：删 Q4 覆盖块。
- **克制**：`text-wrap` 是渐进增强，不支持的浏览器自动忽略，无副作用。

### Q5 · 门禁 + 真机观感拍板（收口）

- **改法**：新增 `scripts/check-quality.mjs` + `quality-child.mjs`（复用 K/L 探针框架），真机回读 elevation 分层、specular 同向、数字对齐、text-wrap、动效时长、对话流玻璃计数；产出明暗双主题截图（复用 `shot-k-colors` 通道）。并入 `verify:all:fast`。
- **验收**：门禁全绿；真机回读 ALL PASS；**安装版人眼确认**——最终判据。
- **回滚**：门禁脚本可独立移除。
- **克制**：脚本只做客观护栏，不宣称"证明好看"。

---

## 5. 工程边界与通用验收

**必须遵守**（沿用既有契约）：
- `main.mjs` **零加行**（上限 6157）；Q1–Q5 全落在 `app.css` + 自检脚本，**零 IPC、零主进程、零数据层**。
- 不引入新 UI 框架 / 动效库；CSS 原生（`rgba var` / `color-mix` / `text-wrap` / `backdrop-filter`）。
- 不放宽任何确认闸；不碰 `liquid-start.js`、不碰品牌资产、不改 K/L 已定值。
- **每阶段末尾覆盖块 + 旧块原样保留**，可整块回滚。
- 每阶段改动进 `verify:all:fast`；既有截图命名 FAIL（`store:meta:check`）与本轮无关，不顺手改。

**任一阶段完成需同时满足**：
1. `ui:tokens:check` / `app:check` / `aichat:check` / `color:contrast:check` 全绿；`main-line-budget` 通过。
2. 真机 computed-style 回读核对 token 落地（elevation / specular / 数字 / text-wrap / 动效）。
3. 明暗双主题对照；focus-visible / aria-label / reduced-motion 无回归。
4. 口径诚实：回读写"结构 / 计算样式回读"，不写成"真人观感验证"。

---

## 6. 拍板点（实施前需确认）

1. **本轮范围**：Q1→Q5 全做，还是先做 **Q1 + Q2**（光影 + 材质，实体感见效最快）看观感再定 Q3–Q5？**推荐先 Q1 + Q2**。
2. **Elevation 强度**：轻盈漂浮（ambient 为主，接近 Vercel / Linear）还是厚重实体（direct 更明显）？**推荐轻盈**，与现有克制风格一致。
3. **毛玻璃是否进对话气泡**：**推荐不进**——长文本下糊、掉帧、降可读性；只在浮层/结果区点状使用。若你要求"全玻璃"，我照做但会记录性能/可读性风险。
4. **入场 stagger 范围**：只在首次加载/模式切换 stagger，还是每条消息都 stagger？**推荐前者**——流式追加逐条进场会让刷屏变"慢"。
5. **数字 tabular-nums**：会略微改变数字宽度（更整齐），是否接受？**推荐接受**（提品质、零风险）。

---

## 7. 证据来源与口径

- **本机源码**：`app.css` 尺度 token（`:1–46`）、全局阴影（`:92`/`:145`）、AI 阴影（`:7475`/`:7508`）、气泡（`:11000`）、结果区 dock（`:13690`）、确认卡（`:6047`）、学术区玻璃先例（`:11447–11484` 及 5 处 backdrop-filter）、字体栈（`:203`）；`liquid-start.js`（2341 行，零 rAF）。
- **既有规划**：P/W 能力轮、L 视觉语言轮、K 配色轮（见第 0 节表）。
- **世界级参照**：Material 3 elevation（ambient + direct 双层阴影 / tonal surface）、Linear / Vercel 的克制阴影与微动效、WCAG 与 Chromium `text-wrap` 渐进增强；仅借鉴方法论，不照搬具体值。
- **截图 baseline**：`release/k-ui-evidence/colors-{dark,light}.png`（v0.1.167 安装版真机渲染，明暗双主题）。
- **诚实声明**：阴影与高光是装饰层，无对比度约束；"是否高级"脚本证明不了，最终必须安装版人眼拍板。
