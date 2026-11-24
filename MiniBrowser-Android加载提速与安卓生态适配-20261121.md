# Mini Browser 手机端加载提速与安卓生态适配（2026-11-21）

> 现象：安装成功，但网页连接速度极慢、长时间无法进入。
> 结论：不是手机网络问题，而是 6 个设计问题叠加。逐项修复后出新 APK（性能版）。

## 一、根因与修复对照

| # | 根因 | 后果 | 修复 |
|---|---|---|---|
| 1 | 一次导航连发 `ensure→activate→navigate`，前两者各 `loadUrl` 一次 | **同一网页下载两遍**，速度直接砍半 | 新增 `loadUrlOnce` + 1.5s 去重窗口；`createTab` 加载后打标记，`navigate` 命中即跳过；真切换标签时清空标记 |
| 2 | `MIXED_CONTENT_NEVER_ALLOW` + Capacitor `allowMixedContent:false` | HTTPS 页里的 HTTP 图片/脚本全被拦，页面残缺、一直转圈 | 改 `MIXED_CONTENT_COMPATIBILITY_MODE`，Capacitor 侧同步开放 |
| 3 | 默认 WebView UA 含 `; wv`、`Version/4.0` | 国内门户/银行/视频站识别为旧内核，返回降级页或强制跳转，卡在加载 | 启动时去掉这两个标记，伪装普通 Chrome Mobile |
| 4 | 媒体探针每个候选发一次跨桥消息（上限 200）+ 性能观察器 buffered 重放全部资源 | 媒体多的页面加载期上百次跨 WebView→Native 调用 + UI 重渲染 | 改批量单次上报（上限 60），去掉性能观察器，load 后延时扫一次；原生 `cacheMediaBatch` 兼容旧格式 |
| 5 | 冷启动主动请求 `https://example.com` | 弱网/流量下拖慢首屏 | 改 `about:blank` |
| 6 | 本地检索引擎 `/api/query`、`/api/visit` 指向手机端不存在的服务 | 每次地址栏输入等 1.5s 超时，首启还批量 POST | 门面层只拦这两个确切路径立即失败，触发 app.js 内置降级，其余请求透传 |

## 二、为什么这叫「适应安卓生态」

这 6 项里有 4 项是**桌面 Electron 与安卓 WebView 的环境差异**导致的：

- 桌面版有本地检索引擎服务，手机端没有 → 必须立即降级而不是等超时。
- 桌面 Chromium 的 UA 与 WebView 不同 → 站点对 WebView 有专门的降级策略。
- 桌面版混合内容策略宽松，WebView 默认极严 → 中文站点大量 HTTP 子资源会被拦。
- 桌面版内容视图是独立进程，手机端是单 WebView + 跨桥消息 → 逐条上报在手机上代价远高于桌面。

修复思路统一为：**把桌面假设替换成移动端假设**，而不是让手机去迁就桌面的运行方式。

## 三、验证结果

- 单元测试：新增 6 条性能静态锁定测试，全套 **38/38 PASS**。
- 编译：`BUILD SUCCESSFUL`，JDK21 + SDK35。
- APK 审计：manifest `usesCleartextTraffic=true`；包内探针含批量上报文案；shim 含引擎护栏标记；`loadUrlOnce` / `cacheMediaBatch` 已在 `classes4.dex`。

## 四、交付物（性能版）

- APK：`android-dist/minibrowser-v0.1.0.apk`
  - 大小 4,701,593 字节
  - SHA-256 `841cc02641f474f03fe92d0d17dae85f5b877c0e0f5eafa00d5a6ce6f7becb42`
- 文件安装包：`android-dist/MiniBrowser-手机端安装包-v0.1.0.zip`（内含 APK + README）
  - SHA-256 `48bcc6479e05dbe65376b30678a71b04f33473a8885a8e9c89bd423ea488c966`

手机覆盖安装即可（若签名冲突先卸载旧版）。

## 五、边界与后续

- 无真机，提速幅度为代码层推定：消除重复下载理论上让加载接近翻倍，其余项为消除卡死/降级。
- 若某站点仍慢，可能是**目标站本身慢或本地 DNS 慢**，可用手机浏览器直接开同一网址对照：
  - 浏览器也慢 → 网络/站点问题，换 WiFi 或 4G/5G 对照。
  - 仅本 App 慢 → 反馈具体网址，继续针对性适配。
- 尚未做的进阶项：DNS 预解析/预连接、图片懒加载、站点级 UA 白名单。可按需再加。
