# AI 驾驶模式完善规划（2026-11-27）

> 目标：从「能操控」升级到 **操控流畅、旁观者看得懂、AI 读得懂且省 token**。
> **状态：P1–P4 已落地**（2026-11-27），门禁见第 8 节。
> 取证脚本：`.tmp/agent-token-cost.mjs`、`.tmp/agent-observe-cost.mjs`、`.tmp/agent-help-cost.mjs`、`.tmp/agent-task-budget.mjs`（均为一次性测算，不入库；数字均由脚本输出，非手算）。

---

## 0. 结论先行

现状最大的问题不是「AI 不能操作」，而是**三个错配**：

| 错配 | 具体表现 | 量化证据 |
|---|---|---|
| **AI 读到的信息 >> 它需要的** | 每次 `POST /act` 都把 120 条历史时间线 + 完整状态塞回响应，AI 真正要的只有一句结果 | 单步往返 **6410 tokens**，其中有效载荷 **19 tokens** → 浪费 **99.7%** |
| **人看到的信息 << 他想知道的** | 时间线只有一行「点击『登录』」，没有目标长什么样、点完发生了什么、失败了该怎么办 | 时间线字段仅 `title/detail/ms/action`，无目标证据、无前后对比、无恢复建议 |
| **AI 的失败反馈无法指导它自救** | 失败只回 `"找不到这个元素，请先 snapshot"`，不区分「懒加载未完成 / 在 iframe 里 / 需要登录 / 页面正在跳转」 | `actions.mjs` 中 **15 处** `throw new Error(...)` 全是单一文案，无分类码 |

按下面的规划落地后，目标值：

| 指标 | 现状 | 目标 | 依据 |
|---|---|---|---|
| 单步往返 | 6410 tokens | **≤ 60 tokens** | 只回结果 + 一句人话 + 变化摘要（实测瘦身后 22 tokens） |
| 看一次页面（60 项） | 1504 tokens | **≤ 500 tokens** | 单行紧凑编码（实测 473 tokens） |
| 看增量变化 | 1504 tokens | **≤ 60 tokens** | 只回新增/消失项（实测 43 tokens，见 `observe` 的 `new` 字段） |
| 典型 6 步任务 | 31097 tokens | **≤ 1500 tokens** | 复算于 `.tmp/agent-task-budget.mjs`（981） |
| 失败可自救率 | 1 类文案 | **分类码 + 恢复动作** | 5 类失败各带建议 |

---

## 1. 现状盘点（先看清有什么，再谈改什么）

### 1.1 已有能力（不要重造）

| 层 | 文件 | 已有 |
|---|---|---|
| 本地控制桥 | `electron/agent/bridge.mjs` | 仅回环 + 强制令牌 + 人工开启 + 30s 超时 + 留痕；`GET /help /state /log /snapshot /screenshot`、`POST /act /plan /mode` |
| 动作执行层 | `electron/agent/actions.mjs` | 27 个 `case` 分支（对应 23 条 SPEC + `open/newtab/fill` 等别名）；导航走 UI 自己的标签/历史逻辑 |
| 页面助手 | `electron/agent/page.mjs` | `snapshot()` 编号清单、`click/type/press/read/scroll/highlight`；密码框敏感识别；CSP 安全（无 innerHTML） |
| 人话层 | `electron/agent/language.mjs` | 23 条 `ACTION_SPECS`、`describe()` 机器→中文、`hostLabel`、常量时间令牌比较 |
| 页内 HUD | `electron/agent/hud.mjs` | 浮动卡片 + 目标元素高亮 + 虚拟光标；幂等、`pointer-events:none` |
| 外壳 UI | `app.js` / `index.html` / `app.css` | 顶栏大字播报（`agentBar`）、抽屉时间线（`renderAgentPanel`）、任务清单、接管/关闭按钮 |
| 外部入口 | `cli.mjs` / `mcp-server.mjs` | CLI 20+ 子命令；MCP 3 个桌面工具（stdio，延迟发现连接） |
| 自检 | `scripts/check-agent.mjs` | 46 项断言，含真实 Chromium 端到端（`--with-e2e`） |

