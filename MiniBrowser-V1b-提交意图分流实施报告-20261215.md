# MiniBrowser V1b 提交意图分流实施报告

日期：2026-12-15
状态：源码已实现、门禁全绿、**未打包未安装未提交**

## 一、背景与决策

承接 V1a（config 完整构造 + 意图角标，见 `MiniBrowser-首页方案落地判定-20261215.md`）。V1b 四项：提交按意图分流、placeholder 改写、模式显示别名、最近访问派生字段。

用户拍板的关键决策：问答/任务提交后**打开 AI 侧栏并预填、不自动发送、不烧 token**（不同于判定文档原设想的"问答→aiChatSend / 任务→计划确认"）。理由：失败面小、用户可改、符合"计划先出再确认"。

## 二、实测发现（决定实现方式）

用引擎实测 `parseQuery`（完整 config）对典型输入的输出：

| 输入 | intents | directives |
|---|---|---|
| C语言是什么 / 总结这几页生成报告 / 天气 / 怎么安装软件 | 全部 `search=1`，其余 0 | 空 |
| www.baidu.com / IP / localhost | `navigate=1` | 空 |
| 1+1 | `command=1` | 空 |

**结论：五键意图分不出"问答/任务"**（两者都判 search、零 directives）。所以分流必须用渲染层正向命中的保守启发式，而非读 intent 键。

## 三、改动清单

### `app.js`（起始页 workbench 作用域内）
1. **`classifyHomeInput(raw)`**：保守启发式。先排除 URL/域名/IP/localhost（防"www.什么.com"被误捕），再正向命中问句（中英文问号结尾、`什么/为什么/怎么/如何/哪/谁/是否/多少/吗/呢`、英文疑问词开头）或任务动词开头（`总结/生成/写/帮我/请/分析/对比/翻译/整理/润色/改写/提炼/归纳/继续/检查/优化`）→ 返回 `'ai'`；其余 `null`。
2. **`prefillAiChat(raw)`**：`openAiChat()` → `#aiChatInput.value = raw` → 派发 `input` 事件 → focus + 光标末尾。**不调 `aiChatSend`**。
3. **提交分支**：`handleScholarCommand`（不变，仍最优先）→ `classifyHomeInput === 'ai' && prefillAiChat` → 原 `normalizeInput`/`navigateActiveUrl`。
4. **`syncKind()` 角标**：学术之后插 `classifyHomeInput(raw)==='ai'` 分支，写 `data-kind="ai"`、文案「AI 问答」、title 提示"回车交给 AI（先预填，不自动发送）"。角标与提交路由同源。
5. **placeholder**：`搜索，或输入网址` → `搜索网页、打开网址，或问我任何问题`（仅改字面值，id 与 focus 监听不动）。
6. **`intentParseConfig()`**：`brandSet` 从 `state.shortcuts` + `state.history`（最近 40 条）派生；缓存签名纳入最近历史 host，历史变动即失效。host 提取抽成 `intentBrandOf()` 复用。

### `app.css`
- `.lb__kind[data-kind='ai']` 加入强调色组（与 url/scholar/engine 同色）。

### `scripts/check-intent-preview.mjs`
- "提交分支不得出现 detectIntent" 断言升级为**提交分流契约**（学术优先 → AI 预填 → 原导航，AI 分支不调 `aiChatSend`）；
- 新增 AI 预填不发消息、启发式先排除网址、角标 AI 别名同源、placeholder 保留 id/focus、brandSet 最近访问派生、AI 角标配色等断言。14 → **20 项**。

## 四、验证

| 项目 | 结果 |
|---|---|
| `intent:preview:check` | 20/20 |
| `app:check` | PASS（学术面板抬头让位 OK、固定标签 OK） |
| `ui:tokens:check` | 194/194 |
| `search:guide:check` | 97/97 |
| `char:glyph:check` | 74/74 |
| `verify:all:fast` | **77/77 ALL_GREEN** |

### 真机 DOM 回读（Electron 加载真实页面，证据 `.tmp/v1b-out.log`）
- 输入 `C语言是什么` → 角标「AI 问答」、`dataKind=ai`、AI 侧栏打开、输入框预填原文 ✓
- 输入 `总结这几页生成报告` → 同上 ✓
- 输入 `www.baidu.com` → 角标「直达地址」、走原导航 ✓
- 输入 `天气 北京` → 角标「关键词搜索」、走原搜索 ✓
- 输入 `论文:深度学习综述` → 角标「学术研究」、走学术工作台 ✓
- **`sentCount=0`：全程零次 AI 发送，确认不自动发、不烧 token** ✓

## 五、边界与风险

- 启发式是**正向命中**，宁可漏判（走搜索）也不错判（破坏网址直达）；"天气""随便搜个东西"等短词仍走搜索，符合预期。
- 五键意图本身未改（R1 门禁锁死），问答/任务判定完全在渲染层，不动 `src/queryParser.ts`。
- AI 侧栏一旦打开不因网址/搜索输入而关闭，预填框保留上次内容——属现有 UI 行为，非本轮改动。
- 判定文档原设想"任务→自动化/计划确认"本轮未做（用户改为预填方案）。

## 六、同轮修复的红灯（见当日日志）

`app:check` 原有"学术面板抬头让位"红灯经真机证明是 L10 自绘键引入的真 bug（抽屉盖住三键使其点不到），已修：自绘键抬层 z-index 60、`--winctl-safe-w` 让位、selftest 双模断言；并顺带清掉被其遮蔽的"固定标签宽度"历史红灯。全量门禁因此从 76/77 → 77/77 ALL_GREEN。
