# MiniBrowser S12 联网检索健壮性实施说明

日期：2026-12-06
目标：把「有联网搜索但只有 Bing 真能出结果」升级为「从任一引擎入口进入都能拿到结果」，并让问题可被真实外网门禁发现。

## 1. 基线（降级前，真实外网）

新建 `eval/web-search/smoke.mjs`：对每个白名单引擎各发一次真实查询（固定无害词 `electron 应用开发`），只记条数/耗时/错误码，不记网页正文。

| 引擎 | 降级前 | 降级后 |
| --- | --- | --- |
| Bing | 3 条 | 3 条（bing:OK） |
| 百度 | **0 条**（HTML 正则解析跟不上现版页面） | 3 条（baidu:EMPTY_RESULTS → bing:OK） |
| DuckDuckGo | **超时**（国内不可达） | 3 条（duckduckgo:FETCH_FAILED → bing:OK） |

门禁判定：只有完整链路返回 0 条才 FAIL；单个引擎坏掉由降级兜底，attempts 里如实留痕。基线报告 `eval/web-search/smoke.baseline.json`，当前报告 `eval/web-search/smoke.report.json`。

npm 脚本：`npm run eval:web:smoke`。**不进 `verify:all:fast`**——真实外网不稳定，不能让它阻断本地门禁；适合人工/定时运行。

## 2. 失败自动降级

`electron/aichat/web-search.mjs`：

- 固定降级顺序 `[请求引擎, ...其余白名单引擎]`，每个引擎最多一次，最多三次，避免超时叠加。
- 触发条件：解析 0 条（`EMPTY_RESULTS`）或取页抛错（`FETCH_FAILED`）。
- **查询词只筛查一次**，降级复用同一个 `screened.query`，绝不因换引擎重新外发隐私串；隐私命中时零请求、零降级。
- 每次尝试记入 `attempts`（`{engine, code, items, ms}`），不含正文、不含 query。
- 全部失败返回 `{ok:false, code:"FETCH_FAILED", attempts}`，不抛异常。
- `compactToolResult` 的字段白名单不含 `attempts`，这些诊断记录不会回灌给模型。

顺带修复：`parseSearchHtml` 里模块级带 `g` 的正则对象有 `lastIndex` 跨调用残留风险，改为每次新建 RegExp。

## 3. HTML 实体解码

原来只处理 6 个实体，真实摘要里出现 `&ensp;&#0183;` 残留。现在：

- 命名实体白名单扩到 40+ 个（`ensp`/`emsp`/`hellip`/`mdash`/`lsquo`/`euro` 等），未知实体原样保留，不猜。
- 支持十进制（`&#0183;`）与十六进制（`&#x4e2d;`）数字实体，含前导零。
- 非法码点、UTF-16 代理区、控制字符折叠为空格，防止不可见字符注入。
- 解码后再去一次标签，避免 `&lt;script&gt;` 变成可见标签混进摘要。
- 实测：同一查询的摘要从 `2021年12月14日&ensp;&#0183;&ensp;沪ICP备…` 变成干净的 `2021年12月14日 · 沪ICP备…`，实体残留数 **0**。

过程中抓到并修掉一个实现 bug：十六进制分支误用 `slice(3)`，会把 `&#x4e2d;` 解成别的字符，已改为 `slice(2)`。

## 4. 验证

- `aichat:check`：**125/125**（新增 S12 实体解码 + 失败降级两组断言）
- `npm run eval:web:smoke`：**PASS**（三引擎入口均有结果）
- `eval:search:gate`：PASS（主卷指纹 `456cdcf2bff7` 未变，三卷 100%）
- `eval:chat:gate`：60/60 PASS
- `verify:all:fast`：**57/57 ALL_GREEN**

## 5. 已知边界

- 百度/DDG 本体仍是坏的，降级只保证「用户拿得到结果」，不修复外部引擎兼容性；若 Bing 也失败，整体仍会 `FETCH_FAILED`。
- 冒烟查询词固定，只能发现「完全无结果/超时」，发现不了「结果质量下降」。
- 未提交、未打包、未安装；当前已装版本仍是 0.1.132（不含 S12）。
