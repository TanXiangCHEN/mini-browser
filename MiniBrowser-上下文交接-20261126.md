# MiniBrowser 上下文交接（2026-11-26）

## 0. 一句话现状

0.1.61 已覆盖装进本机、并按真实安装路径验过（不是拿 win-unpacked 交差）；召回线已换到
`bge-small-zh-v1.5` + 分语种余弦下限；hard#1 / holdout2 / holdout3 三份卷子全绿。
18 个提交在本地、**未推送**。下一轮该动的是产品侧的三件事（签名、标题+页尾分块、样本补齐），
不是再调阈值。

---

## 1. 仓库状态

| 项 | 值 |
|---|---|
| 根目录 | `C:\Users\谭向晨\Desktop\hhhhhhhhh` |
| 分支 | `main`，跟踪 `origin/main`（`https://github.com/TanXiangCHEN/mini-browser.git`） |
| HEAD | `fdfb6d7` docs: 补 0.1.61 覆盖安装与真实安装路径验收 |
| 未推送 | **ahead 18** |
| 工作树 | 干净；唯一未跟踪项 `报名表最终版\2026-2027年度北京信息科技大学数据库应用设计大赛报名表-FootyDB-最终版.docx`，属用户材料，未动 |

提交链（新→旧，本轮相关）：

```
fdfb6d7 docs: 补 0.1.61 覆盖安装与真实安装路径验收
3b98d23 docs: 第三留出集 / ko-en 0.72 / 0.1.61 执行报告
1fe42e5 chore(release): 0.1.61 打包记录
1a86d03 feat(recall): ko/en 余弦下限 0.70 -> 0.72（召回不变，误召回各少一条）
dfcc1c0 feat(eval): 第三留出集（只验收，不参与选点）
62bfad5 docs(ab): 修正 eval:ab 用法示例的模型路径（默认模型已换成 bge）
dc59828 docs: 换模型线执行报告（分语种阈值 / holdout2 门禁 / 体积断言）
7931128 chore(build): 模型登记表 + engine:check 体积断言改为逐项核对
ff0c2a0 feat(eval): 分语种标定脚本 + holdout2 第二道门禁进 verify:all
d1495b6 feat(recall): 换 bge-small-zh-v1.5 + 分语种余弦下限 + 模型指纹迁移
ec0448d docs: 0.1.60 覆盖安装与真实安装路径验收
e4ad0ce docs: P1 跟进执行报告（第二留出集 / 启动基线 / 0.1.60）
```

再往前还有 6 条（P1 难例集 / 启动埋点与预算红线 / 发布卫生 / 包哈希校验 / 本地部署 等）。

---

## 2. 产物与安装态

| 项 | 值 |
|---|---|
| 安装包 | `release\MiniBrowser-0.1.61-20261126062507-nsis.exe`，155,946,796 B（148.7 MB） |
| SHA256 | `5E5C92DF5911CC063D0943D4D870FB5F303908CB5AE657D3B107D3C86D7FAFF7` |
| 包清单 | `release\package-manifest.json`，89/89 条一致，`configDrift` 空 |
| 体积对照 | 0.1.60 = 202.1 MB → 0.1.61 = 148.7 MB（包内只留 `bge-small-zh-v1.5` 一个模型目录） |
| 实装路径 | `%LOCALAPPDATA%\Programs\omnibox-queryparser`（**覆盖安装，没有产生新目录**） |
| 版本三处 | `resources/app/package.json` = 0.1.61；注册表 `DisplayVersion` = 0.1.61（键 `13691f32-40ee-50e4-ab32-e91ef1634a7f`）；exe ProductVersion = 0.1.61.0 |
| 文件一致 | 已装 `resources/app` 2280 vs `release/win-unpacked/resources/app` 2280，逐文件 SHA256 **0 差异** |
| 静默安装 | `/S` 退出码 0，耗时 27.3s |

真启动取证（验的是装上去那台 exe，CDP 9333）：`readyState=complete`、DOM 217 节点、
tabbar 在、`window.omnibox` 150 键、非白屏；首启把 `adblock/adblock.json` 的
`lastAppVersion` 写 0.1.61 并自动备份 `…-v0.1.60.json`；
`rt-groups\grp-mwofzapg-3a3c25\roundtable.db` 回读 19 events / 4 meta，没丢数据。
截图 `.tmp/installed-0.1.61.png`。验完已 `Browser.close`，无残留进程。

---

## 3. 召回线现状（代码在哪、数是多少）

模型：`bge-small-zh-v1.5`（本地 `models/`，引擎指纹迁移已做）。

