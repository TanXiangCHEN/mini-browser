# Mini Browser 架构、性能与体验优化实施计划

> **U9 回填说明（2026-12-17）：** 本副本按实际完成情况回填复选框，验收口径（Expected / Exit criteria）未改。依据：
> 文档自带 completion note（Task 1–6 源码侧完成）+ 任务表第 0 节 Task 0–10 已完成；任务表 U9 明确 14 项未勾「对应工作已完成但未回填」。启动性能复测项因 U3 未达标保留。
> 保留未勾的 Step 已就近追加「U9 保留」注记，均为 U1（真人验收）/U2（完整档真实桌面）/U3（启动性能红线）/U4（安装器级回滚）未通过项，不以逻辑层自证替代真人/桌面验收。原始未回填版本见 `handover/` 交接证据目录。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不扩张产品面的前提下，先恢复发布一致性，再让本地搜索和启动路径更快，随后拆分过大的渲染层、建立多标签内存上限，最后收敛导航与 AI 工作流，使 Mini Browser 从高完成度竞赛作品进入可持续迭代的桌面产品状态。

**Architecture:** 保留现有 Electron 模块化单体、原生 `WebContentsView`、纯 ESM 主进程和 `registerUiHandler` 安全边界。优化采用“先测量、后小步迁移”的绞杀者路径：纯函数先进入独立 `app/*.cjs` 模块，渲染层只减不增；高成本主题与面板按需加载；主进程可变窗口状态逐步显式传递，不进行一次性重写。

**Tech Stack:** Electron 45.3.2、Chromium 156、Node.js >= 22、HTML/CSS/传统浏览器脚本、node:test/vitest、ESLint 10、Prettier、electron-builder、本地 `node:sqlite`/fastembed 检索子进程。

**Spec:** `AGENTS.md` 与 2026-12-15 build `0.1.203` 当前源码快照；以代码和门禁输出为准，旧版根目录报告只作背景。

## 当前基线

| 指标 | 当前值 | 问题 |
| --- | ---: | --- |
| `electron/main.mjs` | 6075 行，上限 6160 | 仍有 85 行接线余量，不能再增长 |
| `app.js` | 29029 行 | 837 个函数、624 处事件绑定，新增逻辑继续集中 |
| `app.css` | 20335 行 | 4272 条规则、29 套主题同时进入冷启动 |
| `electron/preload.cjs` | 609 行 | 暴露约 384 个 API 键、352 个通道 |
| 包一致性 | 238/240 | `app.js`、`app.css` 晚于 0.1.203 安装包 |
| 启动 | 源码 P50 606ms；安装版 P50 2002ms | 安装版贴着 2000ms 红线 |
| 内存 | 10/50/100 标签约 1.225/4.916/9.514GB | 活动标签接近每页 100MB |
| 测试 | 104 个 Vitest 文件、984+109 个测试全过 | 测试覆盖强 |
| lint / format | lint 失败；Prettier 对 `app.js`/`app.css` 失败 | 发布闭环未收口 |

## 执行顺序

| 阶段 | 周期 | 目标 | 可独立交付 |
| --- | ---: | --- | --- |
| P0 发布闭环 | 1–2 天 | lint、格式、包一致性恢复 | 是 |
| P1 低风险性能 | 3–5 天 | 真正先本后网、搜索索引化 | 是 |
| P1 结构收敛 | 5–8 天 | 渲染层首次模块化和行数棘轮 | 是 |
| P1 内存治理 | 5–8 天 | 活动视图上限与休眠唤醒验证 | 是 |
| P2 体验收敛 | 1–2 周 | 导航减层、面板断点、可访问性 | 是 |
| P2 工作流深化 | 2–3 周 | 多页正文对比、笔记检索、跨源排序 | 是 |

## Global Constraints

