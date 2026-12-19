# MiniBrowser U3 · 真实性能采样记录（安装版 0.1.219）

- 日期：2026-12-19
- 被测对象：本机已安装的 `0.1.219`（`%LOCALAPPDATA%\Programs\omnibox-queryparser\omnibox-queryparser.exe`，真实桌面会话、屏幕点亮、未锁屏）
- 执行前清理：本会话 shell 带 `ELECTRON_RUN_AS_NODE=1` / `NODE_OPTIONS`，已用 `env -u` 清除，避免子进程被当作纯 Node 启动
- 结论：**两种口径均未达标（FAIL）**——探针 p50 **2305ms**（红线 2000ms），外部 CDP firstPaint p50 **2593ms**（红线 2000ms）；U3 真实性能红线仍未满足，R3 红线保持不变
- **后续（0.1.220）**：已完成根因定位与优化，三口径全部 **PASS**（安装探针 p50 819ms、外部 CDP firstPaint p50 565ms、源码 p50 597ms），详见文末「优化实施与复测（0.1.220，2026-12-19）」

## 口径 A：安装版启动探针（`npm run startup:check:installed`）

命令：`node scripts/startup-budget.mjs --installed --runs 3`（预热 1 次丢弃，隔离临时 profile，rAF 两帧）

| 样本 | ready | window | paint | total |
| --- | --- | --- | --- | --- |
| WARMUP（丢弃） | 475 | 166 | 1733 | 2374 |
| SAMPLE 1 | 441 | 162 | 1702 | 2305 |
| SAMPLE 2 | 439 | 161 | 1971 | 2571 |
| SAMPLE 3 | 405 | 132 | 1763 | 2300 |

- 汇总（n=3）：**总启动 p50 = 2305ms · p95 = 2544ms · min 2300 · max 2571**
- 分段 p50：`app ready` 439ms · `本进程启动工作量（窗口创建）` 161ms · **`窗口→首帧` 1763ms（占总启动约 76%）**
- 判定：**绝对红线 p50 2305ms vs 2000ms → FAIL**；`perf/startup-budget.installed.json` 不存在，未做相对基线判定（未写基线）
- 证据：`perf/startup.installed.json`（samples `[2305, 2571, 2300]`）

## 口径 B：外部 CDP 计时（`npm run startup:real:installed`，真实 profile）

命令：`node scripts/measure-installed-start.mjs --runs 4`（外部从进程拉起到 `readyState=complete` 与页面两帧 rAF）

| 样本 | shellReady | firstPaint |
| --- | --- | --- |
| 1 | 739ms | 806ms |
| 2 | 707ms | 2610ms |
| 3 | 681ms | 2576ms |
| 4 | 677ms | 2678ms |

- 汇总（n=4）：**shellReady p50 = 694ms**；**firstPaint p50 = 2593ms**
- 判定（≤2000ms）：**FAIL**
- 证据：`perf/startup.real.json`

## 分析

1. **瓶颈在「窗口创建 → 首帧」**：三段埋点中 ready（439ms）与 window（161ms）均正常，`toFirstPaint` 1763ms 占约 76%，与 12-17 仿真结果（P50 2078 / P95 2115，`toFirstPaint` 1498ms 占 72%）方向一致，真实采样略高于仿真。
2. **两种口径互相印证**：探针 p50 2305ms，外部 CDP firstPaint p50 2593ms，均超 2000ms 红线；外部 CDP 的 `shellReady` 仅 694ms，说明 HTML/脚本解析完成不慢，慢在首帧绘制前的主线程/渲染初始化。
3. **外部 CDP 存在明显抖动**：第 1 次 firstPaint 806ms，第 2–4 次 2576–2678ms（同一真实 profile 连续启动）；可能与重复启动后的会话恢复/渲染初始化或窗口合成状态有关，需进一步定位（本次未改动产品代码，仅采样）。
4. **候选排查方向（未执行）**：R3 UI 资源体积（`app.js` 约 1.13MB、`app.css` 约 420KB、`liquid-start.js` 约 90KB）与首屏初始化/启动动画是否阻塞首帧；`did-finish-load` 后主进程是否仍有同步工作量；真实 profile 会话恢复是否在首帧前创建内容视图。R3 红线（≤2000ms）不可放宽。

