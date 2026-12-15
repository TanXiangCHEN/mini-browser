# MiniBrowser V2b 页面状态标签 + 自动分组建议 实施报告

日期：2026-12-15
状态：源码已实现、门禁全绿；**未打包未安装未提交**

## 一、背景与拍板

承接 V2a（最近工作卡）。判定文档 `MiniBrowser-首页方案落地判定-20261215.md` §V2b 给了四项改动，但实测发现文档写的「状态写入点复用现有回调」只对 `reading` 成立——AI 总结、学术引用都没有关联到具体 history URL 的现成回调。

两个决策点由用户拍板：

1. **状态数据源**：四态全自动，用 `activeTab().url` 关联（接受多标签误标风险）。
2. **自动分组**：按文档真建组，用户点确认后执行 `createTabGroup()` + 逐个 `setTabGroup()`。

## 二、改动清单

### `app.js`

**状态字段（五态）**
- 新增 `PAGE_STATUSES` / `PAGE_STATUS_LABEL` / `normalizePageStatus()`（未知值回落 `unread`）。
- `state.history` 读取时补 `status: normalizePageStatus(h.status)`；**旧数据天然兼容，不写盘迁移**。
- `recordHistory()` 新条目带 `status:'reading'`。
- 新增 `markPageStatus(status, url)`：用传入 URL 或 `activeTab().url` 关联历史条目，非 http(s) 或未命中静默跳过，不新建条目。

**四态写入点**
| 状态 | 写入点 | 方式 |
|---|---|---|
| `reading` | `recordHistory()` | 打开页面自动 |
| `summarized` | `handleAiChatEvent` 的 `ev.type === 'done'` | 活动对话 AI 有产出时自动（带 `typeof` 守卫） |
| `cited` | 学术 `[data-cite]` 锚点点击 | 引用登记时自动 |
| `archived` | 历史面板行状态点 | 点击五态循环，含 archived |

**渲染**
- 最近工作卡（V2a）与最近访问卡：复用 `.lb__rec` / `.rr-main`，加 `.rr-status` 小圆点（title 中文状态名）。
- 历史面板：每行加 `.dr-status` 切换按钮 + `.panel-search` 内状态筛选下拉；`filterPanelList()` 同时按关键词和状态过滤，切换状态就地更新 DOM 不整表重建。
- **状态字段不进 `startPageSig`**，避免每次状态变化整页重建（守 V2a 契约）。

**自动分组建议**
- `groupHintCandidates()`：遍历当前标签，排除已分组、localhost、IP，按 `hostOf()` 归桶，取首个 ≥5 同域名的桶。
- `renderGroupHint()` / `bindGroupHint()`：在 `#lbGroupHint` 就地渲染建议条，事件委托一次性绑定。
  - 「归到一组」：点击时重新取候选（防止标签已变），确认后 `createTabGroup(host)` + 逐个 `setTabGroup()`。
  - 「暂不处理」：localStorage `mini-browser.group-hint.v1` 记 24h 抑制。
  - **签名早退分支也刷新建议**（见下「真机发现」）。

### `app.css`
- `.rr-status` / `.dr-status`：7px 状态点，五态用现有语义变量 + 2 个固定色相区分，不建新配色体系。
- `.panel-search select`：筛选下拉最小样式。
- `.lb__group-hint`：建议条，复用 `--border` / `--surface` / `--brand` 等现有 token。

### 门禁 / 自检
- 新增 `scripts/check-page-status.mjs`（12 项），接入 `package.json` 的 `page:status:check` 与 `scripts/verify-all.mjs`。锁：五态常量、读时补默认不写盘、unknown 回落、reading 新条目、markPageStatus 不新建条目、四态写入点、**typeof 守卫**、状态不进签名、**签名早退刷建议**、同域名≥5 未分组、确认才建组、24h 抑制无新 IPC、样式复用 token。
- `electron/selftest/self-test.mjs`：阶段2b 分组还原探针改 async，`removeTabGroup` 后等两帧再读 DOM——修掉 `clean` 时真时假的随机红灯。

## 三、真机发现（为什么补了两处）

1. **签名早退吞掉建议条**：探针里清掉 24h 抑制后 `renderStartPage()` 不刷新 `#lbGroupHint`——因为 `startPageSig` 未变时直接 `return`，跳过了建议渲染。修：早退分支里也 `renderGroupHint` + `bindGroupHint`（就地，不整页重建）。已加门禁锁死。
2. **`new Function` 沙箱缺依赖**：`test/aiChatMultiConv.test.ts` 用 `new Function` 抠出 `handleAiChatEvent` 单跑，新增的 `markPageStatus(...)` 在沙箱里未定义 → `ReferenceError`。修：`typeof markPageStatus === 'function'` 守卫。已加门禁锁死。

## 四、验证

| 项目 | 结果 |
|---|---|
| `page:status:check` | 12/12 |
| `recent:work:check` | 11/11 |
| `intent:preview:check` | 20/20 |
| `app:check` | PASS（连跑 3 次稳定，clean=true） |
| `verify:all:fast` | 全量 ALL_GREEN |

真机 DOM 回读（Electron 加载真实页面，证据 `.tmp/v2b-out2.log`）：
- 历史面板 7 个状态点，点击 `reading → summarized` 循环生效，状态筛选下拉可见且过滤后仅剩 1 行；
- 6 个同域名未分组标签触发建议条；点「暂不处理」写入 24h 抑制并清空建议；清抑制后点「归到一组」**真建了 1 个组、6 个标签入组**。

## 五、边界与风险

- **多标签误标**：`summarized`/`cited` 用 `activeTab().url` 关联，多标签或 AI 侧栏开着时可能标错页——用户已确认接受。
- `archived` 靠手动点状态点循环，不是自动判定。
- 状态点颜色用 2 个固定色相 + 现有变量，不随 29 套主题变化（状态语义优先于主题美观）。
- 自动分组只统计当前打开标签、不碰 `state.shortcuts`；建组是用户显式确认后的真写操作（`saveState()`）。
- 所有改动**未打包、未安装、未提交**；当前真机仍是 0.1.190。
