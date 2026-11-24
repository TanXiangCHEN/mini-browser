# Mini Browser Android 阶段0 桥接对账报告

> 日期：2026-11-21
> 对账工具：`npm run bridge:check -- --impl <阶段0源码目录>`
> 真相源：原 Electron `app.js` 的 121 个唯一 `omnibox.*` 通道
> 实现侧：阶段0 源码包（`MiniBrowser-Android-stage0-source.zip`，解包于 `android-stage0/`）

---

## 一、结论先行

阶段0 是 **Capacitor 可信 UI 夹具桥**，不是原 `app.js` 的通道实现。直接用它对 121 通道做覆盖统计会误导，必须分层看：

| 分层 | 数量 | 说明 |
|---|---:|---|
| 直接命中 | **2** | `navigate`、`reload`——命名与 app.js 一致 |
| 语义等价（别名） | **3** | `goBack→back`、`goForward→forward`、`closeTab→close` |
| 设备侧专用 | **8** | `getTabs/createTab/switchTab/getSettings/setSettings/mergeMedia/cancelMedia/getMediaCapabilities`——app.js 走内部函数或非 omnibox 通道，夹具自有 |
| 漏实现 | **116** | 阶段1–3 待补 |

> **红线**：语义等价仅表示命名映射，不等于 app.js 已在真机跑通。`MiniBrowserPlugin.java` 明确标注「This object is never added to arbitrary web content」，该桥不暴露给网页内容。**不得把 5 个命中说成「app.js 已覆盖 5 通道」**，实际是 0 个原前端通道经过真机验证。

---

## 二、两套机制的错配（阶段1核心缺口）

| 维度 | 原 Electron | 阶段0 夹具 | 影响 |
|---|---|---|---|
| 桥机制 | `contextBridge` → `window.omnibox.*` | Capacitor `@PluginMethod` → `window.Capacitor.Plugins.MiniBrowser.*` | 前端调用面完全不同，需门面 shim |
| 导航命名 | `back` / `forward` | `goBack` / `goForward` | 需别名映射或改前端 |
| 标签管理 | app.js 内部函数（createTab 16 次 / closeTab 12 次），**不走 omnibox** | 原生 `createTab/switchTab/closeTab/getTabs` | 阶段1要决定标签归前端还是原生，架构分叉点 |
| 可信边界 | preload 白名单 | 可信 UI WebView 专用插件，页面另走受限候选桥 | 阶段0的安全设计比桌面更严格，方向正确 |

**关键判断**：`app.js` 首行 `IS_ELECTRON = !!(window.omnibox && window.omnibox.isElectron)`。只要在手机端提供 `window.omnibox` 门面并让 `isElectron()` 返回 false，`app.js` 会自动走非 Electron 降级分支，无需改一行前端。因此阶段1的最优切入点是**补一层 `window.omnibox` 门面 shim**（把 121 通道映射到 Capacitor/原生能力），而不是改 `app.js`。这与实施方案第二节「前端基本保全」一致。

但前提是解决「内容承载」架构差异：桌面版用 iframe 承载网页（`tab.kind==='page'`），阶段0用原生单 WebView 承载。门面 shim 必须把 `createTab/activate` 等语义桥接到原生 WebView，而非 DOM iframe。这是阶段1需先定的架构决策。

---

## 三、本机实测（可复跑部分）

| 验证项 | 本机结果 | 环境 |
|---|---|---|
| 桥接对账工具（无参，真相清单） | PASS，121 通道 / 177 引用 | Node 22.22.2 |
| 桥接对账工具（对阶段0源码） | PASS，识别 13 原生方法，四层分类正确 | Node 22.22.2 |
| 阶段0 前端夹具测试 `npm run test:fixture` | **3/3 PASS**（exit 0） | Node 22.22.2 |
| 阶段0 纯 Java JUnit 测试（11/11） | 未复跑 | 本机无 JDK（PATH 无 java，无 Android Studio JBR）；原结果来自沙箱 JDK 21 |
| APK 构建 / 真机验收 | 未执行 | 本机无 JDK / Android SDK / 设备 |

---

## 四、对账工具升级记录

`scripts/check-android-bridge.mjs` 本轮从「仅 `@JavascriptInterface`」升级为：

1. 同时识别 `@JavascriptInterface`（Electron 完整桥）与 `@PluginMethod`（Capacitor 夹具桥）。
2. 内置语义别名映射 `goBack→back / goForward→forward / closeTab→close`，支持 `--aliases <file>` 自定义。
3. 四层分类输出（直接/等价/漏实现/设备专用），并显式打印「勿虚报覆盖」提示。
4. `--strict`：仅漏实现非零时退出码 1，供阶段1–3 做 CI 门禁（阶段0夹具场景默认不 fail）。

复跑命令：

```bash
npm run bridge:check
npm run bridge:check -- --impl android-stage0/MiniBrowser-Android/android/app/src/main/java/app/minibrowser/stage0
npm run bridge:check -- --impl <目录> --json
```

---

## 五、下一步建议（按优先级）

1. **定架构分叉点**：标签/内容承载归前端 iframe 还是原生 WebView？决定门面 shim 怎么写（阶段1最大风险）。
2. **写 `window.omnibox` 门面 shim**：先覆盖 121 通道中的 P0（导航 19 + 事件 20 + 设置 5 + 其他 5），让 `app.js` 自动走非 Electron 分支。
3. **把对账工具接入 CI**：阶段1起用 `--strict` 卡「漏实现」，每补一批通道跑一次差集。
4. **本机补 JDK 21 + Android SDK 35** 后才能复跑 Java 测试与 APK 构建；当前所有原生验证结论均来自阶段0沙箱报告，非本机实测。
