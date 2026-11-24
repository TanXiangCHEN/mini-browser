# Mini Browser 安卓「打不开网页」根因确定与修复说明

日期：2026-11-22
修复版本：`0.1.3-nativebridge`（versionCode 4）
交付包：`android-dist/MiniBrowser-修复版安装包-v0.1.3.zip`
上一版：`0.1.2-diag`（诊断版，仅用于取证，已完成任务）

---

## 一、结论先行

**根因已确定，不是网络、不是网速、不是 WebView 版本、不是证书——是 Capacitor 插件代理从未被创建，导致所有导航指令卡在 JS 队列里，内容 WebView 从未被打开。**

真机诊断报告（你回传的那份）给出了决定性证据：

| 报告字段 | 真机实际值 | 含义 |
|---|---|---|
| 门面构建 | `0.1.2-diag` | 装的确是诊断版，JS 层正常加载 |
| `bridgeReady` | `false` | 桥代理不存在 |
| `methodCount` | `0` | 没有任何原生方法可用 |
| `pending` | `6` | 6 个导航调用卡在待发队列 |
| `eventsSubscribed` | `false` | 原生事件无法订阅 |
| 原生诊断 | `BRIDGE_UNAVAILABLE` | 所有原生接口调用失败 |
| 主 WebView 图片探测 | baidu/bing `OK` | **网络是通的**，排除网络层 |
| 导航测试 | `phase: started` 后 12 秒无事件 | 指令发出后没有任何原生回报 |

一句话：**页面全黑是因为根本没人去创建内容 WebView；而创建指令卡在了一个永远不会兑现的队列里。**

---

## 二、为什么之前反复修不好

前面几轮修的都是外围问题（HTTP 明文、混合内容、导航去重、桥注入竞态、失败文案、看门狗、缓存），这些修复本身没错，但都不是这次「打不开」的真正原因。真正的原因藏在 Capacitor 7 的一个机制变化里，而本地测试恰好把它掩盖了：

### 2.1 Capacitor 7 的桥机制

Capacitor 7 在 WebView 里注入的只有一个**底层对象** `window.Capacitor`，它带有：

```js
window.Capacitor.nativePromise('MiniBrowser', methodName, args)  // 调原生方法
window.Capacitor.addListener('MiniBrowser', eventName, cb)        // 订阅原生事件
```

但我们的门面 shim 读的是 `window.Capacitor.Plugins.MiniBrowser`——这是一个**插件代理对象**，它并不会自动出现。按照 Capacitor 官方机制，它必须由 JS 端显式创建：

```js
import { registerPlugin } from '@capacitor/core';
const MiniBrowser = registerPlugin('MiniBrowser');  // 这一步我们从未做
```

`registerPlugin` 内部最终也是调用 `cap.nativePromise(pluginName, method, options)` 生成代理（已核对 `node_modules/@capacitor/core/dist/index.js` 的 `createPluginMethodWrapper`）。

### 2.2 缺陷如何形成

- 我们的前端 `index.html` 从未引入 `@capacitor/core`；
- `app.js` 全文件 grep `registerPlugin` / `Capacitor` = **0 处**；
- 因此 `window.Capacitor.Plugins.MiniBrowser` 在真机上**永远不存在**；
- shim 的 `resolveBridge()` 每次返回 null → 121 个 omnibox 调用全部进入 pending 队列 → 10 秒后统一兑现为 `BRIDGE_UNAVAILABLE`；
- 于是 `ensure/createTab` 从未下发，原生内容 WebView 从未创建，页面全黑。

### 2.3 为什么本地 56 项测试全绿却没发现

所有本地测试和 CDP 模拟里，都以「测试替身」的形式**手工注入了** `window.Capacitor.Plugins.MiniBrowser = { createTab, navigate, ... }`。这相当于替真机完成了 `registerPlugin` 那一步，把真实缺陷完美掩盖。测试跑得越绿，离真机越远——这是本次最重要的教训。

---

## 三、修复方案

核心思路：**不再依赖不存在的插件代理，直接用 Capacitor 真正注入的底层 API 构造等价代理。**

### 3.1 JS 门面（omnibox-shim.mjs）

`resolveBridge()` 的解析顺序改为：

