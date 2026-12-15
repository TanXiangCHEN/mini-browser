# MiniBrowser V5a — 跨源搜索实施报告

日期：2026-12-15
状态：**源码已实施，全门禁通过；未打包、未安装**
基线：0.1.193（已安装版本，本次未改动安装包）

## 1. 口径确认与修正

确认按收窄范围实施，但对外覆盖率修正为：

| 来源 | 处理 | 口径 |
|---|---|---|
| 浏览器历史 | 渲染层直筛 `state.history` | 覆盖 |
| 书签 | 渲染层直筛 `state.bookmarks` | 覆盖 |
| 文献库 | 复用 `library:list({query})`，仅标题/DOI/标识符/作者/年份/会议 | 覆盖（标题级） |
| 笔记 | `papers.note` 不进查询 | **deferred，明确不做** |
| AI 工作模式内部 | 复用 `aichat:search({scope:'all'})` | 另一条通道，不并入 4/4 计数 |

因此对外表述为「3/4 + AI 内部复用」，不宣称 4/4 全覆盖。

## 2. 改动清单

### 2.1 `app.js`

- 新增 V5a 合流层：
  - `v5aWithTimeout()`：450ms 超时统一返回 `{ok:false, code:'TIMEOUT'}`，迟回结果由 `setTimeout` 标记吞掉；
  - `v5aTerms()` / `v5aScore()` / `v5aTitleHit()`：同源内排序，标题命中权重高于 URL/元数据；
  - `v5aLocalWebItems()`：历史/书签零 IPC 直筛，书签优先、URL 去重、扫描上限 400/200、单源 8 条；
  - `v5aLibraryItems()`：复用 `libraryList`，以首个 term 走 SQL `LIKE`，再本地要求全部 term 命中；
  - `v5aAiItems()`：复用 `aiChatSearch`，`NO_SESSION` / 拒绝 / 异常一律空结果。
- `runAiSearch()` 重写：层一先出结果，层二并行；`aiSearchSeq` 丢弃迟回；跨源固定顺序「网页 → 文献 → AI 内部」，总量 24，超限标 `truncated`。删除 `toast('搜索失败…')`，降级只显示空态。
- 搜索面板新增「网页」「文献」页签，占位文案改为「搜索历史 / 书签 / 文献 / 任务 / 产物…」。
- 结果行新增 `history` / `bookmark` / `library` 三类标签；点击网页结果走 `openUrl()`，点击文献结果走 `openPaperView()`；本地 snippet 为纯文本，高亮只落标题。

### 2.2 门禁与接线

| 文件 | 改动 |
|---|---|
| `scripts/check-v5a-search.mjs` | 新增，13 项静态契约 |
| `scripts/v5a-ui-child.mjs` | 新增，Electron 子进程真机 UI 回读 |
| `scripts/check-v5a-ui.mjs` | 新增，UI 门禁驱动 |
| `package.json` | 新增 `v5a:search:check`、`v5a:ui:check` |
| `scripts/verify-all.mjs` | 两项均纳入 fast 档（81 → 83） |
| `MiniBrowser-首页方案落地判定-20261215.md` | 补 §7.4 实施结论 |

`electron/main.mjs` **零改动**，仍为 6075 行；未新增 IPC 通道；`queryParser`、scholar SQL、`papers.note` 均未触碰。

## 3. 验证结果

| 门禁 | 结果 |
|---|---|
| `v5a:search:check` | **13/13** |
| `v5a:ui:check` | **10/10 ALL PASS** |
| `verify:all:fast` | **83/83 ALL_GREEN** |
| `npm test` | **109/109，0 fail** |

真机 UI 回读（记录型 IPC stub，真实 `app.js` / preload）覆盖：

- 7 个页签齐全（全部/网页/文献/任务/分组/产物/工作区）；
- `all` 查询同时出书签、历史、文献、任务，且顺序为网页 → 文献 → AI；
- `web` 查询只出历史/书签，且 `aiChatSearch` / `libraryList` 调用次数零增长；
- `library` 查询只出文献；
- `NO_SESSION` 与 450ms 超时均显示空态、无 toast、无「搜索失败」文案。

证据：`.tmp/v5a-static-final.log`、`.tmp/v5a-ui-final.log`、`.tmp/v5a-verify-all.log`、`.tmp/v5a-npm-test.log`；UI 证据 JSON 路径见 UI 门禁日志。

## 4. 门禁覆盖边界

- UI 探针的 IPC 为 stub，只验 DOM 合流与降级行为；
- 主进程无改动，由静态门禁断言 `main.mjs` 不含 V5a 标记；
- 文献 SQL 不改，由静态门禁断言 `buildWhere()` 不含 `note`，与既有 scholar 门禁共同保证；
- `eval:search:gate` 仍不在 fast 档，本次未触碰 `queryParser` 评分排序，因此未触发夜测。

## 5. 边界与未做

1. 跨源不比较分数，固定分组顺序；若后续需要真正混排，必须另行拍板并补 `eval:search:gate`。
2. 文献检索是标题级，摘要与笔记不进 V5a。
3. 历史/书签扫描上限 400/200，避免超大 state 阻塞输入；超限时标 `truncated`。
4. 本轮未打包、未安装；真机当前仍是 0.1.193，源码版本元数据未动。

## 6. 相关文档

- 判定与排期：`MiniBrowser-首页方案落地判定-20261215.md` §7
- 基线安装验证：`MiniBrowser-0.1.193-V3V4打包真机验证报告-20261215.md`
