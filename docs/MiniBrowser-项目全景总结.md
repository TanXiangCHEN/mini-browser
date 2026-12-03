# Mini Browser（迷你浏览器）项目全景总结

> 快照基线：v0.1.96 · commit `7985d83` · 2026-11-30（CodeLens 精读时的历史基线，不改写）
> 现行版本：v0.1.100 · 2026-12-01 E-04 第三批后重新打包（下方「当前状态」「关键数字速查」按此口径；提交后 HEAD 见 git）
> 更新提示（2026-12-03）：下方数字是 0.1.100 当日快照，不再更新；当前版本 **0.1.119**（首个含 S1-2/S1-4 新实现的安装版）、`main.mjs` 6057 行 / 契约 6157、fast 门禁 57 项，以 `README.md`、`MiniBrowser-执行报告-0.1.113至0.1.118-20261203.md` 与 `MiniBrowser-0.1.119安装验证报告-20261203.md` 为准。
> 数据来源：源码实测、`README.md`、CodeLens 精读报告 `run_20261130_fbc792`、项目开发记录
> 用途：比赛／评审材料底稿、交接说明。本文刻意补上 CodeLens 报告读不到、或读错的部分。
> 范围：聚焦桌面端全量内容。

---

## 0. 一句话定位

**基于 Electron 的 local-first 桌面浏览器**：自研地址栏检索内核、内置 AI 对话与工作模式、多模型项目群协作、插件 / MCP 扩展体系，账号只是可选增强层，**未登录即可使用全部功能**。定位是挑战杯比赛作品并持续产品化，不是一次性交付的原型。

三个关键词决定了后面所有设计取舍：

- **local-first**：默认离线、零外发请求；联网能力一律显式开启。
- **自研内核**：地址栏的意图判定、召回、排序全部自己写，不套壳现成浏览器或搜索库。
- **受控执行**：AI / 插件 / MCP 能做的事都经过同一条白名单 + 确认闸链路，外部文本只当数据。

---

## 1. 核心设计原则（不可退让的底线）

| 原则 | 说明 |
| --- | --- |
| 未登录全功能可用 | 账号不是准入门槛，只是同步／跨设备增强；离线、无账号状态下所有本地能力可用 |
| 自研内核 | 地址栏检索（QueryParser + 多路召回 + 排序）与浏览器外壳均为自研 |
| 安全边界 | `contextIsolation` 保持 `true`；IPC 一律经 `registerUiHandler`／`assertTrustedSender`；令牌在主进程 DPAPI／AES-256-GCM 加密落盘，渲染层无 `getToken` |
| 外部能力受控 | 插件不定义可执行文件、不执行脚本；MCP／插件工具一律进同一确认闸；写操作必须显式确认；外部文本标 `untrusted`，只当数据不进 system |
| 主进程行数契约 | `electron/main.mjs` < 6150 行（授权上限 6500，棘轮只降不升；+100 行仅供 S 线薄接线；真相源 `scripts/main-line-budget.mjs`）；新逻辑拆模块。E-04 前三批落地后当前 **6050 行**，S 线预算余 100 行 |
| 不引入原生模块到主进程 | 主进程纯 ESM JS，只依赖 `electron` 与 `node:*`；SQLite 用 Electron 内置 `node:sqlite` |
| 门禁全绿 ≠ 可发版 | 部署、外发、上线类动作仍需用户明确确认；门禁只保证代码与配置自洽 |

---

## 2. 技术栈与工程形态

- **运行时**：Electron 45.3.2 / Node ≥ 22，Windows x64 为主。
- **主进程**：纯 ESM `.mjs`，按域拆 `electron/{agent,grabber,privacy,adblock,reputation,perf,cli,aichat,roundtable,p1,p3,...}`，共 20+ 子目录。
- **渲染层**：`index.html` + `app.css` + `app.js` 三件套（缺任一个打包版白屏，`security:check` 有硬断言）。`app.js` 15217 行，`app.css` 9061 行；起始页粒子动画在 `liquid-start.js`。
- **检索内核**：TypeScript 编写、esbuild 构建为 IIFE；`src/queryParser.ts`（1143 行）、`src/recall/persistentStore.ts`（3433 行）；本地 bge-small-zh-v1.5 向量模型，拼音 / FTS / 向量多通道召回后统一排序。内核服务在 `engine/`（`kernelServer.mjs` / `server.mjs` / `storeWorker.mjs`）。
- **测试**：Vitest **固定 3.2.7**（勿升 5.x）；TypeScript 7.0.2；`node:test` 与自研门禁脚本集中在 `scripts/`（100+ 个 `check-*.mjs`）。
- **构建**：electron-builder NSIS，`asar=off`（preload 均为 `.cjs` 以绕开 asar+sandbox 兼容差异）；不设 `productName`，否则 userData 路径变化会导致升级丢配置；版本真相源 `electron/version-meta.json`，构建时注入 `0.1.<buildSeq>`，源码树 `package.json` 始终是 `0.0.1` 并在构建结束（含失败）自动还原。
- **依赖**：`better-sqlite3`、`fastembed`、`pinyin-pro`、`undici`；dev 侧 Electron、TS、Prettier、ESLint。
- **CI**：`.github/workflows/ci.yml` 含 static / test / security / build-check / verify-fast 五个 job；`verify-fast` 在 windows-latest 上跑 `verify:all:fast`，不下载 Electron 二进制。
- **lint / typecheck 分工**：ESLint 覆盖 `app.js`、`electron/**`、`scripts/**`、`demo/**`（约 55,000 行），只保留真错误与高危模式；`tsc` 覆盖 `src`/`test`/`demo`/`eval` 的 `.ts`（约 29,000 行）。之所以不统一用 ESLint 管 TS：项目用 TypeScript 7.0.2，而 `typescript-eslint` 的 peer 要求 `<6.1.0`。

