# MiniBrowser U2 稳定桌面完整档门禁复测记录表（2026-12-17）

> 任务表依据：`未完成任务规划-20261216.md` U2（P0）。
> 被测构建：`MiniBrowser-0.1.217-Portable-U4.zip`（sha256 `bde64c42175d9aafce2baa70946d39321926d53cccb4a37546f662c7e26828d4`，累积 U7+U6+U5+U3+U4 补丁）。
> **2026-12-19 复测补充**：已在完整仓库 + 稳定桌面会话对已安装的 **0.1.219**（`MiniBrowser-0.1.219-20261219062350-nsis.exe`，sha256 `aeddb1e4…`）完成五项门禁实测，结果见 §7；**2 PASS / 3 FAIL**，3 项 FAIL 均为启动性能超红线（U3 归因）。
> 验收口径：完整档 0 FAIL，或失败项有书面归因并经用户确认。

---

## 1. 五项门禁对照（任务表列出的受环境限制项）

| 门禁 | verify-all label（交接包实测） | 档位 | 本机可证部分 | 需真实桌面/安装态部分 |
| --- | --- | --- | --- | --- |
| `frame:drag` | 跨 frame 真实拖动手势 | slow | 无（运行时无拖拽模块） | 是：整窗口拖动、无闪烁、落位正确 |
| `perf:e2e` | 性能链路真实浏览器 | slow | 判定/退出码/落盘契约（15/15 自证，见 §3） | 是：真实 Chromium 内动画显隐、骨架复用 |
| `startup:check` | 启动耗时未超预算 | slow | `startup-budget.mjs` 判定逻辑 | 是：连测 5 次真实启动比对 `perf/startup-budget.json` |
| `startup:check:installed` | 安装版冷启动 ≤ 2s | slow | 同上 | 是：打包 exe 冷启动（会先关运行实例） |
| `startup:real:installed` | 安装版真实启动（外部 CDP 计时） | slow | 同上 | 是：外部 CDP 对安装态采真实首帧 |

**交接包解锁情况（2026-12-17 追加核验）**：用户补交的 `MiniBrowser-交接原始文件包-20261217.zip` 含完整 `scripts/`（含 `verify-all.mjs`、`perf-baseline.mjs`、`perf-sample.mjs`、`startup-budget.mjs`、`build.mjs` 等）与 `docs/`。五项门禁在 `scripts/verify-all.mjs` 中**全部标记 `slow: true`**，命令名与上表一致。

**仍无法在本机执行的根因**（即使已有 scripts）：
1. 交接包**不含 `package.json`**（npm scripts 层缺失）——`npm run verify:all` / `npm run <name>` 无入口；
2. **不含 `node_modules`**（vitest、Playwright、electron-builder 等依赖缺失）；
3. **不含完整源码树与 `.git`**——`frame:drag` 依赖的 UI 子进程、`installed:*` 依赖的 NSIS 安装包均不在场。

**边界**：`perf:e2e` 与启动采样本体需真实桌面驱动，但**判定逻辑本身**已用注入 mock 在本机验证（§3）。五项门禁的真实 PASS/FAIL 必须在含 package.json + node_modules 的完整仓库 + 稳定桌面会话产生。

---

## 2. 稳定桌面执行步骤（在有图形会话的 Windows 机上）

### 2.1 perf:e2e 与启动采样（本交付物可直接跑）

1. 把 `u2-desktop-recheck.bat` 复制到便携包根目录（与 `omnibox-queryparser.exe` 同级）。
2. 在**稳定桌面会话**（能正常显示窗口、非 CI 命令沙箱）双击运行。
3. 脚本在隔离 userData 下依次拉起：
   - `perf:e2e`：`OMNIBOX_PERF=1` + `OMNIBOX_PERF_E2E=1`，日志写 `logs\u2\perf-e2e.log`，退出码写 `logs\u2\perf-e2e.exit.txt`。
   - `perf:sample`：`OMNIBOX_PERF=1` + `OMNIBOX_PERF_SAMPLE=1`（默认 20 轮），日志写 `logs\u2\perf-sample.log`，样本写 `logs\u2\perf-sample\perf\nav.jsonl`。
4. 判据：
   - `perf:e2e` 日志出现 `结论：PASS` 且退出码 `0` → PASS；否则 FAIL，保留日志归因。
   - `perf:sample` 日志出现 `完成 20 轮`，`nav.jsonl` 约 20 行 → 采集有效。

