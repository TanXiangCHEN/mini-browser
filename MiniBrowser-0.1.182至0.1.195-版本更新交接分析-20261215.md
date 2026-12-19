# MiniBrowser 0.1.182 → 0.1.195 版本更新交接分析

- 交接日期：2026-12-15（13:20 更新至 0.1.195）
- **基线**：0.1.182（`release/MiniBrowser-0.1.182-20261214105853-nsis.exe`，12-14 10:58，sha256 `7c451ca6ed70daab165a1e97dbb97216763e78246463ff53f2bcb7bf20bb98ba`）
- **当前最新**：0.1.195（`release/MiniBrowser-0.1.195-20261215051510-nsis.exe`，12-15 13:15，sha256 `f98bedbc8fbabd96351bd904ceb2e6e432ead4443b2860c24133c54528132f51`）
- 跨度：约 27 小时、13 个版本号（183→195，其中 185/187/189/191 为并行跳号或作废版本）
- 性质：全部 NSIS 安装包、未签名（本机自用）；0.1.195 源码↔安装态 6 个关键文件逐字节一致

---

## 一、一句话总览

从「29 主题静态皮肤包」演进为「主页/AI/窗口/数据模型全面重构的产品化版本」：补齐全主题导航、自绘窗口键、意图分流、最近工作卡、页面状态与自动分组、隐私三栏与动效档位、Task 数据模型、跨源搜索合流，再到 V5 全家桶（本地优先搜索 / 顶栏研究任务入口 / 侧栏三态 / 工作区聚合）。门禁从 68/70 提升到 **86/86 ALL_GREEN**（本次交接实测），主进程 main.mjs 保持 6075 行零越界。

---

## 二、版本时间线（按交付包）

| 版本 | 时间 | 核心变更 | sha256 前缀 | 对应报告 |
|---|---|---|---|---|
| **0.1.182** | 12-14 10:58 | 29 主题正式包（基线）：修复 deai SVG 漏打包 | `7c451ca6` | `...0.1.182-29主题NSIS打包验证报告` |
| **0.1.183** | 12-14 12:22 | 25 套整页主题头部补「AI模式/工作台/默认主页」三按钮 | `cb5abbad` | `...0.1.183-导航按钮修复NSIS打包验证报告` |
| **0.1.184** | 12-14 12:36 | P0P1 递归 iframe + 就绪检测；4 项红灯清零 | `c95ed7ef` | `...0.1.184-P0P1与门禁红灯清零打包验证报告` |
| 0.1.185 | 12-14 12:55 | S1–S3 资产中心（我的内容聚合/常驻工具架/本地收藏置顶） | `121ab86a` | 见 12-14 日志第 17 行（无独立报告） |
| **0.1.186** | 12-14 13:09 | L9 配色主题按键位置恒定（2 列固定 grid + 滚动条归一） | `81fc1d7d` | `...0.1.186-L9按键位置恒定打包验证报告` |
| 0.1.187 | 12-14 13:0x | L10 首打包，**关闭键不生效 bug，作废** | — | 已被 188 取代 |
| **0.1.188** | 12-14 13:47 | L10 自绘窗口三键（关闭键危险色/图标/remote state） | `9d095fd1` | `...0.1.188-L10自绘窗口控制键打包验证报告` |
| **0.1.190** | 12-14 14:36 | 主题导航文字溢出修复（6 枚按钮语义定宽） | `1318af4f` | `...0.1.190-主题导航文字溢出修复打包验证报告` |
| **0.1.192** | 12-15 02:57 | V1a/V1b/V2a/V2b 首次入包：意图预览与提交分流、最近工作卡、页面状态+自动分组 | `ca3b8114` | `...0.1.192-V1a至V2b统一打包真机验证报告` |
| **0.1.193** | 12-15 03:36 | V3 隐私三栏/动效三档/双态 + V4 Task 会话复用+step 表 | `75a69aab` | `...0.1.193-V3V4打包真机验证报告` |
| **0.1.194** | 12-15 04:12 | V5a 跨源搜索合流（历史/书签/文献 + AI 内部） | `3c38eb40` | `...0.1.194-V5a打包真机验证报告` |
| **0.1.195** | 12-15 13:15 | V5b 顶栏研究/任务入口 + 本地优先搜索 + V5c 侧栏三态/多页对比 + V5d 工作区聚合五桶 | `f98bedbc` | 见 `MiniBrowser-首页方案落地判定-20261215.md` §7.7–7.11 |

