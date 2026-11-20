# Mini Browser 手机版重构与部署可行性分析

> 分析对象：`C:\Users\谭向晨\Desktop\hhhhhhhhh`（本地 Electron 版 Mini Browser）
> 分析方式：源码静态审计（`package.json` / `electron-builder.yml` / `electron/main.mjs` / `electron/preload.cjs` / `app.js` / `src/**.ts`）
> 分析日期：2026-11-20
> 结论性质：架构可行性判断 + 工作量估算，非实施方案承诺

---

## 一、结论摘要（TL;DR）

**1. 不能"直接部署"成手机版，但重构成本远低于推倒重来。**

当前项目是标准 Electron 桌面应用，而 **Electron 官方不支持 Android / iOS**（只有 Windows / macOS / Linux 三端）。因此"再构建并部署成手机版"不是打包配置问题，而是**必须更换运行时容器**的问题。这一步是无法绕过的硬约束。

**2. 移植面比想象中小得多。**

打包白名单 `files` 只收录 `package.json`、`index.html`、`app.css`、`app.js`、`liquid-start.js`、`electron/**/*`，并显式排除 `'!node_modules/**'`；配置文件注释原文：

> 主进程只 import electron / node:* 与 electron/ 下相对模块（由 scripts/check-security.mjs 硬断言）

这意味着**发布版运行时根本不含 `better-sqlite3`、`fastembed`、`undici` 等 npm 依赖**。`src/` 下 26 个 TypeScript 文件（召回引擎、查询解析）属于开发侧/实验侧代码，**并未进入安装包**。所以移动端第一阶段**不需要移植召回引擎**——这是本分析最重要的成本发现。

真实的移植面 = 两段大体量 JS：
- `electron/main.mjs`：8032 行（主进程，Electron 专有 API 密集）
- `app.js`：8472 行（纯 Web 前端，`require`/`import`/`process` 均为 0 次，可高度复用）

**3. 推荐路径：Android WebView 壳（Capacitor）+ 桥接层重写，先做 MVP；iOS 二期。**

| 路径 | 可行性 | 估算工期 | 适合场景 |
|---|---|---|---|
| A. Capacitor + Android WebView 壳 | ✅ 高 | 6–9 周 | 推荐首选 |
| B. GeckoView 嵌入（Firefox 内核） | ⚠️ 中 | 10–14 周 | 需要扩展生态/独立内核 |
| C. 原生重写（Kotlin + Swift） | ❌ 低 | 16–24 周 | 长期产品化 |

---

## 二、现状体检（实测数据）

### 2.1 工程基本盘

| 项目 | 实测值 |
|---|---|
| package name | `omnibox-queryparser` |
| version | `0.0.1` |
| 入口 | `electron/main.mjs` |
| Electron 版本 | `^45.3.2`（devDependencies） |
| Node 要求 | `>=22` |
| 运行时依赖 | `@types/better-sqlite3`、`better-sqlite3`、`fastembed`、`pinyin-pro`、`undici` |
| 开发依赖 | `electron`、`electron-builder`、`tsx`、`typescript`、`vitest`、`eslint`、`prettier`、`@eslint/js` |
| 移动端配置痕迹 | **0**（全项目无 android / ios / capacitor / cordova / react-native 配置） |

### 2.2 代码规模

| 文件 | 行数 | 性质 |
|---|---|---|
| `electron/main.mjs` | 8032 | 主进程，Electron 专有 API 密集 |
| `app.js` | 8472 | 渲染进程 UI 逻辑，**纯 Web 代码** |
| `electron/preload.cjs` | 225 | contextBridge 桥接层 |
| `src/**.ts` | 26 个文件 | 召回/解析引擎，**未进发布包** |

### 2.3 Electron 专有 API 使用量（`main.mjs` 内统计）

| API | 次数 | 移动端是否有对应实现 |
|---|---|---|
| `Menu` | 14 | 需改原生菜单/底部栏 |
| `session.fromPartition` | 11 | ❌ 无直接对应（WebView 无分区概念） |
| `WebContentsView` | 8 | ❌ **无对应**（这是最大障碍，见 2.4） |
| `webRequest` | 7 | ⚠️ 部分可替代（见 2.5） |
| `BrowserWindow` | 6 | 需映射为 Activity / UIViewController |
| `shell.openExternal` | 2 | ✅ 系统 Intent / UIApplication.open |
| `dialog.show` | 1 | ✅ 原生对话框 |
| `Tray` | 0 | 无需处理 |
| `nativeImage` | 0 | 无需处理 |

