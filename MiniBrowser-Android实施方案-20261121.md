# Mini Browser Android 版实施方案（全部决策已确认）

> 分析对象：`C:\Users\谭向晨\Desktop\hhhhhhhhh`（本地 Electron 版 Mini Browser）
> 依据：对 `package.json` / `electron-builder.yml` / `electron/main.mjs`（8032 行）/ `electron/preload.cjs`（225 行）/ `app.js`（8472 行）/ `electron/grabber/`（11 个文件）/ `src/`（26 个 TS）的源码静态审计
> 前序文档：`MiniBrowser-移动端部署可行性分析-20261120.md`
> 更新日期：2026-11-21

---

## 一、已确认的四项决策

| 决策项 | 结论 | 对方案的影响 |
|---|---|---|
| 目标平台 | **仅 Android** | 砍掉 iOS 全部工作量（原估 4–6 周），不受 App Store 2.5.6 强制 WebKit 限制；内核用系统 WebView，无审核约束 |
| 多标签语义 | **接受“切走即暂停”** | 多标签方案锁定为「单 WebView 复用 + 状态恢复」，不做 WebView 实例池。这是最省内存、也最省工期的解法 |
| 媒体抓取 | **必须保留** | `electron/grabber/` 全链路需要移植，包含 B 站解析、分片下载、AES 解密、防盗链中转和边下边播缓存 |
| 媒体输出 | **带声音的单文件 MP4，接受约 +20 MB 体积** | **一期接入 ffmpeg-kit**，不再把音视频合并延后；优先直接重封装，编码不兼容时才转码 |

**修正后的总工期：9–12 周（单人）**。仅 Android 使 iOS 工作量完全出局；ffmpeg 一期必做使媒体阶段比原估算增加约 1 周集成与验证工作。

> 体积说明：约 +20 MB 是用户已接受的工程预算，不是所有设备上的固定增量。最终增量取决于 FFmpeg 构建变体、启用编解码器和 ABI；多 ABI 通用 APK 的增幅可能更大，应以实际 AAB/APK 构建结果为准。

---

## 二、方案确定：Capacitor + Android 系统 WebView

### 2.1 分层映射

```
┌─────────────────────────────────────────┐
│  app.js (8472 行) + app.css + index.html │  ← 原样保留，仅补移动端响应式
├─────────────────────────────────────────┤
│  window.omnibox 门面（110 通道 / 192 引用）│  ← 重写为 @JavascriptInterface 桥
├─────────────────────────────────────────┤
│  Kotlin 服务层（对应 main.mjs 8032 行）   │  ← 重写：导航/网络/存储/抓取/下载/合并
├─────────────────────────────────────────┤
│  Android WebView + ffmpeg-kit + Activity  │  ← 替代桌面视图与 ffmpeg 进程
└─────────────────────────────────────────┘
```

### 2.2 为什么前端能基本保全

实测 `app.js` 中 `require` 0 次、`import` 0 次、`process.` 0 次，所有原生能力都走 `window.omnibox`。更关键的是——**标签操作在 UI 层已经是纯函数调用**：

```
app.js 内已存在：createTab({url, kind, activate}) / closeTab(id) / switchTabBy(±1)
```

这意味着「多标签」在产品层是抽象的，Android 侧只要实现这些函数背后的通道，**`app.js` 一行不用改**。

### 2.3 多标签实现（“切走即暂停”版）

既然接受切走即暂停，方案就非常轻：

```
Tab 模型（Kotlin）：
  data class TabState(
    val id: String,
    val url: String,
    val title: String,
    val favicon: String?,
    val scrollY: Int,
    val formSnapshot: String?,   // 可选：表单值序列化
    val backForwardList: List<String>?
  )

切换逻辑：
  switchTab(id):
    1. 保存当前 Tab 状态（scrollY + 可选表单值）
    2. 单 WebView.loadUrl(目标 Tab 的 url)
    3. 页面加载完成后恢复滚动位置与表单值
```

**关键取舍**：不做 `saveState()` / `restoreState()`（Android WebView 的 Bundle 序列化在跨版本上不稳定，且体积大）。改用「**URL + 滚动位置 + 表单值**」三元组恢复。代价是切回时页面会重新加载（已确认可接受），收益是实现简单、内存恒定。

