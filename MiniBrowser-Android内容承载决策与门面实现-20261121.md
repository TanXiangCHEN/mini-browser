# Mini Browser Android 内容承载架构决策与门面实现

> 日期：2026-11-21
> 决策人：WorkBuddy（手机端版本开发）
> 授权：用户「分析哪个更好，你来决定」
> 依据：app.js 源码逐行取证 + 阶段0源码包实测

---

## 一、决策结论

**内容承载选原生 WebView（非 DOM iframe）；在前端加 `window.omnibox` 门面 shim，伪装 Electron 让 app.js 走原生路径，app.js 一行不改。**

配套：**必须设 `isElectron: true`**（不是 false，见三·纠错）。

---

## 二、为什么这样选：三条路径的实测对比

`app.js:1917 loadTabUrl()` 有三条承载分支，逐条看在 Android 上能否成立：

| 分支 | 触发条件 | 依赖 | Android 可行性 |
|---|---|---|---|
| ① IS_KERNEL | `!IS_ELECTRON && http协议 && 非legacy` | `window.remoteKernel` + 服务端真实 Chromium 常驻 | ✕ 手机端无服务端，会白屏 |
| ② iframe + /proxy | 非 Electron 且非 kernel | 服务端 `/proxy?url=` 抓取；且被 X-Frame-Options / CSP frame-ancestors 拒绝；只读、登录与 SPA 受限 | ✕ 需服务端 + 能力退化 |
| ③ Electron 原生 | `!!(window.omnibox && window.omnibox.isElectron)` | `ensure/activate/navigate` 三件套 + 原生视图 | ✓ 阶段0 `BrowserController` 已实现单 WebView 承载 |

关键证据：

- `app.js:160`：`IS_ELECTRON = !!(window.omnibox && window.omnibox.isElectron)`——只要门面存在且 `isElectron` 为真值，即进入分支③。
- `app.js:1954-1967`：分支③调用 `window.omnibox.ensure(id,url)` / `activate(id,bounds)` / `navigate(id,url)`，全部由原生 WebView 承载，保留原始 origin（登录、SPA 正常）。
- `app.js:166` 注释明确：iframe 是「回退到旧的 iframe + /proxy 只读路径」，是降级方案。
- 阶段0 `MainActivity.installBrowser()` + `BrowserController` 已是「可信 UI WebView + 单独内容 WebView」结构，与分支③天然吻合。
- Capacitor 配置 `allowMixedContent: false`，UI 走 `http://localhost`，分支②的 proxy 无处可依。

**结论**：选③是唯一不退化、且与阶段0已有投入一致的路径。iframe 方案等于把桌面版早已放弃的降级路径搬到手机端，自找 X-Frame-Options / 服务端代理 / 只读限制三个坑。

---

## 三、纠错：上一轮我说错了 isElectron

我曾说「让 `isElectron()` 返回 false 走非 Electron 降级分支」——**错误**。源码取证：

- `app.js:160` 用的是 `!!(window.omnibox && window.omnibox.isElectron)`，是**存在性/真值判定**，全文件无任何 `isElectron()` 调用。
- `electron/preload.cjs:33` 桌面版给的是 `isElectron: true`（布尔属性，不是函数）。
- 若门面给 false 或缺省：Capacitor 的 UI 页是 http(s) 协议且无 `legacy=1`，`IS_KERNEL` 会变成 true（`app.js:169`），app.js 转去找不存在的 `window.remoteKernel` → **白屏**。

正确做法：**门面给 `isElectron: true`**，明确走原生路径，同时把 `IS_KERNEL` 顶掉。已用 app.js 原始判定式复现验证：isElectron=true → IS_ELECTRON=true、IS_KERNEL=false。

---

## 四、已落地实现

