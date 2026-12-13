# MiniBrowser 0.1.172 · 回答渲染与信息层级打包验证报告

日期：2026-12-13
范围：A 批次（P0 回答 Markdown 安全渲染）+ B 批次（P1 信息层级），**渲染先做**
约束：可回滚覆盖块、零 IPC、`main.mjs` 零加行、不碰起始页视觉层
口径：**只打包、只验证打包产物；未静默安装、未启动安装版**（本轮未要求安装）

---

## 1. 问题起点（代码事实，不是审美判断）

截图里 `**明早（12-12）**` 与表格 `| 22:10-22:30 | …` 直接出现在回答正文里。核对代码确认：
`renderCitedText()`（旧 app.js:16679）只做 `node.textContent = s`，**AI 回答从头到尾是纯文本，没有任何 Markdown 解析**。模型输出带格式，UI 原样倒出来。这是渲染缺陷，优先于一切审美优化。

P1 三条来自同一张截图：操作栏六个图标无文字、交付卡与追问糊成一块、追问建议取到早期问题「你好」而非当前四级冲刺问题。

---

## 2. 实装内容

### P0 · 回答 Markdown 安全渲染（`app.js`）

新增纯 DOM 拼装渲染器 `renderAnswerMarkdown(node, text, sources)`：

- **安全红线**：只用 `createElement` + `createTextNode` / `textContent`，渲染器源码零 `innerHTML`——模型文本永远不进 innerHTML。
- **语法子集**：只解析回答里实际出现的 `**加粗**`、`` `行内码` ``、`#` 标题、`-`/`1.` 列表、`| 表格 |`、空行段落，不引任何库。
- **角标合并**：`[n]` 与 `sources` 在一次遍历里渲染成 `.ai-cite`，沿用 http(s) 白名单；无对应来源时退化为普通文本。`javascript:` URL 被挡掉。
- **旧入口保留**：`renderCitedText()` 改为薄封装转发到新渲染器——历史回放/整段重绘自动获得能力，同时满足 `check-aichat.mjs` 对函数名的硬契约。
- **流式/落定分工**：delta 期间强制 `classList.remove('ai-md')`，气泡保持 `pre-wrap` 纯文本逐字追加、不逐字重排；`done` 落定时一次性切成 Markdown 渲染。落定切换带 `typeof` 守卫，兼容把 `handleAiChatEvent` 抠进 `new Function` 沙箱的单测。

### P0 · CSS（`app.css` 末尾 P0–P1 覆盖块）

- `.ai-bubble.ai-md { white-space: normal }` 覆盖 `.rt-bubble` 的 `pre-wrap`，块级元素之间不留空文本节点；段落自身仍 `pre-wrap` 保留换行。
- 表格：`border-collapse`、表头走 `--ng-3` 中性阶、外层 `.ai-md-table-wrap` 横向滚动，长表格不撑破气泡。
- 加粗/标题/列表/行内码均有对应层级样式，字号/行宽/字体栈一律未动（L 系列已定）。

### P1 · 信息层级（同名覆盖块）

- **操作栏收纳**：主栏由 6 个图标降为 5 个——过程 `⌁` 与朗读 `🔊` 收进「⋯」二级菜单，主栏保留复制/导出/赞/踩/更多；所有按钮补 `data-tip` 即时 tooltip（CSS `::after`，不再靠浏览器原生延迟 title）。
  - `toggleAiProcessInline()` 增加第三参数 `anchor`：菜单项点击即被移除，用仍在 DOM 的「更多」按钮定位宿主气泡，向后兼容旧调用。
- **卡片分隔**：追问区上方加 hairline 分隔与「接着问」小标题，把「操作 + 交付产物」和「下一步」分成两组。
- **追问取词修正**：`done` 落定时把本轮提问一次性固化到 AI entry 的 `question` 字段，追问生成与导出文档标题优先读它。根因是旧 `findAiQuestionBefore` 靠索引回溯，工作模式插入额外气泡时会取到早期的「你好」。实测第二轮追问已变为含「四级冲刺训练如何安排」，不含「你好」。

---

## 3. 验证结果

| 项目 | 结果 |
|---|---|
| `vitest run`（含沙箱单测） | **102 文件 / 965 测试全过** |
| `app:check` / `aichat:check` | PASS / 241 项 0 失败 |
| 新增 `md:render:check` | **26/26**（静态零 innerHTML + happy-dom 恶意样本） |
| `check-ui-tokens` | **170/170**（补 P0–P1 六条契约） |
| `motion:check` / `quality:check` / `color:contrast:check` | 37/37 / PASS / PASS，无回归 |
| `main-line-budget` | 退出码 0，`main.mjs` 零加行 |
| `verify:all:fast` | **66/67**，唯一失败为既有 `store:meta:check` 截图命名问题（历次无关项，未动） |
| 真机回读 · 源码态 | 回答渲染 **12/12**、配色 18/18、质感 18/18、动效 17/17 |
| 真机回读 · 打包产物 | 回答渲染 **12/12**、配色 18/18、质感 18/18、动效 17/17 |
| `update:check` / `package:hash` | 9/9 / 15 PASS · 2 WARN（未签名，本机自用已知取舍）· 0 FAIL |

`md:render:check` 关键断言：`<script>`/`javascript:` URL 被当文本或挡掉、表格/加粗/标题/列表/行内码/角标确实落地、`renderCitedText` 旧入口同样渲染。
真机回读关键断言：流式阶段 `**明早**` 裸露且无 `.ai-md`；落定后 `strong`/`table`/`h4`/`.ai-cite` 出现、`white-space: normal` 生效；「⋯」菜单含过程与朗读两项；追问取词绑定当前轮。

---

## 4. 交付产物

- 安装包：`release/MiniBrowser-0.1.172-20261213043404-nsis.exe`
- 大小：150.1 MB；sha256：`4981e4179294e86a05e2cf923f2cdf773175cbedf3aadea3b4f6b742d0cd605c`
- 包清单：226/226 与源码一致；未签名（本机自用）
- 证据：`release/answer-evidence/after-packed.json`（另有三套既有探针的 `after-packed.json`）

---

## 5. 途中修正（补拦网，不只修当前成品）

1. **门禁块边界共性缺陷**：`check-motion.mjs` / `check-quality.mjs` / `check-color-contrast.mjs` 原先从本块注释切到**文件末尾**，以后每追加一个覆盖块都会误报（本次 motion 误把新块的 `font-size` 当成 Q4 改字号）。三处统一截到下一个顶层 `/* =` 注释，同类误报从根上杜绝。
2. **流式换行折叠（真问题，非测试误报）**：整段重建时气泡已挂 `.ai-md`，导致流式期间 `white-space: normal` 把换行折叠成一团。delta 阶段显式移除 class，落定再加回。
3. **旧探针命名冲突**：仓库已有 tracked 的 `scripts/p0-ui-child.mjs` / `check-p0-ui.mjs`（12-10 的对话/产物回读，未接任何门禁）。未覆盖它们，新探针独立命名为 `answer-ui-child.mjs` / `check-answer-ui.mjs`，旧链已原样恢复。

---

## 6. 口径与待办

- 脚本只能证明「DOM 结构正确、不注入、计算样式落地」，**排版是否高级、动效是否顺手最终仍需安装版人眼定夺**。本轮按要求未安装。
- 未提交：`version-meta.json`（buildSeq=172）与本轮全部改动尚未 commit，记得随源码一起提交。
- release 目录中已有的 0.1.170 / 0.1.171 为更早构建，不含本轮渲染修复；本版 0.1.172 是首个含 P0+P1 的安装包。