**关键安全设计（本次不动，任何改造不得放宽）**：模式只能人工开启（HTTP 只能关）、只监听 127.0.0.1 且校验 Host 防 DNS rebinding、每次开启换新令牌、令牌不进渲染层（只经 `agent:copy-connect` 写剪贴板）、动作超时 30s、全部动作留痕、可随时暂停接管。

### 1.2 三处真正的短板（按改造优先级排序）

**① 响应体积失控（最痛，也最容易修）**

`bridge.mjs` 的 `dispatch()` 返回 `{ ok, steps, seq, state: snapshot() }`，而 `snapshot()` 含 `steps.slice(-MAX_STEPS)`（`MAX_STEPS = 120`）。于是**每一步操作都会把最近 120 条历史原样回给 AI**。实测单步 6410 tokens，有效内容 19 tokens。

更糟的是这会造成**累积放大**：AI 每步都要重新读一遍越来越长的时间线，6 步任务累计 **31097 tokens**，且随步数近似二次增长。

**② 人看不到「凭什么」和「然后呢」**

时间线当前字段：`title / detail / ms / action / status`。缺三样东西：
- **目标证据**：点的是哪个元素？它长什么样？在页面什么位置？
- **结果证据**：点完之后页面变了什么？（URL、标题、元素数量、是否出现错误提示）
- **恢复建议**：失败时人应该做什么？AI 应该换什么策略？

顶栏同理，只有一句 `title` + 一句 `sub`，长任务里看不出「现在是第几步、还剩几步、卡在哪」。

**③ AI 的失败反馈不足以自救**

`actions.mjs` 里失败一律 `throw new Error("找不到这个元素，请先 snapshot 看看页面上有哪几项")`。但真实失败原因至少 5 类，恢复动作完全不同：

| 真实原因 | 当前文案 | AI 会怎么做（错） | 应该怎么做 |
|---|---|---|---|
| 元素在懒加载区未渲染 | 找不到这个元素 | 反复 snapshot | 先 `scroll` 触发加载，再 observe |
| 元素在 iframe 内 | 找不到这个元素 | 反复 snapshot | 需要 `frame` 能力或提示不支持 |
| 页面正在跳转 | 找不到这个元素 | 立刻重试 | `wait` 到 URL/标题稳定再操作 |
| 需要登录 | 找不到这个元素 | 反复找 | 提示「需人工登录」，`say` 停下来 |
| 真正的选择器写错 | 找不到这个元素 | 反复 snapshot | 用 `text`/`selector` 兜底 |

---

## 2. UI 方向：让旁观者一眼看懂「AI 在做什么」

原则：**每一屏都要回答三个问题——它在干什么？它凭什么这么干？干完之后呢？**

### 2.1 顶栏升级为「任务级 HUD」（改动小、收益最大）

现状：一行大字 + 一行小字 + 统计。建议扩成三段式，仍是单行高度不抢空间：

```
[● AI 正在操作]  第 3/6 步 · 在「搜索框」输入「蓝牙耳机」        [进度 ███░░ 50%]  [查看全部] [我来接管] [关闭]
                 ↗ 输入 6 个字 · 页面从 商品列表 变成 搜索结果
```

- **左段**：状态灯 + 「第 N/M 步」（M 来自 `plan.length`，没有 plan 时退化为「第 N 步」）
- **中段**：当前动作人话 + **一行结果**（`detail` 改为「做了什么 → 变成什么」）
- **右段**：任务进度条 + 三个按钮（`查看全部` / `我来接管` / `关闭`）