**内存目标**：单 WebView 常驻，普通浏览时目标 150–250 MB。该目标不包含 FFmpeg 转码峰值；若执行重编码，需单独限制任务并发并监测内存、CPU 与设备温度。

---

## 三、媒体抓取链路移植（重点）

### 3.1 实际模块盘点

`electron/grabber/` 共 11 个文件、约 21 万字节：

| 文件 | 大小 | 作用 | 移植方式 |
|---|---|---|---|
| `content-preload.cjs` | 87 KB | 页面内注入：嗅探媒体地址、去广告 CSS | ⚠️ 改注入方式（见 3.2） |
| `bilibili.mjs` | 19 KB | B 站专用解析（含 WBI 签名、清晰度选择） | 🟢 逻辑可近乎直译到 Kotlin |
| `stream.mjs` | 17.5 KB | 分片下载、合并、进度上报 | 🟡 改 OkHttp + 协程 + FFmpeg 合并 |
| `playback-cache.mjs` | 10 KB | 边下边播缓存 | 🟡 改本地代理 + 文件缓存 |
| `media-relay.mjs` | 10 KB | 媒体中转（绕 Referer/防盗链） | 🟡 改本地代理请求头处理 |
| `stream-diagnosis.mjs` | 8.3 KB | 流诊断（可用性判定） | 🟢 纯逻辑，易移植 |
| `netguard.mjs` | 6 KB | 网络守卫（防 SSRF/内网访问） | 🟢 纯逻辑 |
| `freshness.mjs` | 5.8 KB | 链接时效性判定 | 🟢 纯逻辑 |
| `aes128.mjs` | 3.9 KB | AES-128 解密（HLS 加密流） | 🟢 直译 |
| `protocol.mjs` | 1.3 KB | 自定义协议常量/拼装 | 🟢 直译 |
| `selftest.mjs` | 34 KB | 自测用例 | 🟢 可作移植验收基准 |

### 3.2 最大改造点：`content-preload.cjs`（87 KB）

这是页面内注入脚本，靠 Electron 的 `webContents.executeJavaScript` / preload 注入。Android 侧对应 `WebView.evaluateJavascript()`，但有三个限制：

- **无 preload 时序**：必须在 `onPageStarted` 后尽早注入，且有被页面 CSP 拦截的风险。缓解：用 `WebViewClient` + `shouldInterceptRequest` 在 HTML 流里插入 `<script>` 标签（注入点在 `<head>` 首个 script 前）。
- **无 Node API**：87 KB 里若用到 `require` / `Buffer` 会失效，需替换为纯浏览器 API。
- **iframe / 跨域**：Android WebView 无法向跨域 iframe 注入，B 站播放器若在 iframe 内会失效。需实测确认。

**建议**：先花 2 天做注入验证，确认 B 站主站与播放页可正常注入，再动其余模块。

### 3.3 ffmpeg-kit：一期必做，输出单文件 MP4

源码实测（`main.mjs` 1231–1252 行）表明桌面版 ffmpeg 是可选能力：

```
/** ffmpeg 可选：找到就转封装 / 合并音视频；找不到就纯字节拼接（TS / fMP4 仍可播放） */
if (process.env.OMNIBOX_GRABBER_NO_FFMPEG === "1") return (ffmpegPath = "");
```

桌面版存在“未装 ffmpeg”的退化分支，但**Android 产品决策已明确：不接受音视频两个文件，必须交付带声音的单文件 MP4**。因此 Android 一期把 ffmpeg 从可选能力改为正式依赖。

#### 处理策略

1. **优先重封装，不重编码**：当输入轨与 MP4 容器兼容时，使用等效于 `ffmpeg -i video -i audio -c copy -movflags +faststart output.mp4` 的处理，保留原始画质与音质，速度主要取决于磁盘 I/O。
2. **不兼容时才转码**：若编码不受 MP4 容器或目标播放器支持，则转入重编码路径，并明确提示耗时、耗电和可能的质量损失。
3. **B 站 DASH**：分别下载视频轨与音频轨到临时目录，校验完整性后合并；成功后输出一个 MP4，再清理临时分片与独立音视频文件。
4. **HLS**：沿用 `aes128.mjs` 解密与 `stream.mjs` 分片处理，FFmpeg 负责封装/合并；不能把 TS 或 fMP4 的简单字节拼接误当作 DASH 音视频合并。
5. **任务控制**：FFmpeg 任务串行执行，支持取消、超时、失败重试与临时文件回收；下载与合并都在前台服务任务中执行，避免进程被系统回收。
6. **构建与合规**：选择满足 MP4/H.264/AAC 处理需求的最小 FFmpeg 构建变体，按 ABI 测量体积，并在发布前核对 FFmpeg 及所用编解码器的许可证要求。

