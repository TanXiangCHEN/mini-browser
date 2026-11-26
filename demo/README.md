# Omnibox Lab · 地址栏 demo

把现有的 `parseQuery`（感知）和召回层（SQLite FTS + 本地 ONNX 真 embedding + 热表 / Trie）串成一个能真敲的地址栏。

## 启动

```bash
npm install
npm run demo          # 默认 http://localhost:4321
# PORT=5000 npm run demo   # 换端口
```

打开 <http://localhost:4321>。**首次启动若 `demo/.data/index.db` 为空，会自动播种示例数据**。

也可以直接双击 `demo/start.cmd`（或指向它的桌面快捷方式）：自动检查 4321 端口、启动服务、等待就绪后打开浏览器；服务日志显示在同一窗口，按 Ctrl+C 或关窗口即停止服务。

> `start.cmd` 故意保持**纯 ASCII**。cmd 批处理按系统代码页（中文 Windows 为 GBK/936）解析，UTF-8 中文行或中途 `chcp 65001` 会吞字节并把 `echo` / `start` 行拆成命令执行。中文提示与全部启动逻辑放在 `demo/launch.mjs`（UTF-8 源码，Node 用 Unicode API 输出控制台）。
>
> 两个 worker 的默认入口是 `src/recall/storeWorker.entry.mjs` 与 `workerRuntime.entry.mjs`：它们在 worker 线程内通过 `tsx/esm/api` 的 `tsImport()` 注册 loader 后再加载 `.ts` 实现，用于兼容 Node 22.22+ 的原生 strip-only TS 加载器（它不补无扩展名导入，也不支持 constructor parameter property）。不要改回直接指向 `.ts`。

## 播种示例数据

- 服务启动时自动播种（库为空时）。
- 也可以手动调用：`curl -X POST http://localhost:4321/api/seed`
- 页面右上角「重新播种示例数据」按钮等价于调用该接口。

示例数据在 `demo/seedData.ts`，约 46 个真实站点 URL（首页 / 栏目 / 榜单 / 文档，不用编造深链）。其中两组是**同正文、不同 URL**：

| 组 | 地址数 | 用于演示 |
| --- | --- | --- |
| MDN Fetch API 中文 / 英文 | 2 | 一次正文检索展开两个别名 |
| 知乎热榜入口（主链 / 分享 / 移动 / App） | 4 | 超过 `maxAliasesPerDoc = 3`，返回 3 条且 `moreAliases = 1` |

搜索预设「争议」可以看到第二组：命中正文、展开 3 条候选，各自带 `+1 别名`；
预设「热榜」命中的是别名标题，直接命中不受每 doc 3 条上限约束，会返回全部 4 条。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/query` | body `{ "input": "..." }`，返回 `parse`、意图分布、候选（含 `matchRanges` / `moreAliases`）、各通道耗时、`dropped`、总耗时与预算判定 |
| POST | `/api/seed` | 播种示例数据（幂等，按 URL upsert） |
| GET | `/api/status` | `documents` / `aliases` 行数、FTS 行数、冷启动耗时、预算等 |

## 前端

`demo/index.html` 零构建、单文件。由本地服务托管，也可以直接双击打开：
此时页面会尝试直连 `http://localhost:4321`（后端已开则照常可用），
没有后端时展示静态骨架并给出启动提示，不会白屏。

- 输入即搜，`↑` `↓` 选择、`Enter` 执行、`Esc` 清空。
- `>` 命令模式、`@` 站内模式、`!g` 引擎标记在输入框右侧实时显示。
- 高亮只用后端数据：候选标题/URL 用 `matchRanges`；原文映射用
  `restStart + offsetMap[token.start/end]` 把 `tokens` 换算回原始输入区间，
  前端不做任何字符串匹配（可在「原文高亮」一行看到全角输入的真实映射）。
- 诊断区常驻：意图条形图、本次通道与耗时、总耗时与 30ms 预算判定。
- 向量通道用本地 ONNX 真 embedding（见下节）；相关度下限统一在
  `src/recall/vecConfig.ts`，由 `npm run eval:calibrate:lang` 按语种标定，换模型必须重标定。

## 本地 embedding 模型

向量通道已换成真实语义模型，不再是 2048 维符号哈希词袋：