### 规模实测（CodeLens 基于 7985d83）

654 文件 / 412,472 行；去重源码 217 文件 / 131,026 行；精读覆盖 84 文件 / 63,150 行（占去重源码 48.2%，占整个仓库 15.3%）。**注意**：`eval/` 76 文件 177,467 行完全未采样，占仓库四成多行数——CodeLens 报告看不到检索评估这条线，本文第 5.2 节补全。

---

## 3. 架构分层

```
┌─────────────────────────────────────────────────────────┐
│ 渲染层  index.html + app.css + app.js (15k 行)            │
│  标签栏 / 地址栏 / 双模式起始页 / 全屏 AI / 用户中心六区    │
│  preload.cjs → window.omnibox（白名单 IPC 门面）          │
└────────────────────────┬────────────────────────────────┘
                         │ registerUiHandler / assertTrustedSender
┌────────────────────────┴────────────────────────────────┐
│ 主进程 electron/main.mjs (6050 行)                       │
│  窗口与原生 View 布局 / 更新中心 / 性能采集 / 崩溃上报      │
│  ├─ aichat/     对话工具循环、wire IPC、模型连接           │
│  ├─ cli/        executor / gate / registry / plugins /    │
│  │              mcp-client / security / bundled / deps     │
│  ├─ roundtable/ 项目群 engine / hub / router / store       │
│  ├─ agent/      AI 驾驶模式 bridge / actions / page        │
│  ├─ grabber/    原图原视频嗅探与下载（content-preload）     │
│  ├─ privacy/ adblock/ reputation/  拦截 / 信誉 / 隐私       │
│  └─ vault/ account/ p1/ p3/ reader/ print/ proxy/ ...     │
└────────────────────────┬────────────────────────────────┘
                         │ HTTP localhost:4321
┌────────────────────────┴────────────────────────────────┐
│ 自研检索内核 src/  engine/  models/                       │
│  QueryParser → 拼音 / FTS / 向量召回 → ranker → 统一排序    │
│  node:sqlite 持久化索引；bge-small-zh-v1.5 本地向量         │
└─────────────────────────────────────────────────────────┘
```

**三条关键接线约定**（改代码前先看，来自 `README.md`）：

1. 内容视图用原生 `View` 而非 `<webview>`；UI 通过 `setLayout` 同步矩形，避免原生视图盖住下拉菜单。
2. IPC 一律走 `registerUiHandler`，默认只接受 UI 自己的 `index.html` 帧；内容视图发起的接口用 `allowContent: true` 显式放行（当前仅抓取器 6 条）。裸写 `ipcMain.handle` 会被 `test/ipcSenderGuard.test.ts` 判失败。
3. 顶栏元素用 `env(titlebar-area-x/width)` 算 padding-right，避开系统 caption buttons；垂直模式 `.navbar` 需 drag、内部控件 no-drag。

---

## 4. 功能模块全景（9 个桌面端模块）

CodeLens 把仓库聚成 11 个模块；下表聚焦桌面端，重新整理为 9 个，行数沿用其统计口径。