### 2.4 最大架构障碍：`WebContentsView` 多标签模型

桌面版用 8 处 `WebContentsView` 实现"每个标签一个独立渲染进程"的多标签浏览。这是 Electron 相对浏览器的核心能力，**移动端没有任何等价物**：

- Android：`WebView` 是重量级组件，一个 Activity 内塞多个 WebView 会导致内存爆炸（每个 WebView 约 40–80 MB 常驻）。正确做法是**单 WebView 复用 + 切换时保存/恢复状态**，与桌面版"多实例并存"的模型根本不同。
- iOS：`WKWebView` 同理，且 App Store 规则 **2.5.6** 强制所有浏览器必须使用 WebKit 内核，无法自选引擎。

**影响**：多标签不是"接口替换"，而是**状态模型重设计**。这是本项目最需要认真评估的一块，也是工期估算的主要不确定来源。

### 2.5 次要障碍：广告拦截与请求拦截

`webRequest` 用了 7 次（广告拦截、请求改写）。移动端替代方案：

- Android：`WebViewClient.shouldInterceptRequest()` + `WebViewAssetLoader`，能力接近，可做域名级 + 资源级拦截。
- iOS：`WKContentRuleList`（声明式规则，编译后执行），**无法做动态请求改写**，只能做静态规则匹配。若桌面版规则依赖运行时判断，iOS 侧需降级为"纯规则集"。

### 2.6 媒体抓取链路（`electron/grabber/`）

存在完整模块：`bilibili.mjs`、`aes128.mjs`、`media-relay.mjs`、`protocol.mjs`、`netguard.mjs`、`playback-cache.mjs`、`freshness.mjs`、`stream-diagnosis.mjs`，并用 **ffmpeg 可选做转封装/音视频合并**（找不到 ffmpeg 时退化为纯字节拼接）。

移动端代价：
- ffmpeg 需改 `ffmpeg-kit`（Android/iOS），体积增加约 20–40 MB。
- `protocol.mjs` 自定义协议（如 `mini://`）在移动端需映射为 `WebViewAssetLoader`（Android）/ `WKURLSchemeHandler`（iOS）。
- iOS 侧后台下载、流媒体 relay 受系统限制更严。

### 2.7 UI 层可复用性（好消息）

`app.js` 8472 行中：`require` 0 次、`import` 0 次、`process.` 0 次，全部能力通过 `window.omnibox` 对象访问（引用 192 次）。这是**理想的壳化结构**：

- UI 代码可近乎原样保留（配合 `app.css`、`index.html`）。
- 只需在移动端重新实现 `window.omnibox` 这个门面对象，把 110 个桥接通道逐个映射到原生能力。

### 2.8 桥接层规模

| 指标 | 数值 |
|---|---|
| `preload.cjs` 中 invoke/send 通道 | 110 个 |
| `main.mjs` 中 IPC handler | 84 个 |
| `app.js` 中 `window.omnibox` 引用 | 192 处 |

**含义**：桥接层是"110 个函数签名"的机械移植工作。工作量可预估、可并行，但**不能靠工具自动生成**——移动端没有 IPC 概念，需改为 `@JavascriptInterface`（Android）/ `WKScriptMessageHandler`（iOS）。

---

## 三、三条技术路径详细对比

### 路径 A：Capacitor + Android WebView 壳（推荐）

**做法**：保留 `app.js` / `app.css` / `index.html` 作为前端，用 Capacitor 打包进 Android 壳；主进程 `main.mjs` 的逻辑改写为 Kotlin 侧的服务/管理器；`preload.cjs` 的 110 通道改写为 `@JavascriptInterface` 桥。

| 维度 | 评价 |
|---|---|
| 可行性 | ✅ 高。Capacitor 本身是"Electron 的移动端对应物"，心智模型一致 |
| UI 复用 | ✅ 80%+（`app.js` 无 node 依赖） |
| 内核 | 系统 WebView（Android 可随 Chrome 更新，版本较新） |
| 多标签 | ⚠️ 需重设计为单 WebView + 状态快照 |
| 广告拦截 | ✅ `shouldInterceptRequest` 能力足够 |
| 估算工期 | **6–9 周**（1 人），含 Android 端 MVP |
| 主要风险 | 多标签状态模型；大文件/媒体抓取的内存压力 |

**为什么推荐**：前端零改动是最大红利。`app.js` 的 8472 行不需要重写，等于把项目 50% 的代码量（按行数）直接保住。

