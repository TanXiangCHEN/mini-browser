# Mini Browser（omnibox-queryparser）

本机优先的迷你浏览器：Electron 外壳 + 原生内容视图，地址栏具备本地检索与意图识别。

> 版本：打包产物为 `0.1.<buildSeq>`（源码树 `package.json` 保留 `0.0.1`，打包时临时注入、结束还原）
> 打包定位：**自用 / 内部分发**，不签名、不自动发布

---

## 1. 环境要求

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | **>= 22** | `package.json` 已声明 `engines`。Node 20 下部分用例会 SIGSEGV |
| 操作系统 | Windows | 打包配置面向 `nsis`；核心逻辑不依赖 Win32 API |
| 磁盘 | 约 2 GB | `node_modules` + 本机 Electron dist |

```bash
npm install
```

`npm install` 会装上 Electron 二进制（约 250 MB）。国内网络慢时先配镜像。

---

## 2. 快速开始

```bash
npm run app          # 启动桌面版
npm run app:web      # 浏览器里跑 UI（无原生视图，功能受限）
```

`npm run app` 走 `scripts/start-app.mjs`，直接拉起本机 Electron，不需要先打包。

---

## 3. 常用命令

### 测试与门禁

| 命令 | 作用 | 大致耗时 |
|---|---|---|
| `npm test` | 单元测试（vitest） | ~15 s |
| `npm run typecheck` | `tsc --noEmit` | ~20 s |
| `npm run verify:all:fast` | 快速门禁子集（**57 项，2026-12-05 实测 57/57**） | ~2.5 min |
| `npm run verify:all` | 完整门禁（静态排步 fast 57 + slow 25 = 82 步；以命令当次输出为准，慢档未实测不写结论） | ~5 min |
| `npm run security:check` | UI 三件套完整性、IPC 依赖面、**全量包哈希**（需先打包） | ~5 s |
| `npm run lint` | ESLint（基线见下方说明，勿引用历史数字） | ~15 s |
| `npm run format:check` | Prettier 格式校验 | ~5 s |
| `npm run format` | Prettier 全量格式化 | ~10 s |

**提交前至少跑** `npm test`。改动涉及 UI 或主进程时跑 `npm run verify:all:fast`。

#### 门禁的三态：PASS / SKIP / FAIL

`verify:all` 不只有「绿」和「红」，还有第三种：**SKIP**。

`installed:check` / `installed:desktop` / `installed:mcp` 需要 `release/` 里的安装产物，
而 `release/` 不被 git 跟踪，干净 clone（CI）上必然没有。它们缺产物时以**退出码 78** 退出，
`verify:all` 显示为 `[SKIP]`：

- 不算失败 → CI 不会因为「没打包」而永远红；
- 也不算通过 → 汇总里单独报「N 跳过」，有跳过时结论是 `ALL_PASS_WITH_SKIPS` 而不是 `ALL_GREEN`。

发版/验收档可强制要求产物在场（缺了就真的失败）：

```bash
CHECK_INSTALL_REQUIRE=1 npm run verify:all
```

#### 包 ↔ 源码一致性（全量）

打包时 `scripts/build.mjs` 会把 `win-unpacked/resources/app` 里**每一个文件**算 sha256，
写入 `release/package-manifest.json`，并立即核对；不一致直接让构建失败。
之后任何时候都能复核：

```bash
npm run security:check                      # 不一致 → WARN，逐文件指名（不阻断日常）
npm run security:check -- --package-strict  # 不一致 → FAIL（发版/验收前核对用）
```

为什么默认只报 WARN：日常改一行源码、未重打包时，「包比源码旧」是**常态**。
若默认判 FAIL，`verify:all:fast` 会天天红，人就会开始忽略门禁。
真正的硬拦截放在打包那一刻——那是唯一能确定「产物刚生成、源码就是这一版」的时刻。

> 历史教训：这条检查原先只抽查 7 个固定文件，`electron/` 下 60+ 模块全在盲区。
> 0.1.47 曾出现「门禁报 PASS、实际装上去的包与源码不符」，5 个 DIFF 全靠人工哈希比对才发现。

### 性能

```bash
npm run perf:check    # 埋点纯函数自检（不启动浏览器，秒级）
npm run perf:e2e      # 真实 Electron 验证动画停/起、骨架复用、采样落盘
```

> `perf:e2e` 依赖本机 Electron 二进制。若脚本内置的临时目录清理被环境拦截，
> 可直接拉起，效果等价：
>
> ```bash
> OMNIBOX_PERF_E2E=1 OMNIBOX_PERF=1 OMNIBOX_PERF_DIR=<临时目录> \
> OMNIBOX_HEADLESS=1 OMNIBOX_NO_ENGINE=1 \
> ./node_modules/electron/dist/electron.exe electron/main.mjs
> ```