> **给接手者的提示**：`release/` 目录只保留最近 3 个版本（193/194/195），182–190 的安装包已在历史构建归档中；如需回滚旧版用 `npm run rollback -- --to <版本>`。
> **版本命名坑**：V5a 这个名字被用了两次——194 的「跨源搜索合流」和 195 记录里的「首页本地搜索优先」。看文档时要以版本号 + 内容为准，别只认 V 编号。

---

## 三、按功能线归类变更

### A. 主题与视觉（183 / 186 / 190）
- **整页主题导航**：25 套整页主题（AURORA + 8 套 SKIN8 + 6 套二次元 + 10 套 UI10）头部注入三按钮；点击先 `applySkin('default')` 退出整页皮肤再切视图。
- **按键位置恒定（L9）**：`.skin-seg` 从 flex-wrap 改为全主题统一 2 列固定 grid；滚动条宽归一 9px、抽屉边框归一 1px——代价是这两项不再随主题自定义。
- **文字溢出修复**：6 枚胶囊按语义属性定宽 `68/60/72/62/133/62` + nowrap/ellipsis，替换按 `nth-child` 写死的旧宽度；真机 9 套 ×6 按钮零溢出。

### B. 窗口控制（L10，188）
- 右上三键从 Electron 原生 caption controls 改为**标签栏自绘**：关闭键三态（默认/hover `--danger` 红底/pressed）、精细 SVG、焦点环；最大化图标随状态切换。
- 新增域模块 `electron/window/controls.mjs`（零 electron import、依赖注入、assertTrustedSender）+ IPC `window:control` / `window:state`；main.mjs 仅 +2 行，行数预算 87→85。
- **已知边界**：未做关闭前"未保存内容"守卫（C 档）；WCO 关闭后抽屉 z=40 曾盖住自绘键，已用 `--winctl-safe-w:140px` 让位 + z-index 60 修复。

### C. AI 读取与驾驶模式（184）
- P0：`page.mjs` 助手 v1→v2，递归同源 iframe（深度6/帧24），帧内 ref `f1:2` 字符串路由；`vision.mjs` 命中 iframe 下钻 `elementFromPoint`。
- P1：`wait` 加 `until:{nodes,text,selector,stable,networkIdle}` 条件等待 + 轻量指纹稳定性判定 + 结构化超时（`ready` 字段，`ok:true` 不等于就绪）。
- 同批清零 4 项历史红灯（决策文档 ENOENT 恢复、opacity 断言重排、cli 目录精简、ui:tokens 主题域豁免）。

### D. 主页与任务流（192 / 193 / 194）
- **V1a**：`intentParseConfig()` + 签名缓存、`detectIntent()` 五键最高分、学术角标前置。
- **V1b**：提交按意图分流——问答/任务→AI 侧栏预填 `aiChatInput`（**不自动发送，sentCount=0 不烧 token**）；placeholder 改写；brandSet 从最近 40 条访问派生。
- **V2a**：最近工作卡三源合流（history/会话/定时任务）取 6 条、60s 缓存、只 patch 容器不重建骨架（不进 startPageSig）。
- **V2b**：页面五态标签（reading/summarized/cited/archived/unread）、历史状态筛选、自动分组建议（同域名≥5 真建组 + 24h 抑制）。
- **V3**：隐私面板三栏静态说明 + `<details>` 数据流向（零 fetch）；动效三档 full/lite/off；品牌/效率双态 brand/focus；两者不进 startPageSig。
- **V4**：Task 复用会话 + `task_steps` 表（`conv-store.mjs` 加 `kind` 与 `createTask/setKind/saveSteps/listSteps/updateStep`），3 个 IPC；main.mjs 零改动；未做任务列表 UI（V4b）。
- **V5a（194）**：跨源搜索合流——输入后同一面板出「网页→文献→AI内部」，历史/书签零 IPC 直筛、文献复用 `library:list`、AI 复用 `aichat:search`；450ms 超时降级空态无 toast；**笔记明确 deferred，对外口径「3/4 + AI 内部复用」，不宣称 4/4**。

