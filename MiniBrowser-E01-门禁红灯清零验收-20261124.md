# E-01 · 门禁红灯清零验收（2026-11-24）

> 工单：E-01（清 13 项红灯，来自 G-01 归因表）
> 性质：**只修测试侧断言与运行器配置，不改产品代码**。未提交、未打包、未安装、未部署。
> 结论一句话：`verify:all:fast` **33/33**、`verify:all` **45/45** 全绿；13 项失败逐项修到与真实实现一致，无一项靠删除/跳过断言"变绿"。

## 1. 基线与目标

| 项目 | 修复前 | 修复后 |
|---|---|---|
| `verify:all:fast` | 20/33（13 FAIL） | **33/33** |
| `verify:all` | 32/45（13 FAIL） | **45/45** |
| `npm test` | vitest 扫到 11 个 `node:test` 文件，报 `No test suite found` | vitest 单元 + `node --test` 89/89 |
| Prettier（本次改动文件） | 10 个文件不合规 | 全部合规 |

G-01 已逐项确认 13 项均无产品缺陷：12 项是测试断言过时（单双引号、逐字源码串、实现演进为 `registerUiHandler`/列表式注册/多行排版），1 项是运行器不匹配。本工单按此结论修复，未改任何产品源码。

## 2. 逐项修复清单

| # | 门禁项 | 原失败数 | 根因 | 修复方式 |
|---|---|---|---|---|
| 1 | `test` | 11 | vitest 扫描 `node:test` 文件 | 新增 `vitest.config.mjs` 排除 `android-bridge/**`、`android-stage0/**`；`npm test` 增加第二阶段 `node --test` 真实执行这 11 个文件（89/89 通过） |
| 2 | `update:channel:check` | 2 | 断言写死双引号 / 单行写法 | 正则兼容单双引号与换行；核对 `writeLatest` 相对清单、稳定副本与隔离注入 |
| 3 | `settings:check` | 4 | CSS/对象逐字匹配 | 按「选择器 → 规则块 → 真实声明」核对 `flex-shrink`、`white-space`、`min-width`、`overflow-wrap`、`box-sizing`；「全部」视图按 `SETTINGS_ALL` 对象体核对 |
| 4 | `failed:check` | 3 | `ipcMain.handle` 写法演进、多行对象 | 兼容 `registerUiHandler`；从 `omnibox:download` failed 载荷块逐字段验 `phase/id/filename/path/state/note`；`failNote` 按定义块验取消/中断两路 |
| 5 | `diag:check` | 6 | 单行/引号失配（另有 1 项被短路掩盖） | 语义正则验取消文案、`ageSec/stale`、诊断落库、`.dl-diag` 样式、重取候选、verify 步骤；修好后多暴露并通过 1 项 |
| 6 | `crypto:check` | 4 | 字段排版 + `&&` 短路 | `method/sequence` 正则；decrypt 断言改为**按函数边界切片、分别计数长视频与小片数的视频/音频两条路径**（原断言首项短路导致"返回 false"无诊断）；密钥路由与 verify 步骤正则 |
| 7 | `fresh:check` | 6 | Referer 实现双通道化、对象换行 | 改为校验 `refererForChromium` + `nodeHeaders.Referer` 双通道、候选组 6 字段、去重 filter、`/rotate/` E2E、verify 步骤 |
| 8 | `cache:check` | 4 | 对象换行 + 引号 | 正则校验 `aesLabel/cache/cacheStats` 透传（含两条内存路径与长视频双轨各 2 次）、候选缓存统计字段、`/cache/` E2E、verify 步骤 |
| 9 | `long:check` | 8 | 常量/调用逐字匹配 + 短路 | 语义正则校验 `OMNIBOX_STREAM_INLINE_MAX` 默认 800、`forEachSegment` 两轨、超时钩子、signal/4 GiB 保护、E2E 降阈值、`STREAM_STALL_MS` 默认 120s 与 `/hls/hang.m3u8` fixture |
| 10 | `frame:test` | 6 | 引号/排版 + `indexOf` 失配 | Referer 传递、MutationObserver 识别 iframe、http(s) 双协议、**只截取 `pointercancel` 监听器函数体**验 `gesture.cancelled` 且不清空、pending 多通道、shadow DOM 虚线框点击 |
| 11 | `agent:check` | 3 | `registerUiHandler` + 单引号 | 4 个 IPC 通道统一按「`ipcMain.handle` 或 `registerUiHandler` 注册」断言；preload 事件正则 |
| 12 | `perf:check` | 2 | `registerUiHandler` + 单引号 | 采集器导入、`perf:enabled`/`perf:frame` 注册、`beginNav`/`attach`、verify 步骤正则 |
| 13 | `translate:check` | 1 | 列表式注册 | 按「`translate:test` 确实注册为 `ipcMain.handle`」断言，兼容换行 |

