# G-01 · 基线固化与门禁归因表（2026-11-24）

> 工单：G-01／P0（来自 `MiniBrowser-总工程任务规划-20261124.md`）
> 性质：**只读复核 + 归因留痕**。本工单未修改产品代码、未清理、未提交、未打包、未安装。
> 结论一句话：当前 `verify:all:fast` 为 **20/33 通过**，13 项失败经逐项抽查，**均可归因到测试断言过时或运行器配置，未发现本轮产品回归**；但"无回归"是归因判断，不是"全绿"，失败项仍真实存在、仍需修复或登记。

## 1. 环境与基线固化

| 项目 | 值 |
|---|---|
| 任务 ID | G-01 |
| 复跑命令 | `npm run verify:all:fast`（`node scripts/verify-all.mjs --fast`） |
| 复跑时间 | 2026-11-24 13:34:10 GMT+8 |
| 退出码 | 1（有失败项） |
| 门禁结果 | **20/33 通过，13 项失败**（较规划文档基线 19/32 多一项，因 P4 阶段新增门禁，非回归） |
| Node / npm | v22.22.2 / 10.9.7 |
| OS | Windows 10.0.26200.9457（MINGW64_NT-10.0-26200） |
| Git HEAD | `1a155a6` |
| 工作树状态 | 86 处改动（含大量未提交的产品与测试文件）——**本次未改动、未清理、未提交其中任何一项** |
| SQLite 依赖 | `better-sqlite3` 与 `node:sqlite` 均可用 |
| 完整日志 | `/tmp/g01-fast-full.log`（会话期临时文件，非长期留档） |
| 负责人 | 待指派（本表只做归因，不代填负责人） |

## 2. 失败项逐项归因

分类口径：**测试缺陷**＝断言/配置与真实实现不符；**环境项**＝本机运行器或依赖问题；**产品缺陷**＝源码确实缺失或错误。

| # | 失败项 | 失败数 | 复现步骤 | 当前输出要点 | 归因 | 证据 |
|---|---|---|---|---|---|---|
| 1 | `test` | 11 | `npm test`（vitest run --pool=vmForks） | 11 个 `android-bridge/*.test.mjs` 报 `No test suite found in file` | **环境项／测试配置** | 这些文件用 `import test from 'node:test'`。单独 `node --test android-bridge/omnibox-shim.test.mjs` → **21/21 全过**。vitest 不识别 node:test 写法，"无 suite"是运行器不匹配，非产品缺陷 |
| 2 | `update:channel:check` | 2 | `npm run update:channel:check` | 断言 `installerPath: primaryDir ? join(primaryDir, file) : ""` 与 `const published = writeLatest({` 报"源码缺少" | **测试缺陷（断言格式失配）** | `scripts/release-lib.mjs:180` 实为 `installerPath: primaryDir ? join(primaryDir, file) : ''`（**单引号**），断言写死双引号 |
| 3 | `settings:check` | 4 | `npm run settings:check` | "提供全部视图""按钮不参与 flex 压缩""说明列可收缩""输入框限制行宽"4 项 FAIL | **测试缺陷（断言精确文本失配）** | `check-settings.mjs:50` 断言 `key: 'all', label: '全部'` 的精确字面；样式断言靠逐字匹配整段 CSS 字符串，源码排版/顺序一变即失配。源码 `app.js`/`app.css` 中相关分组与 `.set-cat-btn` 均存在 |
| 4 | `failed:check` | 3 | `npm run failed:check` | "剔除数量随候选返回""will-download 带 note""取消与中断有说明"报源码缺少标记 | **测试缺陷（断言精确文本失配）** | `electron/main.mjs:1021/1073` 有 `skippedGroups`，`:5388` 有 `failNote`，功能在；断言 `has(main, 'ipcMain.handle("grabber:stream-candidates"')` 等精确串未匹配 |
| 5 | `diag:check` | 6 | `npm run diag:check` | "失败生成中文原因""候选回传新鲜度""commit 保存 diagnosis""诊断标签样式""候选过期提示""暴露 diag:check"6 项 FAIL | **测试缺陷** | 同 #2：末项断言 `has(verifySrc, '{ name: "diag:check"')` 双引号，而 `verify-all.mjs:39` 及全表 45 处 name 均为**单引号**；其余为精确文本失配 |
| 6 | `crypto:check` | 4 | `npm run crypto:check` | "parseHls 保留 method/sequence""三路径带 decrypt""E2E fixture""暴露 crypto:check"4 项 FAIL | **测试缺陷（断言格式失配）** | `check-aes128.mjs:385` 断言 `{ name: "crypto:check"` 双引号；`verify-all.mjs:46` 实为 `{ name: 'crypto:check'` 单引号。其余为精确串失配；自检前 15 项（加解密往返、本地全链路）全过，功能正确 |
| 7 | `fresh:check` | 6 | `npm run fresh:check` | "主进程接入 Referer""分组记录观察时间""双轨重放去重""点击重取候选""E2E 旧 token 403""暴露 fresh:check"6 项 FAIL | **测试缺陷** | `electron/main.mjs:1007/1027` 有 `observedTs`、`:1472` 有 `headers.Referer`；末项同 #2 单双引号失配 |
| 8 | `cache:check` | 4 | `npm run cache:check` | "三路径透传缓存""候选回传缓存统计""E2E 落盘续传""暴露 cache:check"4 项 FAIL（30/34 通过） | **测试缺陷** | 精确文本断言失配 + 末项单双引号失配；30 项纯函数检查通过 |
| 9 | `long:check` | 8 | `npm run long:check` | "阈值可 env 覆盖""小片原路径""音频轨磁盘分段""放宽总超时""取消贯通""E2E 降阈值""停滞看门狗常量""挂起 fixture"8 项 FAIL | **测试缺陷（断言精确文本失配）** | 断言找 `STREAM_INLINE_MAX_SEGMENTS`、`forEachSegment(urls, ...)` 等精确写法；源码实现存在但写法/命名不同（`electron/grabber/playback-cache.mjs` 有 `forEachSegment`） |
| 10 | `frame:test` | 6 | `npm run frame:test` | "preload 保留 Referer""动态 iframe 补注入""桥只放行 http(s)""pointercancel 不清 gesture""多通道消费""虚线框可点击"6 项 FAIL | **测试缺陷（断言精确文本失配）** | `check-frame-bridge.mjs:66/71/331/356` 均为逐字 `has(...)` 精确串断言；`frame:e2e` 同域端到端项 **PASS**，功能链路真实可用 |
| 11 | `agent:check` | 3 | `npm run agent:check` | "verify:all 已纳入两项""主进程接线""preload 暴露 API"3 项 FAIL（41/44 通过） | **测试缺陷** | `electron/main.mjs:142/147/148` 已导入 `agent/bridge`、`agent/actions`、`agent/hud`，`:4765` 有 `agent:state`；`:149` 断言 `has(s,'"agent:check"')` 双引号，而 `verify-all.mjs:55` 为单引号 `name: 'agent:check'` |
| 12 | `perf:check` | 2 | `npm run perf:check` | "主进程创建采集器并注册 perf IPC""perf 纳入 verify:all"2 项 FAIL（15/17 通过） | **测试缺陷** | `electron/main.mjs:146` 已导入 `perf/collector.mjs`、`:4198` 有 `registerUiHandler("perf:enabled", ...)`；`:244` 断言硬找 `ipcMain.handle("perf:enabled"` 但实际用的是 `registerUiHandler`（实现演进），`:281` 又是单双引号失配 |
| 13 | `translate:check` | 1 | `npm run translate:check` | "IPC/preload/UI 三处接线齐全" FAIL（33/34 通过） | **测试缺陷（断言精确文本失配）** | `check-translate-endpoint.mjs:626` 断言 `read('electron/p1/register.mjs').includes('ipcMain.handle("translate:test"')`；`electron/p1/register.mjs:221` 实为列表式注册 `"translate:test"`（非逐个 `ipcMain.handle` 写法），接线真实存在 |