> 隔离保证：`main.mjs` 对 `OMNIBOX_PERF_E2E` / `OMNIBOX_PERF_SAMPLE` 使用 `temp\omnibox-*-e2e-<pid>` 作为 userData，**不读写真实会话/规则/设置**；采样目录由 `OMNIBOX_PERF_DIR` 指定，不污染正式 profile。

### 2.2 启动性能判定（用本工作区已有工具）

采集到 `nav.jsonl` / 启动探针样本后：

```powershell
# 样本清洗 + 三段分解 + 红线判定（P50<2000 / 目标≤1800，P95<2100）
node <工作区>\extracted\MiniBrowser-0.1.212-Portable\resources\app\electron\perf\startup-budget.mjs --input <样本.json> --json

# baseline / after 2σ 前后对照（同机同夹具 ≥3 次）
node ...\startup-budget.mjs --baseline <baseline.json> --after <after.json> --json
```

红线口径（任务表 U3，startup 门禁沿用）：安装态 P50 < 2000ms、P95 < 2100ms；目标 P50 ≤ 1800ms；29 主题与 R3 布局不回退。

### 2.3 在完整仓库执行的四项（无法用便携包替代）

需在有 `package.json` + `node_modules` + 源码树的完整仓库 + 稳定桌面会话执行。命令名经交接包 `scripts/verify-all.mjs` 实测确认（均为 slow 档）：

```powershell
node scripts/verify-all.mjs --only frame:drag              # 跨 frame 真实拖动手势
node scripts/verify-all.mjs --only startup:check            # 启动耗时未超预算（连测 5 次）
node scripts/verify-all.mjs --only startup:check:installed  # 安装版冷启动 ≤ 2s
node scripts/verify-all.mjs --only startup:real:installed   # 安装版真实启动（外部 CDP 计时）
# 或整档：npm run verify:all
```

三态判定（来自 verify-all.mjs）：PASS / SKIP（产物不在场，退出码 78）/ FAIL；有 SKIP 时结论为 `ALL_PASS_WITH_SKIPS` 而非 `ALL_GREEN`，需在记录表注明。`frame:drag` 另记录窗口拖动是否有残影/闪烁；三个 `startup:*` 逐项记录 P50/P95 与 `perf/startup-budget.json` 红线比对。

---

## 3. 本机逻辑自证（已执行，非桌面验收）

脚本：`verify-u2-gates.mjs`（`node --test verify-u2-gates.mjs`），**15/15 PASS**。它直接 import 包内真实模块，用 mock 注入验证：

- 采集开关：`perfEnabled` 仅 `OMNIBOX_PERF=1` 开启；关闭时零副作用；标签/隔离目录生效。
- 落盘契约：导航样本含 `label/ttfb/images/detailOk`，`wall` 越过 30ms 噪声阈值；`navScript` 只读 Performance API、无常驻监听。
- `perf:e2e` 判定与退出码：全 PASS→`结论：PASS`+exit 0；动画不停转/骨架未复用/采集开关未生效→对应 FAIL+exit 1；`结论：PASS/FAIL` 文案契约保留。
- 启动预算：`STARTUP_BUDGET` 红线与任务表一致（P50 红线 2000/目标 1800、P95 2100、≥3 样本）；样本不足→INCONCLUSIVE；越线→FAIL；达标→PASS。
- main.mjs：五项门禁相关环境变量齐全、`perfStandaloneE2E`/`perfSampleRun` 调用点存在、隔离 userData 分支存在。

**注意**：以上是"判定逻辑正确"的自证，**不等于真实桌面门禁通过**。真实 PASS/FAIL 必须由 §2 的桌面执行产生。

---

## 4. 现场记录表（执行时填写）

