# MiniBrowser 诊断面板超时误报修复（2026-11-22）

## 一、0.1.9-formal 真机结果：浏览器功能正常

用户回传的 0.1.9-formal (code 10) 报告与截图显示：

- 构建身份正确：`面板构建/门面构建: 0.1.9-formal`、`appVersion 0.1.9-formal / code 10`；
- 0.1.9 两处修复生效：`network: WIFI / online: true`（权限修复）、
  报告里不再出现 `baiduboxapp://` 与 `net::ERR_UNKNOWN_URL_SCHEME(-10)`（协议拦截生效）；
- 稳定性：`lastCrash: (无)`、`bridgeReady: true / pending: 0 / eventsSubscribed: true`；
- **真实使用证据**：用户搜索「抖音」，导航到 `baidu.com/s?word=抖音`，
  `12:07:41.703 loading=true → 12:07:43.331 loading=false → 12:07:43.881 title=抖音 - 百度`，
  1.6 秒完成且标题正确。浏览器已可正常使用。

## 二、唯一异常：诊断面板 12 秒超时是代码误报

报告里 `12:07:43.610 [navtest] 12 秒内没有收到原生完成/失败事件` 看似异常，
但同一时间线中 12:07:31.987 已收到 `loading=false`、12:07:32.280 已收到 `title=百度一下`。

核对 `diagnostics-panel.mjs` 发现：`runNavTest()` 注释写「原生事件由 onLoading/onTitle/onFail
订阅回填」，但 `installDiagnostics()` 里三个订阅只做 `push()` 时间线和徽标更新，
**从未修改 `state.navTest.phase`**。因此 phase 永远停在 `dispatched`，
12 秒看门狗必然误报。这是诊断工具自身的缺陷，与浏览器导航、WebView 无关。

## 三、0.1.10-formal 修复

- 新增 `settleNavTest(phase, extra)`：仅当 phase 为 `dispatched` 时结算，防止迟到事件覆盖；
- `onLoading` 收到 `loading=false` → `native-loaded`；
  `onTitle` 收到标题 → `native-title`；`onFail` → `native-fail`（附 code/desc）；
- 新增 2 条测试：行为测试验证结算与幂等、静态测试锁死三个订阅都接入回填；
- 版本：versionCode 11 / versionName `0.1.10-formal`，构建号同步并重新生成脚本、同步 assets。

## 四、验证与交付

- 全套 **73/73 PASS**；`./gradlew assembleDebug` BUILD SUCCESSFUL；
- aapt 确认 versionCode=11、versionName=0.1.10-formal；APK 内含 `settleNavTest` 回填代码。

| 文件 | SHA-256 |
|---|---|
| `android-dist/MiniBrowser-导航诊断补丁版-v0.1.10.zip` | `4141570e6b596a5d9f688b5533f37df2206725b58e093f62c9a95c69630d6653` |
| `android-dist/minibrowser-v0.1.10-formal.apk` | `f227423532987c100397c2bcc123edf2ab74f38d1787294059a795aebb08c89d` |
| `android-dist/README-导航诊断补丁版.txt` | — |

**安装建议**：这是可选补丁，只让诊断报告更准确；浏览器用法无任何变化，不装也能正常上网。