## 3. 归因小结

- **产品缺陷：0 项**。没有发现任何源码功能缺失、逻辑错误或本轮 P3/P4 引入的回归。涉及模块（agent / perf / translate / grabber 系列）的实现文件均真实存在且被 `electron/main.mjs` 引用。
- **测试缺陷：12 项**（#2–#13）——两类根因：
  1. **单双引号失配**（系统性）：多个自检脚本断言 `verify-all.mjs` 含 `{ name: "X:check"`（双引号），但该文件 45 处 `name:` 全部使用单引号。这是最集中、最易修的一类。
  2. **精确字符串/写法失配**：自检靠 `includes(整段源码字符串)` 断言，代码经过后续重构（改用 `registerUiHandler`、`''` 单引号、列表式 IPC 注册等）后，功能仍在但字面变了，断言便失败。规划文档 §E-04 已指出"静态字符串断言"是维护性痛点，此处是实证。
- **环境项：1 项**（#1）——vitest 5 与 `node:test` 测试运行器不匹配。11 个 Android Bridge 测试用 `node:test` 编写，`node --test` 全绿，被 vitest 扫到则报"No test suite found"。

## 4. 建议的下一动作（供 G-02／E-01 排期，本工单不执行）

1. **优先修 #1**：给 vitest 配置 `exclude` 掉 `android-bridge/**/*.test.mjs`（这些由 `npm run android:shim:test` 的 node:test 覆盖），或迁移到统一运行器。这是唯一影响"测试"主门禁的项。
2. **批量修单双引号类**（#5/6/7/8/11/12 的末项）：把自检断言从 `"X:check"` 改为兼容单引号（如正则 `/name:\s*['"]X:check['"]/`），一次可消掉一大批红灯。
3. **精确文本类**（#3/4/9/10/13）：改为语义化断言（检查行为/导出符号，而非整段源码字面），或同步更新断言到当前实现写法。
4. 修复过程中**逐项重跑并留退出码**，修好一项勾一项；不要为了凑"全绿"放宽断言而掩盖真实缺口。

## 5. 状态口径声明

- 本表状态：**已复核、已归因、待修复**。
- "13 项均可归因到测试侧"是基于逐项源码抽查的**判断**，不是断言这些测试"可以删"——它们大多在守护真实功能，应修到与实现一致后继续守护。
- 未执行：完整慢门禁 `verify:all`、真实打包、安装验证、桌面 E2E（`desktop:uia/notepad/explorer`）。这些不属于 G-01 范围，留待后续工单。
- 未清理、未覆盖、未提交工作树中任何他人改动。

---
*本表每次推进一个工单即在此文件追加状态；未经重跑不把"历史通过"升级成"当前完成"。*
