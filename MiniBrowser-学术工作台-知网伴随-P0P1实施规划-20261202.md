# MiniBrowser 学术工作台「知网伴随」P0+P1 实施规划

- 日期：2026-12-02
- 基线：源码 / 本机安装版 **0.1.111**，HEAD `ff3376c`（P4 空态微动效 + 发布元数据已提交）
- 本轮范围：**只做 P0（数据层）+ P1（伴随态）**，全屏主页（P2/P3）暂不动
- 调研方式：只读核对 `app.js` / `index.html` / `app.css` / `electron/main.mjs` / `electron/preload.cjs` / `electron/scholar/*` / `electron/agent/context.mjs` / `electron/p1/register.mjs` / `scripts/check-*.mjs`，**未改一行代码**
- 一句话目标：用户自己打开知网等学术页面时，点一下浮层小条，右侧出现工作台伴随栏——只读这一页的元数据和标识符，出论文卡片，能存库、能带入综述，**零抓站、零外发、零主进程行数增长**

---

## 0. 与上一版规划的两处修正

上一版《知网伴随与全屏主页规划》给了三态总图，本轮聚焦 P0+P1，有两处按代码事实做了收敛：

| 上一版说法 | 本轮修正 | 原因 |
|---|---|---|
| 「一个渲染函数挂三个容器」 | **P1 新增轻量伴随壳 `renderWorkbenchCompanion()`，不复用 `renderWorkbenchPanel()`** | 伴随栏只有 420px，塞不下四步流水线；两者渲染的是**不同内容**（页面线索卡 vs 四步综述），不是同一内容的两套皮肤。强行复用会既拥挤又踩 `renderWorkbenchPanel(body)` 字符串断言。四步面板继续由 `renderWorkbenchPanel` 独占（P2 全屏再复用它）。 |
| 「一次注入拿全部字段」 | **复用 `readPageContext(wc)` 拿 title/url/正文，再注入一次 meta 脚本** | `readPageContext` 已实现 ≤8000 字限长、不读表单/Cookie/令牌、异常退化为空上下文——是经门禁验证的安全读取器。重写一遍等于复制安全边界，反而容易漏。两次注入在同一 IPC 内完成，性能可接受。 |

---

## 1. 触发方式 decision（按推荐方案落地）

- **采用**：本地 hostname 命中 → 显示浮层小条 → **用户点一下才开启**侧栏。
- **不采用**：命中即自动开侧栏。
- 理由：尊重用户注意力；用户在知网读文献时被自动挤窄页面会明显打扰；点击动作本身就是「我允许你读这一页」的显式授权，与隐私叙事一致。
- 浮层小条文案：`本页可用工作台伴随 · 开启`，关闭按钮 `×`。
- 生命周期：切标签 / 导航离开学术站 → 自动隐藏小条并关闭伴随栏；回到学术站重新命中。伴随状态**不持久化**（符合「伴随当前页」语义）。

---

## 2. 代码事实核对表（已逐条验证，可直接照着改）

