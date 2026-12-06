# MiniBrowser S12b · 正文抓取、引用编号、联网开关

日期：2026-12-06
状态：源码完成并通过全部回归；**未提交、未打包、未安装**（当前已装 0.1.132）

## 0. 范围

S12 留下的三项一起落地：

1. 正文抓取 `web_fetch`
2. 搜索结果引用编号与前端可点击渲染
3. 联网搜索 UI 开关，与「工作模式」解耦

没有改历史库结构、搜索白名单、隐私筛查规则，也没有把联网变成默认行为。

## 1. 正文抓取 `web_fetch`

新增于 `electron/aichat/web-search.mjs`，由模型按 URL 显式调用，**不会**在 `web_search` 后自动抓全部结果。

安全边界：

- 只对公网 `http(s)` 发文；私网 / 回环 / 链路本地 / 非标端口 / URL 内凭据一律拒绝，复用 `assertSafeResultUrl`
- 重定向逐级复检，最多 2 跳；响应体 512 KB 上限，超时 8 秒
- 只接受 `text/html`、`text/plain`、`application/xhtml+xml`
- 去 `script/style/nav/footer/header/aside/form/svg/iframe/template` 后优先取 `article/main`，再解码实体、折叠空行
- 正文上限 6000 字，`maxChars` 可调小但不放大；回灌字段白名单只留 `ok/code/error/url/title/chars/truncated/text`

新增纯函数 `extractArticleText(html)` 与 `decodeEntityText(..., keepBreaks)`；摘要仍压成单行，正文保留段落换行。

## 2. 引用编号

- `web_search` 的最终结果按返回顺序编号 `ref: 1..n`，`compactToolResult` 白名单保留 `ref`
- 主进程发 `{ type: "sources", sources: [{ref, title, url}] }`，**只带三个字段**，不带摘要、不带 `attempts`
- 前端 `renderCitedText()` 把答案里的 `[n]` 渲染为可点击角标；只认本轮来源事件里的 ref
- 渲染全程 `textContent + createElement`，不把模型输出拼进 `innerHTML`；URL 再过一次 `http(s)` 协议校验
- 来源在 `done` 时挂到最后一条 AI 答案；切换 / 清空对话时清空，避免串对话

已知边界：历史回放只存可见文字，**不持久化引用来源**，所以旧对话里的 `[n]` 是普通文字，不是链接。这是刻意取舍——不为一角标改历史库 schema。

## 3. 联网开关

- `config.json` 新增 `webSearchEnabled`，**默认 false**；`publicState()` 暴露给渲染层，无需新增 IPC
- 面板 `.ai-toggles` 增加「联网」按钮，走既有 `aichat:config-set` 持久化，可随时关回零外发
- `session.mjs` 的 `webReady = cfg.webSearchEnabled === true && typeof deps.webSearch === "function"`：
  - 普通对话：挂 `web_search` + `web_fetch`
  - 工作模式：沿用原工具表，只在开关打开时补挂 `web_fetch`，已挂载工具按名字去重
- `WEB_SUFFIX` 明确告诉模型用 `[n]` 标注来源、只按需抓一两条正文、搜不到就直说
- `S3_TOOL_DEFS` / `S3_TOOL_NAMES` 一个字没动，原有「两种工作模式挂 S3 工具」的断言继续有效

## 4. 验证

| 项目 | 结果 |
| --- | --- |
| `aichat:check` | **129/129 PASS**（新增 4 项 S12b 断言） |
| 真实外网搜索冒烟 | PASS：Bing 3 条；百度 0 条→降级 Bing；DDG 超时→降级 Bing |
| 真实外网正文抓取 | PASS：`www.electronjs.org`，1592 字，1.4s |
| `eval:search:gate` | PASS，主卷指纹 `456cdcf2bff7` 未变，三卷 24/12/10 全过 |
| `eval:chat:gate` | PASS，60/60 |
| `verify:all:fast` | **57/57 ALL_GREEN** |

新增 npm script：`eval:web:fetch`。两个外网冒烟都不进 fast 门禁——外网不稳定，适合人工或定时跑。

端到端测试专门验证了「普通对话也能用联网工具」：mock 模型在非工作模式下调用 `web_search`，断言工具表含 `web_search`/`web_fetch` 且不含 `apply_patch`、`sources` 事件能发出、回灌带 `"ref":1`。

## 5. 遗留与状态

- 百度 / DuckDuckGo 本体仍是坏的，降级只保证拿得到结果，不修外部兼容性
- 私网拦截在 URL 字符串层，未覆盖 DNS rebinding；正文抓取不做正文来源可信度评级
- 代码仍未提交，`0fc56e9` 因代理 502 仍 `ahead=1`
- 未打包、未安装；已装 0.1.132，需重新构建安装才能让新能力生效
- 若安装，建议版本 0.1.133，按既有流程：关实例 → 归档中间目录 → 构建校验 → 静默安装 → 回读
