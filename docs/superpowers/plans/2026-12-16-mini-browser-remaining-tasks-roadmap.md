# Mini Browser 剩余任务实施路线图

> **U9 回填说明（2026-12-17）：** 本副本按实际完成情况回填复选框，验收口径（Expected / Exit criteria）未改。依据：
> 任务表第 0 节基线：路线图 Task 0–10 已完成并进入 0.1.210/0.1.212 构建；Task 11 的真人验收 / 完整档门禁 / 性能红线 / 安装器级回滚分别对应 U1–U4，未完成，保留。
> 保留未勾的 Step 已就近追加「U9 保留」注记，均为 U1（真人验收）/U2（完整档真实桌面）/U3（启动性能红线）/U4（安装器级回滚）未通过项，不以逻辑层自证替代真人/桌面验收。原始未回填版本见 `handover/` 交接证据目录。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把当前已完成的 Task 1–6 源码成果，推进为包含全部能力、通过性能与真人验收、可稳定安装和回滚的 R3 交付版。

**Architecture:** 继续遵守 Electron 模块化单体与 R3 融合 UI 双基线。所有安装包都必须以 `output/MBX-融合版-R3-*` 为 UI 真相源，先备份根目录原生 `app.js/app.css`，换入 R3 文件、校验、构建，再按字节还原。

**Tech Stack:** Electron 45.3.2、Chromium 156、Node.js >= 22、纯 ESM 主进程、传统 `app/*.cjs` 渲染模块、vitest、Electron 真机回读、electron-builder NSIS。

**Spec:** `AGENTS.md`、`docs/superpowers/plans/2026-12-15-mini-browser-optimization.md` 与 2026-12-16 Task 1–6 当前工作树。

## 当前交付基线

| 项目 | 状态 |
| --- | --- |
| 已安装版 | `0.1.207` R3 |
| 已安装任务 | Task 1–5 |
| 当前源码 | Task 1–6 |
| R3 真相源 | `output/MBX-融合版-R3-207`，尚不含 Task 6 |
| 当前源码门禁 | `verify:all:fast` 88/88 |
| 源码启动 P50 / P95 | 500ms / 532ms |
| `app.js` | 28432 行，预算上限 28532 行 |
| `app.css` | 414563 字节，主题 CSS 已拆到 `themes/` |
| 未完成问题 | Task 6 安装闭环、Task 7–9、IPC 门面收口、最终真人验收 |

## Global Constraints

- 每个任务开始前运行 `git status --short --branch`，不得回滚其他未提交改动。
- 未经明确要求不执行 `git commit`、`git push`、发布或上传。
- 构建安装前必须遵循架构红线第 9 条，不得直接从原生 `app.js/app.css` 出包。
- R3 构建前备份根目录 `app.js/app.css`，记录 SHA-256；构建后必须按字节还原并再次比对。
- `electron/main.mjs` 只允许 `electron`、`node:*` 和相对模块。
- IPC 必须经 `registerUiHandler` 或显式 `assertTrustedSender`；内容视图接口必须单独列白名单。
- UI 三件套 `index.html`、`app.css`、`app.js` 必须持续进入打包白名单。
- 不引入新前端框架、外部 CDN、远程字体或网络统计。
- 每个批次必须同时提供：实现、静态门禁、纯函数测试、Electron 真机回读、性能证据和回滚办法。
- 性能结论必须使用同机、同夹具、同命令的前后对照；单次样本不能作为改善结论。

## 执行顺序

| 顺序 | 任务 | 周期 | 是否阻塞后续 |
| ---: | --- | ---: | --- |
| 0 | Task 6 安装闭环 / R3-208 | 0.5–1 天 | 是 |
| 1 | Task 7 多标签内存治理 | 5–8 天 | 是，先稳定运行时 |
| 2 | Task 8 导航、面板与可访问性收敛 | 5–7 天 | 是，后续 UI 依赖新结构 |
| 3 | Task 9 跨页面与本地资料工作流 | 8–12 天 | 是，IPC 收口前先冻结功能面 |
| 4 | Task 10 IPC 门面收口 | 10–15 天 | 是，最终发布前完成 |
| 5 | Task 11 最终性能、真人验收与交付 | 3–5 天 | 否，收尾任务 |

单工程师预计 **5–7 个自然周**；多人并行可压缩到 **3–4 周**，但 Task 0、Task 7 和 Task 10 的关键检查点不能并行跳过。