> 不承诺“所有来源均可无损复制进 MP4”。能否 `-c copy` 取决于实际编码；首周必须用真实 B 站样本验证，不兼容样本要有明确转码或失败提示。

### 3.4 自定义协议 → 本地 HTTP 代理

`protocol.mjs` 仅 1.3 KB，是常量拼装。Electron 侧媒体 URL 经自定义协议中转，Android 侧改用**本地 HTTP 代理**监听 `127.0.0.1:<port>`，能力等价且更简单，还能顺带解决 Referer/防盗链（`media-relay.mjs` 的逻辑可直接跑在代理层）。

---

## 四、分阶段实施计划（9–12 周）

### 阶段 0：技术验证（1 周）— 四项都必须过

| # | 验证项 | 通过标准 | 不通过则 |
|---|---|---|---|
| 1 | `app.js` 在 Android WebView 能否跑起来 | 首页渲染、地址栏可用、无白屏 | 排查 ES 语法级别 / 缺失 API |
| 2 | `content-preload.cjs` 能否注入 B 站播放页 | 能嗅探到媒体地址 | 改注入时机或改拦截 HTML 插入 |
| 3 | 标签切换恢复体验 | 切换 < 500 ms，滚动位置正确恢复 | 调整恢复策略（存/不存表单值） |
| 4 | ffmpeg-kit 音视频合并 | 真实 DASH 样本输出单个有声音 MP4；音画同步、时长正确、可拖动播放 | 调整封装参数；不兼容编码进入转码路径；核对 ABI/编解码器构建 |

**产出**：一个能打开网页、能切标签、能在 B 站嗅探到地址、能把样本音视频合成单文件 MP4 的 APK。**这一步跑通，后面主要是工程移植；跑不通，就要回到路径或媒体方案选型。**

### 阶段 1：MVP 骨架（4–5 周）

- Capacitor 工程 + 单 WebView 外壳
- 桥接层按调用频次分批移植，优先级：
  1. 导航类（`navigate` / `goBack` / `goForward` / `reload` / `stop`）
  2. 标签类（`createTab` / `closeTab` / `switchTabBy` / `getTabs`）
  3. 设置读写（`getSettings` / `setSettings`）
  4. 地址栏（`getSuggestions` / `search`）
- 多标签：单 WebView + URL/滚动/表单恢复
- 广告拦截：`shouldInterceptRequest` 复刻现有规则集
- 存储：Room（书签、历史、设置）

### 阶段 2：媒体抓取与 MP4 输出（4–5 周）

- 本地 HTTP 代理（替代 `protocol.mjs` + `media-relay.mjs`）
- `stream.mjs` → OkHttp 分片下载 + 协程进度
- `bilibili.mjs` → Kotlin 直译（WBI 签名、清晰度选择）
- `aes128.mjs` / `freshness.mjs` / `netguard.mjs` / `stream-diagnosis.mjs` 纯逻辑直译
- `playback-cache.mjs` → 本地代理缓存层
- **一期接入 ffmpeg-kit**：音视频轨重封装为单文件 MP4；不兼容编码才转码
- 实现临时目录、剩余空间预检、任务取消/超时、失败清理与断点状态
- **用 `selftest.mjs` 的 34 KB 用例做移植验收**，另补单文件 MP4 的真实设备播放验证

### 阶段 3：收尾（1 周）

- 剩余桥接通道补齐（110 通道清单逐项打勾）
- 下载管理、无痕模式（独立 CookieManager）
- 按 ABI 构建 AAB/APK，记录实际体积增量，内测分发

---

## 五、桥接层迁移清单（防遗漏）

110 个通道是机械工作，但**最大的风险是漏**。建议用下表管理：