| 项 | 值 |
| --- | --- |
| 模型 | `BAAI/bge-small-zh-v1.5`（ONNX 量化版，登记在 `models.registry.json`） |
| 维度 | 512 维（登记表按模型记维度，换模型时断言会跟着变） |
| 运行时 | `fastembed` + `onnxruntime-node` CPU；启动后完全离线 |
| 资产位置 | `models/bge-small-zh-v1.5/`（约 24 MB；A/B 用的旧模型放 `models/ab/`） |
| 预热 | `warmupEmbedder()` 在服务/评估启动时调用，模型加载不计入查询延迟 |
| 批量灌库 | `embedBatch()` 一次算完全部文档向量，避免逐条串行推理 |

模型文件只在**准备阶段**需要下载（HuggingFace 不可达时可用 `https://hf-mirror.com`，
`fastembed` 的 `HF_ENDPOINT` 环境变量即为此准备），运行时不访问任何外部服务；
缺文件时会明确报错，不会静默退回词袋。

余弦下限**按查询语种**取值：`npm run eval:calibrate:lang` 在 hard#1 与 holdout2 上
扫 0.60→0.85 的真实召回曲线，取「holdout2 一条不掉、hard 最多容忍掉 1 条」的最高阈值，写进
`src/recall/vecConfig.ts` 的 `MIN_VEC_SCORE_BY_LANG`（同时落盘到
`eval/thresholds.<模型>.json` 供复核）。store / eval / demo 三处共用同一张表。
**换模型或换成真实网页语料后必须重跑标定**，旧阈值会放进大量噪声。

### 真实网页语料上的评估（v4）

v3 的 600 篇是程序生成的模板页，`eval/calibrateReal.ts` 已证明它的语义空间会塌缩，
真模型的收益测不出来。v4 换成真实抓取页面，工具链与 v3 基线完全隔离：

| 命令 | 作用 |
| --- | --- |
| `npm run corpus:real` | 抓真实页面 → `eval/corpus.real.jsonl`（遵守 robots、限速、可重跑） |
| `npm run eval:build:real` | 从真实页面文本派生查询 → `eval/queries.real.jsonl` + `.stats.json` |
| `npm run eval:calibrate:real` | 在真实语料上重跑向量分布标定 |
| `npm run eval:real` | 完整评估，写 `eval/baseline.real.json` / `latest.real.json`（不覆盖 v3 的 `baseline.json`） |
| `npm run eval:real -- --min-vec 9 --no-write` | 关掉 vec 通道做消融对照（不写文件） |

查询文本逐字来自真实页面并过字面唯一性门禁，**但仍不是真实用户查询日志**——它解决的是
语料分布，没有解决查询分布；完整口径见 `eval/buildRealQueries.ts` 文件头与
`eval/queries.real.stats.json`。向量阈值刻意沿用 v3 标定值，不按本语料重调，
避免对单一语料过拟合。

### 延迟测量口径（冷/热双峰与模式感知）

评估与 `--compare` 的 p95 不再被环境噪声误判，靠两条修复：

1. **计时前完整预热 1 遍**（`--warmup-passes 1`，默认）：让本进程内的 worker 线程、SQLite 页缓存、
   ONNX 线程池与 JIT 进入稳态，预热结果丢弃、**不进门禁、不进正式指标**。注意预热只能稳定
   **进程内**状态，不能消除跨进程冷/热双峰。
2. **`--compare` 对 p95 做模式感知三区带**：同一实现连续独立进程 p95 呈冷/热双峰
   （v4 快态 ~21–25ms / 冷态 ~29–31ms；v3 快态 ~15–18ms / 冷态 ~21ms），双峰来自每次
   `npm run eval` 启新 tsx 进程的冷/热状态（CPU 调度 / 页缓存 / ONNX 线程池），**不是代码回归**。
   基线取常驻 warm worker 的快态稳态值（v3 15.30ms / v4 21.31ms）。判定按相对差三区带：
   - **≤ 30%**：同态——仅在绝对增加 > 5ms 才判 FAIL（远超同态抖动 ≤~4ms）；
   - **30%–75%**：中间带——可能是冷/热方差也可能是中等真实劣化，无法区分，标「不可判定（需复跑确认）」，不误判 FAIL；
   - **> 75%**：严重劣化——远超实测冷/热噪声（≤46%），必判 FAIL。
   因此冷/热跳变（实测 ≤46%）全部落在中间带不误报，同态内 21→25（Δ4ms）不误判，真正 >5ms 的同态回归与严重劣化仍捕获。
   `eval/gate.ts` 的 `evaluateGate` 与 `runEval.ts` 的 `compareWithBaseline` 实现此逻辑；
   `npm test` 的 `test/evalGate.test.ts` 覆盖三区带与各边界。

