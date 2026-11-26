# P1 跟进：第二留出集 · 启动基线 · 提交 · 打包（2026-11-26）

> 性质：**执行报告**。承接《MiniBrowser-P1-难例集-模型AB-渲染层-20261126.md》的四项待办。
> 口径不变：`源码存在 ≠ 历史通过 ≠ 本轮通过 ≠ 已打包 ≠ 已安装验证`。

---

## 0. 一句话结论

| 项 | 结论 |
|---|---|
| 第二留出集 | 202 条新卷子；**bge@0.75 在 ko/ru/fr 上全部领先**（+13.0 / +10.0 / +4.5pp），标定集的回退没有复现 |
| 启动预算 | 根因是**探针在桌面不合成时会挂死**（rAF 不回调）+ 首屏粒子 70ms；已修，基线从 466/559 重立为 **531/637** |
| 提交 | 工作树干净，**未推送** |
| 打包 | **0.1.60**，包清单 **89/89**；已覆盖安装到本机，三套验收指向真实安装路径全过（§4.2） |

---

## 1. 第二留出集（holdout2）

### 1.1 为什么要再造一份

hard#1 选阈值时已经看过，再用它决定「换不换 bge」等于把过拟合挪个地方。而标定集上 bge 的表现是「整体 +4.04pp，但 ko −11.4pp / ru −6.5pp / fr −2.2pp」——必须用一份**没见过、构造也不同**的卷子回答：这是模型短板，还是那份集合的特例。

### 1.2 构造（`eval/buildHoldout2.ts`）

| 变体 | 条数 | 与 hard#1 的区别 |
|---|---|---|
| `holdTailSpan` | 62 | 取正文**后半段**两句拼接，考长文后段是否被索引 |
| `holdShort` | 64 | 只取 3 个最长实词：短查询，靠词面权重 |
| `holdNearMiss2` | 48 | 标题 AND 命中唯一 + 全语料不存在的限定词 → 必须返回空 |
| 合计 | **202** | 154 正例 / 48 负例 |

语言配额：ko / ru / fr **各 30**（回退语种），ja/de/es/pt 各 18，en 20，zh 20。

三条硬约束已用脚本复核：

- 与 `queries.real` / `queries.addressbar` / `queries.hard` **零重叠**；
- 154 条正例的每个词都能在目标页找到（**0 条** ground truth 失败）；
- 正例全部 `literalUnreachable = true`。

### 1.3 三组结果（同一份 202 条）

| 配置 | MRR | R@10 | 零结果 | 误召回 |
|---|---|---|---|---|
| MiniLM（现用，默认阈值） | 0.6169 | 61.69% | 38.31% | 43.75% |
| bge（默认阈值） | **0.6581** | **69.48%** | **1.30%** | 72.92% |
| bge @ minVec 0.75 | 0.6495 | 68.18% | 11.69% | **31.25%** |

读法：

- 召回上 bge 领先 **+6.5～+7.8pp**，零结果率从 38% 压到 12% 以下；
- 但**默认阈值仍会把误召回从 43.75% 推到 72.92%**——和 hard#1 的结论一致：模型可以换，阈值必须一起重标；
- bge@0.75 在三个指标上同时优于现模型（召回 +6.5pp、零结果 −26.6pp、误召回 −12.5pp）。

### 1.4 关键：ko / ru / fr 的分语种结果

| 语种 | 正例数 | MiniLM | bge@0.75 | Δ |
|---|---|---|---|---|
| ko | 23 | 56.5% | 69.6% | **+13.0pp** |
| ru | 20 | 70.0% | 80.0% | **+10.0pp** |
| fr | 22 | 63.6% | 68.2% | **+4.5pp** |
| ja | 14 | 50.0% | 57.1% | +7.1pp |
| de | 13 | 53.8% | 61.5% | +7.7pp |
| es | 14 | 64.3% | 71.4% | +7.1pp |
| en | 16 | 56.3% | 62.5% | +6.3pp |
| pt | 16 | 62.5% | 62.5% | 0 |
| zh | 16 | 75.0% | 75.0% | 0 |

**结论：标定集上的 ko/ru/fr 回退没有复现**。再叠加一个基数事实：标定集 ko 只有 35 条正例，−11.4pp 约等于 **4 条**——在 35 条的样本上，这属于「值得记一笔」而不是「模型不行」。

所以换模型的推荐路径变成：

1. 把 `queries.holdout2.jsonl` 作为**第二道门禁**（脚本已加：`holdout2:build` / `eval:holdout2`）；
2. 阈值按语言分别标定，至少给 ko/ru/fr 单独扫一遍；
3. `engine:check` 的「onnx > 100MB」断言改成按模型登记期望区间，否则 23MB 的 bge 直接判红。

---

## 2. 启动预算：查成因 → 修复 → 重立基线

### 2.1 现象