| # | 模块 | 行数 | 关键文件 | 职责 |
| --- | --- | --- | --- | --- |
| 01 | 主进程外壳与运行保障 | 7,946 | `main.mjs`(6050)、`preload.cjs`、`permissions.mjs`、update/perf | 窗口、原生 View、IPC 白名单、更新、性能、崩溃上报 |
| 02 | 地址栏检索内核 | 8,772 | `queryParser.ts`、`recall/persistentStore.ts`、`ranker.ts` | 意图判定、多路召回、统一排序 |
| 03 | 媒体抓取与页面内容工具 | 8,474 | `grabber/content-preload.cjs`、`bilibili.mjs`、`aes128.mjs`、`media-relay.mjs`、`translate/*` | 原图原视频嗅探下载、HLS 解密、会话保活、翻译、阅读、打印 |
| 04 | 内置 AI 命令工具 | 3,162 | `cli/executor.mjs`、`gate.mjs`、`mcp-client.mjs`、`bundled.mjs`、`security.mjs` | 命令白名单、确认闸、MCP、插件、安全回滚、依赖 |
| 05 | 隐私防护与本地凭据 | 3,413 | `privacy/{engine,inject.cjs,policy}.mjs`、`adblock/*`、`reputation/*`、`vault/engine.mjs` | 主世界注入、去广告、信誉分级、加密保险库 |
| 06 | AI 对话与工具循环 | 2,816 | `aichat/{session,wire,config,client,conversations,local-files}.mjs` | 多轮工具往返、多连接配置、会话窗口、@ 本地文件 |
| 07 | 多模型项目群协作 | 13,468 | `roundtable/{engine,hub,router,store,groups,adapters}.mjs`、`agent/*`、`desktop/*` 等 52 文件 | 多 AI 协作 + agent 驾驶 + 桌面控制 + P1/P3 增强的聚类 |
| 08 | 渲染层浏览器界面 | 17,178 | `app.js`、`liquid-start.js`、`scroll-story/main.js` | 标签栏、地址栏、设置、AI 全套 UI、扩展中心 |
| 09 | 评估门禁 | 8,719 | `eval/runEval.ts`、`buildQueries.ts`、`buildCorpus.ts`、`checkHoldout*.ts` | 检索质量评估、留出集回归、发布门禁 |

> **模块 07 的名字有误导性**：它是自动聚类的「大杂烩」，CodeLens 命名为「多模型圆桌」，但实际收纳了 roundtable、agent、desktop、account、vault、adblock、print、flags、proxy、suggest 等 52 个文件，是「P1–P3 各类增强」的总集合。真正的项目群内核只有 `electron/roundtable/` 下 11 个文件。

### 模块依赖要点

主进程（01）是中心参照系，被 03／05／06／07／08 依赖；07 与 03／04／05／06 双向互通；09（评估）单向依赖 02（检索）。

建议阅读顺序：**01→02 → 03→04→05 → 06→07→08 → 09**。先看清入口与检索地基，再看受控执行链，最后看渲染层与评估闭环。

---

## 5. 核心能力详解

### 5.1 地址栏检索内核

`QueryParser` 先判定输入形态（URL／搜索词／命令），召回层以拼音、全文（FTS）、向量三通道融合，再经 `ranker.ts` 统一排序。本地 bge-small-zh-v1.5 模型通过 HTTP `localhost:4321` 与桌面端共用同一通道；持久化索引用 `node:sqlite`。

关键设计：

- **离线优先**：联网建议默认 `offline`，零请求；模型、索引、语料全部本地。
- **三路召回**：拼音解决中文输入与同音词，FTS 解决精确词命中，向量解决语义与长尾；融合后统一排序，不各自为政。
- **块覆盖标定**：短文 16 块 / 长文 32 块，为长文深处检索提供容量依据。

### 5.2 检索评估与质量门禁（CodeLens 完全未覆盖）

`eval/` 是仓库最大的一块（76 文件 / 177,467 行），CodeLens 因体量上限完全没采样。这是项目「大样本 + 噪声基线」方法论的所在，也是检索质量真正的护城河。

六份留出集层层设防，每份回答不同问题：

| 留出集 | 回答的问题 | 门禁口径 |
| --- | --- | --- |
| **hard** | 绝对红线兜底（地址栏主评测已全 1.0，无法回答「换模型亏多少」） | `eval:hard:gate` |
| **holdout2** | 样本更大、语种更均衡，守 ko / ru / fr 等分语种红线；参与过选点 | `eval:holdout2:gate` |
| **holdout3** | 未参与任何选点，第一次测量才是「换模型值不值」的独立答案 | `eval:holdout3:gate` |
| **holdout4** | 正文深处专项（标题锚点 + 1000 字后的细节）；达标验收用 `eval:holdout4:targets` | 门禁只跑回归 |
| **holdout5** | 块覆盖标定集（短文 16 / 长文 32），参与过选点 | 门禁只跑回归 |
| **holdout6** | 短查询精确排序卷；**Recall@10 天然饱和，故用 Top1 / MRR 判读**，并禁用误召回指标 | `eval:holdout6:gate` |

调参原则：**大样本 + 噪声基线**，不对噪声过拟合；holdout 一旦被选点污染就只当回归、不再当验收线。配套还有 `eval:ab`（模型 A/B）、`eval:dedup`（去重评估）、`eval:ablation:intent`（意图词消融）、`eval:validate`（分布校验）等诊断脚本。

### 5.3 浏览器外壳与界面

