# Mini Browser 安卓端「页面加载失败 undefined（错误码 -1）」截图根因与修复

日期：2026-11-21
触发：真机截图——打开 `https://www.bilibili.com` 显示失败卡，文案为「undefined（错误码 -1）」，三个按钮「在新窗口打开 / 重新加载 / 仍然显示」。

## 一、先明确：这次是进步，不是倒退

截图里标签标题显示「b站bi…com」，说明**标题回填事件已生效**——即上一轮修复的「Capacitor 桥初始化竞态」已经解决，导航指令和原生事件通道都通了。这次是**加载失败提示本身**出了三个独立问题。

## 二、三个根因

### 根因 1：错误说明字段形状不匹配（直接导致「undefined」）

app.js 的 `showFallback` 这样渲染失败原因：

```js
tab.netExplain.detail + '（错误码 ' + tab.netCode + '）'
```

它期望 `explain` 是 `{ title, detail }` 对象。但两个发送方都发的是**字符串**：

- Java `emitFail()`：`event.put("explain", "Android WebView 主文档加载失败：" + desc)`
- shim 看门狗：`explain: 'Android WebView 在 12 秒内未回报页面完成…'`

字符串取 `.detail` → `undefined` → 界面显示「undefined（错误码 -1）」。

**修复**：
- shim 新增 `normalizeFailPayload()`，在 `emit('onFail')` 这个**唯一出口**统一把字符串 explain 转成 `{title, detail}`，并按 Android WebViewClient 错误码补中文归因（-1 I/O、DNS、-8 超时、-11 证书、-2 DNS 等）。
- Java `emitFail` 源头也改为发 JSObject 对象。
- 双保险：即使某一方漏改，出口归一化仍保证 app.js 拿到正确形状。

### 根因 2：12 秒看门狗误报（「错误码 -1」的来源）

错误码 -1 不是站点返回的，是看门狗合成的。旧逻辑：导航发出后 12 秒没收到 `onLoading(false)` 就报失败。但 bilibili 这类重站首屏在移动网络常需 12~20 秒——**正常加载被误判成失败**。

**修复**：
- 阈值 12s → **25s**。
- 超时后**先查原生真实状态** `facade.state(tabId)`，若页面其实已完成（`loading:false`）就不误报。
- Java `navStateJson` 原来 `loading` 恒为 false，现改为读真实的 `pageLoading` 字段（`onPageStarted`/`loadUrl` 置 true，`onPageFinished`/失败/进度 100% 置 false）。
- Java 加 `WebChromeClient.onProgressChanged`，进度到 100% 补发一次 `loading:false`，防止长连接站点不触发 `onPageFinished`。

### 根因 3：「在新窗口打开」按钮在手机上完全无效

app.js:6505 的按钮调用 `window.open(url, '_blank')`，但 WebView 初始化时设了 `setSupportMultipleWindows(false)`——`window.open` 是空操作，按钮点了没反应。

**修复**：
- 原生新增 `@PluginMethod openExternal`，用 `Intent.ACTION_VIEW` 调系统浏览器。
- shim 的 `install()` 拦截 `window.open`，对 http(s) 网址转交 `facade.openExternal`，返回 null（app.js 不依赖返回值）。

### 附带修复：HTTPS 证书错误白屏

新增 Java `onReceivedSslError`：证书校验失败（系统时间不对、公共 WiFi 劫持、旧证书链）时明确发 `fail` 事件（-11），不再白屏转圈。

## 三、验证

- shim 测试：41 → **44 条全 PASS**（新增 explain 归一化、openExternal、window.open 拦截；更新旧 12s 断言）
- `bridge:check`：121 通道无回归
- APK：`BUILD SUCCESSFUL`
- APK 内容审计：`normalizeFailPayload` / `NAV_WATCHDOG_MS = 25000` / `__omniboxWindowOpenPatched` 在 shim 里；`openExternal` / `onReceivedSslError` 在 `classes.dex` 里

## 四、新安装包

`android-dist/MiniBrowser-手机端安装包-v0.1.0.zip`（内含 APK + 快速安装说明）

- APK SHA-256：`45bf924672ddfdcc7674c87edb0717f59322488ec1788ce3d2e9576ed4be5071`
- ZIP SHA-256：`ef6f5ec3af2d2ad1c669830f051360584dd9b1900cf4125a8a66571fe1a64d63`
- APK 大小：4,701,593 字节

覆盖安装即可；若提示签名冲突，先卸载旧版。

## 五、边界与下一步

本机无真机/模拟器，以上为代码层 + APK 内容层验证。请覆盖安装后确认：

1. 打开 bilibili 是否不再秒弹失败卡（25s 内应能进入）
2. 失败时文案是否为可读中文而非 `undefined`
3. 失败卡「在新窗口打开」是否跳转到系统浏览器

若某站仍失败，把新的失败文案（现在会有具体原因）发回，可据此判断是 DNS、超时、证书还是站点自身限制。