### 路径 B：GeckoView 嵌入

**做法**：用 Mozilla GeckoView 作为内核，自建浏览器外壳。

| 维度 | 评价 |
|---|---|
| 可行性 | ⚠️ 中。GeckoView API 与 Electron 差异大，等于换一套世界观 |
| UI 复用 | ✅ 高（仍是 WebView 式渲染） |
| 内核 | 自控（可支持扩展、可深度定制） |
| 多标签 | ⚠️ GeckoSession 可多实例，比 WebView 友好 |
| 广告拦截 | ✅ WebExtension 生态可用 |
| 估算工期 | **10–14 周** |
| 主要风险 | 包体积大（GeckoView 约 +80 MB）；iOS 完全不可用（必须 WebKit） |

**适用**：只有当产品必须"支持浏览器扩展"或"内核自主可控"时才值得。单纯做 Mini Browser 属过度设计。

### 路径 C：原生重写（Kotlin + Swift）

**做法**：UI 层用 Compose / SwiftUI 重写，内核用系统 WebView。

| 维度 | 评价 |
|---|---|
| 可行性 | ❌ 低性价比 |
| UI 复用 | ❌ 0%（`app.js` 全部废弃） |
| 估算工期 | **16–24 周** |
| 收益 | 手感最原生，长期维护性最好 |
| 代价 | 前端 8472 行 + 桥接 110 通道全部重写，等于新项目 |

**适用**：只有确定要做长期商业产品、且愿接受"重写一遍"时才选。当前 0.0.1 版本阶段不建议。

---

## 四、分模块迁移成本清单

| 模块 | 现状 | 移动端方案 | 工作量 |
|---|---|---|---|
| UI（`app.js` 8472 行 + css + html） | 纯 Web | 直接复用，仅补移动端响应式 | 🟢 3–5 天 |
| 桥接门面 `window.omnibox`（110 通道） | `contextBridge` | Android `@JavascriptInterface` / iOS `WKScriptMessageHandler` 逐个映射 | 🟡 2–3 周 |
| 主进程逻辑 `main.mjs`（8032 行） | Electron + node:* | 拆为 Kotlin 服务层（网络、存储、下载、媒体） | 🔴 3–4 周 |
| 多标签（8 处 `WebContentsView`） | 多渲染进程并存 | 单 WebView 池 + 状态快照恢复 | 🔴 2–3 周 |
| 会话分区（11 处 `fromPartition`） | Electron partition | 无痕用独立 WebView 实例 + 独立 CookieManager | 🟡 1 周 |
| 广告拦截（7 处 `webRequest`） | 运行时请求拦截 | Android `shouldInterceptRequest` / iOS `WKContentRuleList`（iOS 能力降级） | 🟡 1–2 周 |
| 媒体抓取（`grabber/` + ffmpeg） | 可选 ffmpeg 转封装 | `ffmpeg-kit` + 自定义 URLSchemeHandler | 🟡 2 周 |
| 存储（`better-sqlite3` 等） | 原生模块 | **发布版本就不含**，移动端用 Room / SQLite.swift 即可 | 🟢 3–5 天 |
| 召回引擎 `src/`（26 TS 文件） | 未进发布包 | 一期不移植；若需移动端召回，用 SQLite FTS5 + 轻量向量 | 🟢 0（一期）/ 🟡 4 周（二期） |
| 打包与分发 | electron-builder / nsis | Gradle + AAB / Xcode + TestFlight | 🟡 1 周 |

> 工期为单人估算，含联调与自测，不含设计改版与审核往返时间。

---

## 五、推荐实施路线（阶段化）

### 阶段 0：技术验证（1 周，必做）

在写业务代码之前，先验证三个致命假设。任何一项不成立，都要回头改选路径：

1. **单 WebView 能否跑通现有 `app.js`**：把 `index.html + app.css + app.js` 塞进一个 Android WebView，看是否白屏、是否有依赖桌面特有 API 的隐式调用。
2. **多标签状态恢复可行性**：WebView 切换标签时用 `saveState()` / 序列化 DOM 快照，实测内存与恢复耗时（目标：切换 < 300 ms，5 标签内存 < 500 MB）。
3. **广告拦截效果对齐**：用 `shouldInterceptRequest` 复刻现有规则集，对比桌面版在 10 个典型站点上的拦截结果差异。

### 阶段 1：Android MVP（4–6 周）