| 落点 | 事实 | 用法 |
|---|---|---|
| 当前活动页 wc | `electron/main.mjs:5022` 已有 `getActiveWc: () => tabViews.get(String(activeTabId))?.view?.webContents ?? null`（现注入给 `registerProductivity`） | 再注入一份给 `setupScholar`，**改现有 5034 行、不增行** |
| 学术模块接线 | `electron/main.mjs:5034`：`const scholar = setupScholar({ ipcMain, app, assertTrustedSender, aiChat });` | 改为 `..., aiChat, getActiveWc });`；`check-scholar` 断言的是前缀 `setupScholar({ ipcMain, app, assertTrustedSender`，**前缀保持则断言不破** |
| IPC 注册器 | `electron/scholar/main-wire.mjs:110` 的 `register(name, fn)` 内部统一 `assertTrustedSender(event)` | 新增注册走同一 `register`，零守卫风险 |
| 安全页面读取 | `electron/agent/context.mjs:16` 的 `readPageContext(wc, { textLimit })`，上限 8000；异常退化为 `{ok:false}` | P0 IPC 直接 import 复用，不重写 |
| 页面标识符 | `electron/scholar/meta.mjs:36` 的 `detectIdentifiers`，已含 DOI/PMID/arXiv 正则 | 卡片链路复用 |
| 论文卡片 | `electron/preload.cjs:408` 的 `scholarCardFromText(text, enrich)` → `scholar:card-from-text` | 传 `enrich=false` 即零外发，**新增 0 个卡片 IPC** |
| 入库 | `electron/preload.cjs:419` 的 `libraryAdd(card, tags)` | 行动一，tag 用 `['知网伴随']` |
| 阅读问答 | `electron/preload.cjs:439` 的 `scholarPaperAsk(id, question, history)` | 需本地 PDF 锚点，见 §6 |
| 综述流水线 | `electron/preload.cjs:339` 的 `wbReviewRun(input)` | 行动二，P1 阶段开抽屉预填，P2 再改全屏 |
| preload 学者段 | `electron/preload.cjs:402–447` | 在 `scholarStatus` 前加 1 行 `scholarPageMeta` |
| 侧栏让位 | `app.js:331 contentLayoutNow()`，`sideW` 累加 `agentSide` / `chatSide`（`app.js:360–377`），`syncStageBounds()` rAF 合并 | `wbCompanion` 按同款累加，见 §5 |
| URL 事件 | `app.js:468` 的 `window.omnibox.onUrl(({tabId,url}) => ...)`，仅 `tabId === state.activeId` 时刷新侧栏 | 在此挂 hostname 判定 |
| 侧栏骨架 | `index.html:735 #agentSide`、`:768 #chatSide`、`:818 #drawer/:819 #panelBody` | 在 `#chatSide` 后加 `#wbCompanion` |
| 侧栏样式锚点 | `app.css:1069 .agent-side`、`:5347 .chat-side`、`:5365 .chat-side-body` | 镜像 `.wb-companion` |
| 工作台渲染入口 | `app.js:5015 async function renderWorkbenchPanel(body, opts = {})` | **保持原样**，`check-workbench.mjs:76` 对 `renderWorkbenchPanel(body)` 做字符串断言 |
| 起始页 pill | `app.js:4355 id="lbScholarWB"`、`:4689` 的 `openDrawer('workbench')` | 断言要求原样保留，本轮不动 |
| 主进程预算 | `electron/main.mjs` **6057 行**（上限 6157，余 100） | 新逻辑全在域模块，main 零增行 |

**门禁硬约束**：`check-workbench` 要求 `if (kind === 'workbench')` + `renderWorkbenchPanel(body)` + `id="lbScholarWB"` + `openDrawer('workbench')`；`check-scholar` 要求 `setupScholar({ ipcMain, app, assertTrustedSender` 前缀；`aichat:check` 对 `applyStartView` 有 ≥1800 字符严格断言；`ui:tokens` 禁硬编码字号/圆角/颜色；`renderAiChatConfig` / `renderAiConvBar` / `handleAiChatEvent` 被 `new Function` 沙箱抠取，新增 DOM 钩子必须 `typeof` 守卫。

---

## 3. P0 · 数据层与契约（先做，可独立验收）

### 3.1 新增 `electron/scholar/pageContext.mjs`（纯函数，零 electron 依赖）

导出三样：

```js
export const PAGE_META_SCRIPT = `(() => { /* 自包含注入脚本，见下 */ })()`;
export const META_LIMITS = { title: 200, author: 200, description: 1200, other: 200 };
export function normalizePageMeta(raw) { /* 字段白名单 + 限长 + 失败返回空 */ }
```

`PAGE_META_SCRIPT` 在主世界执行，**只读不写 DOM**，依次取：

1. `<meta name="citation_*">`：`citation_title` / `citation_author`（多个）/ `citation_date` / `citation_doi` / `citation_journal_title` / `citation_volume` / `citation_issue`
2. `<meta name="DC.*">`：`DC.title` / `DC.creator` / `DC.date` / `DC.identifier` / `DC.description`
3. `<script type="application/ld+json">`：最多 3 块，各自 `try/catch`，取 `name` / `headline` / `author` / `datePublished` / `doi`
4. `<meta property="og:*">`：`og:title` / `og:description` / `og:site_name`

**脚本红线**：不出现 `fetch` / `XMLHttpRequest` / `cookie` / `localStorage` / `input.value` / `password` 任何一个词（`check-scholar` 新增断言逐词扫）；返回普通对象，不返回 DOM 节点或函数。

`normalizePageMeta(raw)` 规则：字段白名单（未列出的键一律丢）、`String(v).replace(/\s+/g,' ').trim()`、按 `META_LIMITS` 截断、作者数组最多 10 项、JSON-LD 解析失败则该块返回空对象；无有效字段时返回 `{ ok:false, fields:{} }`，**不伪造标题/DOI**。