分语种余弦下限在 `src/recall/vecConfig.ts` 的 `MIN_VEC_SCORE_BY_LANG`：

| 语种 | 阈值 | 依据 |
|---|---|---|
| zh / ja / fr | 0.75 | 全局值，抬不动也降不得 |
| **ko / en** | **0.72** | 相对 0.70 召回一条不掉、误召回各少一条；到 0.75 就开始掉召回 |
| ru / pt | 0.85 | 召回不动，只挡近义负例（pt 在 hard 掉 1 条，仍在容忍内） |
| de / es | 0.80 | 同上 |
| other | 0.75 | 回落全局值 |

临时覆盖（只影响当次进程，别写进代码）：`OMNIBOX_VEC_MIN_MAP='{"ko":0.7,"ru":0.72}'`。
标定脚本 `eval/calibratePerLang.ts`，网格 0.60→0.85；曲线落 `eval/thresholds.bge-small-zh-v1.5.json`。

三份卷子（**跨卷比分没有意义，每份只跟自己的上一次比**）：

| 集合 | 正/负 | 用途 | R@10 | 零结果 | 误召回 |
|---|---|---|---|---|---|
| hard#1 | 116 / 50 | 标定 + 守整卷 | 83.62% | 3.45% | 22.00% |
| holdout2 | 154 / 48 | 标定（主判据）+ 守语种 | 69.48% | 11.04% | 29.17% |
| holdout3 | 145 / 49 | **只验收** | 65.52%（95/145） | 26.90% | 14.29%（7/49） |

holdout3 构造：titleBodyFar 115 / shuffledWords 30 / nearMiss3 49（v1 饱和 100%、v2 42.5% 过难，v3 定稿）。
分语种：ko 72.2 / ru 66.7 / fr 72.2 前三；pt / zh / de 各 46.7；en 100%（16/16，偏易）。

---

## 4. 纪律（接手前必读）

1. **holdout3 已冻结**：只许判红绿，不许拿来选点/调参。要改进从 holdout4 起，别回头动这三份。
2. **门禁三态 0 / 1 / 78**：78 = 缺产物 / 显式跳过，不是绿。`CHECK_INSTALL_REQUIRE=1` 让缺产物直接红。
3. **假绿比红危险**：要么真跑产物、要么红；别用 `|| true`、别把 SKIP 当 PASS。
4. **GUI 类门禁必须非沙箱跑**：沙箱里 Explorer 会打开「主文件夹」，导致假红。
5. **安装验收指向真实路径**，三件套：
   `CHECK_INSTALL_APP_DIR=$env:LOCALAPPDATA\Programs\omnibox-queryparser\resources\app`、
   `CHECK_INSTALL_ELECTRON=$env:LOCALAPPDATA\Programs\omnibox-queryparser\omnibox-queryparser.exe`、
   `CHECK_INSTALL_REQUIRE=1`。
6. **CDP 验完必须 `Browser.close`**：残留进程会锁 `Preferences`，下一轮装包会假红。
7. **不动用户数据**：`%APPDATA%\omnibox-queryparser` 只允许首启逻辑自己写会话态文件；`rt-groups` 里有群存档。
8. **不推送、不做破坏性 git**（`reset --hard` / `checkout --` / 批量删 release 产物）。

---

## 5. 门禁现状（最近一次全量，2026-11-26）

| 门禁 | 结果 |
|---|---|
| `npm run verify:all` | **63/63 · ALL_GREEN**（295.3s；源码+配置自检，不含安装包验收） |
| `npm run security:check` | 15 PASS / 2 WARN / 0 FAIL（WARN = 未签名、Electron 上游补丁落后） |
| `npm run engine:check` | 23/23（体积断言已改成逐项核对模型登记表） |
| `eval:hard:gate` / `eval:holdout2:gate` / `eval:holdout3:gate` | 全 PASS |
| `installed:check` / `installed:desktop` / `installed:mcp` | 全 PASS（指向真实安装路径） |
| `npm run startup:check` | 基线 p50 531ms、p95 570ms、红线 637ms（+20%）；分段 toFirstPaint 314ms |
| `typecheck` / 单测 | 干净 / 14-14（queryLangThreshold、holdout2Gate） |

---

## 6. 没做完的事（按建议顺序）

1. **代码签名**（P0，分发前唯一实质 WARN）：`security:check` 的未签名告警；上用户机必触发 SmartScreen。
2. **「标题 + 页尾」分块**（P1，质量真短板）：`hold3TitleBodyFar` 那一档只有 56.5% 召回，约三分之一查询直接返空。
   阈值救不了，方向是标题单独成块 / 查询侧拆子查询；**验收只能用 holdout4**。