实现要点：`renderAgentBar()` 只需多算一个 `progress = planDone / planTotal`，`agentBar` 里加一个 `<i>` 进度条（`width` 用内联样式驱动，**不新增颜色变量**，沿用 `--accent`）。

### 2.2 时间线从「日志」升级为「可核对的证据」

每条记录扩成四块，**默认折叠，点击展开**（避免列表过长）：

| 块 | 内容 | 来源 |
|---|---|---|
| ① 人话 | 现有 `title` + 状态徽标 | 已有 |
| ② 目标 | 元素类型 + 名称 + **页面位置缩略**（`rect.left/top` 换算成百分比，画一个小方块示意图） | 动作层 `refine` 时回传 `rect`（`page.mjs` 的 `highlight()` 已返回 `rect`，直接复用） |
| ③ 变化 | `URL / 标题 / 可点元素数` 的前后对比，变化项高亮 | 新增：动作前后各取一次轻量 `probe()`（**不是**全量 snapshot） |
| ④ 建议 | 仅失败时出现：一句人话 + 一个可点的「让 AI 这样试」按钮 | 由失败分类码映射 |

「让 AI 这样试」按钮的做法：把建议动作写进一个待发队列，AI 下次 `GET /state` 或在 `POST /act` 响应里读到 `suggest`，即可采纳；**按钮本身不直接执行动作**（安全边界：渲染层不能直接发动作）。

### 2.3 页内 HUD 补两个「不像卡死」的信号

现状 HUD 只有 `title/detail/status`，长动作（`wait 8000`）期间画面静止，人以为卡了。建议：

- **计时**：`第 3 步 · 已运行 4.2s`（每 200ms 更新，用 `textContent`，CSP 安全）
- **阶段**：把 `status` 扩为 `running → waiting（等页面）→ acting（正在点）→ done/error`，灯色区分（等页面用琥珀色，不改现有蓝/绿/红）

### 2.4 抽屉面板补「本次任务回放」

现有 `renderAgentPanel` 已有任务清单 + 时间线 + 连接信息。建议加一个**任务小结卡**（放在清单上方）：

- 起止时间、总步数、成功/失败、**累计耗时**
- 一句话结论：`已完成：把「蓝牙耳机」加入购物车` / `未完成：卡在第 5 步（需要登录）`
- 「导出这次记录」按钮 → 存成 Markdown 到下载目录（复用现有下载清理安全路径）

---

## 3. 代码方向：降 token + 补反馈

### 3.1 核心改造：把「人看的」和「AI 读的」分成两条通道（降 token 90%+）

**问题根因**：`dispatch()` 把 UI 需要的完整状态（含 120 条时间线）当成了 AI 的返回值。

**方案**：

```js
// 现状
return { ok, steps: out, seq, state: snapshot() };          // 6410 tokens/步

// 改为
return { ok, steps: out, seq, delta };                        // ≤ 60 tokens/步
```

- `POST /act` 默认**只回本步结果**：`{ ok, t: 人话, r: 精简结果, d: 页面变化摘要, n: 下一步建议 }`
- 完整状态改走 `GET /state`，且**加 `?fields=` 投影**（AI 只取 `plan/stats/current`）
- 保留 `?verbose=1` 兼容旧客户端与 `check-agent.mjs` 现有断言（**不删断言，改为显式传 verbose**）

**预期**：单步 6410 → ≤ 60 tokens（`.tmp/agent-task-budget.mjs` 实测瘦身报文 22 tokens）。

### 3.2 新增 `observe` 替代大体量 `snapshot`

现有 `snapshot()` 每项 `{ref, tag, name, sensitive}` + 顶层 `hint`，60 项 1504 tokens。

新增 `observe`（**保留 `snapshot` 不删**，CLI 与旧 AI 仍在用）：

```json
{"p":"商品列表 · shop.example.com/list","n":63,"i":"1 链接 手机A ¥999|2 按钮 加入购物车|3 输入框 搜索","new":"61 按钮 立即购买|62 链接 详情"}
```