- 开始每个任务前运行 `git status --short --branch`，保留用户已有改动；不得回滚、格式化或覆盖无关文件。
- 未经用户明确要求，不执行 `git commit`、`git push`、打包安装、发布或上传。
- `electron/main.mjs` 只依赖 `electron`、`node:*` 和相对模块；新增业务逻辑放入对应域模块。
- `electron/main.mjs` 不得超过 `scripts/main-line-budget.mjs` 的上限；本计划只允许继续下调，不允许上调。
- IPC 必须经 `registerUiHandler` 或显式 `assertTrustedSender`；内容视图发起的接口必须显式 `allowContent: true`。
- `index.html`、`app.css`、`app.js` 必须一直同时存在并进入打包白名单；新增 UI 文件必须同步 `electron-builder.yml` 与 `security:check`。
- 不设置 `productName`，不启用 asar，不手改源码树版本；版本继续由构建脚本注入。
- 联网、学术外发、AI 工作模式和驾驶桥的默认关闭语义不能改变。
- 本计划第一阶段不新增产品功能；所有性能任务先记录基线，再实现，再复测。
- 每个任务结束运行该任务列出的测试，并执行 `git diff --check`；不自动提交。

---

### Task 1: 恢复 lint 与格式门禁

**Files:**
- Modify: `eslint.config.mjs`
- Modify: `.prettierignore`
- Modify: `app.js`（仅格式和必要全局声明，不改行为）
- Modify: `app.css`（仅 Prettier 格式，不改规则）
- Test: `npm run lint`, `npx prettier --check app.js app.css electron/main.mjs`

**Interfaces:**
- Consumes: 浏览器 API `SpeechSynthesisUtterance`、`MediaRecorder`；站点脚本 `site/assets/js/*.js`。
- Produces: 一份覆盖应用渲染层、主进程和站点的明确 lint 范围；临时/历史快照不进入质量门禁。

- [x] **Step 1: 记录当前失败，避免修复后误报为历史问题**

Run:

```powershell
npx eslint app.js electron/main.mjs electron/preload.cjs
npx prettier --check app.js app.css electron/main.mjs
```

Expected: 3 个 `no-undef` 错误；Prettier 指出 `app.js`、`app.css`。

- [x] **Step 2: 补齐渲染层浏览器全局**

在 `eslint.config.mjs` 的 `app.js` 配置块中加入：

```js
SpeechSynthesisUtterance: 'readonly',
MediaRecorder: 'readonly',
```

- [x] **Step 3: 为站点增加独立浏览器脚本配置**

在 `eslint.config.mjs` 中新增配置块，站点仍使用传统脚本，不冒充 ESM：

```js
{
  files: ['site/**/*.js'],
  languageOptions: {
    sourceType: 'script',
    globals: {
      window: 'readonly',
      document: 'readonly',
      localStorage: 'readonly',
      navigator: 'readonly',
      location: 'readonly',
      URL: 'readonly',
      URLSearchParams: 'readonly',
      Blob: 'readonly',
      Worker: 'readonly',
      Event: 'readonly',
      setTimeout: 'readonly',
      clearTimeout: 'readonly',
      requestAnimationFrame: 'readonly',
      IntersectionObserver: 'readonly',
      MutationObserver: 'readonly',
    },
  },
},
```

- [x] **Step 4: 隔离本机历史快照和临时目录**

在 ESLint 与 Prettier 的 ignore 中同时加入：

```text
.workbuddy/**
.workbuddy-ai/**
tmp/**
MiniBrowser-29Themes-0.1.180/**
```

不得删除这些目录；它们是其他工作或历史证据。

- [x] **Step 5: 只格式化本任务涉及的核心文件**

Run:

```powershell
npx prettier --write app.js app.css
npm run lint
npx prettier --check app.js app.css electron/main.mjs
```

Expected: lint 退出码 0；只允许既有 warning；Prettier 全过。

- [x] **Step 6: 跑行为回归**

Run:

```powershell
npm test
npm run typecheck
npm run v5a:ui:check
npm run ai:side:check
npm run ws:view:check
```

Expected: 全部通过。

**Completion note (2026-12-15):** 本任务的目标文件已通过 Prettier；全仓 `format:check` 仍会报告 206 个既有文件，属于后续独立仓库卫生批次，不能在本任务中通过忽略生产文件来伪造通过。

---

### Task 2: 恢复源码与安装包的字节一致性

**Files:**
- Verify only: `release/package-manifest.json`
- Verify only: `electron-builder.yml`
- Verify only: `scripts/check-security.mjs`

**Interfaces:**
- Consumes: Task 1 完成后的稳定 UI 源码。
- Produces: 可复核的 `0.1.<buildSeq>` 安装包，包内 UI 与当前源码完全一致。

- [x] **Step 1: 冻结本批次源码**

Run:

