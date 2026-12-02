# MiniBrowser 学术工作台「知网伴随 + 全屏主页」实现规划

- 日期：2026-12-02
- 基线：源码 / 安装版 0.1.110，HEAD `d629a18`（学术工作台 P0–P3 已提交、未打包）
- 调研方式：只读核对 `app.js` / `index.html` / `app.css` / `electron/workbench` / `electron/scholar` / `electron/agent` / `electron/preload.cjs` / `scripts/check-workbench.mjs`，**未改一行代码**
- 一句话目标：让工作台从「藏在一个 362px 抽屉里的第四 tab」变成**两种随处可用的形态**——看知网时贴在旁边的「伴随态」，和铺满内容区的「全屏主页态」，且全程零外发、零新内核、零主进程行数增长。

---

## 0. 结论先行

这件事的难点**不在能力，在形态**。后端 16 个工作台 IPC、23 个学者 IPC、四步综述流水线、论文卡片归一化、页面正文读取、侧栏让位布局、全屏隐藏原生视图——全部已落地。要做的只是：

> **一个渲染函数 + 三个容器 + 一条本地数据链路 + 两个壳。**

| 要做的 | 不要做的 |
|---|---|
| 把 `renderWorkbenchPanel(body)` 抽成三态共用的唯一渲染源 | 不要为伴随态/全屏态各写一套工作台 UI（必然分叉） |
| 新写一个纯函数模块读「用户已打开页面」的 DOM 元数据 | 不要抓知网、不要绕反爬、不要把知网接成数据源 |
| 复用 `contentLayoutNow()` 的侧栏让位 + 全屏隐藏机制 | 不要动 `applyStartView()` 的三态门禁和 liquid 初始化 |
| 全程本地读取，`enrich` 仍需学术增强开关 + 白名单双闸 | 不要自动开启联网、不要把页面正文写进审计 |
| 新增 1 个 IPC、1 条 preload 桥、若干渲染层函数/CSS | 不要往 `electron/main.mjs` 加行数（现 6057 / 上限 6157，仅余 100） |

**与前序任务的关系**：学术工作台 P4（空态微动效）+ P5（打包 0.1.111）是上一段未完成的工作，属于**既有抽屉态的收尾**，应先行完成；本规划从 0.1.112 起，不与 P4/P5 混做。

---

## 1. 需求翻译成产品语言

| 用户说法 | 产品定义 | 交互形态 |
|---|---|---|
| 「打开知网等网站时使用」 | **伴随态**：用户自己打开任意学术页面，工作台贴在网页右侧，读的是**用户已经看到的那一页**，不是替用户去访问知网 | 网页在左、工作台侧栏在右，原生 WebContentsView 缩掉右侧宽度，页面重排 |
| 「形成全屏的主页工作台」 | **全屏主页态**：工作台铺满内容区，作为独立的「主页」存在，而不是抽屉里的第四段 | 全屏 overlay，左侧步骤/交付物导航，右侧四步流水线主体 |
| （隐含）两者要能互通 | 伴随态识别出的页面线索能一键带进全屏工作台，成为综述问题的输入 | 「带本页进入工作台」/「回到伴随模式」双向按钮 |

---

## 2. 现状盘点：六块可复用底座（代码实证）

| # | 已有能力 | 位置 | 复用方式 |
|---|---|---|---|
| 1 | 工作台唯一渲染入口 `renderWorkbenchPanel(body, opts)`，`opts` 已是可选扩展位 | `app.js:5015`；分发 `app.js:6896` | 三态共用；**必须保持 `renderWorkbenchPanel(body)` 这一行原样**，`check-workbench.mjs:76` 对它做字符串断言 |
| 2 | 侧栏让位：`contentLayoutNow()` 把 `agentSide` / `chatSide` 宽度从原生视图扣掉，页面重排 | `app.js:331`，尤其 `360–377` | 新增 `wbCompanion` 侧栏宽度计入 `sideW`，与 `chatSide` 同款；沿用 `syncStageBounds()` rAF 合并避免 IPC 风暴 |
| 3 | 全屏隐藏：`body.ai-chat-fullscreen` + `setAiChatFullscreen()` + `contentLayoutNow()` 里的 `aiFullscreen` 分支 | `app.js:13981`、`14003`、`342–356`；CSS `app.css:8229` | 镜像一套 `body.workbench-home` + `setWorkbenchHome()`，在 `contentLayoutNow()` 的隐藏条件里并列加一项 |
| 4 | 页面上下文读取：`readPageContext(wc)` 只读 title/url/正文 ≤8000 字，无 cookie/token/表单值；经 `agent:context`（`assertTrustedSender`）暴露为 `window.omnibox.agentContext()` | `electron/agent/context.mjs:16`；`preload.cjs:386`；`app.js:468` 已有 `onUrl` 事件 | 伴随态的第一条数据链路，零新增 IPC 即可拿到标题/URL/正文 |
| 5 | 论文卡片归一化：`detectIdentifiers()`（DOI/PMID/arXiv 等）→ `paperCard.fromText()`，离线取不到就明确失败、不硬造字段 | `electron/scholar/meta.mjs:36`、`paperCard.mjs`、`main-wire.mjs:129` 的 `scholar:card-from-text` | 伴随态从页面文本/OCR 出的标识符直接出本地卡片，`enrich:false` 即零外发 |
| 6 | 学术隐私总闸：默认关、`assertOutbound` 在任何 fetch 前抛、域名+载荷双白名单、审计只记归因、一键回滚 | `electron/scholar/privacy.mjs`；`main-wire.mjs:121–124` | 伴随态的「补全元数据」按钮复用同一闸门，不另开后门 |