---

### Task 0: Task 6 安装闭环与 R3-208

**Files:**
- Create: `output/MBX-融合版-R3-208/app.js`
- Create: `output/MBX-融合版-R3-208/app.css`
- Create: `output/MBX-融合版-R3-208/README.md`
- Modify during merge: `app.js`, `app.css`
- Use: `app/skin-loader.cjs`, `app/skins/**/*.cjs`, `themes/**/*.css`
- Modify: `index.html`, `electron-builder.yml`, `scripts/check-security.mjs`
- Test: `scripts/check-skins.mjs`, `scripts/check-v5a-ui.mjs`, `scripts/check-app.mjs`

**Interfaces:**
- Consumes: R3-207 的 `app.js/app.css` 与当前 Task 6 源码改动。
- Produces: 含 Task 1–6 的 R3-208 UI 真相源与安装包。

- [x] **Step 1: 创建 R3-208 基线**

复制 R3-207 到 R3-208，不得覆盖 R3-207。

- [x] **Step 2: 将 Task 6 接线移植到 R3-208 `app.js`**

必须包含：

```text
MB_SKINS 全局绑定
renderStartPage 使用 MB_SKINS.htmlForLoaded()
applySkin 使用 MB_SKINS.ensureAndMount()
ensureLiquidLoaded()
首次浏览后加载 liquid-start.js
```

- [x] **Step 3: 校验 R3 与 Task 6 marker**

必须同时存在：

```text
data-ts-view="academic"
mbxRenderAcademic
MB_SEARCH
MB_WORKSPACE
MB_AI_UI
MB_SKINS
ensureLiquidLoaded
```

- [x] **Step 4: 临时换入 R3-208 并跑真机**

Run:

```powershell
node --check app.js
npm run skins:check
npm run v5a:ui:check
npm run app:check
```

Expected: 29 套主题按需切换通过，R3 学术工作台与布局 marker 保留。

- [ ] **Step 5: 构建与安装态验证**
> **U9 保留（未完成）：** 安装态 P50<1800ms 门槛未达（装机态 P50≈2080ms，超 2000ms 红线），见 U3；功能已实现但验收未通过。

Run:

```powershell
npm run build
npm run package:hash
npm run installed:check
npm run startup:check:installed
npm run startup:real:installed
```

Expected: 包清单全部一致；安装版 29 主题可切换；P50 低于 1800ms，P95 低于 2100ms。

- [x] **Step 6: 按字节还原原生源码**

构建后恢复备份的根目录 `app.js/app.css`，SHA-256 必须与构建前相同。

**Exit criteria:** Task 6 进入真实安装包，R3 布局未被覆盖。

---

### Task 7: 多标签内存上限与休眠体验

**Files:**
- Create: `electron/session/tab-hibernation.mjs`
- Modify: `electron/main.mjs`（只保留薄接线）
- Modify: `app.js`
- Create: `test/tabHibernation.test.ts`
- Modify: `scripts/memory-child.mjs`
- Modify: `perf/memory-budget.json`

**Interfaces:**
- Consumes: 标签的 `active`、`audible`、`loading`、`lastActiveAt`、`pinned` 与全部标签工作集。
- Produces: `chooseHibernationCandidates(entries, options) -> string[]`。

- [x] **Step 1: 写纯函数候选测试**

覆盖活动页、出声页、加载页、AI 驾驶保活页、置顶页和内存压力触发。

- [x] **Step 2: 增加活动视图上限**

新增 `OMNIBOX_MAX_LIVE_TABS`，默认 24。超过上限时优先休眠最久未访问的普通后台页；30 分钟空闲休眠继续作为第二层兜底。

- [x] **Step 3: 增加内存压力触发**

使用 `app.getAppMetrics()` 汇总进程工作集；达到由系统总内存计算的压力阈值时，提前回收后台页。必须设置冷却时间，避免周期性误杀。

- [x] **Step 4: 保存与恢复最小页面上下文**

休眠前尽量保存：

```js
{
  url: location.href,
  title: document.title,
  scrollX: window.scrollX,
  scrollY: window.scrollY
}
```

唤醒后等待页面稳定再恢复滚动位置；失败只影响恢复位置。

- [x] **Step 5: 扩展内存夹具与复测**

Run:

```powershell
npx vitest run test/tabHibernation.test.ts
npm run perf:check
npm run perf:memory -- --tabs 10,50,100 --runs 3
```