`startup:check` 先是**挂死**（4 次 × 30s 超时、0 有效样本），随后又稳定地报 p50=563–591ms，红线 559ms。

### 2.2 根因 A：探针在「桌面不合成」时会挂死（这才是最要命的）

写了一个 15 秒的最小 Electron 探针验证：连 `data:` 页面都等不到 `requestAnimationFrame`。

```text
[probe] {"ticks":5,"raf":0,"vis":"hidden","hidden":true}   ← 4 秒内 rAF 0 帧
```

再加三个开关后：

```text
[probe] {"ticks":40,"raf":238,"vis":"visible","hidden":false}  ← 4 秒 238 帧
```

也就是说：显示器休眠 / 远程桌面断开 / 窗口被判为遮挡时，Chromium 会把窗口当成 hidden，
`rAF` 完全不回调 → 首帧埋点永远不落 → 探针只能等 30s 超时。**门禁报「启动变慢」，其实是「根本没测到」。**

修复：

1. 只在 `OMNIBOX_STARTUP_PROBE=1` 时追加 `--disable-background-timer-throttling`、
   `--disable-renderer-backgrounding`、`--disable-backgrounding-occluded-windows`
   （普通浏览仍按标签节流，`perf:check` 的 P0-C 断言已更新为「只许出现在探针分支」）；
2. 首帧等待改为**有界**：rAF 1500ms 不回调就记 `paintSource=timeout` + `degraded=true`；
3. `startup-budget` 丢弃 degraded 样本，可用样本不足时**退出 78（SKIP）**——
   测不到就是测不到，不许冒充通过，也不许冒充失败。

### 2.3 根因 B：首屏粒子场挡在首帧前（真成本）

用临时开关逐段拆：

| 实验 | 窗口→首帧 | 说明 |
|---|---|---|
| 正常 | 367ms | |
| 去掉 `app.js` | 195ms | 解析 app.js ≈ 20ms |
| 保留 app.js、不跑 `init()` | 215ms | |
| 保留 init、跳过首个标签页渲染 | 189ms | 首屏 DOM 渲染是大头 |
| 保留全部、跳过粒子场 | 295ms | **粒子场 ≈ 70ms** |
| 去掉 `electron/omni/engine.js`（668KB） | 364ms | 无差别，不是它 |

修复：`renderStartPage` 里的粒子场初始化改成**首帧后 160ms** 再跑（纯装饰，晚几帧出图无感）。

### 2.4 重立基线

| | 旧基线（11-25 16:03） | 新基线（11-26） |
|---|---|---|
| p50 | 466ms | **531ms**（n=10） |
| 红线（+20%） | 559ms | **637ms** |
| 分段 | ready 96 / window 98 / paint 268 | ready 112 / window 104 / paint 314 |

优化前实测 p50=560（paint 367），优化后 531–537（paint 314–334）。剩下的 +46ms 是首个标签页的真实渲染成本（首屏 DOM + 卡片），没有廉价解法，显式接受并写进基线。

复判：`startup:check` → **p50=542ms vs 红线 637ms → PASS**；`startup:check` 此前挂死的场景现在会返回 SKIP 而不是超时。

---

## 3. 提交（6 个 commit，未推送）

| commit | 内容 |
|---|---|
| `a6bb398` feat(eval) | 难例集 166 + 第二留出集 202 + 绝对红线 + 模型 A/B + 18 条考卷契约测试 |
| `c2ae52f` feat(ui) | 纯函数抽 `app/ui-pure.cjs` + `PAGE_ASSETS` 托管表 + 首屏粒子延后 + 23 条测试 |
| `2be1493` feat(desktop) | 启动三段埋点与预算门禁（含抗节流/有界等待）+ 阅读模式 + selftest 移出 main |
| `7ae6c3d` chore(release) | 全量包哈希 + CI fast 门禁 + 发布卫生 + .gitignore/.prettierignore 补生成物 |
| `0f56666` docs | 本轮与前序会话的 10 份报告 + README 计数 |
| `8759e5e` chore(release) | 0.1.60 打包记录（version-meta + 信誉名单） |

工作树已干净。**没有推送**——`origin/main` 仍是 `9bfbf6d`，要不要 push 由你决定。

---

## 4. 打包 0.1.60

| 项 | 结果 |
|---|---|
| 版本 | **0.1.60**（buildSeq 60） |
| 包清单 | **89/89 全部与源码一致** |
| 安装包 | `release/MiniBrowser-0.1.60-20261126044402-nsis.exe`，202.1 MB |
| sha256 | `c9f0fbeff52190af2c83f4940fbc30ff9184580ee91b805a3916f90a34e33dbd` |
| `npm run package:hash` | 0 FAIL（未签名 = 既定 WARN） |
| `installed:check` | PASS（包内运行依赖 + 首启/重开回读） |
| `installed:desktop` | PASS（桌面控制面复验） |
| `installed:mcp` | PASS（三工具可发现、只读调用无令牌） |