```powershell
git status --short
npm test
npm run typecheck
npm run lint
npm run verify:all:fast
```

Expected: 除已说明 warning 外全部通过；若失败，停止打包。

- [x] **Step 2: 请求用户授权后再构建**

构建属于外部产物更新。获得授权后运行：

```powershell
npm run build
```

- [x] **Step 3: 验证全量包哈希**

Run:

```powershell
npm run package:hash
npm run security:check -- --offline
```

Expected: `package:hash` 240/240；安全门禁 0 FAIL；未签名 WARN 仍可保留。

- [x] **Step 4: 验证安装态**

Run:

```powershell
npm run startup:check:installed
npm run startup:real:installed
npm run installed:check
```

Expected: 安装版可启动；启动 P50 不超过现有 2000ms 红线；本阶段先建立裕量，优化目标在 Task 6。

**Completion note (2026-12-15):** `0.1.204` 已构建并安装；包哈希 240/240。受控启动探针 P50 1796ms 通过，但真实 profile 外部 CDP 首帧 P50 2030ms，超出 2000ms 目标 30ms；该性能项继续保留为已知缺口。

---

### Task 3: 修正跨源搜索的“本地先出”

**Files:**
- Modify: `app.js`
- Modify: `scripts/v5a-ui-child.mjs`
- Modify: `scripts/check-v5a-search.mjs`
- Test: `scripts/check-v5a-ui.mjs`

**Interfaces:**
- Consumes: `v5aLocalWebItems(query, terms, scope)`、`v5aLibraryItems(...)`、`v5aAiItems(...)`。
- Produces: `runAiSearch(q)` 立即绘制层一，远程结果返回后仅 patch 合并结果；序号 `aiSearchSeq` 继续负责丢弃过期回包。

- [x] **Step 1: 先增加失败场景**

在 `scripts/v5a-ui-child.mjs` 增加一个可控 Promise：

```js
let releaseRemote;
window.omnibox.aiChatSearch = () => new Promise((resolve) => {
  releaseRemote = resolve;
});

const started = performance.now();
void window.runAiSearch('V5a');
await new Promise((resolve) => requestAnimationFrame(resolve));
const localVisible = document.querySelectorAll('.ai-search__item').length > 0;
const elapsed = performance.now() - started;

releaseRemote({ ok: true, items: [] });
evidence.checks.V5a_localBeforeRemote = localVisible && elapsed < 100;
```

- [x] **Step 2: 运行并确认旧实现失败**

Run:

```powershell
npm run v5a:ui:check
```

Expected: 新断言 `V5a_localBeforeRemote` 失败，因为旧代码在 `await Promise.all` 之后才绘制。

- [x] **Step 3: 把本地绘制移到等待远程之前**

在 `runAiSearch` 中保留序号守卫，并把渲染拆成可重复调用的合并函数：

```js
const web = v5aLocalWebItems(query, terms, scope);
const seq = ++aiSearchSeq;

function paint(library = { items: [], truncated: false }, ai = { items: [], truncated: false }) {
  if (seq !== aiSearchSeq) return;
  const items = [...web.items, ...library.items, ...ai.items].slice(0, V5A_TOTAL_LIMIT);
  renderAiSearchResults({
    items,
    query,
    truncated: web.truncated || library.truncated || ai.truncated,
  });
}

paint(); // 不等待 IPC
if (!window.omnibox) return;
const [library, ai] = await Promise.all([
  v5aLibraryItems(query, terms, scope),
  v5aAiItems(query, terms, scope),
]);
paint(library, ai);
```

输入为空时允许显示“暂无最近浏览任务”；有查询且正在等待远程时保留本地层状态，不弹 toast。

- [x] **Step 4: 运行契约与 UI 回归**

Run:

```powershell
npm run v5a:search:check
npm run v5a:ui:check
npm run local:first:check
npm test
```

Expected: 全部通过；`V5a_localBeforeRemote` 为 true。

---

### Task 4: 抽取统一本地搜索模型并消除全量逐键扫描

**Files:**
- Create: `app/search-model.cjs`
- Modify: `index.html`（在 `app.js` 前加载模型）
- Modify: `app.js`（删除两份重复的历史/书签搜索实现）
- Create: `test/searchModel.test.ts`
- Modify: `scripts/check-local-first.mjs`
- Modify: `scripts/check-v5a-search.mjs`