补充底座：起始页已有 `#lbScholarWB` pill（`app.js:4355` / `4689`）；顶栏已有学术入口智能路由（`app.js:12706`）；页面内浮层有 `grabber/content-preload.cjs` 的 Shadow DOM 投放区先例；`index.html:768` 已有 `#chatSide` 侧栏骨架可镜像。

**门禁约束（写进每阶段验收）**：`check-workbench.mjs` 断言 `if (kind === 'workbench')`、`renderWorkbenchPanel(body)`、`id="wbPrivacy"` / `wbPrivacyToggle`、`class="wb-steps"`、`id="wbExample"` / `wbDraftSave` / `wbBatchImport` 必须保留；`aichat:check` 对 `applyStartView` 有 ≥1800 字符的严格截取断言（内含内联 opacity 清空逻辑）；`ui:tokens` 禁硬编码字号/圆角/颜色；`renderAiChatConfig` / `renderAiConvBar` / `handleAiChatEvent` 被 `new Function` 沙箱抠取，新增 DOM 钩子须 `typeof` 守卫。

---

## 3. 架构设计

### 3.1 一函数、三容器

```
                    ┌─────────────────────────────┐
                    │ renderWorkbenchPanel(body,  │  ← 唯一渲染源（数据/事件/模板/交付物）
                    │                       opts) │     opts = { mode, context }
                    └──────────┬──────────────────┘
                               │
        ┌──────────────────────┼──────────────────────┐
        │                      │                      │
 ┌──────▼──────┐        ┌──────▼──────┐        ┌──────▼──────┐
 │ 抽屉态       │        │ 伴随态       │        │ 全屏主页态   │
 │ #panelBody  │        │ #wbCompanion│        │ #wbHomeBody │
 │ openDrawer  │        │ .Body       │        │ .wb-home    │
 │ 362px       │        │ 420px 侧栏   │        │ 铺满内容区   │
 └─────────────┘        └─────────────┘        └─────────────┘
     已有                    新增                    新增
```

- 三态**不并存**：`wbMode = 'drawer' | 'companion' | 'home'`，切换时先退出上一态（清 `data-wb-mode`、调 `syncStageBounds()`），再进下一态。
- `renderPanel('workbench')` 里那行 `renderWorkbenchPanel(body)` **原样保留**；新增 `renderWorkbenchCompanion()` / `renderWorkbenchHome()` 两个薄壳调用 `renderWorkbenchPanel(el, { mode, context })`，绕开门禁断言风险。
- 数据完全同源：交付物、模板、草稿、轨迹都走现有 `window.omnibox.wb*`，不复制状态。

### 3.2 伴随态数据链路（核心：只读用户已打开的页面）

```
用户自己打开知网文章页
        │
        ├─ app.js:468 onUrl → 本地 hostname 匹配学术站白名单（cnki.net / wanfangdata / cqvip /
        │                     arxiv.org / pubmed / springer / sciencedirect / doi.org …）
        │                     → 显示浮层小条「本页可用工作台伴随」
        │
        ├─ 用户点「伴随本页」→ 主进程从既有 activeWebContents getter 拿 wc
        │
        ├─ 本地只读提取（纯函数，无网络、无 cookie、无表单值）
        │    ① readPageContext(wc)            → title / url / 正文 ≤8000 字
        │    ② scholar:page-meta（新增 1 IPC） → <meta citation_*> / DC.* / JSON-LD / og:title
        │       （脚本以字符串注入 wc.executeJavaScript，与 reader/extract.mjs 同款）
        │
        ├─ detectIdentifiers() → paperCard.fromText(text, { enrich: false })
        │    ├─ 命中 DOI/PMID/arXiv → 本地论文卡片（标题/作者/年份/venue/OA 留空标 source）
        │    └─ 未命中 → 「页面线索」卡（只显示标题+URL，明确写「未识别出论文标识符」）
        │
        └─ 三个主行动（全部复用既有严格闸）
             存本地文献库 → library:add
             带本页进入综述 → setWorkbenchHome(true) 并预填问题输入框
             论文阅读问答 → 先入库取 id → scholar:paper-ask（S4 三级锚点 + 引用三处强制）
```