### 打包与回滚

```bash
npm run build:check  # dry-run：校验配置与命令，不真打包
npm run build        # 出 NSIS 安装包到 release/
npm run build:portable
npm run rollback -- --to <version>   # 回滚预演
```

打包前会跑安全门禁；确认无问题可用 `--skip-security-check` 跳过（**不建议**）。

---

## 4. 目录结构

```
electron/
  main.mjs              主进程（窗口、视图、IPC 注册）
  preload.cjs           UI preload（暴露 window.omnibox）
  agent/                AI 驾驶模式
  grabber/              资源嗅探与下载
  adblock/ reputation/ privacy/   拦截、信誉、隐私防护
  perf/                 性能采样
app.js                  渲染层逻辑
app.css                 样式
liquid-start.js         起始页粒子动画
index.html              UI 骨架
test/                   vitest 用例
scripts/                门禁、构建、诊断脚本
```

UI 由 **`index.html` + `app.css` + `app.js` 三件套**组成，缺任一个打包版都会白屏，
`security:check` 对此外加硬断言。

---

## 5. 架构要点（改代码前先看）

1. **主进程是纯 ESM JS**，只依赖 `electron` 与 `node:*`，不加载原生模块。
2. **内容视图用原生 `View`**，不是 `<webview>`；UI 通过 `setLayout` 同步矩形。
3. **IPC 一律走 `registerUiHandler`**：默认只接受 UI 自己的 `index.html` 帧。
   内容视图发起的接口用 `allowContent: true` 显式放行（当前仅抓取器 6 条）。
   裸写 `ipcMain.handle` 会被 `test/ipcSenderGuard.test.ts` 判失败。
4. **不打 asar**：preload 均为 `.cjs`，散文件可绕开 asar + sandbox 的兼容差异。
5. **不设 `productName`**：否则 `app.getName()` 与 userData 路径会变，升级会丢配置。

---

## 6. 已知限制

1. ~~版本号恒为 `0.0.1`~~ **已解决**：打包时注入 `0.1.<buildSeq>`
   （`scripts/build.mjs` 的 `withPackageVersion`），装上去的包可由 `app.getVersion()`
   直接区分。源码树的 `package.json` 始终保持 `0.0.1`，打包结束（含失败）自动还原，
   因此 `git diff` 不会出现版本噪音。
2. **安装包未签名**，首装会触发 SmartScreen。这是既定选择，取舍见
   [`签名决策-待确认.md`](./签名决策-待确认.md)。
3. ~~无 CI~~ **已接入**：`.github/workflows/ci.yml` 含 static / test / security / build-check /
   **verify-fast** 五个 job。其中 `verify-fast` 在 windows-latest 上跑 `verify:all:fast`（57 项，2026-12-05 实测），
   覆盖 AI 驾驶桥、MCP 工具、多 AI 圆桌、桌面控制器契约等；它不下载 Electron 二进制（fast 档不需要）。
   已配置 `origin` 远端（`github.com/TanXiangCHEN/mini-browser`）。
4. **下载记录上限 1000 条**，面板支持按文件名 / 地址 / 失败原因搜索（`#dlSearch`）。
5. `electron/main.mjs` **6057 行**（2026-12-05 实测；E-04 前三批拆分后 6050 行，初版 6398 行），
   契约 `<6157` 是 S0-1 棘轮预算（授权上限 6500，只降不升；现留 +100 行仅供 S 线薄接线），真相源
   `scripts/main-line-budget.mjs`；自检、页面缩放（`viewport/zoom.mjs`）与窗口/代理状态
   （`session/state-store.mjs`）已移出主进程，新逻辑一律拆域模块。

---

## 7. CI 与 lint 的分工

首次接入时刻意做了取舍，不理解这层分工容易误判：

### 覆盖率分工（互补且不重叠）

| 工具 | 覆盖范围 | 行数 | 能抓什么 |
|---|---|---|---|
| **ESLint** | `app.js`、`electron/**`、`scripts/**`、`demo/**` | ~55,000 | 未定义变量、重复键、语法错误 |
| **tsc** | `src` / `test` / `demo` / `eval` 的 `.ts` | ~29,000 | 类型错误 |

**为什么不统一用 ESLint 管 TS**：本项目 TypeScript 是 7.0.2，而 `typescript-eslint`
的 peer 要求 `<6.1.0`。强装会引入不一致的解析器，宁可分工。

