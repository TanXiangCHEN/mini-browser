# Mini Browser Task 1–6 交付说明

日期：2026-12-16

## 交付结论

| 交付形态 | 版本 | 已包含任务 |
| --- | --- | --- |
| 当前已安装 R3 安装版 | `0.1.207` | Task 1–5；Task 6 仅包含在源码，不在该安装包内 |
| 当前工作树源码 | `0.1.207` 基线 + 未打包改动 | Task 1–6 源码实现 |
| R3 UI 真相源 | `output/MBX-融合版-R3-207` | Task 1–5；待合并 Task 6 |

**如果交付要求是“一个安装包同时包含 Task 1–6”，现有 `0.1.207` 安装包不满足。**必须先按 R3 流程把 Task 6 合并到 R3-207 基线，再构建下一版本并重新做安装态验收。

## Task 1：质量门禁恢复

完成内容：

- 补齐 `app.js` 运行的浏览器全局：`SpeechSynthesisUtterance`、`MediaRecorder`、`Path2D`。
- 为 `site/**/*.js`、根目录 Node `.mjs` 建立独立的 ESLint 运行环境。
- 隔离 `.workbuddy*`、`tmp`、历史主题快照、归档目录等非源码目录。
- 修复动画脚本中的重复 `var` 声明和格式敏感门禁。
- 格式化核心 UI 文件并修复因 Prettier 换行导致的静态文本匹配失败。

结果：

- `npm run lint`：0 error。
- 核心文件 Prettier：通过。
- 全仓 `format:check` 仍会报告 206 个既有未格式化文件，未在本任务中做全仓格式化。

## Task 2：源码与安装包一致性

完成内容：

- 重新构建并安装发布包。
- 使用包清单逐文件核对源码与产物。
- 形成后续 R3 出包必须遵循的备份、换入、校验、构建、按字节还原流程。

结果：

- 首次交付版本为 `0.1.204`，240/240 文件一致。
- 后续 R3 交付升级为 `0.1.207`，244/244 文件一致。

## Task 3：跨源搜索本地结果先出

完成内容：

- 修复 AI 跨源搜索先等待远程 `Promise.all`、本地结果被阻塞的问题。
- 历史/书签先同步绘制，文献和 AI 结果返回后仅做合并更新。
- 保留 `aiSearchSeq` 过期响应丢弃。
- 增加远程 IPC 挂起时的真实 Electron 测试。

证据：

- 本地结果在远程接口未返回时可见。
- 远程恢复后结果正确合并。
- V5a UI 包含该场景并通过。

## Task 4：统一本地搜索模型

新增：

- `app/search-model.cjs`
- `test/searchModel.test.ts`

完成内容：

- 首页搜索与 AI 跨源搜索共用历史/书签索引。
- 标题、URL、域名在索引构建时归一化。
- 历史或书签变化时显式失效索引。
- 支持多词 AND、标题命中优先、书签优先、URL 去重、单源限额。
- 桌面与 Web 模式均加载该模块。

性能：

| 指标 | 结果 |
| --- | ---: |
| 5000 条历史建索引 | 3.822ms |
| 查询 P50 | 0.118ms |
| 查询 P95 | 0.156ms |
| 查询 P99 | 0.228ms |

状态：已进入 `0.1.207` 安装版，安装版 V5a 真机测试通过。

## Task 5：首次渲染层拆分

新增：

- `app/workspace-model.cjs`
- `app/ai-side-model.cjs`
- `app/ai-ui-controller.cjs`
- `scripts/app-line-budget.mjs`

完成内容：

- 工作区五桶数据投影、失败矩阵、总量统计迁出 `app.js`。
- AI 侧栏三态和多页对比输入迁出 `app.js`。
- AI 侧栏/工作区 DOM 交互进入独立控制器。
- `app.js` 从 29816 行降至 29496 行，减少 320 行。
- 建立 `app.js` 行数棘轮预算。

状态：已合并到 R3-207，随 `0.1.207` 打包安装。

## Task 6：启动路径与 29 套主题按需加载

新增：

- `app/skins/registry.cjs`
- `app/skin-loader.cjs`
- `app/skins/aurora-page.cjs`
- `app/skins/skin8.cjs`
- `app/skins/skin6.cjs`
- `app/skins/ui10.cjs`
- `themes/palette.css`
- `themes/aurora-page.css`
- `themes/skin8.css`
- `themes/skin6.css`
- `themes/ui10.css`
- `test/skinRegistry.test.ts`
- `scripts/check-skins.mjs`

完成内容：

- 29 套主题按 3/1/8/6/10 分组按需加载。
- 默认启动不创建隐藏主题页面，也不加载主题 CSS。
- 主题切换先加载资源，成功后再写 `data-skin`；失败保留原主题。
- `liquid-start.js` 从同步首屏脚本改为浏览首帧后加载。
- 主题专属 CSS 从 `app.css` 拆分到 `themes/`。
- `app.css` 从 657974 字节降至 414563 字节。
- `app.js` 最终降至 28432 行。

性能：

| 指标 | 改造前 | 改造后 |
| --- | ---: | ---: |
| 启动 P50 | 586ms | 500ms |
| 启动 P95 | 595ms | 532ms |
| App JS | 29496 行 | 28432 行 |
| 核心 CSS | 657974 字节 | 414563 字节 |

启动 P50 下降 14.7%。

验证：

- 29 套主题真实 Electron 切换：13/13 ALL PASS。
- 字形动画真机：31/31 通过。
- `npm test`：通过。
- `npm run verify:all:fast`：88/88 ALL GREEN。
- `npm run app:check`：通过。

**边界：Task 6 尚未进入安装版。** `0.1.207` 安装包仍是合并 Task 6 之前的 R3 UI。

## 已安装包信息

- 安装包：`release/MiniBrowser-0.1.207-20261216005440-nsis.exe`
- SHA-256：`1e159f78ec8b02bfaf434942f930b0d06c5fd7e019671fc8682ba00e29e956e1`
- 安装路径：`C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser`
- 包含 Task 1–5 的交付成果，不包含 Task 6 的按需主题改造。

## 交付前剩余事项

1. 将 Task 6 的模块、主题 CSS、`index.html`、`electron-builder.yml` 和门禁改动合并到 R3-207 基线。
2. 生成新的 R3 真相源目录，例如 `output/MBX-融合版-R3-208`。
3. 按 R3 流程备份原生 `app.js/app.css`，换入 R3 文件，运行 marker、`node --check`、UI 真机和门禁。
4. 构建新安装包，验证包清单、安装版 29 主题切换和启动 P50/P95。
5. 构建后按字节还原根目录原生文件。
6. 未经要求不提交或推送；当前工作树仍有大量未提交改动。

## 后续进展（同一天更新）

上文的版本口径停留在 Task 1–6 / `0.1.207`。此后 Task 0 已完成（R3-208 + 安装包推进到
`0.1.209`），Task 7–10 已在源码与 R3-208 真相源落地并通过自动化门禁；
Task 11 的真人验收、最终出包与回滚演练尚未执行。

**最终状态、完整功能/性能矩阵、已知限制与回滚方式以
`docs/MiniBrowser-最终交付说明与验收报告-20261216.md` 为准。**
本文件保留为 Task 1–6 的历史交付记录，不再更新版本数字。