## 迷你浏览器集成（/app）与内部打开（实验）

`GET /app` 托管项目根目录的 `index.html`（迷你浏览器）。它的地址栏已接入本引擎：

- 输入即搜：debounce 100ms 调 `POST /api/query`，AbortController 丢弃旧在途请求；高亮只用后端 `matchRanges`。
- 回车语义：候选行（直达/引擎候选/搜索兜底）↑↓ 选择、Enter 执行；引擎离线时回退本地子串匹配与 `normalizeInput` 判定。
- 反馈闭环：导航后 fire-and-forget 调 `POST /api/visit`；首次启动把书签/快捷入口批量回写一次（localStorage 标志 `mini-browser.omniSynced.v1`）。
- 内部打开：目标站点发 `X-Frame-Options`/CSP 禁止 iframe 内嵌时，被拦卡片提供「内部打开（实验）」——iframe 改走 `GET /proxy?url=…`（服务端抓取、剥嵌入限制头、注入导航拦截脚本，只读浏览）。失败时卡片与服务日志都会显示具体错误码（ENOTFOUND / ETIMEDOUT / ECONNRESET…）。抓取超时 30s；浏览器侧代理加载等待 40s。
- 登录墙站点不走代理：知乎等强登录墙站点对**任何无 Cookie 请求**一律 302 → 登录页/风控 404（换 UA 无效，实测）。这类站点在 `index.html` 的 `OMNI_ANTIBOT_HOSTS` 清单里强制直连 iframe（能看到正常登录页）；跨站 iframe 本身拿不到用户 Cookie（SameSite），所以在迷你浏览器里登录知乎不可行，完整体验请用「在新窗口打开」。
- 代理页 sandbox 隔离：代理页与浏览器**同源**（都是 localhost:4321），不隔离的话被代理站点的 JS 可凭同源特权改写 `parent.location`/操纵父页面，把整个迷你浏览器替换掉（表现为「无法返回主页」）。代理 iframe 统一加 `sandbox="allow-scripts"`（无同源/无顶层导航/无弹窗/无表单），页面只能安静渲染；被隔离后父页面读不到其标题，代理标签的加载真实性由服务端与 postMessage 通道保证，不参与「加载过快」误报判定。
- 工具栏「↗ 在新窗口打开当前页」：无页面时禁用；当前站点在登录墙清单（`OMNI_ANTIBOT_HOSTS`）内时按钮高亮（accent），一键切出到系统浏览器获得完整登录态。
- GitHub 快速通道：不同 GitHub IP 的吞吐差异巨大（实测 2s vs 20s+），引擎对 `github.com` 并发竞速多个候选直连 IP（`PROXY_IP_CANDIDATES`，TCP 指向候选 IP、SNI/Host 仍是原域名）+ 系统 DNS 直连兜底，取最先成功的一路；成功页短时缓存 5 分钟。实测首页整页 ~1.6s、重访 ~15ms。IP 失效时直接增删该表即可。
- 数据目录可用 `OMNIBOX_DATA_DIR` 环境变量覆盖（测试用一次性目录，避免污染 `demo/.data`）。
- 服务端抓取跟随代理：`start.cmd` 启动时若检测到代理环境变量（`HTTPS_PROXY`/`HTTP_PROXY`）或 Windows 系统代理（注册表，只读），会注入 `NODE_USE_ENV_PROXY=1`（Node ≥24.5 生效，旧版忽略无害）让引擎 fetch 认代理；`NO_PROXY` 恒排除本机地址。目标站点在网络层不可达时任何渲染方式都无效，卡片会如实显示原因。

## 重置索引

换模型后落盘索引里的旧向量本来就不能用了：`cosine` 遇到维度不匹配会直接判 0，
不会按 `min(a.length, b.length)` 硬算出一个无意义的相似度。

