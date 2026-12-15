# MiniBrowser 0.1.193 — V3/V4 打包与真机验证报告

- 日期：2026-12-15
- 安装包：`release/MiniBrowser-0.1.193-20261215033652-nsis.exe`
- 大小：150.2 MB
- SHA-256：`75a69aabac070dda210fa652b8640bd6200905d4f2b476c363c0155577eb0667`
- 版本：0.1.193 / buildSeq=193（源码、包内、安装态一致）
- 安装目录：`C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser`

## 一、提交锁成果

| 提交 | 内容 |
|---|---|
| `af325f8` | V1b–V4 源码成果：意图预填分流、最近工作卡、页面状态、自动分组、V3 隐私三栏/动效三档/品牌效率双态、V4 Task 会话复用模型与 step 表；含门禁脚本与实施报告。共 182 文件、25238 行新增。 |
| `96e158e` | 0.1.193 版本元数据与随包生成的信誉列表时间戳。 |

历史构建目录 `MiniBrowser-29Themes-0.1.180/` 与会话临时目录 `tmp/` 未入库；`.gitignore` 已排除构建产物与运行数据。工作区无源码漂移。

## 二、构建与包校验

| 项 | 结果 |
|---|---|
| 构建前全量门禁 | `verify:all:fast` **81/81 ALL_GREEN**（含 `task:model:check` 22/22、`v3:ui:check`、主题/窗口/状态门禁） |
| 引擎预编译 | 77.5 MB，精简依赖闭包 48 包，模型 bge-small-zh-v1.5 |
| 打包安全门禁 | 14 PASS / 1 WARN（Electron 上游版本提示）/ 0 FAIL |
| 包清单 | 240/240 文件与源码逐字节一致 |
| `package:hash` | 15 PASS / 2 WARN / 0 FAIL；安装包哈希与通道一致 |
| `update:check` | 9/9，buildSeq=193 全链路自洽（latest.json / 稳定副本 / 双通道 / source marker） |
| 安装态产物复验 | `installed:check` / `installed:desktop` / `installed:mcp` 对真实安装目录与安装版运行时全部 PASS |

首次打包因引擎被连续预编译两次触发批量删除保护，归档重复产物后重跑正式链路成功；旧引擎与旧 staging 已同盘归档（`D:/engine-backup-pre193-*`、`D:/win-unpacked-backup-pre193-*`），可回滚。

## 三、静默安装与安装态回读

- `installer.exe /S` exit 0。
- 安装态 `electron/version-meta.json`：`buildSeq=193`、`version=0.1.193`。
- 源码 ↔ 安装态关键文件 SHA-256 一致：`app.js`、`app.css`、`conv-store.mjs`、`wire.mjs`、`preload.cjs`、`self-test.mjs`、`window/controls.mjs` 全部 OK。
- 安装版主窗口已启动可见：PID 22108，标题「迷你浏览器 · Mini Browser」。

## 四、V4 真机回读（安装态 app-root）

口径：加载真实安装目录的 `index.html` / `preload.cjs` / `conv-store.mjs`，在独立 userData 中走真实 store；非 V4 探针通道用 stub 避免副作用，V4 接线由静态门禁与文件哈希单独覆盖。

| 检查 | 结果 |
|---|---|
| preload 三个 `aiTaskSteps*` 方法齐全 | PASS |
| 建任务后 `saveSteps` 落 2 步 | PASS |
| `listSteps` 读回 2 步 | PASS |
| 逐步 done → `convStatus=done`、库中 `kind=task/status=done` | PASS |
| 重建 store 后步骤与状态不丢 | PASS |

结论：**5/5 ALL PASS**。证据：`.tmp/installed-v4-1797305917812/v4-evidence.json`、`.tmp/installed-v4-out.log`。

## 五、安装版 UI 复验

| 项 | 结果 |
|---|---|
| L10 窗口三键与抬头让位 | `l10:ui:check` 对安装态 app-root **13/13 ALL PASS**；真实最小化/最大化/关闭命令均通过，`.win-controls` z-index 60 高于抽屉。 |
| V3 静态契约 | `v3:ui:check` 在提交前门禁中通过；源码与安装态关键文件哈希一致。 |
| 任务模型静态契约 | `task:model:check` 22/22；加密/隐私与事务边界、wire/preload/main 接线、沙箱守卫全通过。 |

## 六、当前状态

- 0.1.193 **已打包、已安装、已提交、未推送**。
- 工作区仅剩未入库的历史构建目录与会话临时目录，无源码改动。
- 回滚预演：`npm run rollback -- --to 0.1.193`。
