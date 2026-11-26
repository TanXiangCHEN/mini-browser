# 变更说明：网站侧浏览轨迹伪装（P3）· 2026-11-25

> 面向团队同步。对应本轮最后一项交付 **v0.1.59**，已实现并实测到装机版。
> 基线口径：`源码存在 ≠ 门禁通过 ≠ 已打包 ≠ 已安装验证`，本文四项证据都给全。

---

## 1. 一句话结论

浏览器此前只在**请求头**层裁剪 Referer，网页 JS 仍能通过 `document.referrer` 和 `history.length`
反推出用户「从哪来、点了多少页」。P3 把「来源」与「历史深度」纳入**会话画像**，让 HTTP 头与页内 JS
读出**同一个假值**，并按隐私档位切换：标准档不伪装、强化档给画像假来源、隔离档对外一律 no-referrer。

最终交付：`release/MiniBrowser-0.1.59-20261125140450-nsis.exe`（已静默安装验收）。

---

## 2. 本批次版本脉络（同一天连续交付）

| 版本 | 交付 | 与本项关系 |
|---|---|---|
| v0.1.52 | 粘贴地址一键整片拷贝 UI | 功能项，独立 |
| v0.1.53 | 隐私 P0+P1：本地真库 / 对外假浏览记录（token + 回环双因素，真假双库） | 保护**本地引擎服务** |
| v0.1.57 | 装机版内置检索引擎（预编译产物随包） | 让 P0+P1 在装机版真正生效 |
| **v0.1.59** | **隐私 P3：网站侧 referrer / history.length / 档位联动** | **保护对网站暴露的那一面**（本说明主体） |

说明：v0.1.58 为中间构建（格式化前的 P3 包），已被 v0.1.59 取代，**不要分发**。

---

## 3. P3 具体改了什么

### 3.1 跨站顶层导航来源伪造

| 项目 | 内容 |
|---|---|
| 来源池 | `policy.mjs` 新增 `NAVIGATION_REFERRER_SOURCES`：空串（直达）+ 9 个常见入口（Google / Bing / 百度 / 搜狗 / 知乎 / GitHub / Mozilla / Hacker News 等） |
| 随机策略 | 按会话随机选一个并固定。不写死 google.com——全网用户都从同一来源进来本身就是稳定指纹，与反指纹「固定值即新指纹」同理 |
| 作用范围 | 主进程 `webRequest` **只改 `resourceType === "mainFrame"` 的跨站导航头**；子资源 Referer 保持原生，否则防盗链/登录会坏，且那也不是浏览轨迹 |

### 3.2 页内 `document.referrer` / `history.length` 与请求头同源

- 同一份 `sessionProfile` 通过 CDP 注入主世界，`referrer` / `historyLength` 随画像一起随机、一起固定。
- **服务端收到的头 == 页面 JS 读到的值**。两者一旦矛盾，就是被篡改过的铁证，比不改更糟。
- `history.length` 与来源联动：直达（无来源）给 1~3，有来源给 `HISTORY_LENGTH_RANGE = [2, 12]`。
  「没有来源却浏览过 12 页」是页面可自比对出来的矛盾体。
- 三个 getter（`document.referrer`、导航 timing 的 `referrer`（原生存在时）、`history.length`）全部包 `nativeGetter`，
  `Function.prototype.toString()` 显示 `[native code]`。
- `getState()` 只暴露 `navigationTrail` 的模式名（`off`/`fake`/`none`），**不暴露假来源 URL 与历史深度的具体数值**。

### 3.3 隐私档位联动

| 档位 | 导航轨迹模式 | 行为 |
|---|---|---|
| 标准 | `off` | 页内保持原生，请求头仍按既有 `trimReferer` 裁剪 |
| 强化（`DEFAULT_LEVEL = hardened`） | `fake` | 头与页内都给画像假来源 |
| 隔离 | `none` | 对外一律 no-referrer，头与页内同为空 |
| 自定义 | 由 `antiFingerprint` 及隔离类开关推导 | 同上三态 |

### 3.4 明确不做的边界（改了反而更危险）

- **iframe 整段跳过**：子框架 `document.referrer` 是父页面地址，subFrame 请求头也是父页面地址；改 iframe 会造成头 vs 页内不一致。
- **验证友好站点（GENTLE）跳过**：那里需要真实环境，别把自动化验证站点当靶子。
- **站内来源（同注册域含子域）保留真实值**：不含外部浏览轨迹，站点也依赖它做站内来源判断。

---

## 4. 两个实测踩坑（已修，值得团队记住）