| 文件 | 作用 |
|---|---|
| `android-bridge/omnibox-shim.mjs` | 门面唯一真相源：121 通道全覆盖、isElectron=true、事件订阅、原生桥接映射、查询默认值 |
| `android-bridge/omnibox-shim.global.js` | 由 build-shim.mjs 生成的 IIFE 版，供阶段0 CSP（`script-src 'self'`）下 `<script src>` 直接加载 |
| `android-bridge/build-shim.mjs` | ESM → IIFE 生成器 |
| `android-bridge/omnibox-shim.test.mjs` | 10 条契约测试 |

门面设计要点：

1. **121 通道零遗漏**：`REQUIRED_CHANNELS` 与 `bridge:check` 真相源集合完全一致（差集双向为 0）。编写时手抄漏了 `newWindow`，被测试抓住并补上——正是防遗漏机制的价值。
2. **导航三件套 + 标签语义**桥接到 Capacitor 插件：`ensure→createTab`、`activate→switchTab`、`navigate→navigate`、`back→goBack`、`forward→goForward`、`reload→reload`、`close→closeTab`、`state→getTabs`。
3. **20 个事件订阅通道**提供注册表与 `emit()`，app.js 那 4 个无守卫订阅（onTitle/onUrl/onLoading/onFail）齐备，避免初始化即抛。
4. **查询类通道**返回带空状态默认值的 Promise（app.js 用 `await + .catch`），不伪造数据。
5. **setLayout 同步空实现**：app.js 在 rAF 里高频调用（`app.js:331`），原生 WebView 布局由 Native 管，不在 JS 侧做事。
6. 桥未就绪时一律返回已解析 Promise，不抛异常白屏。

---

## 五、本机验证结果

| 验证项 | 结果 |
|---|---|
| `node --test android-bridge/omnibox-shim.test.mjs` | **10/10 PASS** |
| 通道集合与 bridge:check 真相源双向差集 | **空**（121=121） |
| app.js 原始判定式复现 | IS_ELECTRON=true、IS_KERNEL=false |
| 无守卫事件订阅齐备 / 导航三件套齐备 | 均为 true |
| IIFE 版语法检查 + 模拟浏览器自动安装 | PASS，isElectron=true、121 通道、emit 可用 |

未验证：真机 WebView、原生桥实际下发、app.js 完整启动（需把原前端接入阶段0工程 + JDK/SDK/设备）。

---

## 六、阶段1接入步骤（给后续实现者）

1. 把原前端 `index.html` / `app.css` / `app.js` 复制进阶段0工程的 `www/`（替换夹具，保留 `fixture.js` 供回归）。
2. 在 `index.html` 中，**在 app.js 之前**加载门面：
   ```html
   <script src="omnibox-shim.global.js"></script>
   <script src="app.js"></script>
   ```
   注意 CSP：门面是同域独立文件（`script-src 'self'` 允许），不要用 inline script。
3. 原生侧：`MiniBrowserPlugin` 需补齐 `ensure/activate` 语义（当前阶段0是 `createTab/switchTab`，参数口径需与 app.js 对齐：`activate(id, bounds)` 的 bounds 是 CSS 像素矩形，原生 WebView 布局自行处理）。
4. 用 `window.__omniboxEmit('onTitle', {...})` 等从原生/调试侧触发事件，驱动 app.js UI。
5. 每补一批通道，跑 `npm run bridge:check -- --impl <阶段0源码目录>`；阶段1稳定后加 `--strict` 入 CI 卡「漏实现」。

---

## 七、风险与边界

- 门面只是**接口形状 + 下发通道**，不证明真机可用；原生能力是否落地取决于 Capacitor 插件实现。
- 阶段0 是夹具桥（`window.MiniBrowser.*`，不暴露给网页内容），门面把它转成 app.js 期望的 `window.omnibox.*`，可信边界仍由原生侧保证。
- `structuredCloneSafe` 用 JSON 序列化默认值，够用（默认值均为纯数据）；若将来默认值含函数/循环引用需替换。
- 本工作不改动原 `app.js`、不改动阶段0夹具源码，只在 `android-bridge/` 新增阶段1门面与测试。