### 3.2 新增 IPC `scholar:page-meta`

在 `electron/scholar/main-wire.mjs` 的 `register()` 段加一条：

```js
register("scholar:page-meta", async () => {
  const wc = getActiveWc?.();
  const base = await readPageContext(wc);            // title/url/正文 ≤8000
  let fields = {};
  try {
    if (wc && typeof wc.executeJavaScript === "function" && !wc.isDestroyed?.()) {
      const raw = await wc.executeJavaScript(PAGE_META_SCRIPT);
      fields = normalizePageMeta(raw).fields;
    }
  } catch { fields = {}; }                            // 读取失败退化为空，不抛错
  return { ok: base.ok, title: base.title, url: base.url, text: base.text, fields };
});
```

- `setupScholar` 参数新增 `getActiveWc = null`（默认值保证旧测试不破）。
- `main.mjs:5034` 那行末尾加 `getActiveWc`，**行数不变**。
- `electron/preload.cjs:402` 前加 1 行：`scholarPageMeta: () => ipcRenderer.invoke('scholar:page-meta'),`
- `electron/scholar/main-wire.d.mts` 补类型声明。

### 3.3 学术站点白名单（纯函数，放渲染层）

在 `app.js` 顶层新增常量 + 函数（不改任何被沙箱抠取的函数）：

```js
const SCHOLAR_PAGE_HOSTS = [
  'cnki.net', 'wanfangdata.com.cn', 'cqvip.com', 'arxiv.org',
  'pubmed.ncbi.nlm.nih.gov', 'sciencedirect.com', 'springer.com', 'doi.org',
];
function isAcademicPageUrl(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return SCHOLAR_PAGE_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}
```

用 `host === h || host.endsWith('.' + h)`，**避免 `cnki.net.evil.com` 误命中**。这只是「要不要提示」的判断，零隐私风险，不需要走 IPC。

### 3.4 门禁与单测

- `scripts/check-scholar.mjs` 追加断言：脚本内无 `fetch/cookie/localStorage`、脚本只读不写 DOM、`normalizePageMeta` 有字段白名单与限长、IPC 名存在、`main.mjs` 仍只一行 `setupScholar`。
- 新增纯函数单测 4 场景（并入现有 scholar 单测文件或新建 `scripts/test-page-context.mjs`）：无 meta 页 → `ok:false,fields:{}`；含 `citation_doi` 页 → 命中 DOI；含 JSON-LD 页 → 解析出 `name`；超长字段页 → 按 `META_LIMITS` 截断；额外断言 `onclick`/`style` 等未白名单键被丢弃。

**P0 验收**：`node scripts/check-scholar.mjs` 全绿、`npm run verify:all:fast 56/56`、`npx eslint electron/scholar/pageContext.mjs electron/scholar/main-wire.mjs` 0 error、`wc -l electron/main.mjs` 仍为 6057。

---

## 4. P1 · 伴随态（在 P0 之上做，可独立回滚）

### 4.1 DOM 与布局

- `index.html` 在 `#chatSide` 之后加：

```html
<aside class="wb-companion" id="wbCompanion" hidden aria-label="学术工作台伴随">
  <div class="wb-companion__head">
    <span class="wb-companion__title">工作台伴随</span>
    <button type="button" id="wbCompanionClose" title="关闭伴随">×</button>
  </div>
  <div class="wb-companion__body" id="wbCompanionBody"></div>
  <div class="wb-companion__foot" id="wbCompanionFoot"></div>
</aside>
<button class="wb-companion-hint" id="wbCompanionHint" hidden type="button">
  本页可用工作台伴随 · 开启
</button>
```

- `app.css` 镜像 `.agent-side` / `.chat-side` 写 `.wb-companion`（宽 420px，`[hidden]{display:none}`），窄屏 `<720px` 折到下方全宽；`--sw-*` / `--brand` token，**橙色仍专属 AI**；`prefers-reduced-motion` 下入场动画全关。
- `contentLayoutNow()` 的 `sideW` 段加 `wbCompanion` 宽度累加。同时**开启伴随时互斥关闭 `agentSide` 与 `chatSide`**（否则三者叠加把页面挤没），关闭伴随时不做自动恢复（用户自己决定）。

### 4.2 状态与渲染