**隐私红线（不可协商）**：

1. 伴随态**只读取用户已经打开的那一页的 DOM**，绝不发起对知网/万方的任何请求，不绕反爬、不绕登录、不下载付费 PDF。
2. 学术增强开关默认关的语义不变；自动补全元数据（Crossref/OpenAlex）**必须用户显式点击**，且仍经 `assertOutbound` + 域名/载荷双白名单；关闭时返回 `SCHOLAR_DISABLED` 并给「一键开启」按钮。
3. 审计只记归因（host + 时间 + 动作），**不写标题、摘要、正文**。
4. 这同时化解了前序盘点里「CNKI/万方暂缓/不做」的决策——本规划**不把知网接成数据源**，只是在用户自己的浏览页上做本地辅助，二者不冲突。

### 3.3 全屏主页态

- index.html 新增隐藏的 `#wbHome`（`.wb-home`），结构镜像 `.ai-shell`：左侧 `.wb-home__rail`（四步导航 + 交付物列表 + 隐私胶囊 + 「回到伴随模式」），右侧 `.wb-home__main`（挂载 `renderWorkbenchPanel`）。
- `setWorkbenchHome(on)` 镜像 `setAiChatFullscreen()`：`document.body.classList.toggle('workbench-home', on)` → `contentLayoutNow()` 的隐藏条件并列加 `wbHome`（CSS opacity 对原生层无效，必须整块隐藏）→ `syncStageBounds()`。
- 入口两处：起始页 `#lbScholarWB` 旁加「全屏工作台」pill；顶栏学术按钮二级菜单加「打开全屏主页」（**不动现有智能路由断言**）。
- **可选增强（P3）**：起始页 `.start__modeswitch` 加第三个 tab「工作台」，与 AI/浏览并列成真三态。代价：必须改 `applyStartView()` 与 `aichat:check` 的 ≥1800 字符断言、迁移 `START_VIEW_KEY` 的归一逻辑。**建议先按 overlay 落地，真三态作为可选项**，避免动起始页门禁。

### 3.4 三态互通

```
伴随态 ──「带本页进入工作台」──▶ 全屏主页态（context 预填到研究问题）
   ▲                                   │
   └──────「回到伴随模式」──────────────┘
              （记住上一次伴随页的 host/标题）
```

`wbMode` 存 `localStorage['mini-browser.workbench-mode.v1']`，**不进设置页**（避开 `check-settings` 对 `<div class="set-group"><h3>` 的计数断言）。

---

## 4. 分阶段实施（每阶段可独立验收、独立回滚）

### P0 · 数据层与契约（纯函数，零 UI）
- 新增 `electron/scholar/pageContext.mjs`：`SCHOLAR_PAGE_META_SCRIPT`（读 citation_*/DC.*/JSON-LD/og:* 的自包含脚本字符串）+ `extractPageMeta(raw)` 纯函数（限长、字段白名单、无标识符返回空而非伪造）；参照 `reader/extract.mjs` 的三段式与 `agent/context.mjs` 的边界注释。
- `electron/scholar/main-wire.mjs` 新增 1 个 IPC `scholar:page-meta`：从注入的 `activeWc` getter 取当前页 → `executeJavaScript(SCHOLAR_PAGE_META_SCRIPT)` → 纯函数归一化；全程 `assertTrustedSender`，异常退化为空上下文而非抛错。
- `electron/preload.cjs` 加 1 行 `scholarPageMeta()`；`scholar/main-wire.d.mts` 补类型。
- `scripts/check-scholar.mjs` 追加断言（脚本只读、字段限长、无 fetch 关键字、失败返回空）；补单测：无 meta 页、含 DOI 页、含 JSON-LD 页、超长截断页。
- **主进程行数变化：main.mjs 0 行**（逻辑全在域模块）。
- 验收：`check:scholar` 全绿、`verify:all:fast 56/56`、ESLint 0 error。

### P1 · 伴随态
- index.html 加 `#wbCompanion` 侧栏骨架；`contentLayoutNow()` 的 `sideW` 计算加 `wbCompanion` 宽度。
- app.js：`onUrl` 里做本地 hostname 白名单匹配 → 浮层小条；`openWorkbenchCompanion()` / `closeWorkbenchCompanion()`；`renderWorkbenchCompanion()` 薄壳；页面线索卡 + 三个主行动；隐私胶囊。
- CSS：侧栏样式复用 `--sw-*` / `--brand` token，橙只留 AI；窄屏 `<720px` 折到下方。
- 验收：`app:check` PASS、`check-workbench` 只增不减、`ui:tokens 49/49`、`perf 17/17`；真机 CDP 用一个含 `citation_doi` 的本地 fixture 页验证「侧栏出现 + 页面让位 + 卡片命中 + 存入库成功」。