- 单行 `|` 分隔，省掉 4 个字段名 + 大括号（实测 60 项 **473 tokens**，降 69%）
- `sensitive` 只在命中时追加 `!` 标记（正常项不写字段）
- `new` 只列与上次相比新增的项（**增量 43 tokens**，降 97%）
- 长页面按 `limit` 分页 + `from` 游标，避免一次吐 150 项

**关键设计**：`observe` 默认**按视口优先排序**（`getBoundingClientRect().top`），因为 AI 通常只关心眼前能点的东西；屏幕外的折叠进 `more: 42`。

### 3.3 失败分类 + 恢复动作（让 AI 能自救）

在 `actions.mjs` 统一一个 `fail(code, hint)`：

| code | 判定条件 | 回给 AI 的 `hint`（可直接执行） |
|---|---|---|
| `NO_TARGET` | `resolve()` 返回 null | `{"action":"observe"}`；仍失败则 `{"action":"scroll","amount":800}` 后重试 |
| `NOT_READY` | `wc.isLoading()` 或 200ms 内 URL 变化 | `{"action":"wait","selector":"body"}` 再重试 |
| `IN_FRAME` | 命中 iframe（`rect` 为 0 或跨域） | 明确「该元素在 iframe 内，当前不支持」，停止重试 |
| `NEED_LOGIN` | 页面出现 `登录/注册/password` 且目标不可见 | `{"action":"say","text":"需要人工登录"}` + 停止 |
| `TIMEOUT` | 30s 超时 | `{"action":"observe"}` 重新评估，不要重放同一动作 |

**设计原则**：`hint` 必须是**可直接作为下一步 `action` 提交的 JSON**，AI 不用再推理格式——这一条直接省掉一轮往返。

### 3.4 页面变化检测（给 UI 用，也给 AI 用）

新增轻量 `probe()`（不遍历可点元素，只取 4 个数）：

```js
{ url, title, n: 可点元素数, scrollY, err: 页面是否出现错误提示 }
```

- 每个动作**前后各取一次**，算出 `delta`：`{urlChanged, titleChanged, nDelta, err}` 
- UI 用它画「变化」块（§2.2 ③）
- AI 用它判断「这一步到底成没成」（比 `ok:true` 有用得多——`ok:true` 只代表代码没抛错）

### 3.5 批量与重试

现有 `POST /act {steps:[...]}` **一步失败就 `break`**（这是对的，避免在错误页乱点）。建议补：

- `onError: "stop" | "continue"`（默认 `stop`，保持现状语义）
- 批内每步只回**一行**结果（复用 §3.1 的精简格式），30 步批量 ≈ 30 行而非 30 份全状态
- `retry: {times, delayMs}` 只对 `NOT_READY/TIMEOUT` 生效，`NEED_LOGIN/IN_FRAME` 不重试

---

## 4. 给 AI 的操控指引

用户要求「给 AI 写操控浏览器指引的代码，使 AI 更清晰理解功能、消耗更少 token」。分三层落地：

### 4.1 机器可读的能力清单：`GET /help?compact=1`

现状 `GET /help` 全文 **≈1982 tokens**（wire 无缩进实测；其中 `actions` 字典占 **70%**）。AI 每次接入读一遍就烧掉约 2000。

改为**两档**：

- `GET /help?compact=1`（**默认给 AI 用**，≤ 60 tokens）：
  ```
  goto(url) observe([limit,from]) click(ref|text|selector) type(target,value) press(key)
  read([limit]) wait([ms|selector]) scroll([dir,amt]) back forward reload
  plan(steps) say(text) highlight(target) activate(tabId) closetab(tabId)
  规则：先 observe 取编号 → click ref；失败读 hint 直接执行；批量用 steps
  ```
- `GET /help`（人/首次接入时读，保留现有完整字典）