3. **样本补齐**（P2）：pt / zh / de 在 holdout3 上各只有 15 条、46.7%，撑不住结论；en 100% 说明这档太易，下次要补难的。
4. **推送**（P3）：18 个提交还在本地，`git push origin main` 即可，需要用户点头。

---

## 7. 复现速查

```powershell
# 召回三门禁
npm run eval:hard:gate
npm run eval:holdout2:gate
npm run eval:holdout3:gate

# 源码全量（约 5 分钟）
npm run verify:all

# 装完验真实路径（先静默装、再指向安装目录跑三套）
Start-Process release\MiniBrowser-0.1.61-20261126062507-nsis.exe -ArgumentList "/S" -Wait
$env:CHECK_INSTALL_APP_DIR="$env:LOCALAPPDATA\Programs\omnibox-queryparser\resources\app"
$env:CHECK_INSTALL_ELECTRON="$env:LOCALAPPDATA\Programs\omnibox-queryparser\omnibox-queryparser.exe"
$env:CHECK_INSTALL_REQUIRE="1"
npm run installed:check; npm run installed:desktop; npm run installed:mcp

# 换阈值做实验（只影响本进程）
$env:OMNIBOX_VEC_MIN_MAP='{"ko":0.72,"en":0.72}'
npm run eval:holdout2
```

报告索引（都在仓库根）：

- `MiniBrowser-第三留出集-0.72-0.1.61-20261126.md`（§3.1 = 本轮安装验收）
- `MiniBrowser-换模型-分语种阈值-holdout2门禁-20261126.md`（换模型线全过程）
- `MiniBrowser-P1跟进-第二留出集-启动基线-0.1.60-20261126.md`
- `MiniBrowser-P1-难例集-模型AB-渲染层-20261126.md`

---

## 8. 2026-11-26 晚：holdout5 块覆盖标定（当前分支，覆盖上文旧状态）

本节记录 `feat/chunk-vectors` 分支上的增量；**未推送**。上文 §0 / §5 的 main / 18 提交 /
63 项门禁是旧状态，以本节为准。

### 8.1 holdout5 是什么

- 183 条（正例 152 / 负例 31），`eval/queries.holdout5.jsonl`；
- 页面级与 holdout4 **零复用**：holdout4 出过题的 127 个目标页整页排除，查询也零重叠；
- 正文 ≥3000 字、深处偏移 ≥2500 字、块参数 120 字；句块位置 p50=63.5%、p90=81.1%；
- 分档：`hold5DeepAnchor` 85、`hold5DeepRecall` 38、`hold5DeepPair5` 29、
  `hold5NearMiss5` 31；
- 基线在 **main（P1 改动前）** 上生成一次：整卷 87.50% / MRR 0.8717 / 返空 9.87% /
  误召回 19.35%；锚点档 77.65% / 返空 17.65%。

### 8.2 块数扫描（holdout5，统一 `--chunk-vecs`）

| 每篇块向量 | 锚点 R@10 | 整卷 R@10 | 锚点返空 | 整卷误召回 | p95 |
|---|---:|---:|---:|---:|---:|
| 16 | 82.35% | 90.13% | 9.41% | 6.45% | 20.60ms |
| 20 | 83.53% | 90.79% | 8.24% | 6.45% | 24.41ms |
| 24 | 85.88% | 92.11% | 7.06% | 6.45% | 21.19ms |
| 32 | **90.59%** | **94.74%** | **3.53%** | 6.45% | 27.69ms |

统一加覆盖在 hard#1 上撞线：24 块 Recall 96.55% / 误召回 22.00% / p95 43.32ms；
32 块 Recall 95.69% / 误召回 24.00%。24 块过饱和且延迟越线，32 块过饱和且误召回越线。

### 8.3 最终规则：短文 16 / 长文（≥3500 字）32

`src/recall/chunking.ts`：

- `MAX_CHUNK_VECS_PER_DOC = 16`（短文）；
- `LONG_DOC_MIN_CHARS = 3500`；
- `MAX_CHUNK_VECS_PER_LONG_DOC = 32`；
- 长文按**正文字符数**判，不按块数。实测 2287 / 2687 字的两条 hard 目标页被段落碎片化成
  24+ 块，按块数会把它们误判成长文，hard Recall 从 93.97% 抬到 95.69%；
- `eval/runEval.ts` 新增 `--chunk-vecs N`，只用于标定扫描，不改生产默认。

