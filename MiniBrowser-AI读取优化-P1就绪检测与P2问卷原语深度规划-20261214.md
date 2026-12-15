# MiniBrowser AI 读取优化 · P1 就绪检测 与 P2 问卷原语深度规划

日期：2026-12-14
范围：**只做分析与规划，不改代码、不打包**。用户已明确 P2 不实施；本文把 P1、P2 两条路线都推演到"最好"，并说明为什么顺序不能颠倒。

---

## 0. 结论先行

| 项 | 结论 |
|---|---|
| 根因 | 三条读取通道（数字 ref / AX 语义树 / 视觉回读）全部在 iframe 边界前断掉；再叠加"异步渲染无就绪检测"。评教系统同时踩中两者，所以读到的是空壳。 |
| P0（iframe 穿透） | **治本前置**。不做它，P1 等到的仍是外壳，P2 连题目都读不到。本文不展开实施，只标依赖。 |
| P1（就绪检测） | **可独立做、收益最大**。最优解是「条件式 `wait until` + 稳定性判定」，不是把 sleep 从 800ms 改成 3000ms。 |
| P2（问卷原语） | **本次不实施**。规划上它的正确位置是 P0 → P1 之后；且必须守住"只读辅助、逐项可审计、不代填不代交"的学术诚信红线。 |
| 门禁边界 | compact 帮助 608/620 字节，只剩 12 字节；`IN_FRAME.retry=false` / `NOT_READY.retry=true` 是硬断言；AGENTS.md 四个数字（1982/1504/6558/2345）不可漂移。 |

---

## 1. 现状诊断（代码级证据）

| 通道 | 实现位置 | 断在哪里 |
|---|---|---|
| 数字 ref | `electron/agent/page.mjs:92` `snapshot()`、`277` `read()` | `doc.querySelectorAll` / `doc.body.innerText` 只扫顶层 document，不进同源 iframe、不穿 shadow DOM。 |
| AX 语义树 | `electron/agent/ax.mjs` `getFullAXTree` | 只取主帧；iframe 内题目/复选框不在主帧语义树里，所以只剩 2 项。 |
| 视觉兜底 | `electron/agent/vision.mjs` | 截图**包含** iframe，但命中脚本的 `elementFromPoint` 在顶层文档，命中只返回 `<iframe>` 节点，无法回读验证帧内文本。 |
| 等待 | `electron/agent/actions.mjs:373-386` `wait` | 只有固定 `sleep` 或 `find(selector)` 轮询；`find` 同样只查顶层 document。没有"内容稳定/节点数达标"判定。 |

附加证据：

- `goto` 只等 `did-stop-loading`（`actions.mjs:162` `waitLoad`）。SPA 的数据渲染由 XHR/fetch 驱动，远晚于此事件——"页面加载完成 ≠ 内容就绪"。
- `NOT_READY` 的恢复建议是 `{action:"wait", ms:1200}`（`failure.mjs:24-28`），是**盲目再等**，AI 拿到后仍不知道要等到什么条件。
- 策略层 `AGENTS.md:103` 明确教 AI "iframe 不支持，停手"；`failure.mjs:34-38` 把 `IN_FRAME` 定为 `retry:false`。**现有设计是主动放弃 iframe**，不是没读全。

---

## 2. P1 就绪检测 · 做到最好的设计

### 2.1 核心原则：从"等时间"改成"等条件"

固定 sleep 有三个无解的毛病：快网络浪费时间、慢网络依然空壳、AI 无法判断"到底好了没"。最优解必须同时满足三点：

1. **条件可表达**：等待的目标是可判定的状态，不是毫秒数。
2. **判定可观测**：等待结束要带回"现在到底怎么样"的快照，而不是一个 `ok:true`。
3. **失败可恢复**：超时不算动作失败，要返回结构化现状，让 AI 决定是 scroll（懒加载）、还是 say（停手）。

### 2.2 接口设计：`wait` 扩展 `until`（不新增动作名）