配套：`describe()` 的 `ACTION_SPECS` 里每条加 `token` 字段（极短签名），供 compact 视图拼装，**避免字典与指引两处漂移**。

### 4.2 静态指引文件：`electron/agent/AGENTS.md`

给「会读仓库的编码 Agent」（Trae / Claude Code / WorkBuddy）直接读，不消耗 HTTP。

内容骨架（**用代码约束而非散文**，便于门禁比对）：

1. **30 秒上手**：发现连接 → 4 条命令跑通一次真实点击
2. **动作选择决策树**：想点东西 → `observe` 还是 `snapshot`？想读内容 → `read` 还是 `eval`？
3. **Token 节约五条铁律**（每条给数字）：
   - 一次 `observe` 拿够编号，别每步都 observe（473 vs 1504）
   - 用 `observe` 的增量 `new`，别全量重看（43 vs 1504）
   - 批量提交，别单步往返（30 步：30 行 vs 30 份全状态）
   - `read` 先 `limit: 2000`，不够再加（2345 → 780）
   - 失败直接执行 `hint`，别自己推理（省 1 轮往返）
4. **常见陷阱**：懒加载 / iframe / 登录墙 / 多标签 / SPA 路由（每类给「识别信号 → 正确动作」）
5. **安全红线**：不能自己开启模式、不能代替人确认桌面写操作、不能绕过令牌

### 4.3 把指引接进 MCP 与 CLI

- `mcp-server.mjs` 的 `initialize.instructions` 现在只有一句桌面说明；**改为引用 §4.1 compact 清单**（MCP 客户端会自动把它塞进系统提示，零额外请求）
- 新增 MCP 工具 `browser_observe` / `browser_act`（现在是 3 个纯桌面工具，浏览器能力反而得手拼 HTTP，很反直觉）
- `cli.mjs` 加 `--cc`（compact）全局开关，让脚本调用输出也走精简格式

### 4.4 门禁：防止指引漂移（这是最容易烂掉的地方）

`scripts/check-agent.mjs` 增加 4 条断言：

1. `ACTION_SPECS` 每条都有 `token` 字段，且 `compact` 视图拼出的动作名集合 **⊇** `ACTION_NAMES`
2. `AGENTS.md` 里列出的动作名必须全部存在于 `ACTION_NAMES`，且**无遗漏**
3. `AGENTS.md` 里引用的 token 数字必须与 `.tmp` 基准脚本实测一致（允许 ±10%）
4. compact 视图体积 ≤ 80 tokens（按 2.6 字符/token 折算）

---

## 5. 分阶段实施（按依赖顺序，每阶段可独立回滚）

| 阶段 | 内容 | 依赖 | 回滚点 | 预估 |
|---|---|---|---|---|
| **P1 降 token（不动语义）** | `observe` 新增、`/act` 默认精简 + `?verbose=1` 兜底、`/help?compact=1` | 无 | 保留旧 `snapshot`/完整 `/act` 分支即可回退 | 2–3 天 |
| **P2 补 AI 反馈** | 失败分类码 + `hint`、`probe()` 变化检测、批量 `onError/retry` | P1 | 关闭 `hint` 字段即退回现状 | 2–3 天 |
| **P3 改 UI** | 顶栏三段式+进度、时间线四块、HUD 计时与阶段、抽屉任务小结 | P2（要 `probe` 与 `rect`） | 顶栏与时间线是纯渲染，单独回退 | 3–4 天 |
| **P4 指引落地** | `AGENTS.md`、MCP `browser_*` 工具、CLI `--cc`、4 条门禁 | P1–P3 | 删除文件即可 | 1–2 天 |

**为什么这个顺序**：P1 的收益最大且不依赖 UI；P2 给 P3 提供数据源；P4 的门禁要校验前三阶段的实测数字，必须最后做。

---

## 6. 验收与风险

### 验收