- **双模式起始页**：AI／浏览切换，key `mini-browser.start-view.v1`；AI 模式不启动粒子场。
- **配色**：蓝为主（`--brand*`）、橙为辅（`--warm*`）；橙只点亮 AI 模块（品牌光晕、发送键、头像/本地版徽标、宫格、信息卡、妙招标题）。
- **「曜环」视觉**：衬线艺术字 `--font-art`（系统字体栈，无外链）+ 字距 0.12em；副标题「一个问题，两种答案。」；空态题字「此刻，问我任何事」+ 可点当前页提示。动效绑 `.ai-main[data-ai-state=idle|thinking|streaming]`，兼容 `prefers-reduced-motion`。
- **全屏 AI 对话**：左侧会话／项目群切换，右侧标题栏 + 消息流 + 输入条；模型配置浮层在输入条右下角。新建对话默认退全屏、回 AI 主页并聚焦输入框，不打开只有标题的空面板。
- **标签布局**：横置／垂直切换，持久化并 `persistNow()` 立即落盘；一次性迁移 key `mini-browser.tab-layout-horizontal.v1` 把历史 vertical 收敛回横置；垂直模式下固定标签压成图标宽（`.app.vertical-tabs .tab.pinned`）。
- **用户中心六区弹层**：身份／数据概览／宫格／档案／同步／设置，全部接真实状态，不伪造登录／云端／专业版。
- **下载记录**：上限 1000 条，面板支持按文件名／地址／失败原因搜索（`#dlSearch`）。

### 5.4 AI 对话与工作模式

- **工作模式**：默认关闭，需显式开启；开启后 AI 可操作当前网页，每一步显示在聊天流；与 AI 驾驶模式硬互斥。首页与项目群共用同一个 `toggleAiWorkMode()`，两处按钮的开启态、禁用态、提示文字同步。
- **@ 本地引用**：dialog 选文件 → 主进程内存白名单 → 文本 ≤96KB／二进制拒绝／目录 ≤120 条 → refs 随 send 进会话（`electron/aichat/local-files.mjs`）。
- **多连接配置**：一条连接 = 端点 + 模型 + 一条密钥引用；密钥明文只进保险库，换连接／换模型不重填；支持 offline（默认零请求）／memory／http 三种 sync 模式，按 url 合并 + 墓碑，**历史不同步**。
- **省 token**：工具描述压到最短；每轮重发工具表 + 历史工具结果按 token 计费，故结果裁剪后再折叠（`compactToolResult` / `foldOldToolResults`），6 轮对话不线性膨胀；`contextChars()` 量化体积。
- **账号档案**：注册表在渲染层 `mini-browser.profiles.v1`；默认档案复用 `mini-browser.v1`，新档案 `#p-<id>`，多窗口再叠 `#wN`；一份档案 = 一份 JSON 快照；切换时 `persistNow → saveProfileRegistry → reload`。
- **打印**：独立打印预览窗口，不挤占主窗口布局。

### 5.5 多模型项目群（roundtable）

`electron/roundtable/` 11 个文件构成真正的项目群内核：`engine.mjs` 调度、`hub.mjs` 消息总线、`router.mjs` 模型路由、`groups.mjs` 群组、`adapters.mjs` 模型适配、`store.mjs`/`sqlite.mjs` 持久化、`history.mjs` 历史、`secrets.mjs` 密钥、`discovery.mjs` 发现、`mcp-server.mjs` 外部接口。

界面侧的完整能力：

- **左侧栏群列表**：列出全部已创建项目群，带 ⊞ 图标、成员数与协作状态，当前群高亮；点击走 `roundtableGroupSwitch` 真实切群，底部「＋ 新建项目群」复用主面板创建流程；新建／改名／切群／成员变动时自动刷新。
- **输入条**：与首页 AI 输入条同款设计——顶部胶囊（`@ 当前群`、`工作模式`）、文本框、底部工具行（`@`、`本机任务`、`妙招`、状态药丸、群设置／任务看板、橙色 `↑` 发送键）。「妙招」展开 3 条群场景提示词，点击只填入不自动发送。
- **全屏视图收起重复栏**：群切换 chips 行与「群消息 N 条」小标题在全屏内嵌视图下隐藏（左侧栏已承担这两个功能），协作状态条压缩内边距，把高度让给消息流；窄抽屉里的布局保持不变。
- **群设置**。含 CLI 嘉宾环境变量白名单、`envAllowlist` 与端口回退说明；群设置仍可从状态条「设置」与 ⚙ 进入。
- **会话恢复 / Alt+V 一键直填**：主进程匹配唯一 URL，明文不出主进程。

### 5.6 CLI-Anything（P1–P4）

模型侧始终 4 个通用工具：`cli_help` / `cli_run` / `cli_batch` / `cli_result`（短目录 725 字符，旧 11 工具 2159 字符），按需 `cli_help(topic)` 取签名。