这件事现在由**模型指纹**自动处理，不需要手动删库：库里的 `meta.embed_model`
（形如 `bge-small-zh-v1.5@512`）与当前模型不一致时，打开索引会清空 `chunks.vec`
并打印一行警告——正文、块边界、FTS 倒排、拼音、热表全部保留，
语义通道随页面重新入库逐步重建。

只有怀疑索引本身损坏（而不是换模型）时，才需要人工重置：

```bash
rm -rf demo/.data && npm run demo
```

## Web 完整模式（`/app` 默认，无头 + 高 DPI 无损投屏）

**`/app` 默认就是完整模式**（服务端真实 Chromium）；`/app?legacy=1` 才回退到旧的 `iframe + /proxy` 只读路径。`/app?kernel=1` 与默认等价，保留给验证脚本与书签。内核连续 3 次连不上时，页面会给出「切换到只读模式」的降级入口，不会白屏：

```text
/app（默认）  ⇄  ws://127.0.0.1:4321/kernel  ⇄  CDP  ⇄  本机 Chrome / Edge（默认无头，无原生窗口）
  （投屏 + 输入）      （自定义白名单协议）        （原始 origin 的真实页面）
```

为什么必须换内核：文档代理会把页面 origin 改成 `localhost`，WebAuthn 的 RP ID、OAuth 的 `redirect_uri`、支付 3DS 的顶层导航、DRM 授权 origin 与 SameSite Cookie 都会失效——这些在应用层补不齐。真浏览器里页面以**自己的 origin** 运行，Cookie / localStorage / 登录态 / `window.open` 的 opener 关系全部原生保留。

### 启动与验证

```bash
npm run demo                      # 服务：http://localhost:4321（默认无头 + FORCE_DPR=2.5）
OMNIBOX_KERNEL_HEADED=1 npm run demo   # 回退有头：任务栏会出现一个 Chrome 图标
# 浏览器打开 http://localhost:4321/app        → 完整模式
#             http://localhost:4321/app?legacy=1 → 旧只读模式
npm run verify:kernel             # 自动拉起服务 + 跑完整能力矩阵 + 关闭
OMNIBOX_KERNEL_WEBAUTHN=1 npm run verify:kernel   # 含虚拟 Passkey 认证器
PORT=4399 npm run verify:kernel   # 4321 已被占用时换端口（脚本用独立内核 profile，不复用旧进程）
```

> 验证脚本自带隔离：自己拉服务时使用 `demo/.data/verify-profile/`，避免 ping 到上一次遗留的内核并复用它，否则「默认无头 + FORCE_DPR=2.5」测到的是旧进程。`--no-server` 复用已运行服务时跟随该服务的默认 profile。
>
> **改动 `kernelServer.mjs` / `server.ts` 后必须重启 `npm run demo` 才生效**；服务端模块不会热重载。重启前先关掉旧内核窗口（或删 `DevToolsActivePort`），否则 `ensureBrowser()` 会复用仍在运行的旧内核实例，画质与模式仍是旧的。`/kernel.js` 与 `index.html` 是 `no-store` 每次读盘，刷新页面即可生效。

首次连接 `/kernel` 才懒启动 Chromium（约 1–2s），不影响 `/api/*` 检索与默认 `/app`。内核文件：

| 文件 | 作用 |
|---|---|
| `demo/kernelServer.mjs` | Chromium 进程管理、CDP 客户端、零依赖 WebSocket 桥、白名单命令 |
| `demo/remoteKernel.js` | /app 侧的投屏与输入遥控器（无损帧 + DPR 上报 + 鼠标/键盘/IME） |
| `scripts/verify-web-kernel.mjs` | 能力矩阵与端到端 UI 冒烟 |

### 为什么不再「冒出谷歌」/ 有头回退时窗口去哪了

**默认无头**（用户确认）：内核以 `--headless=new` 运行，没有原生窗口，Windows 任务栏不会再出现 `about:blank - Google Chrome` 图标或悬停预览——这是从根上消除，而不是把窗口藏起来。

之前那个窗口是**渲染内核本体**（不是网站弹窗、也不是多开了一个浏览器）：有头模式 = 真实 Chrome 进程，Windows 必然给它任务栏按钮。有头回退时仍保留下面这些处理：

