# Mini Browser Android 阶段1：导航通道原生侧参数对齐（2026-11-21）

> 本轮目标：把上一轮落地的 `window.omnibox` 门面从「接口形状齐全」推进到「参数能被 Java 原生正确读取」。
> 真相源：`app.js`（调用方）、`electron/preload.cjs` + `electron/main.mjs`（桌面语义基准）、
> `android-stage0/.../MiniBrowserPlugin.java`（原生接收方）。

## 一、发现的三层错配（不修则真机必挂）

| 层 | app.js / Electron 口径 | 阶段0 Java 口径 | 后果 |
|---|---|---|---|
| **参数形状** | 门面旧实现把位置参数打成**数组** `bridge(method, argsArray)` | `call.getString("url")` 按**命名 key** 取值 | 带参导航（ensure/activate/navigate/close）全部读到默认值 |
| **参数 key** | `preload.cjs:40` → `{tabId, url, incognito}` | Java 读 `id` / `url` / `activate` | 即便改成对象，`tabId` 也读不到 |
| **id 值域** | `app.js:1096` 生成 `tab-1-a3f2` | `TabState.create` 用 `UUID.randomUUID()` | `activate/close` 用 app.js 的 id 到 Java 必 `UNKNOWN_TAB` |
| **state 返回** | `app.js:1721` 读 `s.canGoBack/canGoForward` | 阶段0 只有 `getTabs`→`{tabs,activeId}` | 导航按钮被永久禁用 |

## 二、对齐方案（逐通道）

在 `omnibox-shim.mjs` 新增 `NAV_PARAM_CONTRACT` 作为**唯一真相表**，为每个通道定义
「app.js 位置参数 → Java 命名 JSObject」的适配器，并标注 Java 实际读取的 key（`toGetter`）。

| 通道 | app.js 调用 | Capacitor 方法 | 下发 JSObject | Java 读取 key |
|---|---|---|---|---|
| `ensure` | `ensure(tabId, url, {incognito})` | `createTab` | `{id, url, activate}` | `id`,`url`,`activate` |
| `activate` | `activate(tabId\|null, bounds)` | `switchTab` | `{id}` | `id` |
| `navigate` | `navigate(tabId, url, opts)` | `navigate` | `{url}` | `url` |
| `back`/`forward`/`reload` | `(tabId)` | `goBack`/`goForward`/`reload` | `{}` | 无参 |
| `close` | `close(id)` | `closeTab` | `{id}` | `id` |
| `state` | `state(tabId)` | `navState`（新增） | `{id}` | `id` |

**关键设计决策**

1. **id 幂等复用**：`ensure` 透传 app.js 的 `tabId`，Java `createTab` 接受外部 id；
   同 id 再次 ensure 不重复建标签，只更新 URL——对齐 Electron `ensureView` 语义。
   这样 `activate/close/state` 用同一 id 就能命中 Java TabStore，消除值域分叉。
2. **`incognito` / `bounds` 主动丢弃**：阶段0 无分区 WebView、布局由原生自管；
   不下发可避免 Java 误判，属明确的能力边界而非遗漏。
3. **`state` 用合成而非 `getTabs`**：阶段1 Java 新增 `navState` 返回
   `{canGoBack,canGoForward,loading,url}`（对齐 `main.mjs:4148`）；插件未就绪时
   shim 回退等价默认值，**绝不**返回 `{ok:false}` 或 `{tabs,activeId}`——后者会让
   `app.js:1725` 把导航按钮永久禁用。
4. **`activate(null, bounds)`**（回起始页，`app.js:1643`）下发空 id，由原生隐藏内容视图。

## 三、改动清单

**JS 侧**
- `android-bridge/omnibox-shim.mjs`：新增 `NAV_PARAM_CONTRACT`（8 通道适配器 + getter 契约）、
  `state()` 合成实现与 fallback；修复数组下发为命名对象下发。
- `android-bridge/omnibox-shim.global.js`：重新生成（IIFE，适配阶段0 `script-src 'self'` CSP）。
- `android-bridge/build-shim.mjs`：导出 `NAV_PARAM_CONTRACT` 供调试。
- `android-bridge/nav-param-alignment.test.mjs`：新增 10 条参数对齐契约测试。
- `package.json`：新增 `android:params:check`；`android:shim:test` 纳入对齐测试。

**Java 侧（android-stage0 源码）**
- `TabState.java`：新增 `create(url, externalId)`。
- `TabStore.java`：新增三参 `createTab(url, activate, externalId)`，幂等复用。
- `BrowserController.java`：三参 `createTab` 重载 + `navStateJson(tabId)`；
  `switchTab("")` 特判为隐藏内容 WebView（起始页语义），`loadActive`/`navigate` 确保内容可见。
- `MiniBrowserPlugin.java`：`createTab` 读取 `id`；新增 `@PluginMethod navState`。
  `@PluginMethod` 由 13 → 14 个。

## 四、验证结果

- `npm run android:shim:test`：**20/20 PASS**（原 10 + 对齐 10）。
- 参数对齐测试覆盖：全通道下发为对象非数组、`ensure` 下发 id/url/activate、
  `activate(null)` 空 id、`navigate` 只下发 url、无参通道空对象、`close` id、
  `state` 在桥未就绪/已就绪两种情况的返回形状、契约 `toGetter` 与 Java 源码 getter 静态对齐、
  `createTab` 透传 id 的静态断言。
- Java 结构检查：4 个改动文件大括号全平衡；14 个 `@PluginMethod` 齐全；新增方法均在位。
- 浏览器版 IIFE 语法检查通过并重新生成。

## 五、边界（未验证项）

- 本机无 JDK / Android SDK，Java 改动**未编译、未跑 JUnit、未构建 APK**——
  Java 侧仅做了结构 + 静态契约检查，真机编译需在 JDK21 + SDK35 环境执行。
- `state` 的 `loading` 字段阶段1 恒为 `false`（阶段0 无加载态查询），属已知降级。
- `activate(null)` 隐藏视图、`switchTab("")` 特判已在本轮补上，但**仅做静态结构检查，
  未在真机验证**（无 JDK/SDK）；可见性切换与起始页叠加效果需真机确认。