### E. 资产中心（185，S1–S3）
- `electron/aichat/assets.mjs` 只读投影（三源合流、有界 600、无正文/路径/令牌）+ `aichat:asset-list` IPC。
- UI：账号面板「我的内容」入口 + 二维筛选资产库 + 对话左侧栏常驻工具架（4 妙招 + 4 能力入口 + 用量卡）+ 本地收藏置顶（localStorage，纯渲染层）。
- 三阶段均静态/行为门禁覆盖；面板内部按钮的真机点击未算通过（并行会话抢占，见日志 12-14 第 17–19 行）。

### F. V5 全家桶（195，最新）
- **V5b 一级入口**：模式条旁加 `.start__jump` 两条跳转入口「研究 / 任务」，`data-start-jump` → `openDrawer(scholar|manager)`，**不动三态、无第四视图**（绕开 R6）；最近工作卡加 `metaLine()` 归属标签（对话·项目群·工作区 / 定时任务·插件，14 字截断，复用 `rr-u` 零新 DOM）。
- **本地优先搜索**：`#lbLocal` 容器挂搜索台下（静态标记，不进 startPageSig）；180ms 防抖、≥2 字、层1 书签3+历史3（零 IPC）→ 层2 会话2+文献2（既有通道，`.catch` 兜底），序号丢弃过期、总量上限 9；**笔记不做**。
- **V5c 侧栏三态**：collapsed / preview / work 三态写在**独立属性 `data-ai-side`**（关键：不能复用 `data-ai-state`，它已被动效 idle/thinking/streaming 占用、21 处 CSS 依赖）；头部 ◫ 切态、`#aiCompare`「对比两页」chip（≥2 页取前 3 条标题+地址拼提问，复用 `aiChatSendCurrent`）。预览态仅隐藏 `.ai-log`/`.ai-context-line`，输入区不动、不重建 DOM。
- **V5d 工作区聚合**：AI 工作区从 chat/groups 扩为三视图，新增 `#aiWsHost` 只读五桶（标签组/资料/笔记/任务/输出），三路独立 catch、按桶记失败、序号丢弃过期回包；顺手修掉 `.ai-shell` 自带 `data-ai-workspace` 被裸选择器误选导致"点主区就重跑视图"的既有隐患（选择器限定为 `.ai-workspace-tab`）。
- 195 包内已验证接线：`data-start-jump`×3、`ai-ws-host`×4、`setAiWorkspaceView`×8、`data-ai-side`×4、`aiCompare`×1、`localSearchRows`×3。

---

## 四、质量体系演进

| 指标 | 0.1.182 基线 | 0.1.195 现状 |
|---|---|---|
| `verify:all:fast` | 66/70（4 项红灯） | **86/86 ALL_GREEN**（交接时实测 174.6s） |
| 包清单一致性 | 230/230 | 240/240 |
| main.mjs 行数 | 6070（预算 87） | 6075（预算 85，上限 6157 不变） |
| 新增门禁脚本 | — | `l9-ui` / `l10-ui` / `assets` / `toolrail` / `intent-preview` / `recent-work` / `page-status` / `v3-ui` / `task-model` / `v5a-search` / `v5a-ui` / `local-first` / `ai-side` / `workspace-view` |
| 真机验证 | 无 | 192/193/194/195 均 `/S` 安装 + 主窗口启动 + DOM/行为回读 |

---

## 五、当前状态（交接快照，13:20 核对）

- **版本**：0.1.195 已打包、已静默安装、已启动；源码 ↔ 安装态 `app.js`/`app.css`/`index.html`/`main.mjs`/`preload.cjs`/`version-meta.json` SHA-256 全 SAME（`package.json` DIFF 属打包期烘版本、源码还原的预期行为）。
- **Git（关键）**：`main...origin/main [ahead 6]` —— **6 个提交未推送**，且 **195 的源码改动尚未提交**：
  - 已提交到 194：`af325f8` V1b–V4 → `96e158e`/`65f4ae0` 0.1.193 → `c380d2c` V5a → `0c00a48`/`cc5fc66` 0.1.194
  - **未提交（195 内容）**：`M app.js` / `app.css` / `package.json` / `scripts/verify-all.mjs` / `scripts/check-recent-work.mjs` / `electron/version-meta.json` / `electron/reputation/blocklist.json` / 判定文档；**未跟踪新文件** `scripts/check-{ai-side,local-first,workspace-view}.mjs`
  - 接手第一动作应是把这些 add + commit（含 version-meta.json），再 push；否则源码停在 194、`update:check` 会漂移。
