# MiniBrowser 布局改造：状态栏避让 / 起始页无白屏 / 网页全屏（2026-11-22）

## 一、用户三点诉求

用户真机截图反馈：
1. 顶部标签栏与手机状态栏（时间/电量）重合；
2. 开屏画面下方出现一大片白色（内容 WebView 容器露白）；
3. 打开网页希望进入全屏。

## 二、根因

原生是双 WebView 分栏：`trustedUi`（前端 UI，固定 300dp）+ separator + `content`（内容 WebView 容器，weight=1）。
- 顶部无状态栏避让 → 重合；
- 起始页时 `content` 容器仍占 weight=1、背景白，且只把 webView 设 GONE，容器本身露白；
- 网页态仍是 300dp UI + 内容分栏，网页占不满屏。

前端已有可用信号：`app.js syncStage()` 在起始页调 `activate(null)`（shim→Java `switchTab('')`），
网页时调 `activate(tab.id)`（`switchTab(id)`），二者都汇入 `BrowserController.showContentViews(false/true)`。

## 三、0.1.11-layout 改造

`MainActivity.installBrowser()` 重写根布局为「状态栏垫片 + FrameLayout 叠加层」：
- **状态栏垫片**：高度取 decorView insets 的 `getSystemWindowInsetTop()`（兼容刘海/手势栏），
  root 背景深色 `#0b0e13`；
- **叠加层 stack**（FrameLayout）：底层 `content`（内容 WebView）、上层 `trustedUi`（前端 UI）、
  顶层悬浮「≡」唤回按钮；
- **起始页态**（`showContentViews(false)`）：`trustedUi` VISIBLE 铺满、`content` GONE、悬浮按钮 GONE
  → 只有浏览器 UI + 开屏动画，无白屏；
- **网页全屏态**（`showContentViews(true)`）：`content` VISIBLE 铺满、`trustedUi` GONE、悬浮按钮 VISIBLE
  → 网页铺满状态栏以下整屏；
- **唤回 UI**：点悬浮「≡」切换 `uiOverlay`，`trustedUi` 以覆盖层临时显示（地址栏/标签栏可用），
  再点「▾」收起回全屏；切标签或开新网址自动复位。

`BrowserController` 新增 `ContentModeListener`，`showContentViews()` 里回调原生切布局；
冷启动 `attach()→loadActive()` 会短暂触发 true，`MainActivity` 在 attach 后显式 `setContentMode(false)`
回到起始页态，由前端 syncStage 后续驱动。

**未触碰**已修好的关键逻辑：插件方法全部 onMain（0.1.8）、
WebView 后台 scheme 拦截（0.1.9）、load() 同步布局时序（0.1.6）、诊断回填（0.1.10）。

## 四、验证

- 新增 `android-bridge/android-layout.test.mjs` 5 条：状态栏垫片、起始页无白屏、
  网页全屏、唤回 UI、监听器回调；全套 **78/78 PASS**；
- `./gradlew assembleDebug` BUILD SUCCESSFUL；
- aapt 确认 versionCode=12 / versionName=0.1.11-layout；
  dex 含 `toggleUiOverlay`，assets shim 构建号 0.1.11-layout。

## 五、交付

| 文件 | SHA-256 |
|---|---|
| `android-dist/MiniBrowser-布局版-v0.1.11.zip` | `d97c3106e4333fef7d12731b950f341b922eb5a3f2d4f544237493838649d156` |
| `android-dist/minibrowser-v0.1.11-layout.apk` | `d7ef6e0304d5382949a925ef25b9202abeea486b5421400f40850b07ddb4fc58` |
| `android-dist/README-布局版.txt` | — |

## 六、待真机确认

- 悬浮「≡」按钮位置（右上角，状态栏下方）是否顺手、是否遮挡网页内容；
- 网页全屏后唤回 UI 的交互是否符合预期；
- 起始页开屏动画在铺满后的视觉表现。