- Capacitor 脚手架 + 单 WebView 外壳
- 桥接层按"高频优先"移植：先做地址栏、导航、前进后退、标签开关、设置读写（这 5 组约占 `app.js` 调用量的绝大部分）
- 多标签改为"页签列表 + 单 WebView 切换"
- 广告拦截接入
- 产出可安装 APK，内测

### 阶段 2：功能追平（2–3 周）

- 补全剩余桥接通道
- 媒体抓取链路（`ffmpeg-kit`）
- 下载管理、书签/历史（Room）
- 无痕模式（独立 CookieManager 实例）

### 阶段 3：iOS（4–6 周，可选延后）

- WKWebView 壳，桥接层用 `WKScriptMessageHandler` 重写
- 广告拦截降级为 `WKContentRuleList` 静态规则
- 注意 App Store 审核：浏览器类目需说明内核为 WebKit（规则 2.5.6），且不得含可执行代码下载

---

## 六、风险清单

| 风险 | 等级 | 说明与缓解 |
|---|---|---|
| Electron 无移动端支持 | 🔴 定局 | 不可绕过，必须换容器。这不是风险而是前提 |
| 多标签模型不匹配 | 🔴 高 | 单 WebView 复用会牺牲"后台标签继续运行"能力；需产品侧确认可接受 |
| iOS 内核强制 WebKit | 🔴 高 | 规则 2.5.6。任何"自选内核"方案在 iOS 均不可行 |
| iOS 广告拦截能力降级 | 🟡 中 | `WKContentRuleList` 只能静态规则，动态改写需放弃 |
| 内存压力 | 🟡 中 | 移动端 WebView 单实例 40–80 MB，多标签易 OOM；需严格限制并发标签数 |
| 桥接层 110 通道迁移遗漏 | 🟡 中 | 建议建立通道清单表，逐项打勾，配合 `app.js` 的 192 处引用做交叉校验 |
| 媒体抓取体积 | 🟡 中 | ffmpeg-kit 增加 20–40 MB；可做按需动态模块（Android App Bundle） |
| 后台下载/播放限制 | 🟡 中 | iOS 后台任务时限严格，长视频缓存体验会明显下降 |
| 审核与分发 | 🟢 低 | Android 侧分发灵活；iOS 需开发者账号（$99/年） |

---

## 七、关键判断与建议

**1. 不要试图"把 Electron 打包成手机 App"。** 社区偶有"Electron 移动端"的说法，均非官方支持，不可用于生产。

**2. 这个项目的结构其实非常有利于壳化。** `app.js` 零 node 依赖、全部能力收敛在单一 `window.omnibox` 门面上——这是很多人重写浏览器时求之不得的分层。11228 行前端代码（`app.js` + `preload.cjs` 的一部分）可以基本保全，真正的重写量集中在 `main.mjs` 的 8032 行。

**3. 先做 Android，iOS 不要同期启动。** 两个平台的多标签与拦截模型差异太大，同期做会让架构决策互相牵制。Android 的 WebView 能力更接近桌面版，验证成本最低。

**4. 一期明确不要碰召回引擎。** 打包配置已经把 `src/` 挡在发布包之外，说明它当前就不是线上路径。移动端 MVP 若强行移植 `better-sqlite3` + `fastembed`（后者含 ONNX 运行时，移动端集成成本高），会把 6 周的活拖成 12 周。

**5. 如果目标只是"手机上能用"，还有更轻的选项。** 若产品定位允许，可先做一个 PWA 版本（现有 `index.html` + `app.js` 加 Service Worker），零开发成本验证手机端交互是否成立，再决定要不要投入原生壳。建议在阶段 0 期间顺手做一版，作为决策参考。

---

## 八、下一步决策项

需要确认三件事才能进入实施：

1. **目标平台优先级**：只做 Android？还是 Android + iOS 都要？
2. **多标签语义**：能否接受"切走即暂停"？（这决定多标签方案选型，影响约 2–3 周工期）
3. **媒体抓取是否必须**：如果手机版不做视频下载/缓存，可省去 ffmpeg 集成与 20–40 MB 体积。

确认后，建议先执行**阶段 0 的技术验证（1 周）**，用实测数据校准后续工期，再启动阶段 1。

---

*本报告数据均来自对项目源码的静态审计（`package.json`、`electron-builder.yml`、`electron/main.mjs` 8032 行、`electron/preload.cjs` 225 行、`app.js` 8472 行、`src/` 26 个 TS 文件）。工期为工程估算，非承诺值。*
