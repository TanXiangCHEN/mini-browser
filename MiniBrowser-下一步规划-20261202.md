# MiniBrowser 下一步规划（0.1.112 发布后）

- 日期：2026-12-02
- 基线：源码 + 安装版 **0.1.112** / buildSeq=112 / HEAD `8a8dc77` / `electron/main.mjs` **6057 行**（上限 6157，余 100）
- 方式：只读核对（代码接线点、门禁断言、旧盘点文档、规划台账、git 状态），**未改一行代码、未执行任何写操作**
- 口径纪律：**源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收**。旧盘点写于 0.1.104，本轮按当前 0.1.112 代码事实重新判定，避免重复建设。

---

## 0. 结论先行

0.1.112 已把学术工作台主线（S0–S7）+ 知网伴随三态（P0–P3）全部收口并实装。下一步**不存在能力空白**，缺口集中在三类：

| 类别 | 项数 | 典型项 | 性质 |
|---|---|---|---|
| A. 发布卫生 | 2 | 33 提交未推送、本地自签名仅内测有效 | 风险/合规，AI 可代做一半 |
| B. 已实现但用户摸不到（死 API / 未接线） | 5 | 引文四格式、元数据编辑、引用复核、PDF 失效、全局轨迹 | 成本低、确定性强、不外发面 |
| C. 需真人/需用户提供 | 3 | 人工抽检 20 题、同步后端 URL+token、图标定稿 | AI 不能代做，阻塞项 |

**一句话判断**：现在最该做的是**发布卫生（推代码）+ 死 API 接线收口**；真三态 tab 是可选形态锦上添花，人工抽检与后端凭据必须真人介入。

---

## 1. 现状盘点：旧盘点的哪些项已经闭环（不要重做）

对 `MiniBrowser-学术工作台未实现盘点与完善规划-20261201.md`（0.1.104 基线）逐项复核当前代码：

| 旧编号 | 旧状态 | 0.1.112 实际 | 证据 |
|---|---|---|---|
| A1 划词识别 | 死 API | **已接线** | `app.js:623-625` 调 `scholarCardFromText` |
| B 审计/回滚 | 死 API | **已接线** | `scholarAudit` 4 处、`scholarRollback` 3 处 |
| B 交付物版本 | 死 API | **已接线** | `wbArtifactVersion(s)` 5/1 处 |
| B 轨迹校验/修正 | 死 API | **已接线** | `wbTraceVerify` 3、`wbTraceCorrect` 1 处 |
| C1 检索摘要 | 无摘要 | **已显示** | `app.js:6394-6425` `.sw-abstract` 截断 260 字 |
| C 重复检测/合并 | 死 API | **已接线** | `libraryDuplicates`/`libraryMerge` 各 1 处 |
| — 知网伴随 | 未规划 | **P0-P3 全完成** | `a82f277`/`c1c217d`/`5eebcb8`/`d42959d` |
| 签名 | 待拍板 | **已决策 A（不签名）** | `签名决策-待确认.md` 顶部状态 |

**结论**：旧盘点 P0 层的一大半已在后续提交中自然闭环，无需重开。剩余真缺口见下节。

---

## 2. 仍存在的真缺口（0.1.112 代码事实）

### B 类｜死 API（preload 暴露但 app.js 零调用，或能力已备未接 UI）

| 项 | 证据 | 价值 | 成本 |
|---|---|---|---|
| **A6 引文四格式** | `cite.mjs` 导出 `formatApa/formatGbt7714/formatCitation/CITE_STYLES`，全仓零引用；卡片「复制引文」仍是 `app.js:4114-4119` 手拼一行 | 中文场景刚需 GB/T 7714；可对照 Zotero/EndNote | 低（纯函数已就绪，只接线） |
| **元数据编辑** | `libraryUpdate` preload 有，app.js **0 调用** | 馆藏改标题/作者/年份 | 低 |
| **引用复核** | `scholarPaperCiteCheck` preload 有，app.js **0 调用** | 问答回答逐条验锚点 | 低 |
| **PDF 失效重抽** | `scholarPaperInvalidate` preload 有，app.js **0 调用** | 换 PDF 后重抽文本 | 低 |
| **全局轨迹清单** | `wbTraceList` preload 有，app.js **0 调用** | 跨交付物看轨迹 | 低 |

### A 类｜发布卫生

| 项 | 证据 | 风险 |
|---|---|---|
| **33 提交未推送** | `git rev-list --count origin/main..HEAD` = 33；remote = `github.com/TanXiangCHEN/mini-browser.git` | 单点丢失；毕设代码无远程备份 |
| **签名** | 已决策 A（不签名），`package:hash` 2 个 WARN 为预期状态 | 无需动作，仅需对外分发时重新评估 |

### C 类｜需真人 / 需用户提供