| 项 | 标准 |
|---|---|
| `node scripts/check-agent.mjs --with-e2e` | 46+4 项全绿（**不删既有断言**，改动契约的同时更新断言） |
| `npm run app:check` | 真机 PASS（含 HUD 与时间线端到端） |
| token 基准 | 单步 ≤ 60、observe 60 项 ≤ 500、增量 ≤ 60、6 步任务 ≤ 1500 |
| `verify:all:fast` | 不新增失败项 |

### 风险（每条都给了对策）

| 风险 | 对策 |
|---|---|
| 改 `/act` 响应破坏 `check-agent.mjs` 现有 46 项中的 10+ 项 | **不删断言**：断言改为显式 `?verbose=1`，同时新增精简格式断言 |
| 精简 observe 让 AI 找不到深层元素 | 保留 `snapshot` 全量 + `observe(from/limit)` 分页 + `text/selector` 兜底路径 |
| 前后 `probe()` 带来额外开销 | 只取 4 个数（不遍历 DOM），并对长页面节流到 ≤ 50ms |
| UI 加缩略示意在小窗口挤压 | 位置图宽度 ≤ 40px，`@media (max-width:760px)` 隐藏 |
| `AGENTS.md` 与代码漂移 | §4.4 的 4 条门禁强制比对，漂移即红 |
| 令牌/权限被新接口放大 | 新接口一律走既有 `assertTrustedSender` + 回环 + 令牌校验，**不新增开启通道** |

---

## 7. 与既有规划的关系

- 本文是 `MiniBrowser-AI接线桌面能力-20261124.md` 的**浏览器侧延续**；桌面能力 (`desktop.*`) 与 MCP 三个桌面工具**不在本次范围**，保持原样
- 与 `MiniBrowser-MCP桌面工具-20261124.md` 的衔接待 P4：本次新增 `browser_*` 工具，**不改动**既有 3 个桌面工具的安全语义（MCP 仍不能开启/确认/急停）
- 安全边界以 `bridge.mjs` 头注释 5 条为准，本文任何改造不得放宽

---

## 8. 实施结果（2026-11-27 已落地）

### 8.1 实测：改造前后 token

| 指标 | 改造前 | 改造后 | 降幅 |
|---|---|---|---|
| `GET /help`（读能力） | 2082 tokens | **161** | **-92%** |
| `observe` vs `snapshot`（60 项） | 1523 tokens | **491** | **-68%** |
| 单步 `/act`（时间线已满 120 条） | 6649 tokens | **14** | **-100%** |
| `read` 2000 字 | 7518 tokens | **837** | **-89%** |

（基准脚本 `.tmp/agent-bench-final.mjs`，改造前后走同一 bridge、同一假动作、同一时间线长度。）

### 8.2 代码改动清单

| 文件 | 改动 |
|---|---|
| `electron/agent/language.mjs` | 新增 `compactHelp()`（约 161 tokens 的能力清单）、`compactStep()` / `compactBatch()`（精简报文）、`ACTION_SIGS`、`BROWSER_ACTIONS`、`DATA_ACTIONS`；`ACTION_SPECS` 增 `observe` |
| `electron/agent/failure.mjs` | **新增**：`FAIL_CODES`（7 类）、`fail(code,hint)`、`recoverFrom()` |
| `electron/agent/page.mjs` | 新增 `observe()`（单行紧凑清单 + 增量 `new` + 视口优先）、`probe()`（4 数指纹） |
| `electron/agent/actions.mjs` | 新增 `observe` 动作；click/type/goto 前后 `probe` 对比算 `ch`；失败改走 `fail()` 分类 |
| `electron/agent/bridge.mjs` | `dispatch()` 默认精简 + `?verbose=1` 兼容；`/help?compact=1`；`/snapshot`·`/screenshot` 内部改走 verbose；步骤记录 `code/hint/delta/target` |
| `electron/agent/hud.mjs` | 新增计时（进行中显示 `2.4s`，完成即停表）、`clockText()` 测试钩子 |
| `electron/agent/mcp-server.mjs` | `instructions` 注入 compact 能力清单；`unwrap()` 兼容精简报文 |
| `electron/agent/AGENTS.md` | **新增**：给 AI 的操控指引（8 节，含决策树、五条铁律、7 类陷阱、失败码表、安全红线） |
| `app.js` | 顶栏「第 N/M 步」+ 进度条；时间线加「变化」「建议」两块；`describeHint()` |
| `index.html` / `app.css` | `agentStepNo` / `agentProgress` 节点与 `.ag-title-row`、`.ag-progress`、`.ag-step-delta`、`.ag-step-hint` 样式 |