- 启动参数 `--window-position=-32000,-32000` + `hello` 阶段立刻用 browser 级 CDP `Browser.setWindowBounds` 把窗口移出屏幕（**不等 attach**），窗口保持 `normal`，合成器照常推帧；
- 初始空白页标题设为「迷你浏览器渲染内核（无需操作）」，任务栏预览不再显示 `about:blank`；
- 启动时的初始 `about:blank` 标签会被复用为第一个页面标签，不再每开一个标签就 `/json/new` 堆一排空白标签；
- 关闭最后一个标签前先补一个保活空白页，否则有头 Chrome 会整个退出、下次连接要重新懒启动；
- **禁止内核导航到本服务的 `/app`**（`navigate` 白名单层直接拒绝，无头下同样生效）：否则会出现「遥控器里投屏遥控器」的无限套娃，正是那种「窗口里又套一个迷你浏览器」的画面来源。

用 `OMNIBOX_KERNEL_HEADED=1` 显式回退有头时，任务栏图标和悬停预览**必然重现**（移出屏幕 ≠ 从任务栏消失，这是 Windows 窗口模型的限制）。需要平台 Passkey、屏幕共享或依赖真实窗口的站点时才开它；窗口仍会被移出屏幕，不抢焦点、不影响投屏。

`OMNIBOX_KERNEL_SHOW_WINDOW=1` 可以让有头窗口留在屏幕上调试；`windowhidden` 事件如实回报 `hidden/mode/left/top`，`ready` 事件回报 `windowsHidden/windowTitle/forceDpr`，验证脚本据此判定。

### 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `OMNIBOX_KERNEL_BROWSER` | 自动探测 | 指定 Chrome/Edge/Electron 可执行文件 |
| `OMNIBOX_KERNEL_HEADED=1` | **无头** | 显式回退有头（平台 Passkey / 屏幕共享等需要真实窗口时）；任务栏会重现一个 Chrome 图标 |
| `OMNIBOX_KERNEL_HEADLESS=1` / `OMNIBOX_KERNEL_HEADED=0` | — | 旧变量，保留兼容；语义都指向默认的无头模式 |
| `OMNIBOX_KERNEL_FORCE_DPR` | **2.5** | 仅无头模式生效，1–3；默认 2.5 对齐本机 `/app` 的 `devicePixelRatio=2.5` |
| `OMNIBOX_KERNEL_SHOW_WINDOW=1` | **隐藏内核窗口** | 仅回退有头时有效：让内核窗口留在屏幕上（调试用） |
| `OMNIBOX_KERNEL_FRAME_PNG=1` | **JPEG q95** | 强制 PNG 无损帧（截图/静态审阅用）；默认 JPEG 已是 q95，打字/交互跟手 |
| `OMNIBOX_KERNEL_FRAME_QUALITY` | 95 | JPEG 质量 1–100；q95 文字几乎无振铃，q72 才明显 |
| `OMNIBOX_KERNEL_PROFILE_DIR` | `demo/.data/browser-profile` | 隔离内核 profile（验证脚本用 `verify-profile`） |
| `OMNIBOX_KERNEL_WEBAUTHN=1` | 关 | CDP 虚拟认证器，让需要通行密钥的站点走完注册/登录 |
| `OMNIBOX_KERNEL_SECURE_TLS=1` | 放行 | **关闭**自签名证书放行（默认按需求放行） |
| `OMNIBOX_KERNEL_PROXY` | 空（沿用系统代理） | 显式指定内核出网代理，访问 github.com 等需代理站点必备。例如 `http://127.0.0.1:7890`、`socks5://127.0.0.1:1080`。**注意：内核是独立 Chromium，不会继承主浏览器的「扩展 / VPN 应用」代理**，这类站点须用此变量提供一个本地代理端点 |
| `OMNIBOX_KERNEL_PROXY_BYPASS` | `127.0.0.1;localhost;<local>` | 不走代理的地址列表（`;` 分隔），默认让本机/内网站点直连，不影响自签名证书与内网访问 |
| `OMNIBOX_DATA_DIR` | `demo/.data` | 数据目录（内核 profile 默认在其 `browser-profile/`） |

### 画面清晰度

默认 **无头 + `--force-device-scale-factor=2.5` + JPEG q95 帧**，帧的物理像素与屏幕 **1:1 对齐**。之前发糊是三层叠加造成的（已修复）；PNG 无损仍可由 `OMNIBOX_KERNEL_FRAME_PNG=1` 开启。