- **P1**：browser 语义命令映射到 `runAction`，不截图／不猜坐标；shell 元字符拒绝；长结果封顶 1200 字 + `cli_result` 分页；`config.cliAnything === false` 回退旧工具表。
- **P2**：本机软件清单 `registry.mjs`（白名单 browser／notepad／libreoffice／blender／gimp + TTL 探测，未装不暴露）；确认闸 `gate.mjs`（只读直跑、写操作 pending、`approve` 严格 `true` + id 匹配、reject／halt／resume、本机审计）；`runner.mjs` 固定命令模板、`shell:false`、@ 引用白名单、输出封顶、沙箱目录。
- **P3**：批处理摘要（`briefBatchResult` 每步 180 字 + moreId）、`resolveFrom`（from 认 step id / moreId，失败报 `BAD_FROM` 不空替换；`@prev` 用批内完整正文）、步骤 schema `{cmd,id,from}`；上下文治理结构化裁剪而非硬切 JSON。
- **P4**：进程级单例 hub（`cli/hub.mjs`），外部 HTTP／MCP／CLI 与内置对话共用 executor／gate／registry；外部只拿 `cliCall`，无 confirm／halt／resume；桥接复用回环令牌、Host 校验，paused 时 run/batch 返回 423。入口：`cli/mcp-server.mjs`（stdio 4 工具）、`cli/cli.mjs`（help/run/batch/result）、`cli/http-client.mjs`、`cli/connect-text.mjs`。

### 5.7 插件 / MCP / 安全加固（P1–P5）

- **来源层** `sources.mjs`：browser／local／plugin／mcp／bundled；`activeExtras()` 每次调用按 kind 过滤（运行时判断，构造快照会因回滚失效）。
- **插件** `plugins.mjs`：扫描 `userData/plugins/<id>/manifest.json`；插件**不定义 exe、不执行脚本**，target 限 runner 固定模板 key，args 常量，shell 元字符拒绝；`gate.submit` 用 `execTask` 分离显示 app 与 runner target。
- **MCP** `mcp-servers.mjs` + `mcp-client.mjs`：显式清单 `userData/mcp-servers.json`，不自动发现／不自动连接；stdio + streamable HTTP，按 id 匹配 pending、超时清理、最小 env；**外部工具一律 mutating 进同一闸**（不信 `readOnlyHint`），description 不采用，返回 `untrusted:true`；命令 `mcp.<server>.<tool> key=value`。
- **安全** `security.mjs`：回滚总闸（plugins／mcpClient 默认开、落盘 `cli-security.json`，`rollback()` 一键回纯本地态、`restore()` 显式恢复；browser／local／bundled 恒不受影响）；审计落盘 `cli-audit.jsonl`（只记归因字段，不记正文／返回值，倒序 + 清空 + 2MB 软上限）；`mustConfirm` 权限分级，用户只能降级不能提权。
- **P3 匿名崩溃上报**：默认只本地留痕，外发必须显式同意；**P3 灰度 flag**：sha256 确定性分桶，只认预定义 key。接线收在 `electron/p1/`、`electron/p3/` 的 `main-wire.mjs`。
- **右下角扩展中心**：橙色 `⊞` 标志，分「安装／连接／调用」三标签。
  - **安装**：内置插件清单、缺失依赖一键安装、安装说明。
  - **连接**：本机插件启停、MCP 连接／断开／启停，面板内新增连接表单（填 id／名称／传输方式／命令或地址，走和设置页相同的 `cliMcpAdd` 校验），未提交完的表单切标签时保留。
  - **调用**：工具清单、参数输入、调用／取结果和结果展示，保持原有确认闸语义。
- **状态条**：显示插件／MCP 数、就绪／待确认／已急停徽标，回滚后显示「已回滚 · 纯本地」。

### 5.8 五个内置插件与依赖

`electron/cli/bundled.mjs` 随应用发布五个内置插件，清单是代码常量，不执行脚本、不联网：

1. **Agent Browser**
2. **办公文档四件套**（PDF / Word / PPT / Excel）
3. **Local Whisper**（本地语音转写）
4. **Skill scanner**
5. **Find skills**

`deps.mjs` 提供依赖探测与一键安装，隔离 venv 与本地模型放在 userData `deps/{venv,model}`。本机已实装 LibreOffice 26.8.3 + faster-whisper 1.2.1 + tiny 模型，五个插件真机全可用。三个必记坑：

1. `TRANSCRIBE_CODE` 必须 `HF_HUB_OFFLINE=1` + 从本地 `deps/model` 目录加载，否则运行时连 HuggingFace 遇代理 502。
2. faster-whisper 1.2.1 与 av 19+ 不兼容（av.open 无 metadata_errors），锁 `av==16.*`。
3. 探测用文件存在性（venv python + model/model.bin），不用 import（冷启动 >2.5s 会超时）。LibreOffice 同理用 `soffice.exe` 文件存在性探测（`--version` 冷启动慢 + 单实例锁会挂起）。