## 与历史基线对比（仅供参照，口径不同不可直接判定）

- `perf/startup-budget.json`（源码模式，2026-11-26 基线）：p50 531ms / p95 570ms，`toFirstPaintP50` 314ms。
- 12-17 仿真安装版：P50 2078ms / P95 2115ms，`toFirstPaint` 1498ms（72%）。
- 本次真实安装版：P50 2305ms / P95 2544ms，`toFirstPaint` 1763ms（76%）。

---

## 优化实施与复测（0.1.220，2026-12-19）

### 根因定位

1. **首帧前主进程被同步 DPAPI 子进程饿死（主因，约 1.5s）**：主进程 profiler（`--inspect-brk` + `Profiler` 500µs 采样）显示真实桌面启动 44–60% 样本停在 `spawnSync @ node:internal/child_process`，调用链：
   `dpapi @ roundtable/secrets.mjs:30 ← seal ← roundtable/engine.mjs:340 ← save ← load ← createRoundtable ← engineFor ← stateForUI @ groups.mjs:145 ← main.mjs roundtable:state IPC`。
   渲染层首帧前发 `roundtable:state` → `stateForUI()` 同步 `load()` → `sanitizeParticipant(p, {})` 丢掉旧 `joinToken` → 为每个 join 嘉宾重新随机令牌 → `sealedMigration=true` → `save()` → `vault.seal(新令牌)` 同步 `powershell.exe` 调 DPAPI（每次约 0.7s，3 个 join 嘉宾 3 次），主进程事件循环被阻塞约 1.5s。
2. **`aichat:config-get` 同步 DPAPI**：`config.publicState()` → `vault.open(keyRef)` 同步 `dpapi(UNPROTECT_SCRIPT)`，每次约 0.7s。
3. **源码模式启动路径工作量**：模块求值（`registerAiChat` 约 111ms，含 `discoverLocalSkills`、记忆/会话历史 SQLite、`cliRegistry/cliPlugins.refresh()` 触发探测子进程）、`scholar.library` 同步建库、`whenReady` 内 `engine.start()` 同步 spawn、translate/relay/dns/privacy 串行 await、6 个自检/E2E 模块静态 import（约 390KB）。
4. **主进程同步配置阻塞窗口创建**：`configureSession()`（隐私/去广告/信誉/权限监听）同步耗时约 60ms，原先排在 `createWindow()` 之前，渲染进程要等它结束才开始加载 UI。

### 代码改动（8 个文件，均由源码出包，未改基线/考卷）

| 文件 | 改动 |
| --- | --- |
| `electron/roundtable/secrets.mjs` | 新增 `dpapiAsync`（spawn 异步 DPAPI，8s 超时兜底）、`openAsync(ref)`（缓存命中直返 + 同引用并发合并）；抽出 `openAes`；`createSecretVault(dir, { seed })` 支持启动预热缓存写入 |
| `electron/roundtable/engine.mjs` | `load()` 的 `sanitizeParticipant` 保留旧 `joinToken`（不再每次启动重签并触发同步 DPAPI 迁移）；新增 `prewarmRoundtableSecrets(dirPath, opts)` 异步解密全部 `vault:` 引用 |
| `electron/roundtable/groups.mjs` | 新增 `prepare()`：存在 `roundtable.db` 时异步预热密钥后建引擎；`makeEngine(group, warmSecrets)` 注入 `seed` |
| `electron/main.mjs` | `roundtable:state` 先 `await roundtable.prepare()` 再 `stateForUI()`；`whenReady` 翻译端点 / 媒体中继 / DNS / privacy.ready 并行等待；`configureSession()` 移到 `createWindow()` 之后同步执行（仍先于任何标签内容视图与 UI IPC）；`engine.start()` 改为 `engine.startAfterLoad(win)`（`did-finish-load` + 200ms，4s 兜底）；6 个自检/E2E 入口改动态 `import()`；新增 `setActiveTabId` 写回函数。行数保持 **6200**（契约上限 6268 = 6200 + 68） |
| `electron/engine/launcher.mjs` | 新增 `startAfterLoad(win)` |
| `electron/aichat/config.mjs` | 抽出 `stateFromKeys`；新增 `publicStateAsync()`（并发 `vault.openAsync`） |
| `electron/aichat/wire.mjs` | `aichat:config-get` 改用 `publicStateAsync()`；长期记忆 / 本地技能 / 对话历史惰性初始化；`cliPlugins.refresh()` / `cliRegistry.refresh()` 延后 1200/1500ms |
| `electron/scholar/main-wire.mjs` | 文献库 SQLite 改为惰性 Proxy（首次访问方法时才建库，保留 `library.xxx()` 调用形态与静态门禁断言） |