| 原因 | 修复 |
|---|---|
| `Emulation.setDeviceMetricsOverride` 固定 `deviceScaleFactor: 1`，高 DPI 屏把 1x 位图放大 | 前端 `remoteKernel.js` 上报 `stage` 尺寸与 `devicePixelRatio`，服务端按该 DPR 渲染（限 1–3） |
| `Page.startScreencast` 的 `maxWidth/maxHeight` 按 CSS 尺寸传，把已渲染的高分辨率帧又降采样回去 | 改为 `CSS 尺寸 × DPR` 的物理像素上限 |
| JPEG `quality: 72`，文字有压缩振铃 | 默认 JPEG **q95**（振铃可忽略）；打字/交互跟手远胜 PNG。需像素级无损时 `OMNIBOX_KERNEL_FRAME_PNG=1` |

`frame` 事件的 `w/h` 仍是 **CSS 尺寸**（前端据此换算鼠标坐标），`pw/ph` 才是目标物理像素——CDP `metadata.deviceWidth/Height` 是 DIP，不能当物理尺寸用，误用会让高 DPI 下点击整体偏移。验证脚本直接解析 PNG/JPEG 图片头读真实像素：默认 1280×720 CSS → 1280×720 帧（约 33 KB）；`dpr=2.5` → **3200×1800 帧**（约 138 KB），坐标语义仍为 1280×720。本机 loopback 下无损帧完全可行。`resize` 带 120ms 防抖且去重，避免拖动窗口时反复重启 screencast 造成黑帧；重连后会重新上报尺寸与 DPR，不会退回 1x。

> **无头不再意味着变糊**：Chrome 157 无头模式确实不响应 `Emulation.setDeviceMetricsOverride.deviceScaleFactor`，但加启动参数 `--force-device-scale-factor=2.5` 后实测帧为 **3200×1800**、CSS 视口仍 1280×720、`devicePixelRatio=2.5`，坐标语义不变。因此默认无头既没有原生窗口，也保住了高 DPI 1:1 清晰度；代价只剩平台 Passkey 认证器（用 `OMNIBOX_KERNEL_WEBAUTHN=1` 补虚拟认证器）。本机 `/app` 实测 `devicePixelRatio=2.5`，旧代码固定 1x 出图再放大 2.5 倍，正是之前观感模糊的主因。

### 文字输入（键盘 / 中文 IME / 剪贴板 / 焦点）

输入链路：`/app` 里的透明 `textarea#kernelIme` 承接真实键盘与 IME → WS 白名单命令 → CDP `Input.*` → 内核页面当前焦点输入框。四个已经定位并修复的坑：

| 症状 | 根因 | 修复 |
|---|---|---|
| **进入网站后打不了字** | 地址栏按回车导航后焦点仍留在 `#addrInput`，`keyHandler` 把它判定为 UI 输入框，吞掉所有按键 | `navigate` / `activate` / `ready` 后自动把焦点交回 `#kernelIme`；用户正在查找框等其它 UI 输入框里编辑时不抢 |
| 按 `Ctrl+A/C/V` 输入框里多出 `a`/`c`/`v` | CDP `Input.dispatchKeyEvent` 的 `text` 字段会无条件把字符写进页面，旧映射给带修饰键的可打印键也附了 `text` | 只有「无 Ctrl/Alt/Meta 的可打印字符」才带 `text`，组合键只送修饰位（`rawKeyDown`）；服务端再做一层协议防御 |
| 中文打字把拼音混进正文、选字后重复上屏 | `input` 事件把 IME 组合中间态当最终文本提交，且 `compositionend` 之后 Chrome 还会再派发一次 `input` | `compositionstart/update/end` 分离：组合态只走 `Input.imeSetComposition` 回显，`compositionend` 抑制紧随的等价 `input`，最终文字只 `Input.insertText` 一次 |
| 快速打字丢字 / 光标错位 / IME 提交没生效 | WS 消息回调**并发**执行 `handle()`，多条 `Input.*` 的 await 链交错，命令到达顺序不保序 | `KernelClient` 增加**串行命令队列**，同一连接上的消息严格按到达顺序执行 |

补充处理：