- 顶层状态：`let wbCompanionOpen = false; let wbCompanionCtx = null;`
- `renderWorkbenchCompanion(el, ctx)`（**新函数，不碰 `renderWorkbenchPanel`**）渲染三块：
  1. **页面线索卡**：标题（来自 `ctx.title` 优先 `fields.citation_title`）、host、URL（截断显示）、识别状态徽标
  2. **标识符区**：把 `ctx.text` 前 8000 字 + `fields` 拼成文本，调 `window.omnibox.scholarCardFromText(text, false)`；命中 → 显示卡片（标题/作者/年份/venue/来源），未命中 → 明确写「未识别出论文标识符，可手动复制题名搜索」
  3. **隐私说明**：复用工作台的 `--sw-*` 胶囊样式，文案「只读你已打开的这一页 · 不联网、不抓站」
- 三个主行动放 `#wbCompanionFoot`（见 §6）。

### 4.3 触发与生命周期（挂 `app.js:468` 的 `onUrl`）

在 `tabId === state.activeId` 分支内加：

1. `isAcademicPageUrl(url)` 为 true → 显示 `#wbCompanionHint`；false → 隐藏小条，若 `wbCompanionOpen` 则调 `closeWorkbenchCompanion()`。
2. `#wbCompanionHint` 点击 → `openWorkbenchCompanion()`：隐藏小条、`wbCompanionOpen=true`、显示侧栏、拉起 `window.omnibox.scholarPageMeta()`、调 `renderWorkbenchCompanion()`、`syncStageBounds()`。
3. `#wbCompanionClose` 点击 → `closeWorkbenchCompanion()`：`hidden=true`、`wbCompanionOpen=false`、`syncStageBounds()`。
4. 切标签时同样按新活动 URL 重新判定（复用现有 `activeTabId` 变更处，不新增定时器）。

**异步保护**：`renderWorkbenchCompanion` 是 async，用户可能在 await 期间关闭侧栏或切走页面。回写前检查 `wbCompanionOpen && 当前 tabId === 发起时的 tabId`，否则丢弃结果。

### 4.4 行动接线

| 行动 | 调用 | 失败处理 |
|---|---|---|
| 存本地文献库 | `libraryAdd(card, ['知网伴随'])` | toast 显示错误；成功 toast「已入库」并给条目 id |
| 带入综述 | P1：开抽屉 `openDrawer('workbench')` + 把「题名 + host」写进研究问题输入框（复用 `wbDraftSave` 链路）；P2 全屏出来后改开 `setWorkbenchHome()` | 无卡片时用页面标题兜底 |
| 阅读问答 | 先入库取 id，再 `scholarPaperAsk(id, question, history)` | **无本地 PDF 时按钮禁用**并提示「需先归档 PDF 才能做逐句问答」，见 §6 |

### 4.5 真机验收（fixture 页）

写一次性探针 `.tmp/wb-companion-shot.mjs`（不入库），用本地 fixture 页（含 `<meta name="citation_doi" content="10.1234/test.2026.1">`）+ CDP 依次验证：

1. 学术站 URL → 小条出现；非学术站 → 小条不出现
2. 点小条 → 侧栏出现，`contentLayoutNow()` 返回的 `bounds.width` 比全宽少 420，`hidden=false`
3. `scholarPageMeta()` 返回 `fields.citation_doi` 命中；`scholarCardFromText(..., false)` 出本地卡片
4. 关侧栏 → 页面宽度恢复，无残留
5. 全程断网（CDP `Network.emulateNetworkConditions` offline）仍完成上述 1–4
6. `prefers-reduced-motion: reduce` 下侧栏无入场动画

**P1 验收**：`node scripts/check-workbench.mjs`（只增不减）、`npm run ui:tokens:check 49/49`、`npm run aichat:check 75/75`、`npm run perf:check 17/17`、`npm run app:check PASS`、ESLint 0 error、上述 CDP 六项。

---

## 5. 侧栏让位的关键实现细节

`contentLayoutNow()` 现在是「任一遮罩展开 → 整块隐藏原生视图；侧栏展开 → 只扣宽度」。伴随栏属于后者：

```js
const wbSide = el('wbCompanion');
if (wbSide && !wbSide.hidden) {
  const w = Math.round(wbSide.getBoundingClientRect().width);
  if (w > 0 && sideW + w < base.width) sideW += w;
}
```

- **必须在 `sideW > 0` 的返回分支之前**，与 `agentSide`/`chatSide` 并列。
- 互斥在 `openWorkbenchCompanion()` 里做，不在 `contentLayoutNow()` 里做——布局函数只读 DOM 状态，不产生副作用。
- 沿用 `syncStageBounds()` 的 rAF 合并，避免侧栏动画过程中每帧发 IPC。