### 5.9 媒体抓取与页面内容工具

`electron/grabber/` 12 个文件构成一条完整的「嗅探 → 鉴权 → 拷贝 → 缓存」链：

- `content-preload.cjs` 在页面内解析原图／原视频真实地址，6 条 IPC 经 `allowContent: true` 显式放行。
- `bilibili.mjs` + `freshness.mjs` 处理 B 站媒体中继、重定向白名单、签名地址重放与实时会话。
- `aes128.mjs` 负责标准 AES-128 HLS 解密；`stream.mjs` / `stream-diagnosis.mjs` 守字节防线与失败诊断。
- `playback-cache.mjs` 做播放期字节缓存与断点续传；`long-stream.mjs` 处理长视频磁盘分段。
- `netguard.mjs` 约束下载 candidates；下载失败原因可回溯，未完成拷贝可清理。
- `translate/` 自建翻译端点，`reader/` 阅读模式，`print/` 打印。

### 5.10 隐私、信誉与凭据

- `privacy/` 负责隐私等级与主世界注入、referrer／history 伪装、UA-CH 头与页内一致性（这是 Cloudflare Turnstile 判定伪装客户端的主要手段，头与页内自相矛盾会被识破）。
- `adblock/` + `reputation/` 负责去广告与本地信誉分级（blocklist 38 条，构建时刷新 `updatedAt`）。
- `vault/` + `account/vault.mjs` 用 DPAPI／AES-256-GCM 加密令牌；`account/register.mjs`、`sync.mjs` 负责档案注册与可选同步。
- 本地引擎有真假库分流，防止隐私策略与本地索引互相污染。

---

## 6. 验证与门禁体系

`npm run verify:all:fast` 当前 **51/51 ALL_GREEN**（全量 `verify:all` 另含耗时的内核与真机项）。`scripts/verify-all.mjs` 的顺序即依赖顺序：

1. **安全底座** → TypeScript 类型 → 单元／召回测试。
2. **六份留出集 gate**（hard / holdout2–6），守住检索质量红线。
3. **去广告、隐私、referrer 伪装、UA-CH 一致性、本地引擎、更新闭环**。
4. **信誉、P1 日常项、设置分类、设计 token、账号档案、崩溃上报、灰度、代理**。
5. **媒体链**：下载进度／取消、字节防线、失败诊断、AES-128 解密、地址新鲜度、缓存续传、B站中继、跨域 iframe 桥接与拖动手势。
6. **AI 链**：agent 驾驶桥、aichat 工作模式、CLI-Anything、桌面控制器契约、MCP 工具发现与真实链路、项目群调度与端到端压测。
7. **打包侧**：打包 dry-run、图标素材、MSIX 契约、首启落盘、商店元数据。

全量档另含：GUI 确认点与急停实录、安装版零 node_modules 与存档回读、真实记事本／资源管理器闭环、启动耗时预算、性能与翻译端到端、媒体中继端到端等。

专项门禁（2026-12-01 实测）：`cli:check` 73/73、`aichat:check` 74/74、`settings:check` 59/59、`ui:tokens:check` 49/49、`roundtable:check` 全过、`app:check` 真机 PASS（含 Electron 多窗口与 IPC 接线）。

> **关键约束**：门禁全绿不等于可发版；部署动作仍需用户明确确认。

---

## 7. 版本演进与发布闭环

| 版本 | 功能提交 | 主要内容 |
| --- | --- | --- |
| 0.1.96 | `b62e712` | 扩展中心拆分安装／连接／调用三标签 |
| 0.1.95 | `406244b` | AI 项目群工作模式／布局、输入条铺满、侧栏群列表、收起重复栏 |
| 0.1.94 | `496e50c` | 项目群输入条对齐首页 AI 输入条 + 阶段2b 自检修复 |
| 0.1.93 | `85f1052` | 右下角扩展中心 + 五个内置插件 + 依赖一键安装 |
| 0.1.92 | `dacb4de` | 插件命令包／MCP client／安全加固 P1–P5 |
| 0.1.91 | `7a6f906` | AI 项目群接入全屏对话 + UI 完善 P1–P5 |
| 0.1.90 | `e0adce1` | CLI-Anything P1–P4 |
| 0.1.87 | `c212fd1` | 全屏对话工作区 + @ 引用本机文件 |
| 0.1.86 | `217371e` | 垂直标签栏顶栏让位与拖拽恢复 |
| 0.1.85 | `59f5b01` | 抽屉头部避开系统 caption 按钮区 |
| 0.1.84 | `ecaf39f` | 起始页 AI／浏览双模式切换 |
| 0.1.83 | `df206d2` | 用户中心与 AI 对话工作区 |
| 早期 | — | 多连接模型选择、省 token、DeepSeek 分档、图标统一、MSIX W1–W9 打样、签名接入 |