不新增动作名是硬约束：compact 帮助只剩 12 字节，新增一个动作名连签名带规则必然爆掉（见 §4.1）。因此**扩展现有 `wait`** 是唯一优雅路径。

```js
// 向后完全兼容：不传 until 时，行为与今天逐字一致
{ action: "wait", ms: 800 }
{ action: "wait", selector: ".question" }

// 新增条件式等待（可组合，AND 关系）
{ action: "wait", until: { nodes: 15 }, ms: 5000 }
{ action: "wait", until: { text: "请对该课程进行评价" }, ms: 5000 }
{ action: "wait", until: { nodes: 15, text: "提交", stable: 2 }, ms: 8000 }
```

`until` 支持的四类条件：

| 条件 | 语义 | 信号来源 |
|---|---|---|
| `nodes >= N` | 可见可交互元素数达标 | 复用 `probe().n`，零额外成本 |
| `text: "关键字"` | 页面可见正文包含关键字 | 注入脚本新增 `hasText()` |
| `selector` | CSS 选择器出现 | 兼容现有 `find()`，**需扩展为递归同源 iframe**（与 P0 共用探针） |
| `stable: K` | 连续 K 次指纹完全一致 | 新增指纹采样，见 §2.3 |

### 2.3 稳定性判定：双条件 + 轻量指纹

只看"节点数达标"会被骨架屏骗（骨架屏也有 20 个可点占位块）。最优判定是 **正向条件 ∧ 稳定性**：

```
采样间隔 200ms；首次采样前先 sleep 200ms（给 DOM 一次更新机会）
每轮：probe → 正向条件是否满足 → 指纹是否与上一轮相同
连续 stable 轮全部满足 → ready
任一轮不满足 → 计数归零，继续轮询
到 deadline 仍未 ready → 返回结构化超时结果（不抛错）
```

指纹设计（关键取舍）：

- 取 `u + t + n + h`，其中 `h` 是正文前 200 字的轻量 hash。
- **为什么加 `h`**：题目文字常常是"元素数不变、文字异步填充"，只看 `n` 会误判为已稳定。
- **为什么不用 `err` 进指纹**：错误提示（如验证码倒计时）会持续变化，放进指纹会导致永远不稳定。错误单独作为 `blocked` 信号返回，不参与稳定判定。

### 2.4 `networkIdle` 为什么不能走 CDP（重要陷阱）

`wc.debugger` 已被 **AX 会话**（`ax.mjs:292-305`）和**隐私反指纹模块**共用，且约定"先 `isAttached` 再 attach、永不 detach"。再去抢 Network 域会打断两条既有链路。

**最优替代**：在 `PAGE_HELPERS_SOURCE` 注入脚本里 hook `fetch` / `XMLHttpRequest`，维护一个在途请求计数器：

```
window.__mbAgent.net.pending  // 在途请求数
window.__mbAgent.net.lastAt   // 最后一次请求完成时间戳
```

`networkIdle` 判定 = `pending === 0 && now - lastAt >= 300ms`。
注意这条计数器是**页面级、同源帧共享**——正好覆盖评教系统"iframe 里发题日请求"的场景，而 CDP 主帧方案反而覆盖不到。

### 2.5 页面助手版本升级（必须同步的三处）

新增 `hasText` / 指纹 / 网络计数器都要改 `PAGE_HELPERS_SOURCE`。当前幂等判定是硬编码 `v === 1`，漏改任何一处都会让旧页面里的新函数变成 `undefined`：

| 位置 | 当前 | 改为 |
|---|---|---|
| `page.mjs:11` | `PAGE_HELPERS_VERSION = 1` | `= 2` |
| `page.mjs:31` | `if (window.__mbAgent && window.__mbAgent.v === 1) return` | `=== 2` |
| `actions.mjs:118` | `window.__mbAgent.v === 1` | `=== 2` |