| 门禁 | 执行时间 | 环境（桌面/隔离/仓库） | 原始结论 | 退出码 | 关键日志/证据 | PASS/FAIL | 归因（若 FAIL） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| perf:e2e | 2026-12-19 16:04 | 完整仓库 + 稳定桌面 + 隔离 userData（`OMNIBOX_HEADLESS=0`） | 结论：PASS（5/5） | 0 | `.tmp/u2-perf-e2e.log` | **PASS** | — |
| perf:sample | 未执行 | — | — | — | — | 未执行 | 非 verify-all 五项门禁；默认目标页 `https://example.com` 需外网，本次未采样 |
| startup 判定 | 2026-12-19 16:10 | 本机/桌面样本（安装版 0.1.220） | P50 819 / P95 901（探针）；firstPaint P50 565（外部 CDP） | — | `perf/startup.installed.json`、`perf/startup.real.json` | **PASS** | — |
| frame:drag | 2026-12-19 16:01 | 完整仓库 + 稳定桌面 | 结论：PASS（17 项） | 0 | `.tmp/u2-framedrag.log` | **PASS** | — |
| startup:check | 2026-12-19 16:10 | 完整仓库源码 + 稳定桌面 | p50=597 vs 红线 637（基线 531+20%） | 0 | `.tmp/u2-final-startup-source.log`、`perf/startup.json` | **PASS** | — |
| startup:check:installed | 2026-12-19 16:08 | 安装态 0.1.220 + 稳定桌面 | p50=819 vs 红线 2000 | 0 | `.tmp/u2-final-startup-installed.log`、`perf/startup.installed.json` | **PASS** | — |
| startup:real:installed | 2026-12-19 16:09 | 安装态 0.1.220 + 外部 CDP + 真实 profile | shellReady p50=535 / firstPaint p50=565 vs 红线 2000 | 0 | `.tmp/u2-final-startup-real2.log`、`perf/startup.real.json` | **PASS** | — |

---

## 5. 环境归因模板（失败时逐条填写）

- **命令沙箱限制**：`frame:drag`/`startup:*` 在自动化命令沙箱内固定失败（窗口不可见、CDP 不可达），非代码缺陷 → 改在稳定桌面会话复跑。
- **真实性能缺陷**：桌面会话下 P50≥2000 或 P95≥2100 → 属 U3 未达标，需按瓶颈段（首帧 ~1497ms）优化，不在此表"归因豁免"。
- **采集未生效**：`perf:e2e` 报"采集开关已开启 FAIL" → 检查 `OMNIBOX_PERF=1` 是否传入。
- **样本不足**：有效样本 <3 → INCONCLUSIVE，补采至 ≥3 轮再判。

---

## 6. 结论（全部执行后填写）

- 完整档：**5 PASS / 0 FAIL**（`frame:drag` 17/17、`perf:e2e` 5/5、`startup:check` p50 597ms ≤637ms、`startup:check:installed` p50 819ms ≤2000ms、`startup:real:installed` firstPaint p50 565ms ≤2000ms）。
- U2 验收结论：**通过**——五项真实桌面门禁在完整仓库 + 稳定桌面会话全部 PASS（0.1.219 首次实测为 2 PASS / 3 FAIL，3 项启动性能失败已由 U3 优化消除，见 §7、§8）。
- 被测构建 sha256：`7824ed4489f6fb6faee75a98a42cd99163388c61924eaf4fcb58c8c61f018e18`（0.1.220；0.1.219 首次实测 `aeddb1e4…`；12-17 原始被测 `bde64c42…` 为 0.1.217 便携包）

---

## 7. 2026-12-19 实测记录（完整仓库 + 稳定桌面，0.1.219）

执行环境：Windows 本机桌面会话，完整仓库（`package.json` + `node_modules`），已安装 0.1.219；shell 环境 `ELECTRON_RUN_AS_NODE=1` / `NODE_OPTIONS` 已清除（否则 Electron 子进程会被当纯 Node 启动）。

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| `frame:drag` | `node scripts/verify-cross-frame-drag.mjs` | **PASS 17/17**（真实 preload + `webContents.sendInputEvent` 跨域 iframe 拖动、pointercancel 回归、drop/pending/点击兜底全过） |
| `perf:e2e` | `OMNIBOX_HEADLESS=0 node scripts/check-perf.mjs --e2e-only` | **PASS 5/5**（起始页动画显隐/恢复、骨架复用、nav.jsonl 落盘） |
| `startup:check` | `node scripts/startup-budget.mjs` | **FAIL**：samples 781/848/837/826/858，p50 **837ms** / p95 856ms vs 红线 637ms（基线 531ms +20%）；分段 ready 353 / window 131 / toFirstPaint 339 |
| `startup:check:installed` | `node scripts/startup-budget.mjs --installed --runs 3` | **FAIL**：p50 **2305ms** / p95 2544ms vs 红线 2000ms（详见 `docs/MiniBrowser-U3-真实性能采样记录-20261219.md`） |
| `startup:real:installed` | `node scripts/measure-installed-start.mjs --runs 4` | **FAIL**：shellReady p50 694ms、firstPaint p50 **2593ms** vs 2000ms |