### lint 为什么「只报错不阻断」

现有代码引号风格本就是混的（`app.js` 单引号 6122 / 双引号 2682，`main.mjs` 反之）。
一次性开严格规则会冒出数千条告警，结果只会让人无视 lint 输出。因此：

- **error**：只留「真错误 + 高危模式」——`no-undef`、`no-dupe-keys`、`no-implicit-globals`、`no-unreachable`
- **warn**：`no-unused-vars`、`eqeqeq`、`no-empty`（允许空 catch）
- **off**：`no-useless-escape`、`no-control-regex`、`no-sparse-arrays`、`preserve-caught-error`
  —— 这四条在既有代码里都是有意的写法，强行改收益低于风险

当前基线（2026-11-24 重测）：全仓 `npm run lint` 为 **4668 error / 127 warning**，
但其中 4660 条 `no-undef` 来自 **已被 Git 忽略、不应参与 lint 的临时目录**
（`_fmtprobe/`、`probe-*`、`android-stage0/**/build/**`、`android-dist/`）——
ESLint 的 ignores 尚未同步 `.gitignore`。**核心源码的真实 error 仅 8 条**
（`electron/desktop/explorer.mjs` 不一致空白 1 条 + 已忽略探针 7 条）。
另 `android-bridge/` 与 `android-stage0/` 为独立验证夹具，使用 Node 全局变量，
需单独配置 globals 或从主仓 lint 范围排除。**参赛材料不得引用历史"0 error"数字**，
当前状态以 `npm run lint` 实测为准，清理项列入 E-04。

### 生成物不参与格式化

`electron/omni/engine.js` 是 esbuild 的 IIFE 产物，已加入 `.prettierignore`。
格式化它会破坏与源文件的对应关系（实测确认过：Prettier 会重排整个产物）。

**改这个文件必须改它的源，然后重新 `npm run build:omni`**，不要直接编辑产物。

### 格式化的验证方式

全量格式化 208 个文件后，用 esbuild 把前后版本各自解析并 minify 输出，
逐字节对比 **121 个 JS 文件，语义差异 0** —— 证明只改了外观。

> 教训：曾有 3 条测试在格式化后失败，原因是测试用**正则匹配源码文本**。
> 其中 `buildVersion.test.ts` 写死了双引号，Prettier 改成单引号就断了。
> 这类测试应匹配结构而非字面量。

## 8. 打不开 GitHub / 境外站点

这类现象**多数不是浏览器缺陷**，先按下面顺序排除，别急着改代码。

### 快速判断（30 秒）

```bash
curl -s -o /dev/null -w "%{http_code}\n" --max-time 10 https://www.baidu.com/   # 应 200
curl -s -o /dev/null -w "%{http_code}\n" --max-time 10 https://github.com/      # 失败则继续看
```

- 百度正常、github 失败 → **环境层问题**，继续往下
- 两者都失败 → 本机网络本身断了，先查网卡/路由

### 启用代理（最有效）

`设置 → 代理服务器`，填你的代理地址，例如：

| 类型 | 填法 |
|---|---|
| HTTP/HTTPS | `http://127.0.0.1:7890` |
| SOCKS5 | `socks5://127.0.0.1:1080` |

保存后**立即生效，无需重启**。

默认开启「智能分流」：只有常见境外域名走代理，其余直连。若你希望全局走代理，
可在设置里关闭分流。实测（本地 CONNECT 代理）验证过这条链路：

```
设置前 resolveProxy → DIRECT
设置后 resolveProxy → PROXY 127.0.0.1:18080
实际请求           → HTTP 200
清空后             → DIRECT
```

### 已知无效的手段

- **`OMNIBOX_DOH=1`（DoH）**：实测对本类阻断无效。阻断发生在 TLS 握手阶段，
  不在 DNS 解析阶段。开启它还可能导致原本能开的站点也失败。
- **改 hosts / 固定 IP**：阻断按时间窗口切换，固定单个 IP 反而失去回退余地
  （实测单 IP 4/4 全失败）。

### 浏览器已做的兜底：退避重试

`app.js` 的 `handleTabFail` 会对间歇性网络错误自动重试，间隔 **2 → 3 → 4 秒**，
最多 3 次（`-101` / `-118` / `-105` 等 11 个错误码）。

**为什么是退避而不是快速重试**——实测（5 分钟连续采样 30 次）：

```
t+8s  ~ t+161s   连续 153 秒全部失败（每次精确卡满超时）
t+170s ~ t+294s  连续 14 次全部成功（每次约 0.48s）
```

