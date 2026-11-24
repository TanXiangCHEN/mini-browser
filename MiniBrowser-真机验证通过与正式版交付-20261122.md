# MiniBrowser 真机验证通过与正式版交付（2026-11-22）

## 一、0.1.8 真机验证结果：修复生效

用户回传的 0.1.8-mainthread (code 9) 真机诊断报告与两张截图，确认此前的 WebView 线程违规修复完全生效：

- `appVersion: 0.1.8-mainthread / appVersionCode: 9`，`lastCrash: (无)`；
- `bridgeReady: true / bridgeSource: standard / methodCount: 31 / eventsSubscribed: true / pending: 0`；
- `nativePluginHeaders` 显示 MiniBrowser 插件含 32 个方法，插件注册正常；
- 导航测试从 11:59:48 起成功：`loading=true → title=百度一下 → loading=false`，截图中**百度首页完整渲染**（搜索框、新闻列表、图片均正常）；
- 原生网络探测 `baidu 200 / bing 200`，主 WebView 图片探测 OK，内容 WebView 能真实加载页面。

结论：从 0.1.4 延续到 0.1.6 的「闪退/白屏/打不开网页」链条已经终结，不需要再改布局或桥初始化。

## 二、报告暴露的两个小问题

1. **私有协议误报**：百度首页用 `baiduboxapp://utils?...` 尝试唤起原生 App，
   WebView 不能加载该 scheme，触发 `net::ERR_UNKNOWN_URL_SCHEME（code=-10）`
   并弹失败卡片，容易被误判为网页打不开。页面本身其实已加载成功。
2. **网络状态误报**：`network: ERROR / online: false`，但原生 HTTP 探测全 200、
   图片探测 OK。`AndroidManifest.xml` 缺少 `ACCESS_NETWORK_STATE`，
   `ConnectivityManager.getActiveNetwork()` 抛权限异常被 catch 成 ERROR；
   同时未处理 `getActiveNetwork()` 返回 null 的情况。

## 三、0.1.9-formal 修复

- `BrowserController.ContentClient` 新增 `shouldOverrideUrlLoading` 两个重载：
  http/https 交给 WebView，其余 scheme（baiduboxapp://、intent://、tel: 等）一律吞掉，
  不加载也不报错；API 23 用 String 重载兜底。
- `AndroidManifest.xml` 补 `android.permission.ACCESS_NETWORK_STATE`；
  `diagnosticsJson()` 对 `getActiveNetwork()` 做 null 检查，无网络时显示 NONE 而非 ERROR。
- 桌面入口从 BootProbeActivity 改回 MainActivity（正式版直接进浏览器）；
  BootProbeActivity 保留备用，诊断面板仍可从浏览器内右下角徽标打开。
- 构建号同步：`MOBILE_BUILD` / `DIAG_BUILD` → `0.1.9-formal`；
  重新生成 global 脚本、加哈希、注入 index.html，并同步到 assets/public。
- 版本：versionCode 10 / versionName `0.1.9-formal`。

## 四、验证

- 71/71 测试通过（修正 `diagnostics.test.mjs` 写死构建号的断言，改为跟随常量，避免以后升版再失败）；
- `./gradlew assembleDebug` BUILD SUCCESSFUL；
- aapt 确认 versionCode=10、versionName=0.1.9-formal、
  `ACCESS_NETWORK_STATE` 权限存在、LAUNCHER=MainActivity、assets 内 shim 构建号 0.1.9-formal。

## 五、交付

| 文件 | SHA-256 |
|---|---|
| `android-dist/MiniBrowser-正式版-v0.1.9.zip` | `ac6b729be63ec3e6b151d11a93e33581ab9a264cbeebabc3b177b00977ce5a7e` |
| `android-dist/minibrowser-v0.1.9-formal.apk` | `f77a0d27edde0582b3ac4c8142075ddce6a99d351fbb90c22544b7cd59d24246` |
| `android-dist/README-正式版.txt` | — |

安装后直接点桌面图标进浏览器；遇到任何问题，点右下角「MB 诊断版」徽标即可打开诊断面板取证。