- `document` 上的 `paste` 事件直接读 `clipboardData` 并以 `insertText` 送进内核——剪贴板在遥控器侧，仅靠 Ctrl+V 的按键事件拿不到内容。
- 隐形 textarea 跟随最近一次点击移动，中文候选框出现在输入位置，而不是屏幕左上角。
- `Ctrl`/`Meta` 组合键保留 `/app` 默认行为，让地址栏快捷键与系统粘贴事件照常工作；其余转发给内核的按键一律 `preventDefault()`（空格不滚页、Tab 不移焦）。
- 键盘映射是无副作用纯函数，验证脚本通过 `remoteKernel.__mapKeyEvent` 断言 ASCII / 组合键 / 功能键 / `keyUp` 四类输出，不另建测试替身。

> **已知限制**：只打通了「粘贴进内核」，反向的**复制 / 剪切**（内核里选中文本 → Ctrl+C → 遥控器侧读剪贴板）尚未实现——两套剪贴板相互隔离，需要额外做选区读取。用 `Ctrl+A` 全选后直接打字、或用页面右键菜单复制粘贴不受影响。

### 实跑能力矩阵（`npm run verify:kernel`，2026-11-11，默认无头 + FORCE_DPR=2.5 + JPEG q95）

纯默认配置（末次实跑）：**PASS 35 / FAIL 0 / SKIP 3**；开启 `OMNIBOX_KERNEL_WEBAUTHN=1` 时平台 Passkey 用例可转 PASS。

| 项 | 结果 |
|---|---|
| 内核默认**无头**启动（Chrome 157 + `--force-device-scale-factor=2.5`）、WS 握手、CDP target 绑定 | PASS |
| **无原生窗口 / 任务栏图标**（不再冒出 Google Chrome） | PASS |
| **强制 DPR=2.5**：`dpr=2.5` → 帧 **3200×1800**，CSS 坐标仍 1280×720 | PASS |
| 启动即收敛窗口（无头无需隐藏）、窗口标题可识别 | PASS |
| **禁止内核打开 `/app`（防投屏递归套娃）** | PASS |
| 投屏帧默认 PNG 无损、标题上报 | PASS |
| 内网与本地站点、普通外网站点、XFO/CSP 拒绝内嵌站点（MDN） | PASS |
| 自签名证书站点（`self-signed.badssl.com`） | PASS |
| `/app` 遥控器加载 + 遥控器→内核导航链路 | PASS |
| Cookie 读写、UA 去 `HeadlessChrome` | PASS |
| PaymentRequest / WebAuthn / EME API、Service Worker、Widevine CDM 实际可用 | PASS |
| **文字输入**：输入框聚焦、ASCII 逐字符、Backspace、`Ctrl+A` 不插垃圾字符、中文 `insertText` | PASS |
| **中文 IME**：组合态回显不残留、最终文字只上屏一次（`ab中文nihao` → `ab中文你好`） | PASS |
| **快速连发 10 键保序**（串行命令队列，值 `0123456789`） | PASS |
| **遥控器键盘映射断言**（ASCII / 组合键 / 功能键 / `keyUp`） | PASS |
| **导航后焦点交回 `#kernelIme`**（不被地址栏吞键） | PASS |
| 内核窗口不占用桌面 | **SKIP**：默认无头没有原生窗口，此项为兜底；有头回退时为 PASS（`-13107`，仍 `normal`） |
| 平台 Passkey 认证器 | 默认 SKIP（本机无平台认证器）；`OMNIBOX_KERNEL_WEBAUTHN=1` 开启虚拟认证器后 PASS |
| `navigator.webdriver` | **SKIP：实测有头/无头 + CDP 远程调试下均为 `true`**，严格风控站点仍可能拦截；不做自动化特征伪装 |

有头回退（`OMNIBOX_KERNEL_HEADED=1`）另跑了完整矩阵：**PASS 34 / FAIL 0 / SKIP 3**，`dpr=2.5` 帧同样 3200×1800、窗口移出屏幕、Widevine CDM 可用，输入 / IME / 焦点用例同样全 PASS；SKIP 为「默认无头」显式切换、webdriver 特征与本机无平台认证器。

> 去掉 `--disable-component-update` / `--disable-background-networking` 后 Widevine 组件可正常下载，DRM 才从「API 存在」变成「CDM 可用」。启动时已加 `--disable-backgrounding-occluded-windows` 等参数，有头回退时避免内核窗口被遥控器盖住停帧。

### 安全边界（务必遵守）