**Interfaces:**
- Consumes: `{ history: Array<{url,title,time}>, bookmarks: Array<{url,title,time}> }`。
- Produces:
  - `buildLocalSearchIndex({ history, bookmarks }) -> index`
  - `searchLocalIndex(index, { query, scope, limit }) -> { items, truncated }`
  - `index` 中每项预计算 `normalizedTitle`、`normalizedUrl`、`host`、`time`、`kind`，不得保留循环中的重复 `toLowerCase()`。

- [x] **Step 1: 写模组契约测试**

```ts
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const model = require('../app/search-model.cjs');

describe('本地搜索模型', () => {
  it('书签优先、URL 去重、结果稳定', () => {
    const index = model.buildLocalSearchIndex({
      bookmarks: [{ url: 'https://a.test', title: '检索指南' }],
      history: [{ url: 'https://a.test', title: '重复站点' }, { url: 'https://b.test', title: '检索记录' }],
    });
    const result = model.searchLocalIndex(index, { query: '检索', scope: 'web', limit: 8 });
    expect(result.items.map((x) => x.url)).toEqual(['https://a.test', 'https://b.test']);
    expect(result.items[0].kind).toBe('bookmark');
  });

  it('超过 8 条时明确标记 truncated', () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      url: `https://${i}.test`,
      title: `检索 ${i}`,
      time: i,
    }));
    const index = model.buildLocalSearchIndex({ history, bookmarks: [] });
    expect(model.searchLocalIndex(index, { query: '检索', scope: 'web', limit: 8 }).truncated).toBe(true);
  });
});
```

- [x] **Step 2: 运行测试确认模块不存在**

Run:

```powershell
npx vitest run test/searchModel.test.ts
```

Expected: FAIL，提示找不到 `app/search-model.cjs`。

- [x] **Step 3: 用传统 UMD 包装实现模块**

保持浏览器与 Node 双端可用：

```js
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MB_SEARCH = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function normalize(value) {
    return String(value || '').trim().toLowerCase();
  }

  function buildLocalSearchIndex({ history = [], bookmarks = [] }) {
    return [...bookmarks.map((entry) => ({ ...entry, kind: 'bookmark' })),
      ...history.map((entry) => ({ ...entry, kind: 'history' }))]
      .filter((entry) => entry && entry.url)
      .map((entry) => ({
        ...entry,
        normalizedTitle: normalize(entry.title),
        normalizedUrl: normalize(entry.url),
      }));
  }

  function score(entry, terms) {
    let total = 0;
    for (const term of terms) {
      const inTitle = entry.normalizedTitle.indexOf(term);
      const inUrl = entry.normalizedUrl.indexOf(term);
      if (inTitle < 0 && inUrl < 0) return 0;
      total += inTitle === 0 ? 6 : inTitle > 0 ? 4 : 1;
      if (entry.kind === 'bookmark') total += 1;
    }
    return total;
  }

  function searchLocalIndex(index, { query = '', scope = 'all', limit = 8 } = {}) {
    if (scope !== 'all' && scope !== 'web') return { items: [], truncated: false };
    const terms = normalize(query).split(/\s+/).filter(Boolean).slice(0, 6);
    const seen = new Set();
    const rows = [];
    for (const entry of index) {
      if (seen.has(entry.url)) continue;
      const matchScore = score(entry, terms);
      if (!matchScore) continue;
      seen.add(entry.url);
      rows.push({ ...entry, score: matchScore });
    }
    rows.sort((a, b) => b.score - a.score || (Number(b.time) || 0) - (Number(a.time) || 0));
    return { items: rows.slice(0, limit), truncated: rows.length > limit };
  }

  return { buildLocalSearchIndex, searchLocalIndex };
});
```

- [x] **Step 4: 在状态变化时重建索引，在输入时只查询索引**

新增一个只在历史或书签变化时调用的 `rebuildLocalSearchIndex()`。输入防抖回调中不得再次遍历 5000 条历史并逐项 `toLowerCase()`。

- [x] **Step 5: 首页本地搜索和 AI 跨源搜索共用同一模型**

`localSearchRows()` 与 `v5aLocalWebItems()` 改为薄适配层，只负责把模型结果映射为各自 UI 需要的数据形状。

- [x] **Step 6: 验证**

Run:

```powershell
npx vitest run test/searchModel.test.ts
npm run local:first:check
npm run v5a:search:check
npm run v5a:ui:check
npm test
```

Expected: 全过；5000 条历史本地查询在开发机上 P95 不高于 16ms。若超过 16ms，再转入 Web Worker；不要先引入 Worker。

**Completion note (2026-12-15):** `app/search-model.cjs` 已接入桌面与 Web 模式；首页及 V5a 共用预计算索引并在历史/书签变更点显式失效。5000 条历史实测建索引 3.822ms，查询 P50 0.118ms、P95 0.156ms、P99 0.228ms；完整测试与 `verify:all:fast` 通过。该实现已进入 `0.1.205`，并在 `0.1.207` 的 R3 出包流程中保留，R3 安装版 V5a UI 12/12 通过。

---

### Task 5: 首次渲染层拆分与行数棘轮

**Files:**
- Create: `app/workspace-model.cjs`
- Create: `app/ai-side-model.cjs`
- Create: `app/ai-ui-controller.cjs`
- Create: `scripts/app-line-budget.mjs`
- Modify: `index.html`
- Modify: `demo/server.ts`
- Modify: `app.js`
- Modify: `package.json`
- Modify: `scripts/verify-all.mjs`
- Create: `test/workspaceModel.test.ts`
- Create: `test/aiSideModel.test.ts`

**Interfaces:**
- Consumes: 当前 `state` 投影、`library:list`、`aichat:conv-list`、`aichat:asset-list`。
- Produces:
  - `buildWorkspaceRows({ tabs, groups, library, convs, assets }) -> { groups, library, notes, tasks, outputs, failed }`
  - `nextAiSideMode(current, action) -> 'collapsed' | 'preview' | 'work'`
  - `assertAppLineLimit(lines)`，初始上限设为迁移后实测值，之后只降不升。

- [x] **Step 1: 测试工作区五桶的纯数据行为**

覆盖空库、单路失败、笔记只出计数、每桶上限 3 条和行点击 ID。

- [x] **Step 2: 将工作区与侧栏状态机移出 `app.js`**

`app.js` 只保留 DOM 渲染与事件委托，不再在自身内部做五桶转换、失败矩阵和三态归一。

- [x] **Step 3: 建立前端行数预算**

门禁写入迁移后的实测行数，并规定：

```js
const limit = baseline + 100;
if (lines >= limit) throw new Error(`app.js 行数超限：${lines}/${limit}`);
```

每次迁移后把 baseline 下调到新的实测值，不自动上调。

- [x] **Step 4: 验证拆分未改变 UI**

Run:

```powershell
npx vitest run test/workspaceModel.test.ts test/aiSideModel.test.ts
npm run ws:view:check
npm run ai:side:check
npm run v3:ui:check
npm run app:check
npm run security:check -- --offline
```

Expected: 全过；`app.js` 至少减少 300 行，新增模块各自拥有单元测试。

**Completion note (2026-12-16):** `app.js` 从 29816 行降至 29496 行，减少 320 行；工作区五桶、侧栏三态与多页对比已拆分到纯模型及 `ai-ui-controller.cjs`。纯模型 12/12、UI 真机、`app:check` 与 `verify:all:fast` 87/87 通过。Task 5 已按架构红线第 9 条合并到 `output/MBX-融合版-R3-207/`，随 `0.1.207` 打包安装；根目录原生 `app.js/app.css` 构建后已按字节还原。

---

### Task 6: 启动路径与 29 套主题按需加载

**Files:**
- Create: `app/skins/registry.cjs`
- Create: `app/skins/skin8.cjs`
- Create: `app/skins/skin6.cjs`
- Create: `app/skins/ui10.cjs`
- Create: `app/skins/aurora-page.cjs`
- Create: `app/skin-loader.cjs`
- Create: `theme-core.css`
- Create: `themes/<skin-key>.css`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `app.css`
- Modify: `electron-builder.yml`
- Modify: `demo/server.ts`
- Modify: `scripts/ui-source.mjs`
- Modify: `scripts/check-security.mjs`
- Modify: `scripts/check-ui-tokens.mjs`
- Modify: `scripts/check-v3-ui.mjs`
- Create: `test/skinRegistry.test.ts`
- Create: `scripts/check-skins.mjs`

**Interfaces:**
- Consumes: 当前 `SKINS` 元数据、`state.settings.skin` 与 `html[data-skin]`。
- Produces:
  - `MB_SKINS.register(group, entries)`
  - `MB_SKINS.ensure(skinKey) -> Promise<void>`
  - `MB_SKINS.render(skinKey) -> HTMLElement`
  - 同一时刻只加载当前主题的 DOM 构建脚本和 CSS 文件。

- [x] **Step 1: 先记录当前启动与样式吞吐**

Run:

```powershell
npm run startup:check
npm run perf:check
```

记录 P50/P95、首帧来源、`app.js` 与 `app.css` 字节数。不得用单次结果判定改善。

- [x] **Step 2: 把主题元数据与渲染器分离**

`SKINS` 只保留名称、色板和分组元数据；8 套设计主题、6 套二次元主题、10 套 UI 语言主题分别进入三个传统脚本模块，由 `skin-loader.cjs` 注入。

加载器骨架：

```js
(function (root) {
  const loaded = new Map();
  const groups = {
    skin8: 'app/skins/skin8.cjs',
    skin6: 'app/skins/skin6.cjs',
    ui10: 'app/skins/ui10.cjs',
  };

  function ensure(group, key) {
    if (loaded.has(group)) return loaded.get(group);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = groups[group];
      script.onload = () => resolve(root.MB_SKINS.render(key));
      script.onerror = reject;
      document.head.appendChild(script);
    });
    loaded.set(group, promise);
    return promise;
  }

  root.MB_SKINS = { ensure, groups };
})(window);
```

- [x] **Step 3: 首次只渲染当前主题**

启动时不得创建 24 个隐藏主题页面。主题切换时先调用 `ensure(group, key)`，成功后再更新 `data-skin`；加载失败时退回当前主题并显示一次 toast。

- [x] **Step 4: 拆分主题 CSS**

`app.css` 继续作为基础组件和浏览器外壳样式，必须保留原路径；主题专属规则迁移至 `themes/<skin-key>.css`。`electron-builder.yml` 与 `security:check` 同时加入 `app/skins/**`、`app/skin-loader.cjs`、`themes/**`，并继续硬断言 `index.html`、`app.css`、`app.js` 三件套。

- [x] **Step 5: 覆盖 29 套主题切换**

Run:

```powershell
npm run ui:tokens:check
npm run v3:ui:check
npm run char:glyph:check
npm run char:glyph:ui:check
npm run app:check
npm run security:check -- --offline
```

Expected: 29 套主题均可切换；页面不重建、不重跑粒子场；切换失败可回退；包内新文件齐全。

- [ ] **Step 6: 复测启动**
> **U9 保留（未完成）：** 源码启动 P50 586→500ms（-14.7%）已完成，但安装版 P50<1800 未达（U3）；文档原注记亦明确此项保持未完成。

Run:

```powershell
npm run startup:check
npm run startup:check:installed
npm run startup:real:installed
```

Expected: 源码启动 P50 至少下降 10%；安装版 P50 低于 1800ms，P95 低于 2100ms。未达到时停止继续增加 UI 功能，先补性能剖析。

**Source completion note (2026-12-16):** 默认启动不再加载任何外部主题页面或主题 CSS；29 套主题按需切换 13/13 真机通过。`app.js` 从 29496 行降至 28432 行，`app.css` 从 657974 字节降至 414563 字节；`liquid-start.js` 改为浏览首帧后加载。源码启动 P50 从 586ms 降至 500ms，下降 14.7%，P95 从 595ms 降至 532ms；完整测试与 `verify:all:fast` 88/88 通过。安装版复测仍待按 R3 流程打包后执行，因此 Step 6 保持未完成状态。打包前还需把本任务的加载器、SKIN 脚本、主题 CSS、`index.html` 与 `electron-builder.yml` 接线合并到 R3-207 基线。

---

### Task 7: 多标签内存上限与休眠唤醒体验

**Files:**
- Create: `electron/session/tab-hibernation.mjs`
- Modify: `electron/main.mjs`
- Modify: `app.js`
- Create: `test/tabHibernation.test.ts`
- Modify: `scripts/memory-child.mjs`
- Modify: `perf/memory-budget.json`（复测后由脚本更新，不手填）

**Interfaces:**
- Consumes: `{ id, active, audible, loading, lastActiveAt, pinned }[]`。
- Produces: `chooseHibernationCandidates(entries, { now, idleAfterMs, maxLive, keepAll }) -> string[]`。

- [x] **Step 1: 先测试选择规则**

测试必须覆盖：活动页、出声页、加载页、AI 驾驶保活页不回收；超过 `maxLive` 时优先回收最久未访问的普通后台页；无触发条件时返回空数组。

- [x] **Step 2: 增加默认活动视图上限**

新增环境变量 `OMNIBOX_MAX_LIVE_TABS`，默认值取 24。超过上限时立即回收一个符合条件的后台页；原 30 分钟空闲休眠继续作为第二层兜底。

- [x] **Step 3: 保存最小恢复上下文**

回收前尽力保存：

```js
const snapshot = await wc.executeJavaScript(
  '({ scrollX: window.scrollX, scrollY: window.scrollY, title: document.title, url: location.href })',
);
```

唤醒时等待 `did-finish-load` 后恢复 `scrollTo(snapshot.scrollX, snapshot.scrollY)`。失败只影响恢复位置，不阻止加载。

- [x] **Step 4: 让内存夹具模拟真实上限**

`scripts/memory-child.mjs` 在超过 `MB_MEMORY_MAX_LIVE` 时关闭最老视图，再采样整进程组总量。

- [ ] **Step 5: 复测**
> **U9 保留（未完成）：** 100 标签内存复测需真实桌面采样（perf:memory），本机无桌面会话，见 U2。

Run:

```powershell
npx vitest run test/tabHibernation.test.ts
npm run perf:check
npm run perf:memory -- --tabs 10,50,100 --runs 3
```

Expected: 100 标签工作集相对 9.514GB 至少下降 40%，目标不高于 5.7GB；休眠唤醒 P95 不高于 1.5s；无崩溃、无标签丢失。

---

### Task 8: 导航和工作区 UI 收敛

**Files:**
- Modify: `app.js`
- Modify: `app.css`
- Modify: `scripts/check-v3-ui.mjs`
- Modify: `scripts/check-workspace-view.mjs`
- Modify: `scripts/check-quality-ui.mjs`

**Interfaces:**
- Consumes: 现有 AI / 浏览 / 工作台三态和已有抽屉。
- Produces: 三个一级模式 `浏览`、`AI`、`工作`；“研究”“任务”成为工作模式内入口；侧栏按窗口宽度自动切换 preview/work。

- [x] **Step 1: 定义断点**

```css
@media (max-width: 1099px) {
  .ai-shell { --ai-side-width: 360px; }
}
@media (min-width: 1100px) and (max-width: 1439px) {
  .ai-shell { --ai-side-width: 460px; }
}
@media (min-width: 1440px) {
  .ai-shell { --ai-side-width: 560px; }
}
```

- [x] **Step 2: 去掉一级导航的重复语义**

保留 `浏览 / AI / 工作` 作为一级模式；`研究 / 任务` 不再与模式并列，改为工作模式内的主入口。不得新增第四种 start view。

- [x] **Step 3: 提升触屏与键盘可用性**

核心按钮最小命中区提升至 40×40px；模式切换使用 roving tabindex；确认卡增加 `aria-live="polite"` 的步骤变化播报；Esc、左右方向键行为写入门禁。

- [ ] **Step 4: 真机验收**
> **U9 保留（未完成）：** 四档分辨率真机验收需 GUI 会话，见 U2；功能实现已完成。

在 1024、1280、1440、1920 四档检查无重叠、无横向滚动、侧栏不遮挡输入栏。完成五项纯键盘任务：搜索、打开 AI、切工作区、批准确认卡、切主题。

Run:

```powershell
npm run v3:ui:check
npm run ws:view:check
npm run quality:ui:check
npm run motion:ui:check
npm run color:contrast:check
npm run shortcuts:check
```

Expected: 全过；5 名首次用户至少 4 人无需提示完成“搜索本机资料 → 问 AI → 打开工作区”。

---

### Task 9: 工作流深度优化

**Files:**
- Modify: `app.js`
- Modify: `electron/reader/extract.mjs`
- Modify: `electron/scholar/search.mjs`
- Modify: `electron/scholar/store.mjs`
- Modify: `electron/preload.cjs`
- Modify: `electron/main.mjs`（只允许装配）
- Modify: `eval/workspace-search/*`
- Test: `npm run eval:search:gate`

**Interfaces:**
- Consumes: 用户显式选中的标签页、论文库 FTS、当前 AI 会话。
- Produces:
  - `extractTabContext(tabId, {maxChars}) -> {url,title,text,truncated}`
  - `searchLibrary({query, includeNotes, limit}) -> {items,snippets}`
  - 多页对比预览对象 `{pages, estimatedTokens, citations}`。

- [x] **Step 1: 多页对比先做选择与预览**

用户勾选 2–4 个标签；每页提取正文上限 12000 字符；发送前显示将读取的页面、字符数和 token 估算。未选择的隐藏标签不得被读取。

- [x] **Step 2: 笔记正文进入本地检索**

为笔记增加本地 FTS 索引，返回命中片段和论文 ID；外部正文不发送，默认只显示本机结果。

- [x] **Step 3: 跨源结果增加可解释排序**

保持来源标签，但允许按相关度混排；每条结果带 `sourceScore` 与简短命中原因。排序变化必须更新 `eval/workspace-search` 基线并跑检索门禁。

- [x] **Step 4: 验证与回归**

Run:

```powershell
npm run eval:search:gate
npm run v5a:search:check
npm run v5a:ui:check
npm run ws:view:check
npm test
```

Expected: 检索质量不低于基线；多页对比只读取显式选择页面；失败时显示具体页面，不编造正文。

---

## 长期批次：IPC 门面收口

该批次在 Task 1–9 完成后单独立项，避免与性能优化同时改动 384 个 API 调用点。

目标结构：

```js
window.omnibox.tabs.ensure(...)
window.omnibox.ai.send(...)
window.omnibox.library.list(...)
window.omnibox.workspace.list(...)
window.omnibox.settings.get(...)
```

实施顺序：

1. 先建立通道清单与命名空间映射，不删除旧键。
2. 按 `tabs → search → library → ai → settings → remaining` 六批迁移 `app.js` 调用。
3. 每批迁移后保留旧键别名并跑 `ipcSenderGuard`、`security:check`、相关 UI 实机门禁。
4. 全部迁移完成且一个稳定版本无回滚后，再删除旧别名。
5. 最终目标：顶层暴露键不超过 15 个；每个命名空间有参数形状和返回值契约测试。

## 发布门槛

每个阶段结束必须同时满足：

- `npm test`、`npm run typecheck`、`npm run lint`、`npm run format:check` 通过。
- `npm run verify:all:fast` 通过；涉及性能的批次追加相应 slow 门禁。
- `npm run security:check -- --offline` 为 0 FAIL。
- `git diff --check` 通过。
- 没有新增 `main.mjs` 业务逻辑，主进程行数不上升。
- `app.js` 行数在每个迁移批次后只下降，不上升。
- 所有性能结论都有改动前后同一命令、同一夹具、同一样本量。

## 推荐排期

| 日期 | 工作 | 负责人产出 |
| --- | --- | --- |
| D1 | Task 1 | lint/format 全绿，行为回归通过 |
| D2 | Task 2 | 新包、240/240 哈希、安装态验证 |
| D3 | Task 3–4 | 本地结果先出，统一搜索模型与测试 |
| D4–D6 | Task 5 | 首次渲染层拆分，app 行数棘轮 |
| D6–D8 | Task 6 | 启动路径、主题按需加载、启动复测 |
| D8–D10 | Task 7 | 内存上限、休眠恢复、内存复测 |
| D11–D14 | Task 8 | 导航与面板收敛，真机/键盘验收 |
| D15+ | Task 9 | 多页正文对比、笔记检索、跨源排序 |

## 完成定义

本优化计划完成时，应同时达到：

- 安装包与源码完全一致，安全门禁 0 FAIL。
- 本地搜索结果在远程 IPC 未返回时就可见。
- 首页和 AI 跨源搜索共用同一纯搜索模型。
- `app.js` 行数低于本计划开始时 10% 以上。
- 100 标签工作集比 9.514GB 至少降低 40%。
- 安装版启动 P50 低于 1800ms，P95 低于 2100ms。
- 一级导航从五个并列入口收敛为三个模式。
- 多页对比和多资料任务有明确的用户选择、预览、引用和失败提示。
- 所有新增能力均具备静态门禁、纯函数测试和至少一条 Electron 真机回读。