### 附带发现并修正（不计入 13 项）

`android-stage0/MiniBrowser-Android/tests/fixture.test.mjs` 之前被 vitest 误扫为失败，从未真正执行。纳入 `node --test` 后暴露 2 个过时断言：标题字面 `"工程验证夹具，不是原 Electron 前端"`（现为「Android 诊断版」）、`connect-src 'none'`（现仅放行自身 + 本地回环 4321）。已改为语义断言：仍要求明确标注诊断版、NOTICE 声明存在、CSP 只允许自身与本地回环且无内联脚本。

## 3. 改动文件

- 新增：`vitest.config.mjs`
- 测试配置：`package.json`（`test` 两阶段、`android:shim:test` 覆盖全部 11 个 `node:test` 文件）
- 测试文件：`android-stage0/MiniBrowser-Android/tests/fixture.test.mjs`
- 自检脚本（12 个）：`check-update-channel`、`check-settings`、`check-failed-download`、`check-stream-diagnosis`、`check-aes128`、`check-fresh-candidates`、`check-playback-cache`、`check-long-stream`、`check-frame-bridge`、`check-agent`、`check-perf`、`check-translate-endpoint`（均在 `scripts/`）

**未改**：`electron/`、`app.js`、`app.css`、`index.html`、产品依赖与发版凭据。

## 4. 验证证据

| 验证 | 命令 | 结果 |
|---|---|---|
| 双运行器单元 | `npm test` | EXIT 0；vitest 29 项 + node:test **89/89**（fail 0） |
| 快速门禁（修复后） | `npm run verify:all:fast` | **33/33**，EXIT 0 |
| 完整门禁（修复后） | `npm run verify:all` | **45/45**，EXIT 0，耗时约 192s |
| 格式化后复核 | `npm run verify:all:fast` | **33/33**，EXIT 0（Prettier --write 后重跑） |
| 格式 | `npx prettier --check <本次 15 个文件>` | All matched files use Prettier code style |
| 断言强度审核 | `git diff` 逐份检查 + 扫描跳过模式 | 无 `assert.ok(true)` / 注释断言 / `.skip` / "直接通过"；多处断言增强 |

## 5. 边界与风险

- 本工单**只动测试侧**，不改产品代码，因此 R-02 生成的 **0.1.43 包内容不受影响**（测试脚本与 `vitest.config.mjs` 不进运行时），无需因本次修复重新打包。
- 未执行：真实静默安装、GUI 急停录屏、线上部署、签名、git 提交。
- 新增 `vitest.config.mjs` 会覆盖 vitest 默认 exclude 之外追加两条排除规则；今后若把 `node:test` 文件放进 `test/` 目录，需同步配置（当前 `test/` 全为 vitest TS）。
- 完整门禁 45/45 是"源码与配置自检全绿"，不等价于发版许可；发版动作仍需用户明确确认。

---
*本表记录的是当前重跑证据，不沿用历史通过结论。*
