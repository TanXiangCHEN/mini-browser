# MiniBrowser 真正根因：WebView 线程违规（2026-11-22）

## 一、决定性证据

用户安装 0.1.7 启动探针后回传的报告（OPPO PKM110 / Android 16 API 36 / WebView 138.0.7204.179）：

```
thread=CapacitorPlugins
java.lang.RuntimeException: java.lang.reflect.InvocationTargetException
  at com.getcapacitor.Bridge.lambda$callPluginMethod$0(Bridge.java:859)
Caused by: java.lang.RuntimeException: java.lang.Throwable:
  A WebView method was called on thread 'CapacitorPlugins'.
  All WebView methods must be called on the same thread.
  (Expected Looper (main, tid 2) called on Looper (CapacitorPlugins, tid 86))
  at android.webkit.WebView.checkThread(WebView.java:2675)
  at android.webkit.WebView.getSettings(WebView.java:2011)
  at app.minibrowser.stage0.BrowserController.diagnosticsJson(BrowserController.java:448)
  at app.minibrowser.stage0.MiniBrowserPlugin.getDiagnostics(MiniBrowserPlugin.java:150)
```

## 二、根因

Capacitor 7 的 `@PluginMethod` 默认在 Bridge 的 `CapacitorPlugins` HandlerThread 上执行，
而 Android WebView 强制所有方法必须在创建它的线程（主线程）调用，否则直接抛 RuntimeException。

诊断面板在启动时自动调用 `getDiagnostics()` → 后台线程调用 `webView.getSettings()` → 未捕获异常 →
CrashGuard 保留原 handler → 系统杀进程。用户看到的就是「点图标后回桌面」。

这也解释了 0.1.4 之后一系列现象：插件从 0.1.4 起才真正注册成功，
此前插件方法从未执行到 WebView，反而不崩；一旦注册成功，所有插件方法都开始踩线程规则。
0.1.4 的「闪退」、0.1.5 的「白屏」、0.1.6 的「点图标回桌面」，主因都是这一条，
之前归因的二次注册竞争、布局时序只是叠加在其上的次要问题。

`call.resolve()/reject()` 内部同样会 `evaluateJavascript`，因此也必须整体在主线程执行。

## 三、修复（0.1.8-mainthread）

- `MiniBrowserPlugin` 新增 `onMain(call, work)`：把整个方法体（含 resolve/reject）投递到 `getActivity().runOnUiThread()`，并在内部用 `rejectSafely` 兜底；
- **全部 27 个 `@PluginMethod`** 统一包装，包括 `getTabs/createTab/navState/switchTab/closeTab/navigate/goBack/goForward/reload/getDiagnostics/getSettings/setSettings` 及媒体拷贝、grabber、下载控制等；
- 唯一例外 `probeUrl`：纯 `HttpURLConnection` 保留在后台线程，只在 `call.resolve` 时切回主线程；
- `grabberResetDir` 复用已包装的 `grabberChooseDir`，避免嵌套；
- `load()` 保持在 Bridge 构造期主线程同步布局，不再额外投递；
- 版本：versionCode 9 / versionName `0.1.8-mainthread`；桌面入口仍为 BootProbeActivity，便于先清记录再验证。

## 四、验证

- 新增 `android-bridge/android-mainthread-regression.test.mjs` 6 条：扫描所有 `@PluginMethod`，确保除两个特例外均以 `onMain` 开始、方法体内无裸 `call.resolve/reject`、`diagnosticsJson()` 位于 `onMain` 之后、`probeUrl` 仍在后台网络、`load()` 未被误投递；
- 修正 `nav-param-alignment.test.mjs` 两处过拟合断言（写死 `call` 变量名），改为变量名无关；
- 全套测试 **71/71 PASS**；
- `./gradlew assembleDebug` BUILD SUCCESSFUL；aapt 确认 versionCode=9、LAUNCHER=BootProbeActivity、dex 含 `MiniBrowser plugin method failed` 标记。

## 五、交付

| 文件 | SHA-256 |
|---|---|
| `android-dist/MiniBrowser-主线程修复版-v0.1.8.zip` | `ca285dc46a07135b24c000c5797a4f9f89d3fd5293981507c485562e11c38a89` |
| `android-dist/minibrowser-v0.1.8-mainthread.apk` | `35f47f20b55454d434dcb233335adb580eb32dbe8e0c7ddb753d45dec4f8b6ec` |
| `android-dist/README-主线程修复版.txt` | — |

## 六、用户验证步骤

1. 覆盖安装 0.1.8（无需卸载 0.1.7）。
2. 打开桌面「MiniBrowser 诊断」→ 点「清除崩溃记录并刷新」，确认两段都显示「（无记录）」。
3. 点「启动主应用」。浏览器正常出现并能打开网页即修复生效；若仍回桌面，复制诊断报告发回。
4. 确认生效后再出正式版，把桌面入口从诊断页改回浏览器。

## 七、经验

- Capacitor 插件方法默认运行在 `CapacitorPlugins` 后台线程，**不是主线程**；任何 WebView 操作以及 `call.resolve/reject` 都必须显式切回主线程。这条规则应作为插件层的硬约束并用静态测试锁死。
- 全局 UncaughtExceptionHandler 会把任何线程的未捕获异常变成「整个应用消失」，导致上层误判为启动失败或白屏；取证时务必区分「主线程 UI 未渲染」和「进程被杀」。
- 前面几层的「修复」之所以看似有效，是因为它们改变了时序，让崩溃发生得更早或更晚；只有真机堆栈能终结猜测。