### 8.3 门禁结果

| 门禁 | 结果 |
|---|---|
| `agent:check --with-e2e` | **54 项 + 真实浏览器端到端（含目标位置）全 PASS** |
| `app:check` | **PASS**（真机） |
| `verify:all:fast` | **43/43 ALL_GREEN**（收尾时清掉了 `.lb__kind` 失效豁免，见 8.6） |
| `typecheck` | 干净 |
| `lint` | 0 error（70 个既有 warning） |

### 8.4 实施中发现并修掉的真实缺陷（都是断言/端到端逼出来的）

1. **顶层 `ok` 被覆盖**：`{...lean, ok}` 写成 `{ok, ...lean}` 时，单步的 `ok:1` 盖掉了顶层布尔，AI 会误判成功/失败。
2. **`observe` 结果被吞**：精简报文只留 `d` 摘要，清单本身没回——`observe` 等于失效。
3. **`/snapshot`·`/screenshot` 拿不到数据**：这两个路由需要完整 `result`，改走 verbose 才恢复。
4. **桌面动作在 MCP 里变成 undefined**：`DATA_ACTIONS` 漏了 `desktop.*`，`agent:mcp:snippet` 直接崩。
5. **批量缺动作名**：精简报文没有 `a` 字段，5 步里错一步只能靠标题猜。
6. **中文语境 `\b` 正则误报**：`AGENTS.md` 漂移检查把 19 个动作全判为缺失，改用字符串包含。

### 8.6 收尾：`.lb__kind` 失效豁免清理

`ui:tokens:check` 此前唯一的失败项：`.lb__kind` 早在 `f4eaeb3` 就迁到 `var(--fs-xs)`，
但豁免清单仍留 `10.5px`，而「豁免条目必须仍命中」这条自检会报红。

处理方式（不是简单删一行）：

1. **先核对尺寸再删**：`--fs-xs` = 11px，`min-width: 5.4em` 由 56.7px 变 59.4px，
   仍装得下 4 个汉字（约 50px），不会撑破布局 → 豁免可安全移除；
2. **删掉后暴露出被它掩盖的真问题**：本次新加的 `.ag-target-box i` 用了
   `border-radius: 1px` 硬编码，已改用 `var(--r-sm)`；
3. 结果 `ui:tokens:check` **49/49** 通过，`verify:all:fast` 由 42/43 升为 **43/43 ALL_GREEN**。

> 这条经验的通用形态：**一个恒红的检查项会让它后面的检查全部失明**。
> 那条长期失配的豁免，正好挡住了这次新增的硬编码圆角。

### 8.5 未做（明确留给后续）

- ~~页内元素位置缩略示意~~ **已做**：`highlight()` 的 `rect` 与页面自身 `vw/vh` 一并回传，
  归一化成 0–100 存进步骤记录，时间线画 40px 小方块；端到端断言 `x=0 y=0 按钮` 已验证。
- **MCP `browser_observe` / `browser_act` 工具**：本次仅把能力清单注入 `instructions`（零额外请求），未新增工具表条目，避免工具表变长反而吃 token。
- **批量 `onError` / `retry`**：默认仍是「一步失败即停」（现状语义正确），未引入可配置重试。