阻断是**按时间窗口成段出现**的。失败后隔几百毫秒重试，几乎必然还在同一个
坏窗口里——早期版本就是 600ms 单次重试，对这类阻断完全无效。
退避的目的是让重试有机会落到下一个窗口。

另有 500ms 去重：主进程会因子资源（favicon、预连接）各自失败而重复下发
`did-fail-load`，不去重会连推多轮提示且计数跳档。详见 `test/netRetry.test.ts`。

> 这只是缓解。窗口长度可能远超 8 秒，重试也救不回来——根治只能靠代理或换网络。

### 排查时容易被误导的三点

1. **curl 能通 ≠ 浏览器能通**。curl 在 Windows 走 schannel，Electron 走 BoringSSL，
   两者遇到阻断的时机不同。别用单次 curl 结果下结论。
2. **DNS 返回境外 IP ≠ DNS 污染**。`github.com` 真实托管在 Azure（如 `20.6.7.17`
   属微软新加坡），查到"IP 归属境外"是正常的。
3. **`ERR_CONNECTION_RESET` 不代表代码 bug**。它只是中间层丢弃连接的最终呈现。

## 9. CI 排查手册（血泪版）

本项目的 CI 曾连续 3 轮全红，`build-check` 却是绿的。定位过程有大量弯路，
记录下来避免重走。

### 判定失败点的正确姿势

**只看总耗时就能定位层级**：

| 现象 | 含义 |
|---|---|
| 20–30 秒全红 | 卡在 `npm ci`，依赖没装成 |
| 1–2 分钟后红 | 装好了，卡在具体检查 |
| 某个 job 绿、其他红 | 先看 `runs-on` 是否不同平台 |

**按 runner 平台分组对比**是最有效的第一步。本项目：

```
ubuntu-latest  → 三个 job 全红（22–27s）
windows-latest → build-check 绿（1m32s）
```

一眼就能得出“Linux 环境装不起来”，而不是逐个 job 猜。

### 两个真实踩过的坑

**坑 1：`ELECTRON_SKIP_BINARY_DOWNLOAD=1` 会让 `security:check` 误判 FAIL**

`check-security.mjs` 读 `node_modules/electron/dist/version` 判 FAIL，
但跳过下载时该文件天然不存在。已修为：有声明版本就降级 WARN。

**坑 2：`onnxruntime-node` 的 postinstall 拖垮 `npm ci`**

它会从 GitHub Releases 拉几十 MB 原生二进制，失败就中止整个 `npm ci`。
而 `fastembed` 只被 `demo/` 使用，CI 不需要。

解法：ubuntu job 加 `--ignore-scripts`。安全性前提已核实——
`esbuild` 的二进制来自 `@esbuild/<platform>` 平台包，不依赖 install 脚本。

### 查 GitHub Actions 的正确方法

页面是 SPA，**抓静态 HTML 读不到 job 结论**（容易被 React 的图标定义误导，
`octicon-x` 在框架里本来就大量存在）。

可靠路径是**直接下载日志原文**：

```
https://github.com/<owner>/<repo>/commit/<sha>/checks/<jobId>/logs
```

日志里没有 `##[error]` 且末尾正常 exit，就是通过。

### 三个判定陷阱（都实际踩过）

1. **`succeeded` 出现在页面里 ≠ job 成功**。那可能是某个 step 的状态。
2. **多个 job 页面文件哈希不同 ≠ 内容不同**。SPA 外壳相同，差异只在少量数据。
3. **`conclusion: SUCCESS` 要看它属于哪个 run**。列表页里第一个才是最新。

### 当前状态（校验方法比结论重要）

最新 Run 的结论应为 `WORKFLOW_RUN_CONCLUSION_SUCCESS`；
五个 job 分别是：静态检查 / 单元测试 / 安全门禁 / 打包配置校验 / **fast 门禁（57 项，2026-12-05 实测）**。

**复核命令**：下载各 job 日志，确认无 `##[error]` 行。

## 10. 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 白屏 | UI 三件套缺失 | `npm run security:check` 定位 |
| `Cannot read properties of undefined (reading 'isDestroyed')` | 标签已销毁仍读 webContents | 统一走 `wcOf(entry)` |
| Node 20 下用例 SIGSEGV | 版本低于 `engines` | 升到 Node >= 22 |
| `perf:e2e` 跑不起来 | 临时目录清理被环境拦截 | 用上面「直接拉起」的写法 |
| 打包版丢配置 | 误加了 `productName` | 移除，保持与源码模式同名 |