### 8.4 最终门禁（本机，2026-11-26 晚）

| 卷 | R@10 | MRR | 返空 | 误召回 | p95 | 结果 |
|---|---:|---:|---:|---:|---:|---|
| hard#1 | 94.83% | 0.9005 | 0.86% | 22.00% | 40.25ms | 绿（<95 饱和线） |
| holdout2 | 92.86% | 0.9042 | 5.19% | 29.17% | 26.81ms | 绿 |
| holdout3 | 83.45% | 0.8021 | 9.66% | 12.24% | 27.96ms | 绿 |
| holdout4 | 94.82% | 0.9234 | 4.15% | 28.89% | 27.43ms | 绿（<95 饱和线） |
| holdout5 | 94.74% | 0.9352 | 2.63% | 6.45% | 20.98ms | 绿（<95 饱和线） |

holdout4 深处档：**90.83%**（99/109），返空 7.34%，目标 85% / 12% 双过；
holdout4 整卷 94.82%（目标 88%）。holdout5 锚点 90.59%（77/85），返空 4.71%，
目标 90% / 10% 双过。

### 8.5 必须记住的两条

1. **holdout4 / holdout5 都只剩 0.18pp 的饱和余量**（94.82 / 94.74，红线 <95）。
   这轮 P1 已经把两份卷子的区分度用到边缘；下一轮再改召回，验收卷应造 holdout6，
   而不是把这两份卷子调简单。
2. 结果是**新库**口径。既有用户库里的块向量仍是旧覆盖；**迁移见 §8.6**：
   升级后开库检测到旧计划即标记 stale，`demo/server.ts` 在 `ready()` 之后以后台任务逐批重建，
   不占冷启动预算。旧 profile 会自动获得长文 32 块。

### 8.6 老库块向量迁移（16 → 长短文分档）

- `meta.chunk_plan` 存块向量计划指纹（分块参数 + 16 / ≥3500 字 32 分档），由
  `chunkPlanFingerprint()` 生成；
- 开库时比对：不等（或旧库没有该键）就标记 stale 并打印警告；这一步不做推理，
  冷启动预算不变；
- `PersistentIndex.reindexChunkVectors()` 由 `demo/server.ts` 在 `ready()` 之后以后台任务触发：
  按 `documents.rowid` 分批扫描，逐篇比对分块边界与块向量 ordinal 集合；边界不符先按当前
  120 字重建分块与 `chunks_fts`，再由主线程补块向量；
- 每篇在一个事务里整体替换：旧计划的向量先清空再写新的，绝不把旧向量留在新块上；
  取件后正文被改写（simhash 变化）时该篇丢弃，本轮不落计划指纹，重扫一遍（最多 3 遍）；
- 只有全部扫完且无冲突才把 `meta.chunk_plan` 写成当前值；中断后下次启动从剩余文档继续，
  已迁移的会跳过（幂等）；
- 只动块向量、整篇向量（`document_vecs`）与分块行，正文 / 整篇字面索引不动；
- 开库同时做两件修复：
  1. 按 `length(vec) - 4` 校验实际维度，只保留等于当前维度的行，其余置空 / 删除，
     并让 `meta.chunk_plan` 失效，触发上面的后台重建；
     `applyEmbedModelFingerprint` 的 `previous === ''` 分支不再“只盖指纹不清向量”，
     同指纹但维度不符（384 维残留）也会被清掉；
  2. 旧布局把整篇向量存在 chunk 0 的，一次性迁入 `document_vecs`，
     让整篇通道按 0.72 判定而不是块 0.78；
- 触发方式：`demo/server.ts` 在 `ready()` 之后对**真实库与诱饵库**都自动触发，
  `PersistentIndex` 自身不会在 `ready()` 里偷偷跑；直接使用库的调用方需自行调
  `reindexChunkVectors()`；
- 验证：`test/chunkBackfill.test.ts` + `test/vecRepair.test.ts`；真实 72 篇副本上重建 49 篇，
  块向量维度全部 512，React/TS 页的 0.000 消失，holdout5 / hard 指标不变。

### 8.7 复现

```powershell
npm run eval:holdout5:targets   # 标定：锚点 ≥90%、返空 ≤10%
npm run eval:holdout4:targets   # 验收：深处 ≥85%、返空 ≤12%
npm run eval:hard:gate
npm run eval:holdout2:gate
npm run eval:holdout3:gate
```

`holdout5` 已接入 `verify:all` 的回归模式（`eval:holdout5:gate`），不把 90% 当成长期验收线；
它参与过本轮选点，后续只许判红绿。