1. 测试注入的替身（保持测试兼容）；
2. 标准代理 `window.Capacitor.Plugins.MiniBrowser`（若将来引入了 core）；
3. **底层回退**：当 `window.Capacitor.nativePromise` 存在时，现场构造代理——
   - 遍历 `NATIVE_PLUGIN_METHODS`（从 Java `@PluginMethod` 源码 grep 得到的 27 个真实方法名），每个方法映射为
     `(args) => cap.nativePromise('MiniBrowser', method, args)`；
   - `addListener` 映射到 Capacitor 官方三参签名 `cap.addListener('MiniBrowser', event, cb)`；
   - 构造出的代理**挂载回** `window.Capacitor.Plugins.MiniBrowser`，使诊断面板等所有直接读标准位置的代码统一受益。

这与 Capacitor 官方 `registerPlugin` 生成 Proxy 的行为完全等价，但不依赖前端引入 core。

### 3.2 诊断面板（diagnostics-panel.mjs）

- 构建号升级为 `0.1.3-nativebridge`；
- 报告新增 `bridgeSource` / `capPresent` / `capNativePromise` / `capAddListener` 字段。
  下次若仍有问题，报告第 2 节能直接告诉我们：修复代码是否生效、底层 Cap 对象是否存在。

### 3.3 版本与构建

- `MOBILE_BUILD` / `DIAG_BUILD` / `versionName` 统一为 `0.1.3-nativebridge`；
- `versionCode` 4（上一版 3），配合脚本内容哈希与主 WebView 清缓存，避免覆盖安装残留旧逻辑。

---

## 四、验证结果

| 验证项 | 结果 |
|---|---|
| 单元测试 | **56/56 PASS**（新增 4 条真机根因回归测试）|
| 回归测试形状 | 故意**不提供** Plugins.MiniBrowser，只给底层 nativePromise/addListener，模拟真机 |
| CDP 安卓模拟 | 桥就绪 `true`、桥来源 `nativePromise`、原生方法数 `29`、**0 个 JS 异常** |
| UI 截图 | 面显示 `bridgeReady: true / 原生方法数 29 / 构建 0.1.3-nativebridge` |
| APK 审计 | 修复代码在包内：`buildNativeBridgeProxy`、`nativePromise`（8 处）、挂载回 Plugins、`NATIVE_PLUGIN_METHODS` |
| aapt | `versionCode=4 / versionName=0.1.3-nativebridge / compileSdk=35` |

关键回归测试（`native-bridge-regression.test.mjs`）锁定四种真机场景：
1. 无标准代理时底层 nativePromise 自动构造代理，方法齐全；
2. 代理挂载回 Plugins.MiniBrowser，诊断面板可直接读；
3. 事件订阅走底层 `addListener(plugin,event,cb)` 三参签名并转发到 app.js；
4. Cap 晚于 install 注入时，排队调用在底层代理出现后重放。

---

## 五、交付与操作

- **安装包**：`android-dist/MiniBrowser-修复版安装包-v0.1.3.zip`
  - APK SHA-256：`baaef8c75280c6fb646b098bbeb8e829d4db27f1eb0a6a5968281131a8dd889f`
  - ZIP SHA-256：`11c3a8a86d9da549c2d1aea6266fbcaa49c742aa47d29fe6655b16d1ee8a8ea1`
- 独立 APK：`android-dist/minibrowser-v0.1.3-nativebridge.apk`
- 手机说明：ZIP 内 `README.txt`

操作步骤：

1. **先卸载旧版**（设置 → 应用管理 → Mini Browser Stage 0 → 卸载），避免签名/缓存冲突。
2. 安装 ZIP 里的 APK，打开后确认右下角徽标为 `MB 诊断版 0.1.3-nativebridge`。
3. 地址栏输入 `https://www.baidu.com` 回车，等几秒——预期正常显示网页，不再全黑。
4. 若仍打不开：点徽标 →「刷新」→「复制报告」发回。重点看报告第 2 节的
   `bridgeSource`（应为 nativePromise）、`capNativePromise`（应为 true）、
   `bridgeReady`（应为 true）、原生方法数（应 ≥ 27）、排队中（应为 0）。

---

## 六、经验固化

1. **测试替身必须与真实环境的接口形状一致。** 手工 mock 掉关键依赖，会让测试变成「自我验证」，真机一击即溃。以后凡是涉及平台桥/原生注入的测试，至少保留一条「只有真实底层 API、没有语法糖代理」的回归用例。
2. **分层取证优先于叠加补丁。** 前几轮在外围修了 6、7 处都没收敛；诊断版一次取证就把问题从「猜」变成「定性」。遇到「反复修不好」，先做能自证的运行证据，再动手。
3. **框架升级要重新核对初始化契约。** Capacitor 从旧版「自动注册插件」变为 7.x 的「按需 registerPlugin」，我们没有同步，埋下从阶段 0 就存在的缺陷。
