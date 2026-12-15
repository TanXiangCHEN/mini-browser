# MiniBrowser 变更说明 — V1b 提交意图分流 + 窗口键遮挡修复

日期：2026-12-15
范围：首页提交路由、角标/占位提示、最近访问派生、窗口自绘键让位与可点性
状态：源码已实现、门禁全绿；**未打包、未安装、未提交**

> 本文只讲「改了什么、行为怎么变、怎么验收」。决策依据与实测推导见
> `MiniBrowser-V1b-提交意图分流实施报告-20261215.md`；红灯根因证据见当日工作日志。

## 一、变更摘要

| 类别 | 变更 | 影响面 |
|---|---|---|
| 缺陷修复 | 自绘窗口三键被学术抽屉盖住、点不到 | 所有整页主题 + 学术工作台；浮层打开时 |
| 缺陷修复 | 29 主题几何锁把固定标签宽度压回 186px | 标签固定功能 |
| 功能增强 | 起始页提交按输入类型分流，问答/任务转 AI 侧栏预填 | 起始页输入框 |
| 功能增强 | 角标增加「AI 问答」态、占位提示改写 | 起始页输入框下方角标 |
| 功能增强 | 网址直达的 brandSet 增加最近访问派生 | 地址栏输入识别 |
| 门禁加固 | 新增/升级 9 条静态断言 + 真机不变量断言 | 开发期自检 |

## 二、用户可见行为变化

### 起始页输入（本次主要变化）

| 输入示例 | 角标 | 回车后动作 |
|---|---|---|
| `C语言是什么`、`为什么天是蓝的`、`怎么安装软件` | AI 问答 | 打开 AI 侧栏，**预填原文**，不自动发送 |
| `总结这几页生成报告`、`帮我写一份报告` | AI 问答 | 同上 |
| `www.baidu.com`、`192.168.1.1` | 直达地址 | 原网址导航（不变） |
| `天气 北京`、`随便搜个东西` | 关键词搜索 | 原搜索（不变） |
| `论文:深度学习综述`、`scholar:xxx` | 学术研究 | 原学术工作台（不变） |

- **不烧 token**：所有 AI 分支只预填、不调用 `aiChatSend`，用户可改完再手动回车。
- **保守分流**：只正向命中问句/任务动词才转 AI，其余一律走原搜索——宁可漏判，不错判破坏网址直达。
- 占位提示由「搜索，或输入网址」改为「搜索网页、打开网址，或问我任何问题」。

### 窗口控制键

- 修复前：打开学术抽屉时，最小化/最大化/关闭三键被抽屉头部遮住，**中心点全部点不到**。
- 修复后：三键抬到抽屉之上（z-index 60），任意浮层打开时均可点；抬头文字与右侧刻度自动止于键区左侧。

### 标签固定

- 修复前：固定标签标题/关闭按钮隐藏了，但宽度仍是 186px（被 29 主题几何锁压回）。
- 修复后：固定标签稳定收窄为 40px。

## 三、文件级改动清单

### 产品代码

| 文件 | 改动 |
|---|---|
| `app.js` | 新增 `classifyHomeInput()`（保守启发式）、`prefillAiChat()`（预填不发送）；提交分支改为「学术优先 → AI 预填 → 原导航」；`syncKind()` 增加 `data-kind="ai"` 角标；占位提示改写；`intentParseConfig()` 的 `brandSet` 增从 `state.history` 最近 40 条派生，抽出 `intentBrandOf()` 复用，缓存签名纳入历史 host |
| `app.css` | 新增 `--winctl-safe-w: 140px`，叠加到 `.float-head` / `.sw-scale` / `.panel-head` / `.vertical-tabs .navbar` 的让位；`.win-controls` 加 `position:relative; z-index:60`；`.lb__kind[data-kind='ai']` 入强调色组；几何锁段补 `.app .tab.pinned { width/min/max:40px!important }` |

### 门禁 / 自检

| 文件 | 改动 |
|---|---|
| `electron/selftest/self-test.mjs` | 「学术面板抬头让位」断言升级为跨 WCO/自绘双模不变量：右边界 ≤ 键区左边界 + 三键中心命中自身；通用 caption 探针宽度改用合并变量 |
| `scripts/check-intent-preview.mjs` | 「提交分支不得出现 detectIntent」升级为提交分流契约（学术优先 → AI 预填 → 原导航，AI 分支不调 `aiChatSend`）；新增预填不发送、启发式先排除网址、角标同源、占位保留 id/focus、最近访问派生、AI 角标配色等断言；14 → **20 项** |
| `scripts/check-ui-tokens.mjs` | 新增自绘键让位契约 + 固定标签宽度锁契约静态断言；188 → **194 项** |
| `scripts/check-workbench.mjs` | `.float-head` padding 断言字面值同步为合并表达式 |

### 诊断脚本 / 报告（非产品代码）

- `.tmp/diag-caption-overlap.mjs`、`.tmp/diag-cap-hit.mjs`：真机矩形与 `elementFromPoint` 命中取证。
- `.tmp/diag-v1b.mjs`：提交分流真机 DOM 回读。
- `MiniBrowser-V1b-提交意图分流实施报告-20261215.md`：技术决策与实测推导。

## 四、验收结果

| 项目 | 结果 |
|---|---|
| `intent:preview:check` | 20/20 |
| `app:check` | PASS（抬头让位 OK、固定标签 OK） |
| `ui:tokens:check` | 194/194 |
| `search:guide:check` | 97/97 |
| `char:glyph:check` | 74/74 |
| `workbench:check` | ALL_GREEN |
| `verify:all:fast` | **77/77 ALL_GREEN** |

真机 DOM 回读（Electron 加载真实页面）：qa/task 转 AI 侧栏预填、url/search/scholar 走原路由、**`sentCount=0` 确认零次 AI 发送**；窗口键 `keysReachable=true`、`emRight=1113 ≤ keyLeft=1118`。

## 五、边界与未做项

- 五键意图（`navigate/search/local/command/siteSearch`）未改，`src/queryParser.ts` 未动；问答/任务判定完全在渲染层。
- 启发式是正向命中，短词「天气」「随便搜个东西」仍走搜索，属预期。
- 判定文档原设想「任务 → 自动化/计划确认」本轮未做，按用户决定改为预填方案。
- AI 侧栏一旦打开不因网址/搜索输入而关闭，预填框保留上次内容——现有 UI 行为，非本轮改动。
- 所有改动**未打包、未安装、未提交**；当前真机安装的仍是 0.1.190（主题导航溢出修复版），本次变更需重新打包安装才生效。