- 服务**只能监听在 `127.0.0.1`**；`/kernel` 校验 Host/Origin 为 localhost，CDP 用随机端口且只绑 loopback。
- 页面只能发白名单命令（`navigate/mouse/key/insertText/ime/probe/...`），**拿不到完整 CDP**，不能读写本机文件；`probe` 只执行服务端固定表达式，不接受任意 JS。
- 默认放行自签名证书 = 关闭 TLS 身份验证；允许内网 = 页面可访问本机/局域网服务。这是按需求显式放宽，**不要把该服务暴露到局域网或公网**，也不要在不可信网络下使用。
- 忽略证书例外只存在于当前进程，不持久化；`persist` profile 会长期保留 Cookie，清理时删 `demo/.data/browser-profile/`。

### 已知限制与常见坑

- 默认无头**没有原生窗口**：不占任务栏、没有窗口可关，`--force-device-scale-factor=2.5` 保证高 DPI 帧不糊。
- 只有 `OMNIBOX_KERNEL_HEADED=1` 回退时内核窗口才存在——它**仍然活着**，手动关掉画面就断流，任务栏会重新出现一个 Chrome 图标。若 `Browser.setWindowBounds` 的负坐标被平台拒绝，会降级为最小化并如实回报 `mode=minimized`，此时长时间后台仍可能降帧。`OMNIBOX_KERNEL_SHOW_WINDOW=1` 可让它留在屏幕上调试。
- 默认无头的代价：平台 Passkey 认证器不可用（用 `OMNIBOX_KERNEL_WEBAUTHN=1` 虚拟认证器补）；需要真实窗口 / 平台认证器时用 `OMNIBOX_KERNEL_HEADED=1`。
- `navigator.webdriver=true` 是 CDP 远程调试的特征（实测有头也为 `true`），无平台 Passkey 认证器是本机环境限制，后者用 `OMNIBOX_KERNEL_WEBAUTHN=1` 缓解；**不做自动化特征伪装**。
- 默认 JPEG q95 帧（编码比 PNG 快 5–10×，打字/交互跟手）；需像素级无损（截图/静态审阅）时设 `OMNIBOX_KERNEL_FRAME_PNG=1`。静态网页本机 loopback 实测 `dpr=1` 约 33 KB/帧、`dpr=2.5` 约 138 KB/帧，无明显压力。
- 中文输入由透明 textarea 承接 IME，组合态经 `imeSetComposition` 回显到内核页面；极少数第三方输入法若不派发标准 `composition*` 事件，可能退化为「选字后一次性上屏」（文字仍正确，只是少了拼音预览）。详见「文字输入」章节。
- `window.open` 出的弹窗（如 GitHub OAuth、第三方登录）由服务端 `Target.targetCreated` 与 `Target.attachedToTarget`（flatten 自动附加；无头下有时只以 `attachedToTarget` 到达）**双路认领**为 `newtab`，前端 `createTab` 认领同一 target 以保留 opener 关系。每次真实弹窗只广播一次（`announcedTargets` 去重，避免多会话重复开标签）；内核自己开出的空白页（acquire 兜底 / closeTab 保活）用 `internalTargets` 过滤，不会被误当弹窗冒泡。内核启动带 `--disable-popup-blocking`，无头下放行程序化弹窗。
- **关弹窗回传**：页面自己 `window.close` 关掉弹窗（OAuth 完成/取消）时，内核 `Target.targetDestroyed` 回传 `tabClosed`，前端精确关掉对应 UI 标签——避免「关掉一个 GitHub 弹窗又冒出新的」孤儿标签 / 反复重开。注意 CDP 该事件字段是 `targetInfo.targetId`（**不是** `.id`），误用 `.id` 会导致 newtab 永不发出、tabClosed 也对不上。
- 验证：`scripts/verify-web-kernel.mjs` 的「弹窗生命周期」用例断言 `newtab` 恰好一次且带真实 `targetId`、`tabClosed` 回传同一 `targetId`（当前默认无头 **PASS**）。
- 多标签时只对活动 target 开 screencast，切换标签会 stop/start，短暂空帧属正常。
- 重连会新建 target，**当前页面状态会丢失**；不要在生产环境频繁重启服务。
- `demo/server.ts` 通过动态 `import()` 挂内核，因此 `.mjs` 不参与 `tsc` 类型检查；`npm test` 与 `tsc --noEmit` 仍应全绿。
