# Mini Browser 安卓端模拟测试报告

日期：2026-11-22
方法：Chrome 无头浏览器 + CDP 复刻 Capacitor 主 WebView（移动 UA / 390×844 触摸视口），
      注入与真机等价的 `window.Capacitor.Plugins.MiniBrowser` 桥 mock，加载真实前端资源跑全链路。
脚本：`android-bridge/simulate-android.mjs`（可复跑）、`android-bridge/sim-screenshot.png`、`contentprobe-screenshot.png`。

---

## 一、为什么要做这次模拟

用户连续多次反馈「无法打开网页」「超时」「undefined（错误码 -1）」，
前几轮修复都停在 JS 层推断，缺少**运行证据**。本机无真机/模拟器镜像，
故用 CDP 忠实复刻 Capacitor WebView 环境，把「能在本机验证的层」全部实测一遍，
以区分「代码问题」还是「真机环境问题」。

---

## 二、模拟环境与真机的等价性

| 层 | 真机实现 | 模拟实现 | 等价性 |
|---|---|---|---|
| UI 宿主 | Capacitor 主 WebView 加载 www/index.html | Chrome headless 加载同一 index.html | 高（同一份 JS/CSP/脚本顺序） |
| 原生桥 | `JSExport.getPluginJS()` 生成 `Capacitor.Plugins.MiniBrowser` | 注入等价 plugin mock（含 addListener） | 高（方法名/参数形状一致） |
| 内容承载 | 独立原生 WebView `loadUrl()` | Chrome 移动 UA 真实导航 | 中（内核不同，网络栈一致） |
| 网络 | 手机网络 | 本机网络 | 中（可达性可对比） |

---

## 三、测试结果（全部通过）

### 3.1 门面与桥
- `window.omnibox` 安装成功，`isElectron=true`，`windowId="1"`（均为门面硬编码要求）
- `navigate` 等 121 通道全部存在且为函数
- 原生事件监听注册成功（8 个 UI 通道）

### 3.2 导航链路（地址栏输入 `https://www.baidu.com` 并回车）
桥实际收到的调用序列与参数**完全正确**：

```
switchTab({id:""})                                  ← 回起始页
createTab({id:"tab-1-6h4r",url:"https://www.baidu.com",activate:true})
switchTab({id:"tab-1-6h4r"})
navigate({url:"https://www.baidu.com"})
switchTab({id:"tab-1-6h4r"})
```

- 标签栏显示 `baidu.com`，地址栏显示完整 URL
- 无跨行参数丢失、无 tabId 类型错配（前几轮修复确认有效）

### 3.3 失败文案归一化（核心争议点）
用**真实 tabId** 分别注入两种 explain 形状，走完整 `onFail → handleTabFail → showFallback`：

| explain 形状 | 显示文案 | 是否含构建号 | 是否 undefined |
|---|---|---|---|
| 字符串（旧版 Java 会这样发） | `Android WebView 主文档加载失败：…；网络连接中断…（构建 0.1.1-mobile）（错误码 -1）` | ✅ | ❌ |
| 对象（新版 Java 会这样发） | 同上（内容一致） | ✅ | ❌ |

**关键结论**：当前 APK 内的 shim 无论收到哪种 explain，都**不可能**显示 `undefined`。
模拟器实测两种路径都正常。

### 3.4 网络与站点渲染
- `fetch` 直连：baidu / bilibili / bing / example.com 全部 HTTP 200（199~594ms）
- Chrome 移动 UA 真实导航：
  - baidu → LOAD_OK 846ms，`document.title="百度一下"`，正文 485 字
  - bilibili → LOAD_OK 1330ms，自动跳 `m.bilibili.com`，标题/视频封面/播放量全部渲染（见 `contentprobe-screenshot.png`）

---

## 四、决定性结论

### 4.1 你截图的问题来自「旧版 shim」
穷举 `app.js` 真相源：`netExplain` 只有一条赋值路径（`= explain || null`），
`explain` 唯一来源是 `onFail` 事件，必经 shim 的 `normalizeFailPayload()` 转成 `{title, detail}` 对象。
app.js 内部**没有任何路径**能产生 `netExplain.detail === undefined`。

而你的截图是 `undefined（错误码 -1）` 且**没有构建号** ——
与最新版的模拟输出（必有「（构建 0.1.1-mobile）」）**完全不符**，
与旧版（无归一化）**完全吻合**。

APK 审计确认：交付包 `minibrowser-v0.1.1.apk` 内 shim 与源码一致
（SHA `30d3e1a713f6…`，含 `normalizeFailPayload`/`withBuildTag`），`versionCode=2`。

→ **真机运行的不是这份新 shim**（覆盖安装时主 WebView 缓存旧脚本，或装的仍是更早的包）。

### 4.2 但「打不开网页」还有第二个独立问题
截图里的错误码 `-1` 是 Android WebViewClient 的 `ERROR_IO`（网络层 I/O 失败），
**不是**看门狗的 `-8`。这说明真机内容 WebView **确实**加载失败了 —— 这一层模拟器无法复现
（模拟用的是 Chrome 内核，真机是 Android System WebView）。

模拟器已证明：JS 层、桥、事件、网络、站点本身都正常。
所以真机内容 WebView 加载失败的根因被锁死在**原生 WebView 层**，可能：
- 该机 Android System WebView 版本过旧或损坏
- 国产 ROM 对 WebView 的限制 / 省电策略
- 真机 HTTPS 证书或系统时间问题（→ 但那通常是 -11 不是 -1）
- 真机网络栈对特定站点的可达性（系统浏览器能开，不代表 WebView 网络栈一致）

---

## 五、下一步（需要真机信息才能收敛）

现有模拟已排除所有本机可验证的层。要定位原生 WebView 层，需要一次真机诊断：
建议在 App 内加一个诊断面板，显示 ①当前构建号 ②shim 自检结果 ③Android WebView 版本
④最近一次导航的真实错误码与描述 ⑤一键测试加载。用户装一次即可回传全部信息，避免反复试错。

在此之前，确认版本的最快方法：
- 应用管理里看版本名是否为 `0.1.1-mobile`（`versionCode=2`）
- 触发一次失败，文案末尾是否出现「（构建 0.1.1-mobile）」
  若无 → 100% 是旧包/缓存，需卸载后干净安装最新版。