1. **`document.referrer` 的原生 getter 在 `Document.prototype`，而 `Object.getPrototypeOf(document)` 是 `HTMLDocument.prototype`**。
   只取 own descriptor 会拿到 `undefined`，补丁**静默失效**，页面读到的还是真值。已改为沿原型链找真正的拥有者。
2. **本机 Chromium 142 的 `PerformanceNavigationTiming` 原型链上根本没有 `referrer` 属性**。
   凭空造一个等于多出伪造证据；现在仅当原生 getter 存在时才打影子 getter，门禁按「有则一致、无则不造」条件断言。
   （注：原生描述符实际继承在 `PerformanceResourceTiming.prototype` 上，取 own descriptor 同样会落空。）

---

## 5. 验证证据

| 门禁 | 结果 | 性质 |
|---|---|---|
| `privacy:trail:check` | **21/21 ALL_PASS**（内核提供原生 timing referrer 时另有 2 条条件断言） | 三档各起**真实 Electron**，跨站导航后由目标站服务端记录实际收到的 Referer，再读页内 `document.referrer` / `history.length` / getter 源码形状交叉校验 |
| `privacy:test` | **33/33** | 策略与注入脚本纯函数自检 |
| `verify:all` | 56/60；最终 `verify:all:fast` 40/41 | 失败均为既有环境项：`test`、`desktop:notepad`、`desktop:explorer`、`startup:check`（CA 证书警告拖累），与 P3 无关 |

强化档：服务端与页内同为画像假来源、真实来源未泄漏；隔离档：两边同为空；标准档：保持原生且未伪造历史深度。

### 装机版验收（v0.1.59）

- 安装包 202.1 MB，sha256 `4501e7b2a22ad655f8818e12ac4f7b73c281f37e0b4ef0b3145564bdc9b008b0`；
  **88/88 文件与源码一致**；静默覆盖安装 EXIT=0，安装版 `version-meta.json` = buildSeq 59。
- 安装产物内 `electron/privacy/{inject.cjs,policy.mjs,engine.mjs}` 均含 P3 代码：
  `TRAIL_APP_DIR="<安装目录>/resources/app" npm run privacy:trail:check` 三档 ALL_PASS。
- `installed:check` 通过（零主进程 node_modules、`node:sqlite`、群聊首启/重开回读一致）。
- `package:hash` 15 PASS / 2 WARN（未签名为本机自用已知取舍）。

> 注意：打包后的 exe 只会启动它自己的 main，无法当探针脚本宿主。验收时用源码里的同版本 Electron 二进制运行探针，
> 只把隐私模块路径指向安装产物。

---

## 6. 改动文件清单

| 文件 | 改动 |
|---|---|
| `electron/privacy/policy.mjs` | 新增来源池、历史深度范围、`navigationTrailMode()`；请求头消毒接入 trailMode / profileReferrer / navigation 判定 |
| `electron/privacy/engine.mjs` | 画像生成 `referrer` + `historyLength`；自洽校验；`webRequest` 三档分流；`getState()` 暴露模式摘要 |
| `electron/privacy/inject.cjs` | 主世界注入 `document.referrer` / 导航 timing referrer / `history.length`，`nativeGetter` 包装，三处边界跳过 |
| `scripts/check-privacy.mjs` | 扩展静态断言至 33 项（档位推导、画像自洽、不造原生没有的属性） |
| `scripts/check-privacy-trail.mjs` | **新增**：真实 Electron 三档交叉校验（支持 `TRAIL_APP_DIR` 指向装机版产物） |
| `package.json` / `scripts/verify-all.mjs` | 注册 `privacy:trail:check` 并纳入全量门禁 |

---

## 7. 已知遗留（非本轮引入）

- `verify:all` 4 项既有环境/单测波动：`test`、`desktop:notepad`、`desktop:explorer`、`startup:check`。
- 安装包未代码签名，Windows 首次运行会出 SmartScreen 提示；本机自用已知取舍。
- v0.1.57 / v0.1.58 旧包仍在 `release/`，分发时请以 v0.1.59 为准。

---

## 8. 团队复核方式

```bash
npm run privacy:test          # 33/33
npm run privacy:trail:check   # 21/21，真起 Electron
npm run verify:all:fast       # 40/41（1 项为既有环境项）
```

验收装机版时：先静默安装 `release/MiniBrowser-0.1.59-20261125140450-nsis.exe`，再执行

```bash
TRAIL_APP_DIR="$LOCALAPPDATA/Programs/omnibox-queryparser/resources/app" npm run privacy:trail:check
```