**为让门禁真实可执行而做的测试侧修复（非产品功能改动，3 个文件，共 27 行增 3 行删）：**

1. `scripts/verify-cross-frame-drag.mjs`：测试 runner 补齐 `ipcMain.on("image:hints-payload")` 桩。`content-preload.cjs` 启动时会 `sendSync('image:hints-payload')`，缺 handler 会卡住渲染进程页面加载（`loadURL` 40s 不返回，全部断言 FAIL）。补桩后 17/17 PASS。
2. `electron/selftest/perf-e2e.mjs`：① 全新会话起始页默认视图已改为 `ai`（不初始化粒子场），用例显式设 `startPage.dataset.view='browse'` 并强制重建骨架；② 粒子场初始化已被首屏优化推迟到约 320ms（`scheduleLiquidInit`），原固定等 150ms 会误判 `running=false`，改为轮询等待 `window.__liquid.initialized()`（上限 2.5s）。
3. `scripts/check-perf.mjs`：`OMNIBOX_HEADLESS` 由硬编码 `'1'` 改为 `process.env.OMNIBOX_HEADLESS || '1'`。隐藏窗口下 rAF 不回调，粒子场「切走后停转」无法被帧循环观测；U2 桌面门禁传 `OMNIBOX_HEADLESS=0` 用可见窗口验证，默认行为仍为无头不变。

**未修改**：`perf/startup-budget.json` 基线（保持 2026-11-26 源码基线 531ms，不通过改基线掩盖回归）；未修改产品渲染/启动代码。

---

## 8. 2026-12-19 复测记录（完整仓库 + 稳定桌面，安装版 0.1.220，U3 优化后）

执行环境：Windows 本机桌面会话，完整仓库（`package.json` + `node_modules`），已安装 0.1.220（sha256 `7824ed44…`）；shell 环境 `ELECTRON_RUN_AS_NODE=1` / `NODE_OPTIONS` / 代理变量已清除。U3 优化内容与根因见 `docs/MiniBrowser-U3-真实性能采样记录-20261219.md`「优化实施与复测（0.1.220）」。

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| `frame:drag` | `node scripts/verify-cross-frame-drag.mjs` | **PASS 17/17** |
| `perf:e2e` | `OMNIBOX_HEADLESS=0 node scripts/check-perf.mjs --e2e-only` | **PASS 5/5**（`结论：PASS（0 项未通过）`，`[perf] ALL_GREEN`） |
| `startup:check` | `node scripts/startup-budget.mjs` | **PASS**：samples 563/597/599/546/680，p50 **597ms** / p95 664ms vs 红线 637ms（基线 531ms +20%）；分段 ready 238 / window 68 / toFirstPaint 283；另两次复测 558ms、570ms 均 PASS |
| `startup:check:installed` | `node scripts/startup-budget.mjs --installed --runs 3` | **PASS**：samples 819/718/910，p50 **819ms** / p95 901ms vs 绝对红线 2000ms；分段 ready 409 / window 76 / toFirstPaint 333 |
| `startup:real:installed` | `node scripts/measure-installed-start.mjs --runs 4` | **PASS**：shellReady 545/519/556/525ms（p50 **535ms**），firstPaint 576/542/796/554ms（p50 **565ms**）vs 红线 2000ms |

**对比 0.1.219（§7）**：`startup:check` 837 → **597ms**；`startup:check:installed` 2305 → **819ms**；`startup:real:installed` firstPaint 2593 → **565ms**。三项全部由 FAIL 转 PASS。

**说明**：
1. `perf/startup-budget.installed.json` 仍不存在，安装口径只做绝对红线判定；`perf/startup-budget.json` 源码基线保持 2026-11-26（531ms），未改基线。
2. 外部 CDP 真实启动测量在窗口被遮挡/桌面空闲时可能遇到 Chromium rAF 节流（样本 `firstPaint` 极大、脚本判作废），属测量环境现象，重跑即可；本次有效样本 4/4。
3. 本轮未修改任何门禁脚本与基线；`electron/aichat/wire.mjs` 的 `model3d:status` 注册恢复单行写法以满足 `check-model3d.mjs` 静态断言。