Expected: 100 标签工作集相对 9.514GB 至少下降 40%，目标不高于 5.7GB；唤醒 P95 不高于 1.5s；无标签丢失或崩溃。

**Exit criteria:** 100 标签压力下内存受控，休眠和唤醒行为可验证。

---

### Task 8: 导航、AI 面板和可访问性收敛

**Files:**
- Modify: `app.js`
- Modify: `app.css`
- Modify: `index.html`
- Modify: `scripts/check-v3-ui.mjs`
- Modify: `scripts/check-workspace-view.mjs`
- Modify: `scripts/check-quality-ui.mjs`
- Modify: `scripts/check-color-contrast.mjs`

**Interfaces:**
- Consumes: 现有 `AI / 浏览 / 工作台` 三态、研究/任务抽屉、AI 侧栏三态。
- Produces: 三个一级模式 `浏览 / AI / 工作`；研究、任务成为工作模式子入口。

- [x] **Step 1: 收敛一级导航**

移除“研究 / 任务”与一级模式并列的语义，保留为工作模式内入口。不得新增第四种 `start-view`。

- [x] **Step 2: 定义侧栏响应式断点**

```css
@media (max-width: 1099px) { --ai-side-width: 360px; }
@media (min-width: 1100px) and (max-width: 1439px) { --ai-side-width: 460px; }
@media (min-width: 1440px) { --ai-side-width: 560px; }
```

- [x] **Step 3: 提升键盘与触屏可用性**

核心按钮命中区至少 40×40px；模式切换使用 roving tabindex；确认卡增加 `aria-live`；左右方向键、Enter、Esc 行为写入门禁。

- [x] **Step 4: 增加可访问性真机测试**

测试项：焦点顺序、纯键盘搜索、打开 AI、切工作区、批准确认卡、切主题、关闭抽屉。

- [ ] **Step 5: 真人任务测试**
> **U9 保留（未完成）：** 5 名首次使用者真人测试 0/5，见 U1；内部逻辑补测 7/7 不能替代真人验收。

至少 5 名首次使用者完成：

1. 搜索本机资料。
2. 对当前网页提问。
3. 打开工作区并找回上次任务。
4. 批准一次写操作。
5. 切换浅色/深色和整页主题。

Expected: 至少 4/5 无需提示完成；记录失败点和耗时。

**Exit criteria:** 一级信息架构清晰，核心操作可纯键盘完成，真人测试达到通过线。

---

### Task 9: 跨页面与本地资料工作流

**Files:**
- Modify: `app.js`
- Modify: `electron/reader/extract.mjs`
- Modify: `electron/scholar/search.mjs`
- Modify: `electron/scholar/store.mjs`
- Modify: `electron/preload.cjs`
- Modify: `electron/main.mjs`（只允许薄接线）
- Modify: `eval/workspace-search/*`
- Modify: `scripts/v5a-ui-child.mjs`

**Interfaces:**
- Consumes: 用户显式选择的网页标签、本地论文库 FTS、当前 AI 会话。
- Produces:
  - `extractTabContext(tabId, {maxChars})`
  - `searchLibrary({query, includeNotes, limit})`
  - 多页对比预览 `{pages, estimatedTokens, citations}`。

- [x] **Step 1: 多页对比改为显式选择**

用户勾选 2–4 个标签；每页正文上限 12000 字符；发送前展示页面、字符数、估算 token 和隐私提示。

- [x] **Step 2: 未选择标签不得读取正文**

隐藏标签、后台标签、私密标签默认不进入上下文；读取行为经过受信 UI 请求。

- [x] **Step 3: 笔记正文进入本地全文检索**

为笔记增加本地 FTS 索引，返回命中片段、所属论文和笔记锚点；默认零外发。

- [x] **Step 4: 增加跨源可解释排序**

保留来源标签，但支持按相关度混排；每条结果带来源分与命中原因。

- [x] **Step 5: 更新检索评测**

Run:

```powershell
npm run eval:search:gate
npm run v5a:search:check
npm run v5a:ui:check
npm run ws:view:check
npm test
```

Expected: 检索质量不低于基线；多页对比只读取显式选择页面；失败时显示具体页面。

**Exit criteria:** AI 能完成真实的多标签和本地资料任务，且上下文边界明确可审计。

---

### Task 10: IPC 门面收口

