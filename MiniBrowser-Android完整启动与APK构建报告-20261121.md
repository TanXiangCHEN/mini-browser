# Mini Browser Android 阶段1：原前端接入 + JDK21/SDK35 编译 APK（2026-11-21）

> 本轮完成上一轮提出的两个收尾项：①把原 Electron 前端接入阶段0 Capacitor 工程；②在本机补齐 JDK21 + Android SDK35 并成功编译 debug APK。
> **结论：APK 编译成功（4.3MB），原前端已确认打包进 APK，启动链路在 WebView 模拟下全通过。真机启动未验证（无设备/模拟器）。**

## 一、原前端接入（app.js 零改动）

- 接入脚本：`android-bridge/integrate-frontend.mjs`。把 `index.html / app.css / app.js / liquid-start.js / electron/omni/engine.js` 原样复制到 `android-stage0/MiniBrowser-Android/www/`。
- index.html 唯一改动：在 `<script src="app.js">` 之前插入 `<script src="omnibox-shim.global.js"></script>`，保证 `window.omnibox` 在 app.js 顶层判定 `IS_ELECTRON` 之前就绪（app.js:160）。**app.js 一行未改。**
- 阶段0夹具文件备份到 `www/_fixture_stage0/`（不删除 Tabbit 的交付），`www/native/content_probe.js` 保留（BrowserController.attach 依赖）。
- 接入脚本内置校验：拒绝盲目注入（找不到锚点即失败）、脚本顺序断言（shim 必须在 app.js 前）、依赖文件齐全断言。

## 二、本机工具链搭建（全部装在项目内 `android-stage0/.toolchain/`，已 gitignore）

| 组件 | 版本 | 来源 | 说明 |
|---|---|---|---|
| JDK | Temurin 21.0.13+9 LTS | 清华 Adoptium 镜像 | winget 因 UAC 卡住，改便携版解压 |
| Android SDK | platform android-35 / build-tools 35.0.0 / platform-tools | Google 官方 cmdline-tools + sdkmanager | 与 variables.gradle 的 compileSdk=35 一致 |
| Gradle | 8.11.1-all | 华为云镜像 | 官方源 ~50KB/s，华为云 10.7MB/s |
| Capacitor CLI | 7.6.10 | npm | 工程 package.json 声明 |

工具链脚本：`android-bridge/setup-android-sdk.sh`、`build-apk.sh`、`download-gradle.mjs`。
**镜像经验**：清华 Adoptium 36MB/s、华为云 Gradle 10.7MB/s；腾讯云 Gradle 慢 47 倍、GitHub release 直连失败。后续同环境按此选源。

## 三、编译过程中修复的 3 个真实问题

1. **路径含中文**：AGP 8.7.2 默认拒绝非 ASCII 路径（工作区 `C:\Users\谭向晨\...`）。在 `android/gradle.properties` 加 `android.overridePathCheck=true`（错误信息本身给的方案）。
2. **缺 androidx.webkit 依赖**：`BrowserController` 用 `WebViewCompat/WebViewFeature`（文档起始注入、WebMessageListener），但 `app/build.gradle` 没声明；variables.gradle 已定义 `androidxWebkitVersion=1.12.1` 却未引用。补 `implementation "androidx.webkit:webkit:$androidxWebkitVersion"` 后编译通过。这是阶段0源码的真实遗漏。
3. **windowId 契约偏差**（验证阶段发现）：shim 原把 `windowId` 定义成返回 Promise 的函数，但 app.js:17 用 `Number(window.omnibox.windowId)` 读同步值（Electron preload.cjs:36 给字符串）。改为同步字符串属性 `'1'` → app.js 判定 `MB_WINDOW_ID=0`（主键），语义对齐。

## 四、APK 构建与验证结果

**构建**：`BUILD SUCCESSFUL in 11s`（增量），产物 `android/app/build/outputs/apk/debug/app-debug.apk`，4.3MB，已签名（META-INF/CERT.RSA）、manifest 完整（compileSdk 35 / targetSdk 35 / minSdk 23）。

**APK 内容审计**（接入铁证）：
- `assets/public/index.html`（12639 B）、`app.js`（319730 B）、`app.css`、`liquid-start.js`、`electron/omni/engine.js`（668952 B）、`omnibox-shim.global.js`（14322 B）、`native/content_probe.js` 全部在包内
- APK 内 index.html 脚本顺序：shim@328 → app.js@330（正确）
- `javap` 验证新增 Java 方法已编译：`MiniBrowserPlugin.navState/createTab`、`BrowserController.createTab(String,boolean,String)/navStateJson`、`TabStore.createTab` 三参重载、`TabState.create(String,String)`

**启动链路验证**（用 APK 内真实 shim，WebView 环境桩）：
- shim 自动安装 = true
- `IS_ELECTRON=true`、`IS_KERNEL=false`（不会白屏）
- `windowId="1"`、`MB_WINDOW_ID=0`（主键）
- 121 通道齐全、导航 8 方法齐全、setLayout/事件订阅无异常
- 门面单测 20/20 PASS

## 五、边界（未验证项，不虚报）

- **真机启动未做**：`adb devices` 无连接设备，本机无模拟器。APK 已在包内容/结构/签名层面验证，但 Dalvik 运行时加载 app.js、原生桥真实下发、内容 WebView 渲染、起始页视图叠加效果都需真机确认。
- JUnit 单元测试（阶段0 声称 11/11）本轮未在 APK 编译流程中运行（assembleDebug 不含 test task）。
- `state.loading` 阶段1 恒 false，`activate(null)` 隐藏视图的真机效果待验。

## 六、交付与复现

- APK：`android-stage0/MiniBrowser-Android/android/app/build/outputs/apk/debug/app-debug.apk`
- 复现命令（在本机）：
  ```bash
  cd android-stage0/.toolchain
  export JAVA_HOME="$(pwd)/jdk-21.0.13+9"
  export PATH="$JAVA_HOME/bin:$PATH"
  bash ../../android-bridge/build-apk.sh   # cap sync + gradle assembleDebug
  ```
- 新脚本：`integrate-frontend.mjs`、`setup-android-sdk.sh`、`build-apk.sh`、`download-gradle.mjs`
- 改动文件：`android/gradle.properties`（overridePathCheck）、`android/app/build.gradle`（webkit 依赖）、`omnibox-shim.mjs`（windowId）、重新生成的 `omnibox-shim.global.js` 与 www/index.html