- **工作区未入库目录**：`MiniBrowser-29Themes-0.1.180/`（绿色版）、`tmp/`（会话临时），非源码。

---

## 六、交接须知 / 高频坑

1. **打包三坑（每次必踩）**：`build:engine` 的 rmSync、`win-unpacked` 的 EXDEV 跨盘与 locales 批量删除 → 打包前先**同盘** `mv` 归档 `engine/` 与 `release/win-unpacked/` 到 D 盘（零删除），engine 不存在时再跑 `build:engine`，最后 `node scripts/build.mjs`。归档目录形如 `D:/engine-backup-pre*`，可回滚。
2. **Windows 临时环境坑**：本自动化会话残留 `ELECTRON_RUN_AS_NODE`，启动 exe 会被当 Node 跑；需 `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS ...exe`。用户正常双击不受影响。
3. **`new Function` 沙箱坑**：`app.js` 里新增对主进程/其他模块的调用必须加 `typeof` 守卫，否则抠函数单测 ReferenceError（V2b/V4 均踩过）。
4. **真机探针隔离**：起始页 DOM 探针必须传独立 `--user-data-dir`，否则残留标签让起始页 hidden、探针全读空。
5. **属性命名空间坑（V5c 新增）**：`data-ai-state` = 动效状态、`data-ai-side` = 侧栏三态、`data-ai-workspace` = 视图，三者不可混用；裸 `[data-ai-workspace]` 选择器会误选 `.ai-shell`。
6. **签名守卫**：新增工具/菜单项须同步 selftest 菜单计数与相关门禁断言；改某功能前先看对应 `scripts/check-*.mjs`。
7. **学术诚信红线**：知网伴随只读用户已打开页，不抓站/绕反爬/下付费 PDF；AI 驾驶模式不能自动接管真机桥接，需人点🤖开启。

---

## 七、边界与未验证（务必如实交接）

- **未提交未推送**：195 全部源码改动在工作区未 commit；6 个历史 commit 也未 push。
- **未做真人验收**：L10 关闭前无未保存守卫；V4 只有数据模型无任务列表 UI；S1–S3 面板按钮、V5b–V5d 内部交互只有静态门禁 + 真机 DOM 回读，无真人逐项点验。
- **V5 各项边界**：V5a 跨源固定顺序不混排（混排须补 `eval:search:gate`）、文献仅标题级、笔记 deferred；本地搜索仅标题/URL 子串匹配；V5c 对比只拿标题+地址（正文仅当前页）、最多前 3 页、回答中不打断；V5d 每桶上限 3 行无分页、聚合只在切视图时读一次需手动 ↻。
- **未签名**：全部 NSIS 包未签名，本机自用；商店上架走 MSIX（用户 12-03 已定选 Microsoft Store），待提供 Partner Center 应用身份后改 store.yml 重打。

---

## 八、下一步排期与建议

V5 路线（源自 `MiniBrowser-首页方案落地判定-20261215.md` §7）已全部落地：

| 版本 | 内容 | 状态 |
|---|---|---|
| V5a | 跨源搜索合流 + 本地优先搜索 | ✅ 已落地（194 / 195） |
| V5b | 顶栏研究/任务入口 + 归属标签 | ✅ 已落地（195） |
| V5c | 侧栏三态 + 多页对比 | ✅ 已落地（195） |
| V5d | 工作区聚合视图（只读五桶） | ✅ 已落地（195） |

**接手第一件事**：`git add`（含 3 个新 check 脚本与 version-meta.json）→ `git commit` → `git push` 同步 195，避免 update:check 漂移。之后若要动 `queryParser` 评分排序，必须补跑夜测 `npm run eval:search`（不在 fast 档内）。
