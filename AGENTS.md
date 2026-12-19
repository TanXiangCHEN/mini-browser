# AGENTS.md — Mini Browser (omnibox-queryparser)

本仓库是 Windows 上的 Electron 迷你浏览器：Electron 外壳 + 原生内容视图，带本地检索、意图识别与 AI 驾驶模式。
技术栈：Node.js >= 22、纯 ESM JavaScript（主进程）、vitest、ESLint、Prettier、electron-builder。

## 运行与常用命令

```bash
npm run app                 # 启动桌面版（scripts/start-app.mjs 拉起本机 Electron）
npm run app:web             # 浏览器里跑 UI（无原生视图，功能受限）
npm test                    # vitest + 若干 node --test 用例；提交前至少跑这个
npm run typecheck           # tsc --noEmit
npm run lint                # ESLint
npm run format:check        # Prettier 校验；格式化用 npm run format
npm run verify:all:fast     # 快速门禁子集；改动涉及 UI 或主进程时跑（约 2-3 分钟）
npm run verify:all          # 完整门禁（含 slow 档）
npm run security:check      # UI 三件套完整性、IPC 依赖面、包哈希
npm run build:check         # 打包 dry-run
npm run build               # 打 NSIS 安装包到 release/（产物不进 git）
```

- ⚠️ **不要直接 `npm run build` 并安装**：这样会打包原生版 UI，把用户已装的 R3 融合版（整页主题 / 学术工作台 / 起始页 V2 布局）覆盖回去。构建安装前必须按「架构红线」第 9 条换入 R3 产物。

- `verify:all` 有三种结果：PASS / SKIP / FAIL；缺 `release/` 产物时 `installed:*` 会以退出码 78 跳过，属正常。
- 改检索/评测相关代码时还有大量 `eval:*` 门禁（`eval:hard:gate`、`eval:holdout*:gate` 等），除非任务明确要求，不要改动基线或考卷。

## 架构红线（改代码前必读）

1. `electron/main.mjs` 是纯 ESM JS，只依赖 `electron` 与 `node:*`，不加载原生模块。
2. 内容视图用原生 `View`，不是 `<webview>`；UI 通过 `setLayout` 同步矩形。
3. IPC 一律走 `registerUiHandler`：默认只接受 UI 自己的 `index.html` 帧；内容视图发起的接口必须显式 `allowContent: true`（当前仅抓取器相关少数接口）。裸写 `ipcMain.handle` 会被 `test/ipcSenderGuard.test.ts` 判失败。
4. 不打 asar；preload 均为 `.cjs`。
5. 不设 `productName`：否则 `app.getName()` 与 userData 路径会变，升级会丢配置。
6. UI 是 `index.html` + `app.css` + `app.js` 三件套，缺任一个打包版都会白屏，`security:check` 对此有硬断言。
7. `electron/main.mjs` 有行数棘轮预算（见 `scripts/main-line-budget.mjs`，只降不升）。新逻辑一律拆到对应域模块（如 `viewport/`、`session/`、`agent/` 等），不要再把逻辑堆进 main.mjs。
8. 源码树 `package.json` 的版本始终是 `0.0.1`；打包时由 `scripts/build.mjs` 临时注入 `0.1.<buildSeq>` 并在结束后还原，不要手改。
9. **源码树 `app.js` / `app.css` 是原生版，不含 R3 的布局与主题改动**。R3 融合版（26+ 主题、三模式、学术工作台、起始页 V2 布局、交付物卡片/工具按钮/对比度修复，并已合入 Task 6 主题按需加载）的真相源是 `output/MBX-融合版-R3-208/`，含 `app.js`、`app.css`，以及 Task 6 拆出的 `skin-loader.cjs`、`skins/*.cjs`、`themes/*.css`（早期真相源 `output/MBX-融合版-R3-206` / `R3-207` 仅供溯源）。历次「布局/修复被覆盖」的根因都是有人直接 `npm run build` 从源码树出包安装，把原生 UI 覆盖了已装的 R3。**要出包必须先：备份源码两文件 → 把 R3-208 产物 cp 到根目录（app.js/app.css，并同步 skin-loader.cjs / skins / themes）→ 校验 `node --check` + marker + `node scripts/check-skins.mjs` → build → 按字节还原源码两文件**；移植新功能时以 R3 产物为底把新补丁打进去，不要拿原生源码重新融合。当前交付版（0.1.209）marker：`data-ts-view="academic"`、`mbxRenderAcademic`、`MB_SEARCH`、Task 6 的 `MB_SKINS` / `ensureLiquidLoaded` / `MB_SKIN_TS_SITE_DATA`，CSS 中 `R3-LAYOUT-V2` / `R3-ARTIFACT-NO-FIX` / `R3-ARTIFACT-TOOLS-FIX` / `R3-START-CONTRAST-FIX`。详见 `output/MBX-融合版-R3-208/README.md`。

## 目录速览

```
electron/
  main.mjs          主进程（窗口、视图、IPC 注册）
  preload.cjs       UI preload（暴露 window.omnibox）
  agent/            AI 驾驶模式
  grabber/          资源嗅探与下载
  adblock/ reputation/ privacy/   拦截、信誉、隐私防护
  perf/             性能采样
app.js / app.css / liquid-start.js / index.html   渲染层 UI 三件套 + 起始页动画
test/               vitest 用例
scripts/            门禁、构建、诊断脚本
eval/               检索/意图评测语料、基线、门禁
android-stage0/ android-bridge/   Android 端与桥接
docs/               设计文档与项目全景总结
```

- 项目说明见 `README.md` 与 `docs/MiniBrowser-项目全景总结.md`。
- 根目录大量 `MiniBrowser-*.md` 是历史规划/报告/验收记录，可作为背景资料，不要当作当前事实来源，以代码与 `package.json` 为准。

## 浏览器 / AI 驾驶相关

- 应用内置 AI 驾驶桥：先在浏览器工具栏点 🤖 开启桥，再运行 `node browser-task*.mjs`（桥地址 `http://127.0.0.1:17860`，token 在 `%APPDATA%\omnibox-queryparser\agent-bridge.json`）。
- Electron 真机验证脚本依赖本机 Electron 二进制；可用环境变量 `OMNIBOX_HEADLESS=1`、`OMNIBOX_NO_ENGINE=1` 等控制无头/跳过引擎。
- 可用 `npm run agent:ctl` 与 `npm run agent:check` 检查 AI 驾驶模块。

## 工作约定

- 工作树经常有未提交改动（含用户自己的在改内容）：开始前先 `git status`，不要回滚、覆盖或格式化与本任务无关的文件。
- 改动尽量小而聚焦，遵循现有模块划分与命名；新文件放在对应域目录。
- 不修改 `.gitignore` 覆盖的目录或产物（`node_modules/`、`release/`、`engine/`、`dist/`、`.tmp/`、`.data-e2e/`、`.screenshots/`、`android-dist/` 等）。
- 未经明确要求不要 git commit / push；远端为 `github.com/TanXiangCHEN/mini-browser`，主分支 `main`。
- 完成后说明改了哪些文件、跑了哪些命令、结果如何；没跑的验证要明说。