### P2 · 全屏主页态
- index.html 加 `#wbHome`；app.js 加 `setWorkbenchHome()` / `toggleWorkbenchHome()`；`contentLayoutNow()` 隐藏条件并列加 `wbHome`；起始页与顶栏两个入口。
- CSS：`.wb-home` 铺满内容区、左 rail 右 main；`prefers-reduced-motion` 全关；双主题走 token。
- 验收：真机 CDP 验「进全屏后原生视图 hidden=true、退出后恢复、三态互不残留」；`app:check` PASS。

### P3 · 互通、精致与可选真三态
- 三态互带 context；`wbMode` 持久化；伴随→全屏时预填研究问题。
- 视觉按 P0–P3 工作台 UI 升级的判据统一（衬线标题、细线分节、蓝系强调、克制动效）。
- **可选**：起始页第三 tab「工作台」，改 `applyStartView()` + 同步 `aichat:check` 断言；若做，必须单独提交、单独真机验收（browse→ai→workbench→browse 内联 opacity 清空）。
- 验收：五门禁全绿 + 双主题截图人工确认 + 窄屏无横向滚动。

### P4 · 门禁收口与发布
- `verify:all:fast 56/56`、`check-workbench ≥ 98`、`aichat:check 75/75`、ESLint 0 error、`main ≤ 6057`。
- 真机静默安装 + 能力探针（既有 16 项）+ 新增三态 UI 探针；打包 0.1.112（归档 engine/ 与 win-unpacked/ 后构建，sha256 + 静默安装 + 注册表核对）。

---

## 5. 风险与对策

| 风险 | 对策 |
|---|---|
| 改 `applyStartView()` 触发 `aichat:check` ≥1800 字符断言失败 | P2 用 overlay 避开；P3 真三态作为独立提交，断言与实现同批更新 |
| `renderWorkbenchPanel(body)` 字符串断言被改坏 | 三态薄壳各自调用，**绝不修改 `renderPanel` 里那一行** |
| `new Function` 沙箱抠取的函数里新增 DOM 钩子报 `ReferenceError` | 只在 `renderWorkbenchPanel` 内加钩子（未被抠取）；如确需在沙箱函数内加，一律 `typeof` 守卫 |
| 侧栏让位产生 IPC 风暴 | 复用 `syncStageBounds()` 的 rAF 合并；`applyContentViewLayout()` 已有矩形去重 |
| 全屏时原生视图盖在工作台上 | CSS opacity 对原生层无效，必须在 `contentLayoutNow()` 隐藏条件里加 `wbHome`，与 `aiFullscreen` 同款 |
| 暗色 `--sw-*` token 注释提前闭合吞掉规则（P2+P3 踩过） | 新增 CSS 块前先 CSSOM 核对裸 `[data-workbench]` / `.wb-home` 规则存在；注释 `*/` 单独一行 |
| 知网反爬 / 版权 / 隐私争议 | 只读用户已打开页面、零请求、零下载；明确写进「不做」清单，审计只记归因 |
| 主进程行数棘轮（余 100） | 新逻辑全在 `electron/scholar/pageContext.mjs` 域模块；main.mjs 零增长 |

---

## 6. 明确不做

- 不接知网/万方为检索数据源、不抓库、不绕验证码/登录、不下载付费 PDF。
- 不改学术隐私红线（默认关、双白名单、`assertOutbound`、审计只记归因、一键回滚）。
- 不改 `IntentKey` 五键与 `scoreIntents`；不动 `parseQuery` 既有语义。
- 不引入外部 UI 组件库、不写死颜色/字号/圆角。
- 不把「机器门禁通过」等同于「用户看得懂」；真机可用性由人确认，未做标 UNTESTED。

---

## 7. 待拍板的两个决策

1. **全屏主页的入口形态**：推荐先做 overlay（起始页 pill + 顶栏二级菜单），把「起始页第三 tab 真三态」留作 P3 可选增强。若你希望一开始就做成与 AI/浏览并列的「第三模式」，我按真三态做，但需同步改 `applyStartView` 门禁断言。
2. **伴随态的触发方式**：推荐「本地 hostname 命中后弹浮层小条，用户点一下才开启」（尊重用户注意力、零误读）；备选是「命中即自动开启侧栏」（更顺但更打扰）。

拍板后按 P0 → P4 顺序实施，每阶段给可验证交付与门禁结果；不跨阶段混做。