**发布闭环**（每次固定动作）：`verify:all:fast` → 备份旧 `win-unpacked`（同盘 `mv`，避免清理钩子）→ `npm run build`（递增 buildSeq、包内全量哈希校验一致，文件数按当次 manifest）→ 提交功能改动与版本标记 → 推送 → 优雅关闭运行中的安装版主进程 → 静默安装 → `installed:check` → `npm run bundle:install` 生成离线合集 → 同步微信 temp。

**安装必记**：NSIS `/S` 前必须先优雅关闭运行中的安装版 omnibox 进程（`taskkill //PID <主进程>`，不加 `/F`），否则 4 个子进程占住安装目录导致退出码 2 静默失败但注册表仍是旧版。Git Bash 下 `START /WAIT` 也会假成功，必须直接执行 `installer.exe /S`。

**签名**：本地自签名证书仅内测有效；外部分发需 OV/EV。替代路径为 Microsoft Store MSIX（已打样验证，`electron-builder.store.yml` / `scripts/build-store.mjs` / `sign-appx.ps1`；签 AppX 必须用新版 signtool，Add-AppxPackage 要求证书在 LocalMachine\Root）或 SignPath Foundation。商店版必须关闭自更新。

---

## 8. 工程约定与踩坑集

### 架构约定

- IPC 一律走 `registerUiHandler`；`allowContent: true` 仅给内容视图的 6 条抓取接口；裸写 `ipcMain.handle` 会失败。
- 不打 asar；不设 `productName`；UI 三件套缺一不可。
- 主进程 < 6150 行（S0-1 棘轮预算，授权上限 6500，只降不升）；新逻辑拆模块，接线收在 `main-wire.mjs` 之类的薄层。
- UI token 门禁禁硬编码字号／圆角，一律用 `--fs-*`／`--r-*`。
- 生成物不参与格式化：`electron/omni/engine.js` 是 esbuild 产物，已进 `.prettierignore`；改它必须改源再 `npm run build:omni`。
- 新增设置分组须同步 selftest 与 `check-settings` 的分组数（当前 18 组）。

### 构建 / 测试坑

- 旧 `win-unpacked` 目录触发安全钩子，构建前同盘 `mv` 备份。
- `spawnSync` 阻塞父事件循环会让同进程桥假超时，探针须异步 `spawn`。
- prettier 拆行会破坏静态断言，断言要排版无关（按字段 has，不按原文整段匹配）；`check()` 包 async 回调会假通过，须统一 `asyncChecks` 队列并 await。
- 真机探针取未挂载 DOM 得空、程序化 focus 不触发 `:focus-visible`、CSSOM 跨源样式表会抛错——视觉项交静态门禁，真机只测常驻 DOM 的计算样式。
- 新分支首次 `npm run lint` 可能出现大量 `no-undef`，多来自被 Git 忽略的临时目录（`_fmtprobe/`、`probe-*`、`*-dist/`）未同步进 ESLint ignores；参赛材料不得引用历史「0 error」数字。
- 设置页分组数、`selftest` 计数、`check-settings` 三处必须同步改。

### 网络 / 推送坑

- GitHub 直连常超时；沙箱代理 `127.0.0.1:51635`／`50141` 间歇性 CONNECT 502，多轮重试可恢复。
- 环境变量注入的代理会覆盖直连意图，必要时用 `env -u https_proxy -u HTTP_PROXY ...` 清掉再推。
- SSH over 443 不可作备选：Git Bash 中文用户名把 `~` 展开成乱码，PowerShell 显式指定仍 `Permission denied (publickey)`（key 未在账号授权）。
- 提交信息别用 PowerShell here-string `-m @'...'`（Bash 下带出 `@` 前缀）。

### UI 坑

- 顶栏让位用 `env(titlebar-area-*)`；垂直模式 `.navbar` 需 drag、内部控件 no-drag。
- 切标签同步重建 DOM 后，事件冒泡判定要用 `composedPath()` 保留派发时祖先链，否则误判为点到面板外而闪关。
- 重复确认卡来自事件重放，按 id 去重，不伪造批次。
- 项目群输入条旧 `.rt-composer { align-items: flex-end }` 会把新组件挤成右下角窄条，须覆盖为 `stretch` + `width: 100%`。
- 探针切到项目群视图前要清掉上一个测试留下的 `.rt-chat-sec[hidden]` 与 tab 状态，否则量到 0 宽属假阴性。
- `aiChatState()` 的真实状态在 `active.workEnabled`，不是扁平字段；旧探针读扁平字段会假通过。

### 本次总结的方法论提醒

