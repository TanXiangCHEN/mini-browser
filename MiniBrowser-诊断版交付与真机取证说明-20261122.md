# Mini Browser 安卓诊断版交付与真机取证说明

日期：2026-11-22
版本：`0.1.2-diag`（versionCode 3）
交付包：`android-dist/MiniBrowser-诊断版安装包-v0.1.2.zip`

---

## 一、为什么做诊断版

上一轮 CDP 模拟已证明：JS 门面、导航参数、事件回填、失败文案归一化、网络与站点渲染在「等价环境」下全部正常；而你真机截图是 `undefined（错误码 -1）` 且**没有构建号**，与最新包输出不符。这意味着两件事：

1. 真机很可能没跑上最新包（缓存 / 覆盖安装 / 更早的 APK）；
2. 错误码 `-1` 是 Android WebViewClient 的 `ERROR_IO`，这一层模拟器无法复现，必须在真机取证。

诊断版的目的不是再猜一轮，而是**一次安装把四类证据全部带回来**：运行版本、桥状态、WebView 版本与网络、真实导航错误码。

---

## 二、诊断版新增了什么

### 2.1 应用内常驻徽标（解决「装的是哪一版」争议）
- **右下角**固定黑色胶囊：`MB 诊断版 0.1.2-diag`，无需触发失败即可见。
- 真机反馈第一版徽标在右上角与系统状态栏（时间/电量）重叠、无法点击，本版已移到**右下角内容区**（`bottom:76px; right:10px`），横幅与面板顶部也下移到 `76px` 避开状态栏；横幅层级低于面板，打开面板时自动收起，不再遮挡按钮。
- 状态可视化：加载中徽标变蓝显示「加载中…」；15 秒未收到原生完成/失败事件时弹黄色横幅「原生 15 秒未回报加载完成」；失败时徽标持续红色并显示错误码，横幅保留 30 秒。
- 失败横幅：`加载失败：code=-1 ERROR_IO · 构建 0.1.2-diag · WebView 120.0.6099.144`，截图即取证。

### 2.2 诊断面板（点徽标打开）
| 分区 | 内容 |
|---|---|
| 构建身份 | 面板构建号、门面构建号、应用 versionName/versionCode、WebView 包名与版本、Android SDK |
| 门面/桥 | `isElectron`、`windowId`、桥是否就绪、原生方法数、事件订阅状态、排队调用数 |
| 原生环境 | 网络类型（WIFI/蜂窝）、是否联网、UA、注入模式、混合内容策略、当前 URL |
| 原生事件缓冲 | `loadUrl / pageStarted / pageFinished / progress100 / ERROR / SSL_ERROR` 的最近 60 条，含**真实错误码与描述** |
| 网络探测 A | 主 WebView 侧 `Image` 探测 baidu / bing / example（绕开 CSP connect-src 限制） |
| 网络探测 B | 原生 `HttpURLConnection` 探测，判断手机网络/DNS 是否通 |
| 导航测试 | 以 app.js 相同的 `ensure→activate→navigate` 链路打开内容 WebView |
| 事件时间线 | 最近 60 条 JS 事件与探测结果 |

一键「复制报告」导出约 1.7 KB 纯文本，可直接粘贴回传。

### 2.3 原生接口（新增到 MiniBrowserPlugin）
- `getDiagnostics()`：应用/设备/WebView/网络环境 + 内容 WebView 事件环形缓冲。
- `probeUrl(url)`：原生 HTTP 可达性探测，后台线程执行、主线程回调，避免卡死 UI。
- `BrowserController` 在 `loadUrl / onPageStarted / onPageFinished / onProgressChanged / onReceivedError / onReceivedSslError` 处写入诊断缓冲。

### 2.4 构建标识
- `MOBILE_BUILD`：`0.1.1-mobile` → `0.1.2-diag`，失败文案带新构建号。
- `versionCode 3`、`versionName "0.1.2-diag"`。
- 本地脚本 `omnibox-shim.global.js`、`diagnostics-panel.global.js`、`app.js` 均带内容哈希（`?v=`），杜绝覆盖安装后的旧缓存。

---

## 三、验证结果