**Files:**
- Modify: `electron/preload.cjs`
- Modify: `app.js`
- Modify: `scripts/check-security.mjs`
- Modify: `test/ipcSenderGuard.test.ts`
- Create: IPC 通道与命名空间契约测试

**Interfaces:**
- Consumes: 当前约 384 个顶层 `window.omnibox` API 键。
- Produces: `tabs / search / library / ai / workspace / settings / remaining` 命名空间，最终顶层键不超过 15 个。

- [x] **Step 1: 建立旧新映射表**

先生成 API 清单与命名空间映射，不删除旧键，保证迁移可回退。

- [x] **Step 2: 按域迁移调用**

顺序：

1. tabs
2. search
3. library
4. ai
5. settings
6. remaining

- [x] **Step 3: 保留旧别名**

每批迁移后保留旧键代理一个稳定版本；相关 UI、真机和门禁通过后，再在下一版本移除。

- [x] **Step 4: 增强参数契约**

每个命名空间增加参数形状、返回值、拒绝值和 `allowContent` 白名单测试。

- [x] **Step 5: 最终收口**

Run:

```powershell
npm run security:check -- --offline
npx vitest run test/ipcSenderGuard.test.ts
npm test
npm run verify:all:fast
```

Expected: 顶层 API 键不超过 15；所有通道有来源校验；内容视图白名单不扩张。

**Exit criteria:** preload 门面可按域审计，旧平铺 API 不再继续增长。

---

### Task 11: 最终性能、真人验收与交付

**Files:**
- Update: `docs/MiniBrowser-Task1至Task6交付说明-20261216.md`
- Update: 新建最终交付说明与验收报告
- Verify: `release/package-manifest.json`
- Verify: `output/MBX-融合版-R3-*`

**Interfaces:**
- Consumes: Task 0–10 全部通过。
- Produces: 最终安装包、可安装目录、回滚版本、源码与包哈希、真机报告。

- [ ] **Step 1: 执行完整功能与性能矩阵**
> **U9 保留（未完成）：** 完整档 verify:all 五项在自动化沙箱受阻，需稳定桌面复测，见 U2。

Run:

```powershell
npm run verify:all
npm run package:hash
npm run installed:check
npm run installed:desktop
npm run startup:check:installed
npm run startup:real:installed
npm run perf:memory -- --tabs 10,50,100 --runs 3
npm run eval:search:gate
```

- [ ] **Step 2: 人工验收矩阵**
> **U9 保留（未完成）：** 11 类人工场景需真人执行，见 U1 Task 11 Step 2。

至少覆盖：首次启动、搜索、AI、工作模式确认、学术工作台、29 主题、书签/历史、下载、多窗口、无痕、离线与断网降级。

- [ ] **Step 3: 发布材料**
> **U9 保留（未完成）：** 已产出 0.1.217 发布说明与回滚演练报告，但最终验收报告 sha 口径需与 release/manifest.json 核对，见 U4。

交付包必须注明：

- 安装包版本和 SHA-256。
- 安装路径。
- 是否签名。
- Electron/Chromium 版本。
- 启动 P50/P95。
- 100 标签内存。
- 已知限制。
- 回滚命令。

- [ ] **Step 4: 最终安装与回滚演练**
> **U9 保留（未完成）：** 已完成文件级安装→回滚→重装演练（0.1.217），NSIS 安装器级演练需 0.1.211 NSIS + 真实桌面，见 U4。

安装新版本后启动、检查 R3 marker、执行关键任务，再演练回滚到上一版本。

**Exit criteria:** 安装、启动、功能、性能、真人验收和回滚全部通过。

---

## 发布检查点

以下任一失败都必须停止进入下一阶段：

- R3 marker 缺失。
- Task 3–9 任一关键 marker 被覆盖。
- 安装包与 R3 真相源哈希不一致。
- 内容视图新增未审计 IPC。
- 29 套主题无法切换。
- 多页 AI 读取未选择页面。
- 100 标签内存超过红线。
- 启动 P50 超过 1800ms 或 P95 超过 2100ms。
- 真人测试低于 4/5。

## 最终完成定义

- 安装包包含 Task 1–11 全部交付内容。
- R3 融合 UI 与 Task 1–6 模块同时存在。
- 所有包内文件与对应 R3 真相源一致。
- 工作树原生 `app.js/app.css` 在构建后恢复原哈希。
- 源码、安装包和评测材料版本口径一致。
- 交付报告明确列出已验证项、未验证项、已知限制和回滚方式。
