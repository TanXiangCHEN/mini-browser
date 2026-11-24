# Mini Browser 安卓版 —— "装了新版仍是旧行为"根因与根治（2026-11-21）

## 一、现象

用户覆盖安装最新 APK 后，失败卡片仍显示 `undefined（错误码 -1）`，与几版之前的症状完全一样，仿佛修复从未生效。

## 二、先问清三个决定性事实

在动手前确认（避免又一次白改）：

| 问题 | 用户回答 | 排除/锁定 |
|---|---|---|
| 装的是最后那个 ZIP 包吗？ | 是 | 排除"装错旧包" |
| 系统浏览器能打开 bing/baidu 吗？ | 能 | 排除"手机网络坏" |
| 失败卡片「在新窗口打开」能跳系统浏览器吗？ | 能 | 排除"原生桥没注入"——新原生代码确实在跑 |

结论：原生代码是新的、网络正常、桥是通的，但**界面行为是旧的**。

## 三、真正根因

承载 `app.js` 和 `omnibox-shim.global.js` 的，是 **Capacitor 主 WebView**（`bridge.getWebView()`），不是内容 WebView。前几轮一直在改内容 WebView 的原生代码、看门狗、文案形状，恰好没碰这一层。

- 主 WebView 缓存了旧版门面脚本：旧门面没有 `explain` 归一化 → `app.js:2058` 读 `explain.detail` 得到 `undefined`。
- 覆盖安装时 `versionCode` 恒为 `1`、`versionName` 恒为 `0.1.0-stage0`、文件名恒为 `v0.1.0` → 系统/WebView 都认为"没有新版本"，继续从缓存加载旧 JS。
- 于是出现诡异现象：**原生代码是新的（新窗口打开能用），界面逻辑是旧的（undefined）**。
- 另外：地址栏输入「百度」走默认 bing 引擎，`bing.com` 在国内移动网络常被重置，正是 `ERROR_IO(-1)` 的现实来源。

一句话：不是没修，是**用户根本没在运行新代码**，而交付机制让用户（和我）都无法分辨版本。

## 四、四处根治

1. **脚本缓存失效**：`integrate-frontend.mjs` 给 index.html 里所有本地脚本引用加内容哈希 `?v=<sha256前12位>`（liquid-start.js / engine.js / omnibox-shim.global.js / app.js）。内容一变 URL 就变，WebView 缓存必然失效。带幂等升级与哈希注入校验。
2. **禁用主 WebView 缓存**：`MainActivity.installBrowser()` 对 `bridge.getWebView()` 设 `LOAD_NO_CACHE` 并 `clearCache(true)`，每次启动都从新 APK 的 assets 读取。
3. **版本可辨识**：`build.gradle` 的 `versionCode 1→2`、`versionName → 0.1.1-mobile`；失败文案末尾附「（构建 0.1.1-mobile）」常量，用户截图即可确认运行版本。
4. **默认搜索引擎改百度**：shim 新增 `migrateDefaultEngine()`，install 时一次性把 localStorage 里 `engine=bing` 迁到 `baidu`（不覆盖用户自选，带迁移标志），不动 app.js 源码。输入关键词默认走国内可达的百度。

## 五、验证

- 新增 3 条针对性测试（引擎迁移幂等 / 构建号写入失败文案 / 已是对象形状的 explain 标题不被覆盖）。
- 全套 **46/46 PASS**；121 桥通道对账无回归。
- APK 编译 `BUILD SUCCESSFUL`，审计确认：versionCode=2、脚本哈希、`migrateDefaultEngine`、`MOBILE_BUILD`、dex 内 `clearCache` 全部进包。

## 六、交付物

| 文件 | SHA-256 |
|---|---|
| `MiniBrowser-手机端安装包-v0.1.0.zip` | `e7ac0799a269a2249942679ac83164c47f0618ea48028cb68648a3e80fc97362` |
| 包内 `MiniBrowser-Android.apk` | `24e9b2edcbd17d10bddd1b5cb7320cb91b050f6ae979a34d59643c1471ea8278` |

APK 大小 4,478,226 字节（约 4.3 MB），`0.1.1-mobile` / versionCode 2。
安装页直链与三处 APK 副本均已同步为同一内容（旧文件名 `minibrowser-v0.1.0.apk` 亦覆盖为新包，避免链接断裂）。

## 七、给用户的操作要点

1. **先卸载旧版**（设置 → 应用管理 → Mini Browser Stage 0 → 卸载），再装本包——确保干净安装。
2. 装后确认版本：应用管理里版本号应为 `0.1.1-mobile`；或故意打开失败网址，文案末尾应见「（构建 0.1.1-mobile）」。
3. 地址栏输入「天气」等关键词，应跳百度搜索而非 bing。
4. 若仍打不开：先用系统浏览器开同一网址对照——系统也打不开是网络/站点问题；仅本 App 打不开则把含构建号的完整文案发回，可精确区分网络层 vs 渲染层。

## 八、边界

本机无真机/模拟器，以上为代码层、APK 内容层与回归测试层验证；最终渲染与联网需用户卸载旧版后干净安装确认。