> 上表的 `installed:*` 当时验的是 `release/win-unpacked`。真实安装路径的覆盖验证见 §4.2。

### 4.1 出包后的全量门禁

打包完成后按原样重跑了 61 项自检（日志 `.tmp/verify-all-after-build.log`，12:44:30 起，总耗时 255.0s）：

| 结果 | 数量 |
|---|---|
| PASS | **61** |
| FAIL | 0 |
| SKIP | 0 |

结论行：`[verify] 61/61 通过 · ALL_GREEN · 源码与配置自检全通过（未打包、未安装）`。

与本轮改动直接相关的三项都绿：`startup:check` PASS（7.0s，p50 落在重立后的红线内）、`perf:check` PASS、`perf:e2e` PASS（真实浏览器 2.7s）；`installed:check` / `installed:desktop` / `installed:mcp` 也在门禁内复跑通过。

口径提醒：这句 ALL_GREEN 自带「未打包、未安装」限定——它证明的是**源码与配置**，不能替代安装包验收；包本身的证据见上表。

### 4.2 真实安装覆盖验证（0.1.59 → 0.1.60）

目标：不用 `win-unpacked` 交差，直接覆盖安装到本机并验**装上去的那份**。

| 环节 | 实测 |
|---|---|
| 安装前 | 已装 **0.1.59**，位于 `%LOCALAPPDATA%\Programs\omnibox-queryparser` |
| 安装动作 | 静默覆盖 `/S`，退出码 **0**，耗时 46.4s |
| 落盘版本 | `resources/app/package.json` = **0.1.60**；注册表 `DisplayVersion` = **0.1.60**（键 `13691f32-…`，per-user） |
| 文件一致性 | 已装 `resources/app` **2280 个文件** vs `release/win-unpacked/resources/app` **2280 个**，逐文件 SHA256 **0 差异** |
| 用户数据 | 覆盖安装前后对 4203 个数据文件做聚合哈希：`a34310ef…b920d115` **完全一致**（安装本身没碰 userData） |

三套验收改为指向真实安装路径（`CHECK_INSTALL_APP_DIR` / `CHECK_INSTALL_ELECTRON` + `CHECK_INSTALL_REQUIRE=1`，缺产物不许 SKIP）：

| 门禁 | 结果 | 关键证据 |
|---|---|---|
| `installed:check` | **PASS** | 零 node_modules、`node:sqlite` 后端、首启落库、重开回读一致、令牌按会话重签仍封存 |
| `installed:desktop` | **PASS** | 8 个桌面模块 + 4 个 agent 模块齐全；8 条 `desktop:*` IPC 走 `registerUiHandler`；preload 8 方法；写操作只 pending、拒结算、审计脱敏 |
| `installed:mcp` | **PASS** | `desktop_notepad` / `desktop_result` / `desktop_status` 可发现，只读调用成功且不含令牌 |

真实启动取证（启动的是 `%LOCALAPPDATA%` 下那份 exe）：

| 观测 | 值 |
|---|---|
| 页面标题 / URL | `迷你浏览器 · Mini Browser` · `…/Programs/omnibox-queryparser/resources/app/index.html` |
| 渲染 | `readyState=complete`、DOM 217 节点、外壳 `tabbar`、`domContentLoaded=452ms` |
| preload 桥 | `window.omnibox` 为 object，**150 个键** |
| 运行版本 | 首启把 `adblock.json` 的 `lastAppVersion` 写成 **0.1.60**，并自动备份旧配置 `…-v0.1.59.json` |
| 截图 | `.tmp/installed-0.1.60.png`（含标签栏 / 地址栏 / 首屏，非白屏） |

首启后 userData 只动了会话态文件：`Preferences`、`adblock.json` + 新增备份、`privacy.json`、
`reputation.json`、两个 `*-shm`、`roundtable.db-wal/-shm`、`secrets.vault`（令牌重签，设计如此）。
`roundtable.db` 本体未被改写，回读仍有 **19 条 events / 4 条 meta**。没有丢配置、没有丢群存档。

---

## 5. 仍未做 / 下一轮建议

本轮收尾状态：**61/61 全绿 · 0.1.60 已出包并覆盖安装验过真实路径**。仍未做的：

1. **没有换模型**。方向已确认（两份卷子同向），但换之前要做：分语种阈值标定 + `engine:check` 体积断言改造 + holdout2 进门禁。
2. **没有推送**。远端仍落后若干 commit。

顺手清掉的文档欠账：README 两条过期陈述已改准——下载记录上限已是 **1000 条**且面板**有**搜索
（`#dlSearch`，按文件名 / 地址 / 失败原因）；`electron/main.mjs` 现为 **6169 行**（自检代码已移出到
`electron/selftest/`）。