| 项 | 证据 | 阻塞者 |
|---|---|---|
| **人工抽检 20 题** | `check-scholar-cite.mjs:60` 如实输出 `UNTESTED（0/20，门槛 ≥90%）` | 真人跨 ≥5 领域读论文问答逐题打分，AI 不代做 |
| **同步/崩溃后端 URL+token** | P3 默认 offline，sync 后端未接 | 用户提供 |
| **图标定稿** | 源图 `build/ai-icon/icon-desktop-source.png`，未定稿 | 用户拍板 |

### 可选｜真三态 tab（起始页第三 tab）

- 规划定位：`知网伴随与全屏主页规划` P3 可选项，需改 `applyStartView()` + `aichat:check` 的 ≥1800 字符断言 + 迁移 `START_VIEW_KEY` 归一逻辑
- 代价：动起始页门禁，需单独提交、单独真机验收（browse→ai→workbench→browse 内联 opacity 清空）
- 收益：三态从「overlay + 侧栏 + 抽屉」升为起始页并列的第三模式，形态更完整

---

## 3. 优先级路线（建议顺序）

### P0｜发布卫生（先做，AI 可代做）

1. **推 33 提交到 origin/main**
   - 常规 `git push` 在 `github.com:443` 常不通；已有 `推送到GitHub-无需代理.md` + 记忆里的 Git Database API 逐 blob/tree/commit 重建同 SHA 再 PATCH ref 的兜底方案
   - 验收：`git rev-list --count origin/main..HEAD` = 0，远端 HEAD = `8a8dc77`
   - **写操作，需你明确授权后才执行**（遵循你的协作边界：不擅自推送）

### P1｜死 API 接线收口（一轮做完，纯渲染层）

2. **引文四格式接线**：卡片/馆藏/问答加格式选择，复制引文走 `formatCitation(record, style)`；导出扩 `apa`/`gbt7714`
   - 落点：`app.js` 卡片 onSubmit、`electron/scholar/export.mjs` `EXPORT_FORMATS`、`scripts/check-scholar.mjs` 加四格式快照断言
   - 验收：四格式逐字段快照比对；不外发面扩大；ui:tokens + check-scholar + verify 全绿
3. **其余四个死 API 接线**：元数据编辑、引用复核、PDF 失效、全局轨迹
   - 落点：对应面板加按钮 + 确认闸（写操作走既有 confirmId 严格相等）；复用既有 preload API，零新增 IPC
   - 验收：五个 API 在 app.js 调用数 ≥1；死 API 静态断言纳入 `check-scholar`

### P2｜形态完整（可选，独立提交）

4. **真三态 tab**：起始页 `.start__modeswitch` 加第三 tab「工作台」
   - 必须与 `aichat:check` 断言同批更新，单独真机验收四态切换内联 opacity 清空
   - 风险中等：动起始页门禁；建议在 P1 稳定后再做

### P3｜真人与外部依赖（阻塞项，需你排期）

5. **人工抽检 20 题**：跨 ≥5 领域，读论文问答逐题打分，≥90% 才把 `check-scholar-cite.mjs` 的 UNTESTED 置为完成
6. **同步/崩溃后端 URL+token**：给出后接 P3 sync 默认 offline 通道
7. **图标定稿**：确认 `icon-desktop-source.png` 是否作为最终交付图标

---

## 4. 需要你拍板的三件事

1. **P0 推送是否现在做？** 这是唯一的外部写操作，需你授权。若做，先只读 `git ls-remote` 确认链路，再推送。
2. **P1 收口范围**：建议一次做完「引文四格式 + 四个死 API」（一轮提交），还是只做引文格式？
3. **P2 真三态 tab 要不要？** 要做就排在 P1 之后单独提交；不做则三态维持现状（已打包 0.1.112）。

---

## 5. 明确不做（边界）

- **不抓知网/不绕反爬/不下付费 PDF**：知网伴随只读用户已打开那一页，`enrich=false` 硬编码零外发
- **不接 OA 自动下载**（S3-4 策略取舍）
- **不做 PDF 扫描版 OCR / 原貌渲染**（S4-0 已定只做文本层）
- **不改 `applyStartView` 除非做 P2 真三态**；改则须同步门禁断言
- **不压缩注释、不新增主进程行数**：main 6057 / 上限 6157，新逻辑拆域模块

---

## 6. 验收口径（通用）

每阶段完成后跑：`check-scholar` 77、`check-workbench` 103、`aichat:check` 75、`ui:tokens` 49、`perf` 17、`app:check` PASS、`verify:all:fast` 56/56、ESLint 0 error、main 行数 ≤6157。
涉及外发的改动必须过隐私三负例；涉及写操作必须走 confirmId 严格相等 + assertTrustedSender。