| 分组 | 估算通道数 | 优先级 | 状态 |
|---|---|---|---|
| 导航与地址栏 | ~20 | P0 | ☐ |
| 标签管理 | ~15 | P0 | ☐ |
| 设置与偏好 | ~12 | P0 | ☐ |
| 书签 / 历史 | ~12 | P1 | ☐ |
| 媒体抓取与 MP4 合并 | ~18 | P1 | ☐ |
| 下载管理 | ~10 | P1 | ☐ |
| 广告拦截规则 | ~8 | P1 | ☐ |
| 诊断 / 其他 | ~15 | P2 | ☐ |

**校验方法**：以 `app.js` 中 192 处 `window.omnibox.*` 引用为唯一真相，逐个断言“Android 侧已实现”。建议写一个脚本扫描 `app.js` 提取全部 `omnibox.xxx(` 方法名，与 Kotlin 侧 `@JavascriptInterface` 方法名做集合比对，差集即为漏项。

---

## 六、媒体输出验收标准

| 项目 | 一期通过标准 |
|---|---|
| 文件数量 | 下载完成后只向用户交付 1 个 MP4；临时音视频轨和分片自动清理 |
| 声音与画面 | 有声、有画面，音画同步，时长与源一致 |
| 播放兼容性 | 至少通过系统播放器与一款主流第三方播放器实测，可拖动进度 |
| 处理策略 | 兼容编码优先 `-c copy`；转码必须可识别、可取消、可提示 |
| 异常处理 | 空间不足、网络中断、FFmpeg 非零退出、App 被切后台均有明确状态，不留下假完成文件 |
| 性能与资源 | 同时最多 1 个 FFmpeg 任务；记录重封装/转码耗时、峰值内存和临时空间 |
| 包体 | 记录每个 ABI 的实际增量，核验是否符合约 +20 MB 预算 |

---

## 七、风险清单（最终决策版）

| 风险 | 等级 | 状态变化 | 缓解 |
|---|---|---|---|
| Electron 无移动端支持 | 🔴 定局 | 前提，非风险 | 必须换容器 |
| ~~iOS 强制 WebKit~~ | — | ✅ **已消除** | 不做 iOS |
| ~~多标签模型不匹配~~ | — | ✅ **已消除** | 单 WebView + URL/滚动/表单恢复 |
| ~~DASH 只能产出两个文件~~ | — | ✅ **已通过决策消除** | 一期 ffmpeg-kit 合并为单文件 MP4 |
| `content-preload` 注入失败 | 🔴 高 | 持续重点 | 阶段 0 必须验证；备选：拦截 HTML 插入 script |
| 编码不兼容导致必须转码 | 🟡 中 | 新增 | 优先重封装；不兼容时明确提示，限制转码并发 |
| FFmpeg 包体或许可证不匹配 | 🟡 中 | 新增 | 选最小构建变体，按 ABI 实测，发布前做许可证审查 |
| 长视频临时空间不足 | 🟡 中 | 新增 | 下载前预估空间，临时目录可清理，失败不交付半成品 |
| 后台下载/合并被系统终止 | 🟡 中 | 保留 | ForegroundService + 可恢复任务状态 |
| 桥接通道遗漏 | 🟡 中 | 持续 | 脚本比对 `omnibox.*` 差集 |
| 内存压力 | 🟢 降低 | 单 WebView 改善普通浏览 | FFmpeg 任务串行，单独监测转码峰值 |
| 防盗链 / Referer 校验 | 🟡 中 | 保留 | 本地代理层统一加头 |

---

## 八、立即可以开工的顺序

1. **今天就能做**：搭 Capacitor 空壳，把 `index.html + app.css + app.js` 塞进去，看首页是否渲染 → 这是阶段 0 第 1 项，成本最低、信息量最大。
2. **本周**：完成 B 站播放页注入验证，并用真实 DASH 样本跑通 ffmpeg-kit 单文件 MP4 合并。
3. **下周**：完成标签切换恢复验证，定稿桥接清单与 FFmpeg 构建变体。
4. **阶段 0 四项验证全部通过后**，进入阶段 1；不再有产品决策待确认项。

---

*本报告全部源码数据来自静态审计：`main.mjs` 8032 行、`app.js` 8472 行、`preload.cjs` 225 行、`grabber/` 11 文件约 21 万字节、`src/` 26 个 TS。ffmpeg 可选性依据 `main.mjs` 1231–1252 行与 1745–1754 行的退化分支；Android 一期改为必做是用户产品决策，不是原项目现状。工期、体积、内存均为工程估算或目标值，非承诺值，须由阶段 0 和真实构建实测校准。*