同时 `window.__mbAgent` 导出对象（`page.mjs:317`）加上 `hasText`、`fingerprint`、`net`。`hud.mjs` 的 `v === 1` 是另一套命名空间，**不要动**。

### 2.6 返回值设计：结构化现状，而不是布尔

```js
// ready
{ ok:true, ready:true, n:20, waited:3120, why:"nodes>=15 && stable(2)" }

// timeout（不抛错，让 AI 自己决定下一步）
{ ok:false, ready:false, n:2, waited:8000, why:"timeout",
  probe:{u:"/eval", t:"评教系统", n:2}, blocked:"" }
```

`AGENTS.md` 增一条判定规则：**`wait` 看 `ready` 而不是 `ok`；`ready:false` 时按 `n` 决定——`n` 很小就 `scroll` 找懒加载，`n` 够但 `blocked` 非空就 `say` 停手。**

### 2.7 失败分类联动（不改硬断言）

- `NOT_READY` 的 `hint` 从 `{action:"wait", ms:1200}` 升级为带条件的 `{action:"wait", until:{nodes:5}, ms:5000}`。**仍满足 check-agent 的 `hint.action` 是字符串、`retry===true` 两条断言。**
- 不新增失败码。`IN_FRAME.retry=false` 保持不动——那是 P0 的职责，P1 碰它会红（`check-agent.mjs:303`）。
- `recoverFrom()` 无需改动。

### 2.8 最优落地清单

| 文件 | 改动 |
|---|---|
| `electron/agent/page.mjs` | 升 v2；注入 `hasText` / `fingerprint` / fetch+XHR 计数器；`find` 扩展递归同源 iframe（与 P0 共用，可先留 flag） |
| `electron/agent/actions.mjs` | `inject()` 判 v2；`wait` 分支加 `until` 判定循环；返回值结构化 |
| `electron/agent/failure.mjs` | `NOT_READY.hint` 带条件 |
| `electron/agent/language.mjs` | `ACTION_SPECS` 的 wait.params 加 `until`；`ACTION_SIGS.wait` 改签名；`describe("wait")` 加条件分支人话 |
| `electron/agent/AGENTS.md` | 能力清单 wait 行、常见陷阱表加"异步渲染"、失败码表 hint 更新；**四个数字原样保留** |
| `scripts/check-agent.mjs` | 加断言：`until` 判定函数的纯函数单测、v2 版本三处一致 |
| `test/agentReady.test.ts` | 新建：纯 Node 假 wc 测四条件组合、稳定性、超时、向后兼容 |

### 2.9 真机验证方案（可复现）

造一个本地 HTML：初始只有 2 个按钮，3 秒后异步插入 20 个复选框并逐字填充题干。对照跑：

1. `observe` 直读 → 2 项（复现问题）
2. `wait ms:800` → 仍 2 项（证明固定 sleep 无效）
3. `wait until:{nodes:15}` → 等到后 20 项（证明条件等待有效）
4. `wait until:{stable:2}` 在骨架屏抖动场景 → 不提前返回（证明稳定性判定有效）

---

## 3. P2 问卷场景原语 · 最好形态（本次不实施）

用户已明确不做 P2。本节只回答"如果将来做，最好长什么样"，以及**为什么它必须排在 P0/P1 后面**。

### 3.1 依赖顺序不可颠倒

```
P0 iframe 穿透  ──►  P1 就绪检测  ──►  P2 问卷原语
（读到 iframe）      （题目渲染完）      （结构化列题）
```

- 没有 P0：P2 的 `survey()` 只能读到主帧外壳，等于没有。
- 没有 P1：题目还在异步填充时列出来的是半截题干，AI 会基于残缺信息行动。
- 所以"不做 P2"在当前阶段是**技术正确**的，不只是合规考量。

### 3.2 最优原语设计：`survey()` 只读列题