---

## 6. 阅读问答的真实性边界（重要）

S4 阅读问答依赖**本地已归档 PDF 的三级锚点**（`pN-bM-sK`）和引用三处强制。知网页不会自动给出本地 PDF，且本规划明确不下载付费 PDF。因此：

- 伴随态**不做「直接对知网页面问答」**——那会退化成无锚点的泛读，违反 S4 契约。
- 第三行动的诚实实现：卡片命中后显示「存库并问诊」；若库中该条目**已有本地 PDF** → 入库后跳 `scholarPaperAsk` 正常使用三级锚点；若无 PDF → 按钮置灰并提示「需先归档 PDF 才能做逐句问答」，同时给「只存库」按钮。
- 这条写进 UI 文案，不藏起来——宁可明确做不到，也不做假问答。

---

## 7. 隐私红线（不可协商）

1. 只读**用户已经打开的那一页**的 DOM；零对知网/万方的任何请求，不绕反爬、不绕登录、不下载付费 PDF。
2. `scholar:page-meta` 全程 `assertTrustedSender`；异常退化为空上下文，不抛错。
3. `scholarCardFromText(text, false)` 硬编码 `enrich=false`；自动补全元数据仍需用户显式点击 + 学术增强开关 + `assertOutbound` + 域名/载荷双白名单。P1 阶段**不做补全按钮**（避免半成品）。
4. 审计只记归因（host + 时间 + 动作），不写标题、摘要、正文、DOI。
5. 页面文本只在主进程内流转到卡片识别函数，**不写盘、不进日志、不发 IPC 到渲染层以外**。

---

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| 改 `setupScholar({...})` 那行破坏 `check-scholar` 前缀断言 | 只在末尾追加 `, getActiveWc`，前缀逐字符不变 |
| `renderWorkbenchPanel(body)` 字符串断言被误改 | 本轮完全不碰 `renderPanel` 与 `renderWorkbenchPanel`，伴随用独立新函数 |
| `new Function` 沙箱抠取函数新增 DOM 钩子报 `ReferenceError` | 新函数都是顶层独立函数，不塞进 `renderAiChatConfig`/`renderAiConvBar`/`handleAiChatEvent` |
| 侧栏让位产生 IPC 风暴 | 复用 `syncStageBounds()` rAF 合并；`openWorkbenchCompanion` 里互斥关掉另两个侧栏 |
| 异步竞态（关闭/切页后回写旧结果） | 回写前校验 `wbCompanionOpen` 与 `tabId` 快照 |
| 暗色 token 注释提前闭合吞规则（历史上踩过） | 新增 CSS 块前 CSSOM 核对裸 `.wb-companion` 规则存在；注释 `*/` 单独一行 |
| `hostname` 误命中 `cnki.net.evil.com` | `host === h || host.endsWith('.' + h)` |
| 主进程行数棘轮 | 新逻辑全在 `pageContext.mjs` / `main-wire.mjs` 域模块；main 只改一行不增行 |
| 知网页面结构多变、meta 不全 | `normalizePageMeta` 无字段就返回空，UI 明确写「未识别」，不硬造卡片 |

---

## 9. 明确不做

- 不接知网/万方为检索数据源、不抓库、不绕验证码/登录、不下载付费 PDF。
- 不做全屏主页（P2）、不做起始页第三 tab（P3）、不改 `applyStartView` 与 `start-view` 门禁。
- 不改学术隐私红线与 `IntentKey` 五键 / `scoreIntents` / `parseQuery`。
- 不做联网补全按钮（P1 只做本地识别）。
- 不引入外部 UI 组件库、不写死颜色/字号/圆角。
- 不把「机器门禁通过」当成「用户看得懂」；真机可用性由人确认，未做标 UNTESTED。

---

## 10. 实施顺序与交付

```
P0 数据层  →  门禁（check-scholar / verify:all:fast / eslint / main 行数）
   ↓
P1 伴随态  →  门禁（五门禁 + app:check）→  CDP 六项验收（含离线）
   ↓
（本轮结束，不打包；P2/P3 全屏主页另立一轮）
```

两阶段一起做但**各自独立可验收、独立可回滚**：P0 只加域模块和 API，不动 UI；P1 只动渲染层和 CSS，P0 若有问题的回滚面很小。

确认后即从 P0 开工。