| 验证项 | 结果 |
|---|---|
| 单元测试（桥/参数/媒体/性能/诊断，共 5 个文件） | **52/52 PASS** |
| CDP 模拟安卓 WebView（移动 UA、390×844、桥 mock） | 面板 API 已安装、徽标/门面构建号均为 `0.1.2-diag`、原生数据回填、失败横幅带错误码与 WebView 版本、**0 个 JS 异常** |
| 报告内容自检 | 含构建号、含 `ERROR code=-1`、含 WebView 版本 |
| APK 内容审计 | shim 与诊断脚本在 `assets/public/`，脚本顺序 shim < diag < app.js；`getDiagnostics`/`probeUrl`/诊断事件标记在 `classes4.dex`（分包） |
| aapt badging | `versionCode='3' versionName='0.1.2-diag'`，compileSdk 35，minSdk 23 |
| 编译 | JDK 21 + SDK 35，`BUILD SUCCESSFUL` |

模拟截图：`android-bridge/diag-panel-screenshot.png`
报告样例：`android-bridge/diag-report-sample.txt`

---

## 四、交付物

| 文件 | 说明 |
|---|---|
| `android-dist/MiniBrowser-诊断版安装包-v0.1.2.zip` | 手机文件安装包（APK + 快速安装说明） |
| `android-dist/minibrowser-v0.1.2-diag.apk` | 独立 APK |
| `android-dist/README-诊断版.txt` | 安装与取证步骤（ZIP 内为 `README.txt`） |

- APK SHA-256：`fbc7b0ef6433f8e2d9ac187a68fc2a80a823ec2f7a415ae78df7e55808c4836d`（4,518,398 字节）
- ZIP SHA-256：`c406ddf3a3d6c4da0e342617166b3bc961b75e46266507f3fa0970ea62bf7a28`（4,124,835 字节）

---

## 五、请按这个顺序操作

1. **先卸载旧版**（设置 → 应用管理 → Mini Browser Stage 0 → 卸载）。这是最关键的一步：没有构建号的旧截图说明当前手机里的包不对。若已装过第一版诊断包，也必须卸载后重装这份修复版。
2. 把 ZIP 里的 `MiniBrowser-诊断版.apk` 传到手机，点开安装（允许未知来源）。
3. 打开 App，确认**右下角**出现 `MB 诊断版 0.1.2-diag`。**没出现就说明没装上诊断版**。
4. 复现打不开网页：加载中徽标变蓝；15 秒无结果会弹黄色横幅；失败则弹红色横幅。这三种状态都请截图。
5. 点右下角徽标打开面板 → 依次点「刷新」「网络探测」「导航测试」→ 点「复制报告」，把文本发回。

---

## 六、拿到报告后如何判定根因

```
徽标不存在 / 报告无 0.1.2-diag
   → 仍是旧包，先解决安装与缓存问题，不进入下一步

bridgeReady=false 或 排队中>0
   → Capacitor JS 桥未注入（原生 evaluateJavascript 时序 / WebView 初始化问题）

原生事件缓冲出现 ERROR code=-1
   → WebView 网络层 I/O 失败。再看网络探测 B：
      原生 HTTP 也失败 → 手机网络 / DNS / ROM 限制
      原生 HTTP 成功   → 仅 WebView 网络栈问题（System WebView 版本/策略）

code=-11
   → HTTPS 证书校验失败（系统时间 / 公共 WiFi 劫持 / 证书链）

code=-8 且 pageStarted 后无 pageFinished
   → 站点响应慢或长连接导致加载不结束

两路探测都正常、导航测试也成功，但日常使用仍失败
   → 问题集中在特定站点或 app.js 的调用时序，按报告时间线继续定位
```

---

## 七、边界

- 本机没有真机或模拟器镜像，以上为代码层、APK 内容层和 CDP 等价环境的验证；**原生 WebView 层的最终结论必须靠你回传的报告**。
- 诊断版是 debug 签名，仅用于取证；如与旧版签名冲突，卸载后再装。
- 报告包含访问过的 URL 与 UA，不含密码或页面正文；如介意可删掉 URL 行再发。
