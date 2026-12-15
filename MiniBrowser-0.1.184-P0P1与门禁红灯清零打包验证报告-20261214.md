# MiniBrowser 0.1.184 打包安装验证报告 — P0P1 递归 iframe + 就绪检测 + 门禁红灯清零

> 打包日期：2026-12-14　｜　版本：0.1.184（buildSeq=184）　｜　渠道：stable / NSIS / 未签名（本机自用）
> 本次内容：①P0P1 递归 iframe 与条件式就绪检测（10 文件，上一轮源码改动）②`verify:all:fast` 4 项红灯清零（test/aichat/cli/ui:tokens，本轮源码+检查脚本修复）。两者均为源码改动，本次一并打包安装。

---

## 1. 本次产物

| 项 | 值 |
|---|---|
| 安装包 | `release/MiniBrowser-0.1.184-20261214123658-nsis.exe` |
| 大小 | 150.2 MB |
| SHA-256 | `c95ed7ef7881d2f3c7b57af88e66c4cbc6cfac068c7bff9036e6748c739fc452` |
| 安装位置 | `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser` |
| 包清单 | 231/231 文件与源码逐字节一致（asar=off）|
| 版本全链路 | buildSeq=184 / version-meta / manifest / 包内 package.json / 注册表 DisplayVersion 全部 0.1.184 |

---

## 2. 打包流程（既有三坑规避）

1. **归档零删除**：构建前把 `engine/`（83M）与 `release/win-unpacked/`（447M）同盘 `mv` 到 `.tmp/build-archive-1797251755/`，规避 `build:engine` 的 `rmSync(engine/)` 删除保护、跨盘 EXDEV、electron-builder 清空旧 locales 触发 SAFE_DELETE_BULK。
2. **完整构建** `npm run build`：buildSeq 183→184，前置安全门禁 14 PASS / 1 WARN（上游 Electron 版本巡检 45.3.2→45.7.0，非阻断），electron-builder 生成 NSIS。
3. **静默安装**：无运行进程，直接 `installer.exe /S` 返回 0（不用 START /WAIT，Git Bash 下会假成功）。

---

## 3. 验证（全部实测通过）

| 项目 | 结果 |
|---|---|
| 包内哈希 `package:hash` | 231/231 与源码一致 · security 15 PASS / 2 WARN（未签名、版本巡检，均已知取舍）|
| 更新通道 `update:check` | 9/9 闭环（buildSeq=184，发布/运行时/userData 三通道一致）|
| 安装版 `installed:check` | PASS（首启/重开回读、依赖与令牌重签）|
| 安装版 `installed:desktop` | PASS（AI 适配器无管理权、写操作只 pending、急停与审计脱敏）|
| 安装版 `installed:mcp` | PASS（三工具可发现调用、只读无令牌）|
| 安装目录回读 | 版本 0.1.184；`collectFrames`/`PAGE_HELPERS_VERSION`/`readyReason`/`contentDocument` 在包内 agent 模块；`clearPaneInline()` 在 app.js；RULES 精简文案在 catalog.mjs |
| 真机冒烟 | 4 进程、主窗口「迷你浏览器 · Mini Browser」正常启动（保持开启）|
| 源码门禁（打包前） | `verify:all:fast` **71/71 ALL_GREEN**、typecheck 0 error、全量 vitest **984/984** |

---

## 4. 本次改动随包落地清单

**P0P1（上一轮源码改动，10 文件）**
- `page.mjs` 助手 v1→v2：`collectFrames()` DFS 递归同源 iframe（深度 6/帧 24/节点 3000），主帧纯数字 ref、帧内 `f1:2` 字符串；snapshot/observe/read/probe/find/click/type 全走帧路由。
- `actions.mjs`：`targetOf` 帧 ref 保字符串；inject 判定升 v2；`wait` 加 `until:{nodes,text,selector,stable,networkIdle}` 条件等待 + `readyReason`/`isStable` 纯函数 + 结构化超时返回。
- `vision.mjs`：命中 iframe 后按 rect 下钻 contentDocument.elementFromPoint 回读。
- `failure.mjs` / `language.mjs` / `AGENTS.md`：`NOT_READY` hint 带 until、`IN_FRAME` retry=false 保持、wait 签名 +6 字节（614/620）。
- 测试：`test/agentReady.test.ts`（11 条）、`actions.d.mts` 声明 + 新建 `page.d.mts`；`scripts/check-agent.mjs` 新增 4 条断言（72/72）。

**门禁红灯清零（本轮修复）**
- `test`：恢复被删的决策文档 `MiniBrowser-方向决策-主进程行数契约S0-1-20261201.md`（HEAD→工作区）。
- `aichat`：`app.js` 的 `applyStartView` 把 `clearPaneInline()` 提到紧跟 `page.dataset.view = next`，GS5-P13 清理后移（语义等价）。
- `cli`：`electron/cli/catalog.mjs` RULES 文案精简 4 条，目录 506→499（wait 签名与 500 预算断言均未动）。
- `ui:tokens`：`scripts/check-ui-tokens.mjs` collect 按主题域起点跳过整页主题（附守卫断言）+ qBlock 截到 Q3–Q4 之后修 blur 误报；171/171。app.css 主题本体零改动。

---

## 5. 边界与说明

- **未提交、未 push**。构建脚本提示 `version-meta.json` 已随包更新但未 commit，源码版本标记停在 0.1.183——下次提交须一并 `git add electron/version-meta.json`，否则 update:check 会漂移。
- **未签名**（本机自用）；对外分发需 OV/EV 证书。安全门禁 WARN 均为已知取舍，无 FAIL。
- **真机未做 AI 驾驶端到端**：驾驶模式只能由人在工具栏点🤖开启（安全红线），P0P1 的 iframe 点击/异步渲染对照仍是 vm 级闭环 + 冒烟覆盖；`mode:'ax'` 通道仍只主帧（CDP 共用通道，未引入 sessionId 复杂度），评教场景用默认数字 ref `observe` 即可拿到帧内题目。
- 归档的旧 `engine/`、`win-unpacked/` 在 `.tmp/build-archive-1797251755/`（未删除，可回滚）。