### 复测结果（真实桌面，0.1.220 安装版）

| 口径 | 0.1.219（优化前） | 0.1.220（优化后） | 红线 | 判定 |
| --- | --- | --- | --- | --- |
| 探针 `startup:check:installed` p50 / p95 | 2305 / 2544ms | **819 / 901ms**（samples 819/718/910） | 2000ms | **PASS** |
| 外部 CDP `startup:real:installed` firstPaint p50 | 2593ms | **565ms**（576/542/796/554） | 2000ms | **PASS** |
| 外部 CDP `shellReady` p50 | 694ms | **535ms**（545/519/556/525） | — | — |
| 源码 `startup:check` p50 | 837ms | **597ms**（563/597/599/546/680；另两次 558/570） | 637ms（531+20%） | **PASS** |

- 优化中间态（未出包，unpacked 挂接）：外部 CDP firstPaint p50 2593 → 1690（仅 secrets 异步）→ 914（roundtable 修复）→ 702（其余优化 + 重排）→ 安装版 565。
- 分段（0.1.220 安装版探针）：ready 409ms · window 76ms · toFirstPaint 333ms；源码模式 ready 238 · window 68 · toFirstPaint 283。
- 复测命令：`node scripts/startup-budget.mjs --installed --runs 3`、`node scripts/measure-installed-start.mjs --runs 4`、`node scripts/startup-budget.mjs`（均需先 `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS -u OMNIBOX_HEADLESS -u HTTPS_PROXY ...`）。
- 证据：`perf/startup.installed.json`、`perf/startup.real.json`、`perf/startup.json`；日志 `.tmp/u2-final-startup-installed.log`、`.tmp/u2-final-startup-real2.log`、`.tmp/u2-final-startup-source.log`。

### 回归验证

- `verify:all:fast` **96/97 通过 · 1 跳过**（`work:p3:check` 环境前提缺失），`ALL_PASS_WITH_SKIPS`；全量 vitest **159 文件 / 1337 项通过**。
- 静态门禁：`check-aichat` 243/243、`check-roundtable`、`check-scholar` 95/95、`check-security`、`check-model3d` 63/63、`check-perf`、`check-cli-anything`、`check-installed-package` 全 PASS。
- 桌面/运行门禁：`frame:drag` 17/17 PASS、`perf:e2e`（`OMNIBOX_HEADLESS=0`）5/5 PASS。
- 契约：`test/mainSplitContract.test.ts` 14/14、`test/ipcSenderGuard.test.ts` 7/7；`main.mjs` 行数 6200 = 上限 6268 - S 线预算 68（预算未上调）。

### 遗留风险与说明

1. `perf/startup-budget.installed.json` 仍不存在，安装口径只做绝对红线判定（未新增基线）。
2. 外部 CDP 真实启动测量依赖可见桌面：窗口被遮挡/桌面空闲时 Chromium 可能节流 rAF，导致样本 `firstPaint` 极大（脚本判为作废），属测量环境现象，重跑即可。
3. `electron/aichat/wire.mjs` 的 `model3d:status` 注册保持 `check-model3d.mjs` 断言要求的单行写法（`format:check` 未纳入 `verify:all`）。
4. 渲染层 `app.js`（R3 约 1.13MB）解析与首屏初始化仍是 `toFirstPaint` 的主要部分（安装版约 333ms），本次未改 R3 UI；如需进一步压缩可做渲染层首屏拆分。
