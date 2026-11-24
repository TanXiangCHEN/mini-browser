# 迷你浏览器手机端「超时无法进入任何网页」根因与修复

日期：2026-11-21　范围：Android 阶段1（Capacitor 7 + 原生内容 WebView）

## 一、结论先行

网页打不开**不是网络问题，也不是性能问题**，而是导航指令根本没有被送到原生 WebView。

根因是一处 **Capacitor JS 桥初始化竞态**：门面脚本在同步执行时把「还没注入的桥」当成不存在并永久锁定，导致此后所有 `ensure / activate / navigate` 调用静默失败，界面永远停在加载态。之前的提速版修的是「网页下载两遍」和混合内容等性能/兼容问题，与此根因无关，所以装了之后仍然打不开。

## 二、失败链条（逐步）

| 环节 | 发生了什么 |
|---|---|
| 1 | `index.html` 里 `omnibox-shim.global.js` 是 body 末尾的同步 `<script>`，在 `app.js` 之前执行 |
| 2 | 旧 `install()` 此刻读取 `window.Capacitor?.Plugins?.MiniBrowser ?? null`，把结果存进闭包常量 `bridge` |
| 3 | Capacitor 7 的 JS 桥由 native 用 `evaluateJavascript` 注入，时机**晚于**同步脚本 → 第 2 步读到 `null` |
| 4 | `bridge = null` 被永久锁定，之后每次导航都走 `BRIDGE_UNAVAILABLE` 分支，直接返回、不抛错 |
| 5 | `addListener` 也因 `bridge` 为假从未注册 → 原生 `onLoading(false)/onFail` 事件永远到不了界面 |
| 6 | `app.js` 的 Electron 分支在发导航前 `clearTimeout` 掉了自身 8 秒超时，只等原生事件收尾 |
| 7 | 结果：内容 WebView 停在 `about:blank`，UI 一直转圈——用户看到的就是「超时、任何网页都进不去」 |

**为什么之前 38/38 测试全绿却真机全挂**：所有测试都把 mock 桥直接传给 `createFacade({ capacitorBridge: mock })`，桥在第 2 步那一刻就已存在，恰好绕开了竞态。测试覆盖的是一个真机上不存在的时序。

## 三、修复内容（`android-bridge/omnibox-shim.mjs`）

1. **动态解析桥**：新增 `resolveBridge()`，每次调用都读 `window.Capacitor?.Plugins?.MiniBrowser`，不再缓存 null。
2. **导航指令排队重放**：桥未就绪时把调用压入 `pending` 队列，`scheduleFlush()` 每 100ms 轮询（约 10 秒上限），桥到位后按原顺序重放并兑现 Promise。用户在桥就绪前点的网址不会丢。
3. **事件订阅补挂**：`subscribeNativeEvents()` 幂等，创建时若桥已在立即挂；否则等桥到位后自动补挂 `addListener`，`onTitle/onUrl/onLoading/onFail` 等事件恢复。
4. **安装逻辑调整**：`install()` 不再缓存桥，改为主动触发一次桥探测。
5. **12 秒导航看门狗**：`navigate` 后若 12 秒内既没收到 `loading:false` 也没收到 `fail`，门面主动合成一个带解释的 `fail` 事件，让界面退出转圈并提示检查网络。覆盖「WebView 网络挂起、既不完成也不报错」的场景。
6. **环境区分**：仅浏览器环境（存在 `window`）才排队；纯 Node 无桥时立即返回 `BRIDGE_UNAVAILABLE`，保持原测试语义。

## 四、验证

- 新增 3 条回归用例：桥延迟注入时指令按序重放、事件在桥到位后补挂、看门狗常量存在。
- 全套安卓测试：**41/41 PASS**（此前 38）。
- `bridge:check`：121 个 `omnibox` 通道无回归。
- APK 编译：`BUILD SUCCESSFUL`（JDK21 + SDK35）。
- APK 内容审计：`resolveBridge` / `scheduleFlush` / `NAV_WATCHDOG_MS = 12000` 均已打进 `assets/public/omnibox-shim.global.js`。

## 五、交付物

- 文件安装包：`android-dist/MiniBrowser-手机端安装包-v0.1.0.zip`
  - APK SHA-256：`8411bff142d336dd1a60169dc43d0665158acabe4c8453279e45bb2003c097bc`
  - ZIP SHA-256：`784b1c69046ddf3993bd71939e3d24fc3d349c96ddb236d631d59b6b219cbe71`
  - 内含 `MiniBrowser-Android.apk` + `README.txt`（已注明本版为「连通性版」）
- 裸 APK：`android-dist/minibrowser-v0.1.0.apk`（与包内同一文件，大小 4,701,593 字节）

## 六、请这样验证

1. 从 ZIP 取出 `MiniBrowser-Android.apk` 传到手机。
2. 若之前装过旧版：先**卸载**再装（避免数据/签名残留）。
3. 打开 App，在地址栏输入 `https://www.baidu.com` 之类常见网址。
4. 预期：正常进入网页；若某站无响应，约 12 秒后会出现带原因的提示而不是无限转圈。

## 七、边界与后续

- 本机没有真机/模拟器，以上为代码层与 APK 内容层验证，最终渲染需手机实测确认。
- 若覆盖安装后**仍**打不开，请告知：是否能进入起始页、输入网址后是全白还是一直转圈、是否出现 12 秒提示。据此可进一步区分「桥仍未注入」与「WebView 网络层受限」。
- 经验固化：Capacitor 插件门面禁止在同步脚本里一次性缓存桥对象；测试必须包含「桥延迟注入」场景。