CodeLens 报告顶部挂「部分降级」标记，原因是 S5 阶段每张导读卡只引用 1 个文件（规则要求多文件模块至少跨 2 个）；S1–S4 与 11 张导读卡是模型生成的。它影响的是「解读的深度证明」，不是代码质量。读这份报告时：**当复习提纲用，别当验收报告**。

---

## 9. 当前状态与待办

**当前状态（2026-12-01 E-04 第三批补包闭环完成）**：本机已安装 **0.1.100**（安装版 `version-meta.json` 实读，E-04 五个域模块随包落地；`installed:check` 五项 PASS，含首启落库/重开回读/令牌封存）；安装包 `release/MiniBrowser-0.1.100-20261201032329-nsis.exe`（149.2 MB / 156,437,161 B，sha256 `65bd8afc…afe32`，未签名）；离线合集 `dist/MiniBrowser-0.1.100-install-bundle.zip`（153.5 MB / 161,008,840 B，sha256 `086320c6…80bd4`，内嵌 exe 哈希与安装包一致）**尚未同步微信 temp**（微信 temp 仍为 0.1.98）；`npm run package:hash` **143/143 一致**（138 原文件 + 5 个 E-04 域模块），configDrift 0。旧 0.1.97/0.1.98/0.1.100 包与合集保留回滚；本地 HEAD `14db31b`，远端 `579f517`（第三批提交未推送）。本机 LibreOffice 与 Whisper 依赖已装齐，五个内置插件真机可用。

**待用户提供**：

1. 同步／崩溃上报的后端 URL + token（当前默认离线，零请求）。
2. 正式签名证书决策（OV/EV，或走 MSIX／SignPath）。

**待实施**：

- 沙箱 JS 扩展（当前插件只声明命令包，不执行脚本）。
- 双人协作 + CI 双通道（main 开发版 + tag 正式版），仅规划未实施。
- MSIX full trust 模式的 userData 隔离待验证（当前 full trust MSIX 复用 userData）。
- E-04 已解冻并立即启动（用户 2026-12-01 改判）：按域分批外移 `main.mjs` 实现，每批落地后实测行数并把上限从 6500 下调到「实测 + 100」保留 S 线预算；S 线六域接线完成后再下调到「实测 + 50」。
- ~~包源码一致性待复核~~ **已解决（2026-12-01）**：补齐 E-04 五模块并重打包 0.1.100 后 `npm run package:hash` **143/143 一致**；旧的 141/142 是"包落后于 E-04 第三批未入包源码"，非发布缺陷。
- ~~`README.md` 历史数字待同步~~ **已解决（2026-12-01）**：fast 41→51、main 约 6170→6398 行，契约改 6500 棘轮预算。
- ~~全景总结 / 申报表版本与门禁数字~~ **已解决（2026-12-01）**：现行口径 0.1.100、cli 73/73、aichat 74/74、settings 59/59；0.1.100 离线合集尚未同步微信 temp（微信 temp 仍为 0.1.98）。
- ~~本机安装版落后于源码~~ **已解决（2026-12-01）**：0.1.100 已静默安装 + `installed:check` 五项 PASS；E-04 第三批提交 `14db31b` 未推送（远端 `579f517`）。

---

## 10. 关键数字速查

| 项 | 值 |
| --- | --- |
| 当前版本 | 0.1.100（buildSeq=100） |
| 仓库规模 | 654 文件 / 412,472 行；去重源码 217 文件 / 131,026 行 |
| CodeLens 精读覆盖 | 84 文件 / 63,150 行（占去重源码 48.2%） |
| 主进程 | `electron/main.mjs` 6050 行（契约 < 6150，S0-1 棘轮预算；E-04 前三批已外移 zoom / state-store / engine / net-errors / net-url-guards） |
| 渲染层 | `app.js` 15217 行 / `app.css` 9061 行 |
| 模块数 / 依赖连线 | 桌面端 9 个模块（CodeLens 口径 11 个）；16 条依赖连线 |
| 安装包 | 0.1.100 · 149.2 MB · 未签名（`sha256 65bd8afc…afe32`） |
| 离线合集 | 0.1.100 · 153.5 MB · Windows 安装包 + 离线安装中心页面（`sha256 086320c6…80bd4`） |
| 包源码一致性 | `package:hash` 143/143 一致（2026-12-01，0.1.100 全量包清单） |
| 快速门禁 | `verify:all:fast` 51/51 ALL_GREEN（2026-12-01 实测） |
| 专项门禁 | cli 73/73 · aichat 74/74 · settings 59/59 · tokens 49/49（2026-12-01 实测） |
| 内置插件 | 5 个（Agent Browser / 办公四件套 / Local Whisper / Skill scanner / Find skills） |
| 留出集 | 6 份（hard + holdout2–6），`eval/` 76 文件 / 177,467 行 |
| 设置分组 | 18 组 |
| 信誉清单 | 38 条 |
| 下载记录上限 | 1000 条 |
