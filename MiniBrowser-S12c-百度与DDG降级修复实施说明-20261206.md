# MiniBrowser S12c · 百度与 DDG 降级修复实施说明

日期：2026-12-06　适用版本源码：0.1.132 基础上未提交的工作树

## 1. 目标与边界

用户要求把 S12 遗留的「百度 0 条、DDG 超时，只能靠降级到 Bing」一起修掉。本轮只动联网检索引擎层：

- 保持 `web_search` / `web_fetch` 的安全不变量不变（白名单、私网断言、隐私筛查、字段白名单）。
- 不碰 S6–S12b 的工作空间、对话历史、引用编号、联网开关等产品能力。
- 不为刷指标改任何评测期望。

## 2. 先定位，再改

### 2.1 百度：不是解析错，是三个问题叠加

| 层 | 实测现象 | 处理 |
| --- | --- | --- |
| 端点 | `www.baidu.com/s?wd=` 302 到 `ds_svcp.html` 验证码页 | 换成 `m.baidu.com/s?word=` |
| 页面结构 | 新版卡片：`data-log.mu` 才是直链，`h3` 是标题，`<!--s-data:...-->` 里是摘要 | 写百度专用解析器，不再用通用 `class=result` 正则 |
| 体积 | 真实结果卡片在 1.3 MB 之后，而搜索取页器 512 KB 就截断 | 搜索页限额 4 MB；正文抓取仍 512 KB |
| 请求头 | 带 `Accept-Language` 时移动版跳验证码；只发浏览器 UA 可拿到 1.9 MB 结果页 | 按引擎定制请求头 |
| TLS 指纹 | Node 直连/代理仍被反爬拦；Electron `net.fetch`（Chromium 栈）正常 | App 里优先走 Electron 网络栈，Node 自检路径保留原逻辑 |

### 2.2 DDG：网络层不可达，代码修不了

- DNS 被污染：`html.duckduckgo.com → 108.160.163.102`、`api.duckduckgo.com → 157.240.17.14`（Facebook IP），并非 DDG 真实地址。
- `html` / `lite` / `api` 三个入口：直连超时，代理 CONNECT 返回 502；硬指 Cloudflare IP 也不通。
- 因此从工具枚举和白名单里移除 DDG，第三引擎 slot 改为 **360 搜索**（`www.so.com/s?q=`）。
- 中间试过搜狗：桌面版与移动版都会跳 `captcha`，放弃，不把它写进产品。

360 的解析点很直接：`data-mdurl` 是目标直链，`[data-result-summary]` 是摘要，`res-list` 是结果块。

## 3. 代码改动

### 3.1 `electron/aichat/web-search.mjs`

- `SEARCH_ENGINES` / `OUTBOUND_HOSTS`：
  - `baidu → https://m.baidu.com/s?word=`
  - `so360 → https://www.so.com/s?q=`
  - 移除 `duckduckgo` 及其两个 host
- 解析器改为按引擎分派：`parseBing`（原正则）、`parseBaiduMobile`、`parseSo360`；三者都经过同一个 `collectResults()` 做 URL 断言、去重和字段裁剪。
- 取页器：
  - 按域名发不同请求头；
  - 支持系统 `HTTPS_PROXY` / `HTTP_PROXY` 的 CONNECT 隧道，目标 URL **先过白名单**，隧道只用于已校验目标，重定向逐跳复检；
  - Electron 主进程里优先用 `net.fetch`（Chromium 网络栈，带浏览器 TLS 指纹），失败才退回 Node 路径；两条路径的安全断言完全一致；
  - 搜索页上限 4 MB，正文仍 512 KB。
- 未知/下线引擎返回 `ENGINE_NOT_ALLOWED`，零请求零降级。

### 3.2 `electron/aichat/session.mjs`

工具 schema 的 engine 枚举同步为 `["bing", "baidu", "so360"]`。

### 3.3 自检与评测

- `scripts/check-aichat.mjs` 新增 2 项（总数 129 → 131）：
  - 引擎表：百度走移动版、DDG 被拒且零请求、工具枚举同步；
  - 解析器：百度 `data-log.mu` 与 360 `data-mdurl` 的真格式 fixture。
  - 旧降级用例的百度 mock 同步改成移动版卡片格式。
- 新增 `eval/web-search/smoke-electron.mjs` + `scripts/run-electron-smoke.mjs`，npm script `eval:web:smoke:electron`：在 Electron 主进程里对三引擎各发一次真实查询，**关闭降级**，只有引擎自己返回结果才 PASS。
- 旧 `smoke.mjs` 仍跑纯 Node 路径，保留降级兜底语义，报告头注明两者差别。

## 4. 实测结果

### 4.1 Electron 运行时（App 真实路径，`fallback: false`）

| 引擎 | 条数 | 耗时 | 结果 |
| --- | --- | --- | --- |
| bing | 3 | 1380 ms | OK |
| baidu | 3 | 1834 ms | OK |
| so360 | 3 | 1240 ms | OK |

报告：`eval/web-search/smoke-electron.report.json`。**三引擎均自行返回结果，零降级。**

### 4.2 纯 Node 路径（`smoke.mjs`，允许降级）

| 引擎入口 | 裸解析 | 最终链路 |
| --- | --- | --- |
| bing | 3 条 | bing:OK |
| baidu | Node TLS 指纹被拦 | 降级到 bing，3 条 |
| so360 | 3 条 | so360:OK |

这不是产品路径的失败；App 里走 4.1 的 Chromium 网络栈。报告：`eval/web-search/smoke.report.json`。

### 4.3 回归

| 项目 | 结果 |
| --- | --- |
| `aichat:check` | **131/131** |
| `eval:web:smoke:electron` | **PASS**（三引擎零降级） |
| `eval:web:smoke`（Node） | **PASS**（完整链路有结果） |
| `eval:web:fetch` | PASS，electronjs.org 正文 2000 字 |
| `eval:search:gate` | PASS，主卷指纹 `456cdcf2bff7` 未变，三卷缺口为空 |
| `eval:chat:gate` | 60/60 PASS |
| `verify:all:fast` | **57/57 ALL_GREEN** |

## 5. 已知边界

1. **纯 Node 冒烟里百度仍会降级**：Node 的 TLS 指纹被百度反爬识别；App 主进程实测正常。若脱离 Electron 单独调用该模块，需接受降级。
2. `smoke.baseline.json` 是 S12 的历史基线，里面还有已下线的 `duckduckgo` 条目，仅作历史对照，不代表当前引擎表。
3. 反爬规则随时会变，本轮按 2026-12-06 的页面结构验证；请求头差异（`Accept` / `Accept-Language`）是实测得出，不是通用规则。
4. 代理支持只接 `http:` 代理，`https:` 代理不猜；代理失败会自动退回直连。
5. 搜索页限额提高到 4 MB，单次检索内存开销比 S12 大；正文抓取仍是 512 KB。
6. 本轮**未提交、未打包、未安装**，已装版本仍是 0.1.132。

## 6. 验收方式

重新构建安装后，在联网开关打开的状态下问一个需要实时信息的问题：

- 引擎选百度：答案下方 `[1]` 角标应打开真实的百度结果站点，而不是 Bing 兜底；
- 引擎选 360：同理，来源应为 `csdn.net` / `electronjs.org` 等真实站点；
- 引擎不存在 `duckduckgo` 选项；模型若自行传 `duckduckgo`，应直接报参数错误且零请求。