```js
{ action: "survey", limit: 50 }
// → { count: 12, items: [
//     { no:1, text:"教学内容清晰", type:"radio",
//       options:["非常同意","同意","一般","不同意"], checked:null }
//   ], hint:"只读定位；逐项选择需 AI 显式给出题号，提交需人工确认" }
```

设计要点：

1. **只读、只定位**：返回题号/题干/选项/类型/已选状态，**不返回"建议答案"、不提供 `answerAll` 参数**。
2. **逐项可审计**：AI 要选第 3 题的 B，必须发一条独立、带题号的动作，进入同一条时间线；不提供"一键全填 + 提交"。
3. **提交必人工确认**：沿用项目既有的写操作确认闸（参考 `scholar.save` 的 `CONFIRM_REQUIRED` 模式），AI 自造 confirmId 无效。
4. **学术诚信红线**：自动代填评教有学术诚信风险；原语定位为"帮人看清题目、辅助逐项操作"，不是"替人做决定"。

### 3.3 P2 的门禁代价（为什么更要等）

新增 `survey` 动作名要同步五处：`ACTION_SPECS`、`ACTION_SIGS`、`AGENTS.md`、`describe()`、`check-agent.mjs`。 compact 帮助当前 608 字节，加一个签名（约 +14 字节）就到 622，**直接冲破 620 上限**。

若将来真做 P2，必须先做一次**compact 预算重构**（例如把 5 条 rules 压成 4 条、或缩短 `clickAt` 签名腾字节），否则门禁会红。这笔额外成本也是"先不做 P2"的合理理由。

---

## 4. 门禁兼容总表（P1 落地前必读）

| 约束 | 当前值 | P1 落地时的注意 |
|---|---|---|
| compact 帮助字节 | 608 / 620 | `ACTION_SIGS.wait` 由 `wait([ms\|selector])` 改为 `wait([ms\|selector\|until])` = **+6 字节 → 614**。**不要加 compact rule**（会爆）。 |
| 动作字典 | ≥15 且无重名 | P1 不新增动作名，天然满足。 |
| AGENTS.md 数字 | 1982 / 1504 / 6558 / 2345 | 四个数字原样保留；新增说明写在表格外。 |
| AGENTS.md 动作名 | 每个浏览器动作都要出现 | wait 已在其中，无需补。 |
| `IN_FRAME.retry` | `false` 硬断言 | P1 不碰。 |
| `NOT_READY.retry` | `true` 硬断言 | P1 不碰，只升级 hint。 |
| 每个动作有人话 | `describe()` 全部覆盖 | 给 `describe("wait")` 加 `until` 分支即可。 |
| 助手版本 | v1 | 三处同步升 v2（§2.5）。 |
| 动作总超时 | 30000ms（`bridge.mjs:38`） | `wait` 的 ms 上限保持 10000，远低于总超时，安全。 |

---

## 5. 建议的落地顺序

1. **先确认 P0 是否纳入本轮**——它决定 P1 的探针是否要递归 iframe。若 P0 同期做，P1 的 `find` / `hasText` 直接用递归版本，一次到位；若不做，P1 先做主帧版，P0 落地后再补帧路由。
2. **P1 单独成批**：改 6 个文件 + 1 个新测试，纯 Node 自检先行，再真机对照验证（§2.9）。
3. **P2 冻结**：保持本文规划状态，不写代码；等 P0+P1 真机通过后，再评估是否值得为它重构 compact 预算。

---

## 6. 明确不做的事

- 不改 `electron/main.mjs`（行数棘轮约束）。
- 不新增失败码、不改 `IN_FRAME` / `NOT_READY` 的 retry 值。
- 不再给 compact 帮助加规则（12 字节余量经不起折腾）。
- 不抢 CDP 的 Network 域（会打断 AX 与隐私反指纹）。
- 不实现 P2 的任何写操作、一键代填或自动提交。
- 不改 `hud.mjs` 的命名空间版本。

---

*本文是规划文档，未修改任何源码，未打包、未安装、未提交。*
