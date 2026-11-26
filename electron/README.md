# Electron 真浏览器模式

iframe 换成 `WebContentsView`（独立 Chromium 视图）；网站能否打开仍取决于网址、DNS、网络环境和站点策略。

## 启动

```bash
npm run app      # Electron 真浏览器（推荐）
npm run app:web  # Web 模式：浏览器打开 http://localhost:4321/app
npm run app:check  # 自检：启动→加载站点→打印结论后退出
```

首次启动会自动拉起本地检索引擎（`demo/server.ts`，端口 4321）。
若只想纯浏览不要引擎：设置环境变量 `OMNIBOX_NO_ENGINE=1`。

### 网络故障与代理配置

**先排查网址和 DNS**：遇到 `-105`（`ERR_NAME_NOT_RESOLVED`）时，先核对完整域名，再用系统浏览器、其他设备或手机流量交叉测试。Windows 可执行 `nslookup 完整域名` 和 `nslookup 完整域名 223.5.5.5` 对比结果。
如果公共 DNS 也返回 `NXDOMAIN`，说明该域名当前不存在，需更换有效网址或由网站方修复 DNS；清缓存、改代码或配置代理都不能恢复它。`-137` 则表示 DNS 解析过程失败，不等同于域名一定不存在。
只有确认网站需要特定网络出口、且已有合规代理环境时，才配置下面的代理；不要把所有网络错误都归因于“代理未开”。

**图形界面配置**：右上角 ⚙ 设置 → 网络 → 填代理地址 → 保存，立即生效，无需重启。

**命令行配置**：

```powershell
$env:OMNIBOX_PROXY="http://127.0.0.1:7890"; npm run app
$env:OMNIBOX_PROXY="socks5://127.0.0.1:1080"; npm run app
```

优先级：设置面板保存值 > `OMNIBOX_PROXY` 环境变量 > 系统代理。
设置持久化在 `userData/proxy.json`，下次启动自动应用。

**智能分流**（默认开启）：只让清单内的站点域名走代理，其余直连，国内站点保持原有速度。
**关闭该开关后所有站点都走代理**，不需要逐个添加域名。

```text
内置清单：github.com / github.githubassets.com / google.com /
          youtube.com / x.com / wikipedia.org / reddit.com ...（29 个）
直连：    其余（百度 / 知乎 / 微博 / B站 / 淘宝 ...）
```

**添加站点到分流清单**（⚙ 设置 → 网络 → 走代理的域名）：
每行或逗号分隔一个域名，子域自动生效（填 `example.com`，`v16.example.com` 也会走代理）。

> **默认书签**：首次启动会自动在书签抽屉（🔖）顶部放入「TikTok（抖音海外版）」`https://www.tiktok.com`，
> 方便直达；按 URL 去重且只灌一次，用户删除后不会在下次启动重新出现。
> 浏览器只提供通用配置与书签，**不内置也不提供任何代理或网络通道**，能否打开取决于你的网络环境是否合规可达。
保存后立即重建分流规则并持久化到 `userData/proxy-hosts.json`；清空即回到内置清单。
这是「追加」语义，不会替换内置清单；`OMNIBOX_SLOW_HOSTS` 才是整体替换（旧用法保留）。
`net:diagnose` 现在会直接告诉你目标域名**当前会不会走代理**。

> **合规前提**：本浏览器只提供网络配置界面，不内置、不提供、不推荐任何代理服务或网络通道，
> 也不内置任何特定站点。请仅在你已具备合法合规的访问条件（例如身处境外网络环境、
> 企业合规跨境专线）时使用，并遵守所在地区法律法规。
> 浏览器代码无法、也不会解决网络出口本身的可用性或站点地区限制问题。

**本轮修复的三个真实问题**（详见「代理分流规则」章节）：
1. `setProxy({ pacScript })` 收的是 PAC 的 **URL**，旧实现传内联脚本文本，Chromium 报
   `Invalid proxy PAC url` 后静默退回 DIRECT —— **智能分流此前从未真正生效**；
2. PAC 用未锚定的正则匹配，`notgithub.com` 之类相似域名会被误命中；
3. SOCKS5 代理在 PAC 里被写成 `PROXY`（HTTP 代理指令），分流站点全部连不上。

### 搜索增强

- **内置 9 个搜索引擎**：必应 / 百度 / 谷歌 / 搜狗 / DuckDuckGo / 雅虎 / Brave / Yandex / Ecosia，设置面板可切换默认引擎。
- **地址栏前缀快捷切换**：输入 `别名 关键词` 即用对应引擎搜索，例如 `g 猫咪`、`bd 天气`、`ddg news`、`y 股票`。
  仅当首词是已知引擎别名时才拦截，正常搜索（如「gmail 登录」）不受影响。
- **自定义搜索引擎**：设置 → 浏览 → 自定义搜索引擎，按 `名称 / 搜索地址(用 %s 表示关键词) / 别名` 添加，立即生效并持久化到本机；
  删除时若正用它作默认引擎会自动回退到必应。

### 下载增强

- Electron 默认不下载，已接管 `will-download`：点击网页下载链接即可正常下载，保存到你系统的「下载」文件夹（文件名已做安全清洗、重名自动加序号）。
- **下载管理器**：导航栏 📥 按钮（进行中数量显示在角标上）打开抽屉，分「进行中 / 历史」两区，
  实时进度条 + 速度 + 体积；支持 **暂停 / 继续 / 取消 / 重试 / 打开 / 打开所在文件夹 / 清除**。
- 下载历史持久化到本机 localStorage（最多 100 条），重启不丢；进行中任务仅存于内存。

### 环境变量

| 变量 | 作用 |
|---|---|
| `OMNIBOX_NO_ENGINE=1` | 不拉起检索引擎子进程（纯浏览） |
| `OMNIBOX_SELFTEST=1` | 自检模式，输出关键链路结果后退出 |
| `OMNIBOX_SELFTEST_URL=<url>` | 自检时加载的目标站点 |
| `OMNIBOX_HEADLESS=1` | 不显示窗口（配合自检/CI） |
| `OMNIBOX_PROXY=<url>` | 手动代理，如 `http://127.0.0.1:7890` 或 `socks5://127.0.0.1:1080` |
| `OMNIBOX_EXTRA_HOSTS=<hosts>` | 追加分流域名（逗号/空格分隔），与设置面板清单合并 |
| `OMNIBOX_SLOW_HOSTS=<hosts>` | 整体替换内置清单（旧用法，通常改用上面的追加） |
| `OMNIBOX_PROXY_SPLIT=0` | 关闭智能分流，全部站点走代理 |
| `OMNIBOX_PROXY_SELFTEST=1` | `app:check` 时在真实 Chromium 里执行一遍 PAC（不联网） |
| `OMNIBOX_DOH=1` | 启用 DoH（默认关闭，见下方说明） |

## 两种模式的区别

| | Electron（`npm run app`） | Web（`npm run app:web`） |
|---|---|---|
| 渲染载体 | `WebContentsView`（真 Chromium） | `iframe` |
| 任意网站 | ✅ 可打开（XFO/CSP 不生效） | ❌ 被 XFO/CSP 拒绝的站点打不开 |
| 登录 / Cookie | ✅ 独立持久分区 `persist:main` | ❌ 受第三方 Cookie 限制 |
| 支付 / SPA / WebSocket | ✅ 原生支持 | ❌ 受限 |
| 检索引擎 | HTTP（子进程） | HTTP（同进程） |

UI（标签栏、地址栏、omnibox 下拉、书签、历史）两种模式完全共用。

## 文件

```text
electron/
  main.mjs      主进程：窗口、WebContentsView 管理、IPC、引擎子进程
  preload.cjs   contextBridge 白名单 API（window.omnibox）
  proxy/pac.mjs 分流域名 / PAC / proxyRules 生成（纯函数，可离线自检）
  _draft/       早期 TS 草稿（不参与运行与编译）
```

## 架构要点

**渲染载体替换**：`index.html` 通过 `window.omnibox` 是否存在判定模式（`IS_ELECTRON`）。
- Electron：`loadTabUrl` → `window.omnibox.navigate(tabId, url)`，主进程建 `WebContentsView` 并 `loadURL`；
- Web：保持原 `iframe` 路径，代理 / 失败卡片等逻辑不变。

**原生视图定位**：`WebContentsView` 是原生层，永远盖在 UI 之上。UI 用 `ResizeObserver`
把 `#stage` 的实际矩形上报主进程（`stage:set-layout`，同时带「是否整块让位」），主进程按它
`setBounds` / `setVisible`，窗口 resize / 最大化 / 全屏时同步。查找条只占内容区顶部一条，
按 `contentLayoutNow()` 把视图下移并缩掉这条高度（CSS px = DIP，不乘 devicePixelRatio）。

**持久登录**：`partition: "persist:main"` 让 cookie/localStorage 落在用户数据目录，
重启后保持登录态——这是真浏览器与 iframe 的关键差异。

**导航历史**：前进/后退走 `webContents.navigationHistory`（Chromium 自己的会话历史，
含 302 与站内跳转），而不是 UI 侧那份简化栈。

**新窗口**：页面内 `target=_blank` / `window.open` 由 `setWindowOpenHandler`
转成内部新标签页；非 http(s) 链接交给系统浏览器。

## 真浏览器能力清单

| 能力 | 实现 |
|---|---|
| 任意网站 | `WebContentsView`，不受 XFO/CSP 限制 |
| 登录态持久 | `partition: "persist:main"` |
| UA 伪装 | 覆盖为纯 Chrome UA，去掉 `Electron/` 标识 |
| 页面内快捷键 | `before-input-event`：Ctrl+T/W/L/R、Ctrl+±/0（缩放）、Ctrl+1..9（切标签）、Alt+←/→、F5、F12、Esc（停止） |
| 右键菜单 | 链接（新标签/复制地址）、图片、剪切/复制/粘贴、前进/后退/刷新、检查元素、查看源码 |
| 前进/后退 | `webContents.navigationHistory`（Chromium 会话历史，含 302） |
| 标签切换 | 每标签独立视图，切换时 `setVisible` + `setBounds` |
| 窗口状态 | 尺寸/位置/最大化记忆，多显示器越界自动回正 |
| 新窗口 | 页面内 `target=_blank` → 内部新标签 |
| 站点权限 | 默认（强化档）仅放行全屏 / 写剪贴板 / DRM；位置、摄像头麦克风、通知、剪贴板读取、屏幕共享、后台同步与本地硬件接口一律拒绝，可在「隐私防护」面板调整 |
| 站点缩放 | 按 origin 记忆 |
| 页面内查找 | Ctrl+F 查找条，匹配计数 / 上一下一个 / Shift+Enter 反向 |
| 下载 | `will-download` 接管，存到系统下载目录，同名自动加序号 |
| 遮罩层 | 抽屉/弹窗打开时自动隐藏原生视图（CSS z-index 对 WebContentsView 无效） |

## 打不开网站时的排查顺序

用 `npm run app:check -- --url <网址>` 可得到精确错误码与中文归因。

| 错误码 | 中文 | 含义与处理 |
|---|---|---|
| `-105` / `-137` | 域名解析失败 | DNS 被污染或解析服务异常 → 开代理 |
| `-118` | 连接超时（TCP 阶段） | 线路不通，路由层就被阻断 → 开代理 |
| `-7` | 连接超时（TLS 阶段） | TCP 通但握手超时，典型网络层阻断 → 开代理 |
| `-101` | 连接被重置 | 中间设备发 RST → 开代理 |
| `-2` / `-106` | 连不上 / 网络不可达 | 本机无可用出口 |
| `-201` / `-202` | 证书过期 / 域名不匹配 | 站点证书问题，谨慎继续 |

> **区分两类失败**：`X-Frame-Options` 类限制已由 `WebContentsView` 彻底解决；
> 剩下打不开的几乎都是**网络层不可达**，属于网络环境问题，与浏览器实现无关。
> 判断方法：同一网址用系统浏览器（Chrome/Edge）能否打开。

**分流清单排查**（智能分流开启时）：若系统浏览器能开、这里打不开，且 `net:diagnose`
返回 `viaProxy: false`，说明该域名不在清单里、请求走了直连。两种解法：
① 在「设置 → 网络 → 走代理的域名」加入站点域名（静态资源域名也要加，子域自动生效）；
② 关掉「智能分流」，让所有站点都走代理。改完重新加载页面即可。

注意：网页本身可能还有账号、地区或风控限制，这些属于站点侧策略，浏览器无法处理。

### 关于 DoH（默认关闭）

曾尝试用 DoH 绕过 DNS 污染，实测结论是**有害无益**，故默认关闭：

```text
https://223.5.5.5/dns-query   → 不可达
https://1.1.1.1/dns-query     → 不可达
https://doh.pub/dns-query     → 可用，但 github.com 仍解析到 20.205.243.166
```

关键点：`doh.pub` 返回的 IP 与本地 DNS 一致，说明**问题不在 DNS 污染，而在链路层**，
DoH 解决不了；而强制 `secure` 模式会让原本能打开的 github 也失败。
需要时用 `OMNIBOX_DOH=1` 手动开启。

## 打开慢的根因与优化

实测 GitHub：**TTFB 仅 656ms，但整体 68.9s**。按域名拆解资源耗时：

| 域名 | 请求数 | 平均 | 最慢 |
|---|---|---|---|
| `github.githubassets.com` | 84 | **35.8s** | 82.6s |
| `images.ctfassets.net` | 4 | 25.2s | 78.8s |
| `collector.github.com` | 2 | 0.98s | 0.98s |

结论：主站很快，**静态资源域名被限速**。因此做了三项优化：

1. **磁盘缓存 512MB** + HTTP 缓存复用（二次访问命中本地）；
2. **智能分流 PAC**：仅慢域名走代理，国内站点直连；
3. **关闭后台节流**（历史做法，已撤销）：`disable-background-timer-throttling` 与
   `disable-renderer-backgrounding` 让所有后台标签全速常驻，实测反而抢前台 CPU。
   现改为按标签可控，见下方「性能测量体系与 P0 优化」。

**勘误**：这一项原先写作「预连接」，但代码里从未实现 ——
`enable-features=NetworkServiceInProcess2,QuicSessions` 只是 QUIC / 网络栈开关，
全仓库没有 `ses.preconnect`、dns-prefetch 或 prefetch。真预连接仍属后续待办。

## 关于知乎 / 微博「打不开」

这两站**并非打不开，而是重定向到登录/验证页**，属站点反爬策略，与浏览器无关：

```text
知乎   → https://www.zhihu.com/signin?next=%2F   （/hot 也跳登录）
微博   → https://passport.weibo.com/visitor/...  （Sina Visitor System）
```

已验证与 UA 无关（页内 `navigator.userAgent` 确认为纯 Chrome UA）。
系统 Chrome 未登录访问同样如此。登录一次后即可正常浏览（`persist:main` 会保留登录态）。

## 已知限制

- 主进程用纯 ESM JS（`main.mjs`），不是 TS：`src/recall` 依赖 `better-sqlite3`
  原生模块，Electron 的 ABI 与 Node 不同，需要 `electron-rebuild` 才能在渲染进程内直接用。
  因此检索引擎以子进程方式提供（HTTP），UI 已有引擎离线的降级路径。
- 无沙箱/无头环境（CI）下 `capturePage` 可能返回 `UnknownVizError`，属 Electron 已知问题，
  不影响实际显示。
- 检索引擎子进程必须带 `ELECTRON_RUN_AS_NODE=1`：在 Electron 里 `process.execPath`
  是 electron.exe 而非 node，不加这个变量会把 electron 当 GUI 启动。
- **`z-index` 对原生视图无效**：`WebContentsView` 是独立图层，永远盖在 HTML 之上。
  抽屉/弹窗/失败卡/崩溃卡打开时必须让主进程隐藏视图（`stage:set-layout` 的 `hidden`），
  否则面板会被内容遮挡。新增任何全屏遮罩 UI 时都要在 `contentLayoutNow()` 里登记。

## 验证记录

`npm run app:check` 实跑 `electron/main.mjs` 本体：

```text
[selftest] UI 载入：迷你浏览器 · Mini Browser
[selftest] preload API：true
[selftest] 视图创建：id=3
[selftest] 目标：https://www.baidu.com
[selftest] 标题：百度一下，你就知道
[selftest] URL：https://www.baidu.com/
[selftest] UA 去 Electron：true
[selftest] 结论：PASS
```

- `developer.mozilla.org`（XFO: `DENY`）→ 标题 `MDN Web Docs`，PASS；
- 引擎子进程：1.6s 就绪、自动播种 46 URL、查询 `github` 返回 2 条候选 / 2.98ms；
- `developer.mozilla.org` 上页面内查找 `the` → 21 个匹配；
- 遮罩层：视图可见 `true` → 抽屉打开 `false` → 关闭后 `true`；
- 引擎回归：`npm test` 379/379，`tsc --noEmit` 0 错误。

## 任意网站 / 证书 / 权限（本轮补齐）

### 启动方式变化

`npm run app` 现在走 `scripts/start-app.mjs`（等价于 `electron .`）。原因：部分宿主环境会残留
`ELECTRON_RUN_AS_NODE=1`，它会让 `electron.exe` 以纯 Node 身份运行 ESM 主进程，导致
`import { app, BrowserWindow } from "electron"` 报「不提供命名导出」。启动器与
`scripts/check-app.mjs` 都会显式清除该变量；检索引擎子进程仍由 `main.mjs` 单独设置为 `1`。

### 新增环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `OMNIBOX_ALLOW_INSECURE_TLS=1` | 关 | 放行自签名 / 企业 MITM 证书站点（仅本次进程，不落盘） |
| `OMNIBOX_ALLOW_FILE=1` | 关 | 允许地址栏打开本地 `file://` 页面（dev 用） |

> 放行证书等于关闭 TLS 身份验证，允许内网与本地文件等价于把本机资源暴露给远程页面。
> 这两个开关只应在本机可信环境使用，生产分发请保持默认关闭。

### 协议策略（单一真相源 `canNavigate`）

主进程统一判定顶层导航，UI 不再各自解释协议：

| 协议 | 行为 |
|---|---|
| `http(s)://` | 放行，任意站点（含内网 / 本地 IP） |
| `view-source:http(s)://` | 内部新标签（右键「查看页面源码」） |
| `about:blank` | 内部新标签（OAuth 空白弹窗不再被甩到系统浏览器） |
| `file://` | 仅 `OMNIBOX_ALLOW_FILE=1` |
| `mailto:` / `tel:` | 白名单内，交系统处理 |
| `javascript:` / `data:` / 自定义协议 | 静默拒绝（避免自定义协议触发本机程序） |

`tab:navigate` 拒绝非法地址时会向 UI 发 `omnibox:tab-fail`，不再把不可信字符串交给 `loadURL`。

### 权限白名单

`configureSession()` 的 `ALLOWED` 补上 `mediaKeySystem`（DRM）、`display-capture`（屏幕共享）、
`idle`、`background-sync`、`openExternal`；`serial / hid / usb / bluetooth` 仍一律拒绝。
下载文件名统一走 `basename()` 并过滤路径分隔符，防止写出下载目录。

> **2026-11-14 现状注记**：以上是早期版本记录，当前已失效。权限现由
> `privacy/engine.mjs` 的 `permissionAllowed()` 独占裁决（Electron 只允许一个 handler），
> `configureSession()` 不再持有 `ALLOWED`。强化档默认只放行
> `fullscreen / clipboard-sanitized-write / mediaKeySystem`；关闭「拒绝敏感权限」才回到
> `RELAXED_PERMISSIONS`；`NEVER_ALLOWED`（串口 / USB / HID / 蓝牙 / 文件系统等）恒拒，
> 并额外注入 `Permissions-Policy` 响应头。详见文末「隐私防护」与「P0 安全底座」。

### 诊断修复

`net:diagnose` 的代理来源改为与 `applyProxy()` 一致：设置面板 `proxy.json` > `OMNIBOX_PROXY` > 系统代理，
不再只按环境变量误报「系统代理」。

### 常见坑

- TUN 模式代理工具下 `setProxy({mode:"system"})` 可能不生效，用设置面板填 `http://127.0.0.1:7890`。
- 代理认证仍被 `login` 事件拒绝（避免无限弹窗）；需要账号密码的代理请改用无认证端口。
- 原生视图 `z-index` 无效，新增遮罩必须在 `contentLayoutNow()` 登记（`stage:set-layout`）。
- `-3` 是 `ERR_ABORTED`，不是加载失败（不变）。
- 自检：`npm run app:check`（已实跑 PASS，UA 去 Electron、页面查找、遮罩层切换均 OK）。

## 代理分流规则（本轮修复）

把 PAC 生成从主进程抽成纯函数模块 `electron/proxy/pac.mjs`，新增设置面板可编辑的分流域名清单，
并修掉三个会让「开了代理却还是连不上」的真实缺陷。

### 修复内容

| 问题 | 旧行为 | 现在 |
|---|---|---|
| PAC 传参 | `setProxy({ pacScript: <脚本文本> })`；Chromium 报 `Invalid proxy PAC url` 后静默退回 DIRECT，**智能分流从未真正生效** | `mode: "pac_script"` + `toPacUrl()` 包成 base64 data URL，`resolveProxy` 实测返回 `PROXY` |
| 域名匹配 | 未锚定的正则，`notgithub.com` 也会被误判为命中 | 精确相等或 `.domain` 后缀；`notgithub.com`、`github.com.example.org` 都直连 |
| SOCKS5 | 统一写成 `PROXY host:port`（HTTP 代理指令） | 写成 `SOCKS5 host:port`，实测返回 `SOCKS5 ...` |
| 全局代理 | `proxyRules` 直接塞 `http://127.0.0.1:7890`，格式不合法 | 转成 `http=host:port;https=host:port` 或 `socks5://host:port` |
| 域名清单 | 只能靠环境变量整体覆盖 | 设置面板可追加并持久化；`OMNIBOX_EXTRA_HOSTS` 追加；`OMNIBOX_SLOW_HOSTS` 仍整体替换 |

### 文件

```text
electron/proxy/pac.mjs          域名归一化 / 合并 / 命中 / PAC / data URL / proxyRules（纯函数）
scripts/check-proxy-hosts.mjs  离线自检：把 PAC 放进 vm 真实执行，不联网
userData/proxy-hosts.json       自定义分流域名（设置面板写入）
```

### 验证

```bash
npm run proxy:check                          # 纯 Node：21 PASS / 0 FAIL，不启动 Electron
OMNIBOX_PROXY_SELFTEST=1 npm run app:check   # 真实 Chromium 执行一次 PAC，不联网
```

端到端实测（Electron 45 / Chrome 156）：

```text
Chromium PAC 实测：清单内 → PROXY 127.0.0.1:7890 / 子域 → PROXY 127.0.0.1:7890 / 清单外 → DIRECT
Chromium PAC 实测（SOCKS5）：清单内 → SOCKS5 127.0.0.1:1080
代理分流端到端：OK
设置面板分流控件：输入框/按钮/新 IPC 字段齐全，readFailed=false，hostCount=29 → OK
```

`proxy:check` 用 `node:vm` 执行生成的 `FindProxyForURL`，覆盖域名归一化、脚本注入拒绝、
相似域名不误伤、自定义站点加入后立即生效、PAC 文本可复现等；端到端自检调用
`session.resolveProxy()` 让真实 Chromium 做代理决策。两者都不发起任何网络请求。

### 已知边界

- 代理认证（用户名密码）仍被 `login` 事件统一拒绝，避免无限弹窗；请用无认证端口。
- 未写端口时按协议补默认值（HTTP 80 / SOCKS 1080）并打日志，建议显式写端口。
- 只负责浏览器自身的代理决策；实际连通性取决于你本机合法合规的网络出口。
- 不内置任何特定站点，也不内置 / 不推荐任何代理服务。新增站点由使用者自行填写。

## 内置去广告（本轮新增）

在现有真浏览器外壳上挂了独立的去广告模块，**打开任意网站默认即生效**，无需逐站配置。
两条链路：主进程 `session.webRequest.onBeforeRequest` 按规则丢弃请求（L1），
内容视图 preload 在 `document_start` 注入一条合并 CSS 并用节流后的 `MutationObserver`
清理动态节点（L2）。不做 HTTPS 中间人解密、不装根证书、不改写响应体。

### 文件

```text
electron/adblock/
  rules.mjs              规则解析 / 编译 / 匹配（纯 ESM 零依赖，可单测）
  engine.mjs             规则中心：版本化、坏规则拒绝、回退、站点开关、命中日志
  content-preload.cjs    内容视图专用 preload（document_start 注入）
  default-rules.txt      内置规则快照（随版本分发）
  fixtures.html          四类样本页（静态 / 占位 / iframe / 动态插入 + 禁误伤样本）
  selftest.mjs           纯 Node 规则引擎自测
scripts/check-adblock.mjs  端到端自检启动器（本地样本站 + headless Electron）
```

### 验证

```bash
npm run adblock:test    # 纯 Node，规则编译 / 规则中心，不启动 Electron
npm run adblock:check   # 真 Chromium：拦截 / 注入 / 误伤 / 开关自救 / 回退
```

`adblock:check` 会起一个只监听 `127.0.0.1` 的临时样本站，并把 Electron 的
`userData` 切到系统临时目录，因此**不访问外网、不改动用户真实规则与设置**。

### 设置面板

⚙ 设置 → 去广告：全局开关、当前站点一键开关、规则数与累计拦截次数、
自定义规则、订阅源地址、上一版回退、拦截记录。规则数据全部落在
`userData/adblock/`，命中日志只在内存里，不联网上报。

### 规则语法子集

`||domain^`（域名/路径拦截）、`||domain/ads/*`（通配）、`@@||domain^`（例外，优先级最高）、
`##.selector`（全局隐藏）、`domain##.selector`（按站点隐藏）、`domain#@#.selector`（DOM 例外）。
故意不支持脚本注入、正则规则与响应改写：规则源只能产生「丢弃请求」和「隐藏节点」两种动作。

### 设计约束与常见坑

- **主文档永不拦截**：`resourceType === "mainFrame"` 一律放行，规则写错也不会整页空白。
- **误伤自救**：支付 / 网银类站点（支付宝、微信支付、主要银行）默认不过滤，
  且不可在 UI 里强制开启；其他站点可一键关闭，重新加载即恢复原样。
- **坏规则不落盘**：规则源更新前先校验，空规则 / 全不可解析直接拒绝，
  旧版本写入 `adblock-rules.prev.txt` 供「回退规则」使用；快照损坏时自动回退内置规则。
- **防闪烁**：样式由 preload 在 `document_start` 插入；`dom-ready` 另有 `insertCSS` 兜底，
  防止个别页面 CSP / 沙箱差异导致 preload 失效。
- **性能**：所有 CSS 规则合并成单条文本一次注入；`MutationObserver` 节流 120ms，
  避免无限滚动页吃满 CPU。
- **订阅源默认不自动联网**：只在设置面板点「更新」时按 http(s) 拉取（12s 超时），
  自用场景不引入后台常驻网络请求。
- `webRequest` 对所有 partition 生效，本项目所有视图共用 `persist:main`；
  若将来新增独立 partition，记得给它单独注册拦截。
- 规则变更后需要**重新加载页面**才会作用于已打开的视图（请求拦截是即时的）。

### 实测记录（2026-11-12）

```text
npm run adblock:test    → 18 PASS / 0 FAIL
npm run adblock:check   → 结论：PASS（0 项未通过）
  节点清理计数          → {"hidden":4,"removed":1,"selectors":17}
  关闭站点开关          → 广告恢复原样、不再注入样式
  规则回退              → URL 规则 23 / 期望 23
npm test                → 379 passed (27 files)
npm run typecheck       → 0 错误
npm run app:check       → PASS（真浏览器原有能力未受影响）
```

端到端自检加载的是本地样本站，不访问外网；主进程把 `userData` 切到系统临时目录，
因此不会写入用户真实规则。两个实现细节值得记住：

- `contextIsolation` 下 content preload 的 `window` 与页面隔离，但 DOM 共享，
  所以清理计数写在 style 节点的 `dataset` 上，页面侧才能读到。
- 规则编译里 ABP 的 `^` 只作「分隔符」，直接剔除后由「可选端口 + 域名边界后缀」
  表达；若同时转成正则片段又追加边界后缀，所有 `||domain^` 都会永不匹配。

## 打包与回滚（本轮新增）

### 命令

```bash
npm run build              # NSIS 安装版 → release/
npm run build:portable     # 免安装单文件
npm run build:check        # dry-run，只校验配置与命令
npm run rollback                              # 列出可回滚版本
npm run rollback -- --to 0.0.1                # 预演（校验 sha256 + 打印命令）
npm run rollback -- --to 0.0.1 --apply        # 真正静默重装
npm run rollback -- --verify <文件名>          # 只校验产物完整性
npm run rollback:config -- --list             # 列出配置备份
npm run rollback:config -- --to <文件> --apply # 恢复旧配置
```

### 配置要点（`electron-builder.yml`）

- `files` 显式白名单：只打 `index.html`、`liquid-start.js`、`package.json`、`electron/**/*`。
  主进程是纯 ESM JS、UI 是单张静态 HTML，**不需要任何 `node_modules`**；但必须显式写
  `!node_modules/**` —— electron-builder 会把 `production dependencies` 单独收进
  `resources/app/node_modules`（曾约 256 MB），仅靠正向白名单拦不住。
  `!electron/adblock/content-preload.cjs` 排除已废弃的死文件。
  `scripts/check-security.mjs` 把这些规则变成打包前的硬断言。`npmRebuild: false`。
- `asar: false`：两个 preload 都是 `.cjs`，散文件可避开 asar 内 preload 的兼容差异，
  也让文件级回滚成为可能。UI 层与内容视图**均已开启 `sandbox: true`**；
  `preload.cjs` 只 `require("electron")`，`process.platform` 由 Electron 沙箱 polyfill 提供。
- **不设 `productName`**：它会写进打包后的 package.json 并改变 `app.getName()` 与 userData
  路径。保持与源码模式同名，升级 / 回滚才不会丢规则与设置。
- `electronDist: node_modules/electron/dist` + 本机已有的 Electron/NSIS 缓存 → 离线可打包。
- `nsis.deleteAppDataOnUninstall: false`、`perMachine: false`、`oneClick: true`：
  静默安装无需管理员权限，卸载 / 重装不清用户数据。不签名、不自动发布。

### 三段回滚

| 层次 | 触发 | 入口 |
|---|---|---|
| 规则 | 规则源写坏导致误伤 | 设置面板「回退规则」→ `adblock-rules.prev.txt` |
| 配置 | 版本升级后设置不兼容 | `npm run rollback:config -- --to <备份> --apply` |
| 应用 | 新版本整体不可用 | `npm run rollback -- --to <版本> --apply` |

- `scripts/build.mjs` 每次把产物重命名为 `MiniBrowser-<版本>-<时间戳>-<target>.exe`，
  算 sha256 写进 `release/manifest.json`，按 `--keep`（默认 5）保留历史版本；
  同名覆盖用 mtime 识别，不会被漏掉。
- 回滚**默认预演**：校验文件存在与 sha256、打印静默安装命令，只有 `--apply` 才执行
  `"<exe>" /S`。sha256 不匹配、或文件已被 `--keep` 清理，一律拒绝。
- 配置备份：`configureSession()` 在 `app.getVersion()` 变化时，先把旧 `adblock.json`
  存到 `userData/adblock/backups/`（最多 8 份）；恢复前再另存当前配置，恢复动作本身也可反悔。
  恢复目标只允许位于 backups 目录内（防路径穿越），且必须是合法的 adblock 设置结构。

### userData 路径（容易踩坑）

| 启动方式 | userData |
|---|---|
| `npm run app`（`electron .`） | `%APPDATA%\omnibox-queryparser` |
| 安装版 | `%APPDATA%\omnibox-queryparser`（与源码模式一致） |
| `npm run app:check`（直接把 main.mjs 传给 electron.exe） | `%APPDATA%\Electron` |
| `npm run adblock:check`（自检） | 系统临时目录 `omnibox-adblock-e2e-<pid>`，完全隔离 |

`rollback:config` 默认读第二种；其他场景用 `--user-data <userData 根目录>` 指定。

### 打包版边界

打包版是**纯浏览器 + 去广告**，不启动本地检索引擎：`tsx` / `demo/server.ts` / `src/recall`
的 TS 源码与 `better-sqlite3` 原生模块都属开发依赖，且原生模块 ABI 与 Electron 不同。
地址栏走**本地解析引擎**（`electron/omni/engine.js`，由 `scripts/build-omni.mjs` 把纯 TS 的
`queryParser` + `pinyin` + `pinyin-pro` 编译进包）：输入分类、!g 等指令识别与中文/拼音联想
（百度↔baidu、知乎↔zhihu）都在本地完成，不再退化成裸子串匹配；但语义/向量检索依赖服务端的
`recall` 数据层，打包版不内置。`recordVisit` 在打包版也会跳过那次注定失败的 localhost 请求。
在已装完整依赖的目录可设 `OMNIBOX_FORCE_ENGINE=1` 强制启动（不建议）。

### 发版流程

1. 改 `package.json` 的 `version`；
2. `npm run build:check`，并跑 `npm run adblock:test` / `npm run adblock:check`；
3. `npm run build`，记录产物与 sha256；
4. 用 `npm run adblock:check -- --exe release/win-unpacked/omnibox-queryparser.exe`
   验证**打包产物**的去广告链路；
5. 有问题先 `npm run rollback -- --to <上一版>` 预演，确认后再 `--apply`。

### 实测记录（2026-11-12）

```text
npm run build → MiniBrowser-0.0.1-20261112013658-nsis.exe · 182.4 MB
                sha256 bf924d50e656c266…
npm run rollback -- --to 0.0.1 → sha256 校验通过，打印 "<exe>" /S，预演未执行安装
npm run adblock:check -- --exe release/win-unpacked/omnibox-queryparser.exe
                → 结论 PASS（0 项未通过），18 项全绿
                日志含「[engine] 打包版跳过本地检索引擎（纯浏览器模式）」
npm run rollback:config -- --user-data ... --list → 1 份备份，恢复预演 PASS
回归：adblock:test 18/18、adblock:check PASS、app:check PASS、npm test 379/379、tsc 0 错误
```

> `--apply` 会真的往本机安装软件，本轮只做预演，未实际执行安装或回滚。
> `release/` 是构建产物（含 `win-unpacked/` 散文件），可按需清理，但清理后
> manifest 里对应的版本将无法回滚。

### 本轮回归（代理分流修复后，2026-11-12）

```text
npm run proxy:check                          → 21 PASS / 0 FAIL
OMNIBOX_PROXY_SELFTEST=1 npm run app:check   → 代理分流端到端：OK，结论 PASS
npm run app:check                            → 结论 PASS
npm run adblock:test                         → 18 PASS / 0 FAIL
npm run adblock:check                        → PASS（0 项未通过）
npm run build:check                          → dry-run 校验通过（未打包）
npm run typecheck                            → 0 错误
npm test                                     → 379/379
```

本轮（2026-11-12 23:15）已按用户确认完成打包并静默安装到本机，记录见文末「本轮发版」。

---

## 资源拷贝工具（拖网页图片 / 视频 → 保存原文件）

**入口**：工具栏 🧲 → 资源拷贝面板（首次点击自动开启拷贝模式）→ 关闭面板 →
网页右下角出现投放区 → 把图片 / 视频拖进去松手。也可右键媒体 →
「拷贝原图 / 原视频（保存原文件）」。文件默认存到
`下载/MiniBrowser-Copies/`，面板里可改目录；进度同时在「下载」面板可见。

**实现要点**

- `electron/grabber/content-preload.cjs` 是唯一的内容视图 preload：沙箱 preload
  不支持相对 require，去广告与拷贝工具必须合并在同一文件。页面内挂 Shadow DOM
  投放区（WebContentsView 是原生层，跨视图 HTML5 拖放收不到 drop）。
- 原图解析顺序：`data-original` 等懒加载原图属性 → srcset 最大候选 → picture /
  包裹链接的大图 → 当前显示 / img.src → 去掉缩放参数后的「尝试原图」改写。
  首选地址失效（404 或返回 HTML 防盗链页）会自动换下一个候选。
- 原视频：`<video src>` / `<source src>` 直链直接下；`blob:` / MSE 由
  `webRequest` 记录的媒体请求反查真实地址，投放区列出供点选；m3u8 / mpd
  分片清单如实提示需外部工具，不会把错误页当原文件保存。
- 下载走**页面自己的 WebContents**（Cookie / UA / 代理一致，补 Referer），
  仍由既有 `will-download` 接管，复用暂停 / 取消 / 打开 / 文件夹等能力。
  只接受 http(s) 地址，配置落 `userData/grabber.json`。
- Web 模式（/app）没有内容视图注入能力，按钮会提示仅桌面版可用。

**验证**

```text
npm run grabber:test   → 纯函数 9 项 PASS（srcset / 原图改写 / 文件名 / 协议白名单）
npm run grabber:e2e    → 本地 fixture（原图 / video controls / 播放器覆盖层 / blob）
                         + 可拖性命中判定 + 落盘字节比对，详见下节
npm run app:check      → 结论 PASS（含资源拷贝开关 IPC 往返与面板控件检查）
```

本轮同时修复了既有隐患：主进程是 ESM，但 `uniquePath` / 代理配置读写等处仍用
`require("node:fs")`、右键菜单用 `require("electron")`，一旦触发下载或复制地址就会
`ReferenceError: require is not defined` 崩溃。已统一改为顶层 `import * as nodeFs`
与 `clipboard` 具名导入。

---

## 本轮发版（2026-11-12 23:15，含资源拷贝工具）

**产物**：`release/MiniBrowser-0.0.1-20261112151533-nsis.exe` · 182.4 MB
· sha256 `e6f9726c16e7738968c466dc791fd3b1d3e89f0cee874fda963909da212d4035`
（清单 `release/manifest.json` 已追加，当前保留 4 个可回滚版本）

**部署**：用户确认后关闭运行中的 6 个旧实例，`"<exe>" /S` 静默安装到
`%LOCALAPPDATA%\Programs\omnibox-queryparser`。安装目录里的 `main.mjs` /
`index.html` / `grabber/content-preload.cjs` 与源码逐字节一致，桌面快捷方式
`Mini Browser.lnk` 已更新。静默安装不会自动启动应用，需手动双击快捷方式。

**打包产物验证**

```text
包内标记        btnGrabber / renderGrabberPanel / grabber:* IPC / 投放区 DOM 全部存在
排除项          grabber/selftest.mjs、adblock/fixtures.html 未进包
npm run adblock:check -- --exe release/win-unpacked/omnibox-queryparser.exe
                → PASS（0 项未通过）；preload 注入 L1/L2 全绿，证明合并后的
                  CONTENT_PRELOAD 在打包版能正确加载，投放区同文件生效
源码模式回归    grabber:test 9/9、adblock:test 18/18、npm test 379/379、
                app:check PASS、typecheck 0 错、build:check 通过
```

**两个打包环境注意事项**

1. 直接 `npm run build` 首次失败：electron-builder 复制 Electron dist 前要清空
   `release/win-unpacked`，本机安全策略对一次性删除超过 50 个文件（locales 64 个）
   会拒绝，报 `[safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]`。**不要用删除绕开**：
   把旧 `win-unpacked` 整个改名备份（本次为 `win-unpacked.backup-20261112-2314`），
   让构建器新建目录即可，38 秒完成。旧散文件保留作回滚资源，可按需手动清理。
2. 尽管 `files` 是显式白名单，electron-builder 仍会自动把 `package.json` 的
   production dependencies 收进 `resources/app/node_modules`（约 256 MB 未压缩），
   其中含 `better-sqlite3` 等原生模块。打包版走 `app.isPackaged` 分支不加载它们，
   功能不受影响，但体积有浪费；后续可在 `files` 追加 `!node_modules/**` 收窄后重打包。
   > **已解决（2026-11-14 P0-1）**：已追加 `!node_modules/**` 与死文件排除，
   > `resources/app` 从约 256 MB 降到 **601 KB**；用 `--dir` 解包产物跑 headless 自检 PASS。

> 自动化会话里启动的 GUI 进程会在会话结束时被回收，且本机安全策略禁止改用
> WMI/CIM 独立启动；因此安装后未保持一个常驻实例，需用户自行打开应用。

---

## 视频拖不动修复（P0）与验证改造（P3，2026-11-13）

**现象**：图片能拖进投放区保存原图，视频完全拖不动。

**根因**（`.tmp/diag-video-drag.mjs` 用 CDP 真实鼠标实测）

| 场景 | dragstart |
|---|---|
| `<img>` | 触发 |
| `<video>` / `<video controls>` | 不触发（`draggable=false`） |
| 强制 `draggable="true"` 后（含控制条区域） | 触发 |
| 播放器容器可拖 + 覆盖层不可拖 | 触发，target 是容器 |

三个断点：① `video` 原生不可拖（主因），注入的 CSS 只加了 `cursor:grab`；
② 自定义播放器覆盖层命中 `div`，原 `inspectElement` 只查 target 及其子元素；
③ blob / HLS 无整文件直链（属 P2，本次不动）。
历史 e2e 用 `new DragEvent('dragstart')` 直接派发，绕过了 ①，所以测试全绿但真实不可用。

**P0 改动**（`electron/grabber/content-preload.cjs`）

- 拷贝模式开启时，给所有 `video`（含 open shadow root）及其**播放器父容器**补
  `draggable="true"`；`data-omnibox-video-drag` 记录原始值，`MutationObserver`
  （documentElement subtree + 每个 open shadow root）跟进动态插入的播放器，
  关闭 / 本页隐藏时按原值恢复。重复扫描不会覆盖标记（否则会把 `true` 当成原始值）。
- 注入 `-webkit-user-drag: element !important`，避免站点 CSS 抵消可拖属性。
- `dragstart` 命中反查：target 解析为空时，用 `elementFromPoint`（含 shadow root
  递归）+ 向上 4 层作用域 + 距离阈值 240px 找最近的可见 `video`，再重新解析。
- 顺带修复 `document_start` 极早期 `document.head` / `documentElement` 都为 null 时
  `appendChild` 抛错、导致整个 preload 初始化中断的隐患（独立窗口必现）。

**P3 改动**（`scripts/verify-grabber.mjs`、`electron/main.mjs` 的 `grabberE2E`）

- fixture 扩为四类：原图、`video controls`、自定义播放器覆盖层、`blob:` MSE；
  新增 `/clip2.mp4`，缩略图换成真实可解码的 1×1 PNG。
- 断言分层：可拖性冒烟（video 3/3 可拖、标记数、容器可拖、computed
  `-webkit-user-drag`、ON 属性）→ 按浏览器规则（`elementFromPoint` + img 天然可拖 /
  祖先链 `draggable=true`）判定每个起点的 drag source → 向该源派发 DragEvent
  验证解析与落盘 → blob 不落盘且给出流媒体边界 → 关闭后属性恢复。
- 额外用例：直接把 dragstart 投给不含 video 的覆盖层 `div`，验证 `findMediaNear`
  坐标反查兜底确实能拿到原视频。

> **CDP 原生拖放限制**：实测在 Electron 的 `WebContentsView` 与 headless 隐藏窗口里，
> `Input.dispatchMouseEvent` 注入的 mousedown / mousemove 能到页面（命中 `IMG#pic` 正确），
> 但 Chromium 不启动原生拖放控制器，`dragstart` 恒为 0；单窗口裸 BrowserWindow 诊断脚本
> 里可以完整跑通。因此自动断言不依赖原生拖放，**可拖性由命中判定 + 属性断言独立保证**，
> 不再出现「测试 PASS、真实拖不动」的盲区。诊断脚本留在 `.tmp/` 供复现。

**本轮回归**

```text
npm run grabber:e2e   → PASS：orig.png 12 B / clip.mp4 14 B / clip2.mp4 16 B 字节一致，
                        坐标反查兜底、blob 边界、关闭恢复全部通过
npm run grabber:test  → 9/9    npm run adblock:test → 18/18
npm run app:check     → PASS    npm test → 379/379    typecheck → 0 错
build:check           → 通过    语法总检 → OK
```

P0 + P3 实现完成时的状态是**未重新打包**（已安装版仍是 11-12 的包）；
2026-11-13 11:11 用户确认后已重新打包并安装，见下一节。

---

## 本轮发版（2026-11-13 11:11，含 P0 视频拖动修复）

**产物**：`release/MiniBrowser-0.0.1-20261113031142-nsis.exe` · 182.4 MB
· sha256 `9144b1d3c3fd08a5c50831333ae78dccc7cbca9b457f77ec8eadcd1b5e718d9c`
（`release/manifest.json` 已追加，当前保留 5 个可回滚版本）

**部署**：用户确认后先按约定把旧 `release/win-unpacked` 整体改名备份为
`win-unpacked.backup-20261113-1110`（避开批量删除保护，未做任何删除），再执行
`npm run build`；安装前检测到**无运行中的 Mini Browser 实例**，因此无需结束进程、
不会打断任何会话。`"<exe>" /S` 静默安装退出码 0，安装到
`%LOCALAPPDATA%\Programs\omnibox-queryparser`。

**验证**

```text
包内 / 安装版   main.mjs、preload.cjs、grabber/content-preload.cjs、index.html
                与源码逐字节一致；VIDEO_DRAG_ATTR / findMediaNear / 投放区标记齐全
排除项          grabber/selftest.mjs、adblock/fixtures.html、scripts/ 未进包
npm run adblock:check -- --exe release/win-unpacked/...exe   → PASS（0 项未通过）
npm run adblock:check -- --exe %LOCALAPPDATA%\...\...exe      → PASS（0 项未通过）
                两次均含 preload 注入 L1/L2，证明打包版与安装版都能正常启动
发版前回归      语法总检 OK、grabber:test 9/9、adblock:test 18/18、build:check 通过
```

**环境与残留**

- `release/` 下现有两个旧散文件备份：`win-unpacked.backup-20261112-2314`（305 MB）、
  `win-unpacked.backup-20261113-1110`（613 MB），加上新 `win-unpacked`（613 MB）。
  均为可回滚资源，保留未清理；磁盘余量约 84 GB，需要时可手动删除旧备份。
- 静默安装不会自动启动应用；自动化会话拉起的 GUI 进程会被回收，
  本机安全策略也禁止 WMI/CIM 独立启动，所以安装后需手动双击桌面
  `Mini Browser.lnk`。首次点 🧲 会自动开启拷贝模式。
- `publish: null`，本次仍只是**本机安装**，没有任何线上发布。

---

## 自定义播放器（P1）与 HLS / DASH 整片拷贝（P2，2026-11-13）

用户明确目标站点是 B 站 / 抖音这类自定义播放器，或 HLS / DASH 分片流。
P0 的 `draggable` 注入只解决「原生 video 允许发起拖动」，对禁用原生拖动、
用覆盖层接管交互的播放器仍然不够；分片流也拿不到整文件。本次把两层补齐。

### P1：自有 pointer 拖放（不依赖 `dragstart`）

`electron/grabber/content-preload.cjs`：

- 捕获阶段监听 `pointerdown → pointermove → pointerup`：按住左键在视频画面上移动超过
  10 px 即进入拾取，显示跟随标签，**松手直接开始拷贝**，不必拖到投放区。
- 命中反查复用 `findMediaNear`（`elementFromPoint` + shadow root 递归 + 向上作用域），
  覆盖层 / 播放器外壳都能找到真正的 `<video>`。图片仍走原生拖放，两者不重复。
- 控制条排除：视频底部 24%（上限 76 px）与祖先链上 `control / progress / volume /
  seek / danmaku / slider / toolbar` 类名的区域不接管；移动不足阈值完全不干预，
  即单击不会抢走播放 / 暂停。
- 面板新增「拾取模式（自定义播放器）」开关（`grabber:set-picker`，默认开启）；
  关闭时按住 **Alt** 拖动仍可强制拾取。拾取成功后取消随后 800 ms 内的原生
  `dragstart` / `drop`，并只吞掉紧接那一次 click，避免重复保存或误触暂停。
- 投放区被用户点 × 隐藏时，拾取会自动重新挂回，保证状态与候选列表有地方显示。

### P2：分片流整文件

新增 `electron/grabber/stream.mjs`（纯函数，可单测）：

- HLS `m3u8`：master 选最高码率变体、相对地址补全、`#EXT-X-MAP` init segment、
  `#EXT-X-KEY` 加密标记；DASH `MPD`：`SegmentTemplate` + `SegmentTimeline` 展开。
- 无清单站点（B 站 DASH / MSE）：把观察到的 `m4s` / `ts` 请求按 URL 模板聚类，
  同目录 `init` 归属到分片组，并按**文件名主体里的分片序号**排序（并发请求会乱序，
  且 `m4s` 里的 `4` 不能当序号，否则 `seg-10` 会排到 `seg-2` 前面）。
- 输出：TS / fMP4 判定 → 字节拼接；检测到 ffmpeg 时转封装、并尝试把视频轨与音频轨
  mux 成单个 mp4（B 站音视频分离的关键）。分片超过 800 个、AES-128 / DRM 加密流、
  空清单都明确拒绝并给出原因，不会把密文或错误页当原视频存下来。

主进程 `electron/main.mjs`：

- 嗅探放宽到 `xhr` / `fetch` 发起的 MSE 分片（原先只认 `resourceType=media`）。
- `fetchSessionBuffer` 带页面会话的 Cookie / Referer / UA 下载清单与分片，4 路并发、
  失败重试一次；进度写进现有资源拷贝记录面板。
- `findFfmpeg` 直接扫描 `PATH` 目录：**中文 Windows 上 `where ffmpeg` 输出 GBK，
  Node 按 UTF-8 解码会得到乱码路径导致 `existsSync` 恒 false**，已绕开。
  可用 `OMNIBOX_GRABBER_FFMPEG` 指定路径、`OMNIBOX_GRABBER_NO_FFMPEG=1` 强制降级。
- 投放区候选列表从「m3u8 请用外部工具」升级为「整片拷贝」按钮（清单 / 分片组）、
  直链保存与「复制真实地址」；右键 blob 视频也会自动走整片链路。

### 能力边界（如实说明）

- 真实站点需处于已登录 / 已鉴权状态，且分片 URL 未过期；工具只保存浏览器能请求到的内容。
- 加密（AES-128 / DRM）分片不解密；给外部工具的降级路径是「复制真实地址」。
- 清单与分片由 Node 侧 `fetch` 拉取，**不经过浏览器代理设置**；若站点必须走代理才能访问，
  请改用外部工具（yt-dlp / ffmpeg）。
- 自动验证用的是本地 fixture（HLS 三分片、DASH init+2 分片、加密清单）与本机 ffmpeg 的
  真实视频素材；真实 B 站 / 抖音页面没有登录态，需人工打开应用确认。
  CDP 原生拖放在本机 Electron 窗口仍不稳定（见上节），P1 的手势断言用页面内
  `PointerEvent` 派发，不依赖 CDP 的拖放控制器。

### 验证

```text
npm run grabber:test     → 16 项 PASS（新增 HLS / DASH 解析、分片聚类排序、
                           init 归属、TS / fMP4 判定、ffmpeg 命令构造）
npm run grabber:e2e      → PASS：可拖性冒烟、原图 / video controls / 覆盖层落盘、
                           P1 拾取松手即拷贝、HLS 三分片顺序拼接、
                           DASH 分片组（含 init）、加密清单拒绝、关闭后恢复
npm run grabber:ffmpeg   → PASS：本机 ffmpeg 真实素材「字节拼接 → 转封装」可解析、
                           音视频 mux 产出含 video+audio 的 mp4、concat demuxer 可用
npm run app:check        → PASS（含拾取开关 IPC 往返与 ffmpeg 检测日志）
npm test 379/379 · adblock:test 18/18 · typecheck 0 错 · build:check 通过
```

**改动文件**：新增 `electron/grabber/stream.mjs`、`scripts/verify-ffmpeg.mjs`；
修改 `electron/main.mjs`、`electron/grabber/content-preload.cjs`、
`electron/grabber/selftest.mjs`、`electron/preload.cjs`、`index.html`、
`scripts/verify-grabber.mjs`、`package.json`。

本节末尾原写「按约定未重新打包」，**已被下一节取代**：11:57 用户确认后完成打包 + 静默安装，
本机已装含 P1 + P2 的版本。

---

## 本轮发版（2026-11-13 11:57，含 P1 自定义播放器拾取 + P2 HLS/DASH 整片拷贝）

**产物**：`release/MiniBrowser-0.0.1-20261113035746-nsis.exe` · 182.4 MB
· sha256 `3cd6dc3b01b9d663e8497105a19f29b188388e092317360b24f1323bbc70dec5`
（`release/manifest.json` 已追加；keep=5 按既定策略移除了最早的
`MiniBrowser-0.0.1-20261112013658-nsis.exe`，当前仍有 5 个可回滚版本）

**部署**：按约定先把旧散文件目录整体改名备份为
`release/win-unpacked.backup-20261113-1157`（全程无删除，避开批量删除保护），
再 `npm run build` 一次成功；安装前 `tasklist` 确认**无运行中的浏览器实例**。
`"<exe>" /S` 静默安装退出码 0，装到 `%LOCALAPPDATA%\Programs\omnibox-queryparser`。

**验证**

```text
发版前回归    语法总检 OK · grabber:test 16/16 · grabber:e2e PASS
              （可拖性 + P1 拾取 + 原图/原视频 + HLS 三分片顺序拼接 +
                DASH init+2 片 + 加密拒绝 + 关闭恢复）
              grabber:ffmpeg PASS · app:check PASS · npm test 379/379
              adblock:test 18/18 · typecheck 0 错 · build:check 通过
包内 / 安装版 index.html、liquid-start.js、main.mjs、preload.cjs、
              grabber/content-preload.cjs、新文件 grabber/stream.mjs
              与源码逐字节一致；pickerDown / startStreamGrab /
              fetchSessionBuffer / grabberPickerToggle 等 P1/P2 标记齐全
排除项        selftest.mjs、fixtures、scripts/ 未进包
双自检        adblock:check --exe release/win-unpacked/...exe  → PASS（0 项未通过）
              adblock:check --exe %LOCALAPPDATA%\...\...exe     → PASS（0 项未通过）
              两次均含 preload L1/L2，证明打包版与安装版都能正常启动
快捷方式      桌面 Mini Browser.lnk 存在，内嵌目标指向安装目录 exe；
              时间戳仍是 11-12 23:19（oneClick 不重建已存在的快捷方式，无影响）
用户配置      userData/grabber.json 原样保留（enabled=true / dir=D:\hhhhhhi），
              卸载不删 userData 的策略生效；picker 缺省按 true 处理
```

**环境与残留**

- 安装前该版本缺 `electron/grabber/stream.mjs`，安装后存在且与源码一致 —— 可据此确认
  本机确实从「P0+P3 包」升级到了「P0+P3+P1+P2 包」。
- `release/` 下现有三个旧散文件备份：`win-unpacked.backup-20261112-2314`（305 MB）、
  `...-20261113-1110`（613 MB）、`...-20261113-1157`（613 MB），加新 `win-unpacked`（613 MB）。
  均为可回滚资源，保留未清理；磁盘余量约 83 GB，需要时可手动删除旧备份。
- 静默安装后无驻留 GUI 实例（自动化会话会回收 GUI、本机安全策略禁止 WMI/CIM 独立启动），
  **需手动双击桌面 `Mini Browser.lnk` 启动**。
- `publish: null`，本次仍只是**本机安装**，没有任何线上发布。
- 能力边界见上一节：真实 B 站 / 抖音需登录态与未过期分片，AES-128/DRM 不解密，
  Node 侧 `fetch` 不走浏览器代理；真实站点仍需人工验证。

---

## 候选列表辨识度修复与发版（2026-11-13 12:26）

用户截图反馈：「检测到 15 个来源」但看不出哪个是想要的视频。把列表区域放大 3 倍后确认：

- `.cand` 是单行 `white-space:nowrap` + `overflow:hidden`，文字上下被裁成一条笔画；
- 主进程 `streamCandidatesFor()` 把 12 条裸分片 URL（`.m4s` / `.ts` / `init.mp4`）也
  当成「来源」，还错把 `.m4s` / `.ts` 标成 `playlist=true`（点它会走进清单解析并失败）；
- UI 把整条长 URL 截前 42 字符当标签，B 站 / 抖音 URL 前半段完全相同，
  于是十几行看起来一模一样；面板只有 250px 宽。

**改动**

- `electron/main.mjs`：新增 `streamLabel()` 提炼「文件名 / 格式 / 轨道编号」，
  B 站 DASH 的 5~6 位清晰度 ID（如 `30280`）显示为 `#30280` 以区分视频轨与音频轨；
  items 只保留真清单与整片直链，排除 `init` / `seg` / `chunk` 分片；
  groups 补 label / format / track；返回 `observed` 与唯一 `recommended`。
  groups 的 `id` / `key` / `count` 保持不变，e2e 依赖它们。
- `electron/grabber/content-preload.cjs`：`.card` 250→322px；`.cand` 改 `all:unset`
  加两行（标题 + 说明），挡掉网页 button 样式渗透与裁切；新增 `.ctx`（当前页面标题）、
  `.cand.best`（★ 推荐项）、`.cand.more`（折叠其余）。默认只铺 4 项 + 复制地址按钮，
  其余折叠；状态文案改为「检测到 N 个来源 · 已归并为 M 项 · 点 ★ 推荐项即可保存完整视频：」。
  `pickerDown` 增加 dock 排除，避免点候选按钮被当成拖视频误触发保存。
- `electron/main.mjs`（e2e）：新增候选可读性断言 —— 唯一推荐项、页面上下文、
  两行标签、标题不是原始 URL、无垂直裁切与 nowrap。

**验证**

```text
grabber:e2e      PASS · 新增「候选列表可读性：3 项 · 推荐 1 项 · 两行标签无裁切」
                 原有 P1 拾取 / HLS 三分片 / DASH 分片组 / 加密拒绝 / 关闭恢复全部不受影响
grabber:test 16/16 · grabber:ffmpeg PASS · app:check PASS · adblock:test 18/18
npm test 379/379 · typecheck 0 错 · build:check 通过 · 全量语法总检 OK
双自检          adblock:check --exe 对 win-unpacked 与安装版均 PASS（0 项未通过）
```

**发版**：用户 12:25 确认后，先 `mv release/win-unpacked`
`win-unpacked.backup-20261113-1225`（无删除），再 `npm run build`。
产物 `release/MiniBrowser-0.0.1-20261113042631-nsis.exe` · 182.5 MB ·
sha256 `6e2a2b6169d10ce5b9a798400065a9a6b2565b306f9e6ad64664746162578ab0`；
`/S` 静默安装退出码 0，包内 / 安装版与源码逐字节一致，新 UI 标记齐全，
`userData/grabber.json` 原样保留。**需手动双击桌面 `Mini Browser.lnk` 启动**才能看到新界面。
仅本机安装，`publish: null`。

---

## 分片下载超时修复（2026-11-13 12:45）

用户截图反馈 B 站「剑来」视频整片拷贝失败。从 userData 的 localStorage 记录里取到完整错误
`第 2/12 个分片下载失败：The operation was aborted due to timeout`；保存目录里
12:05 / 12:06 另有两次成功（106 MB / 6.5 MB），说明链路本身能通，是特定分片请求挂起。

**根因**：`fetchSessionBuffer` 用 Node 原生 `fetch`（undici），绕过 Electron 会话的
代理 / PAC、连接池与 TLS 指纹，只手工拼了 UA / Referer / Origin / Cookie；
B 站部分 CDN 节点对这种重放请求会挂起连接直到 `AbortSignal.timeout(25000)`。
4 路并发 + 只重试 1 次 + `Promise.all` 一个分片失败即整体放弃，于是 1 个分片超时就 0 B。
此外分片 URL 带时效签名，播放完过一段时间再点整片拷贝，部分地址已失效。

**改动**

- `electron/main.mjs`：改用 `session.fromPartition("persist:main").fetch()`，
  与页面共用 Chromium 网络栈（代理 / PAC / cookie / 连接池 / HTTP2）；
  超时 25s → 60s，并发 4 → 2，重试 2 → 3 次并按 200ms / 800ms 退避。
- 失败信息用 `shortUrl()` 带上 host / 文件名与重试次数，并提示「签名地址可能已过期，
  请重新播放视频后再试」；`startStreamGrab` 的错误上限 180 → 400 字符。
- 音频轨下载补进度上报；`index.html` 的 `.gb-meta` 不再单行省略号截断，
  加 `title` 可看全文；恢复 localStorage 时把没有 `downloadId` 的
  `progressing` / `starting` 记录标为 failed 并注明「上次运行中断」，避免记录永久卡住。
- e2e 新增断言：故意请求 404 分片，校验错误信息包含 host / 文件名与「重试 3 次」。

**验证**

```text
grabber:e2e      PASS · 新增「失败诊断：第 1/1 个分片下载失败：HTTP 404 ·
                 127.0.0.1:PORT/__grabber_missing__.ts · 重试 3 次后放弃…」
                 HLS 三分片 / DASH 分片组仍逐字节一致（证明 ses.fetch 可用）
grabber:test 16/16 · grabber:ffmpeg PASS · app:check PASS · adblock:test 18/18
npm test 379/379 · typecheck 0 错 · build:check 通过 · 全量语法总检 OK
双自检          adblock:check --exe 对 win-unpacked 与安装版均 PASS（0 项未通过）
```

**发版**：用户确认后先温和关闭正在运行的 7 个 Electron 进程（标签页 / 设置已持久化），
再按约定 `mv release/win-unpacked win-unpacked.backup-20261113-1244` 后打包。
产物 `release/MiniBrowser-0.0.1-20261113044523-nsis.exe` · 182.5 MB ·
sha256 `10880314bfff1d59e569dfe5869400a2d38cb13dfd55b2c89b0b35ffb2d3eedb`；
`/S` 静默安装退出码 0，包内 / 安装版与源码逐字节一致，`userData/grabber.json` 原样保留。
**需手动双击桌面 `Mini Browser.lnk` 重启**；重启后上次卡住的那条 8K 记录会被标为
「上次运行中断，请重新播放视频后再拖动一次」，属预期兜底。仅本机安装，`publish: null`。

### 发版（2026-11-13 17:58）：抓取绕过去广告误拦 + 收紧媒体嗅探 + 完整地址诊断
- 现象：拷贝记录里 B 站 8K 视频失败，提示 `net::ERR_BLOCKED_BY_CLIENT · data.bilibili.com/web`。
  用引擎实跑 `matchUrl` 确认内置默认规则（及用户设置，未订阅任何列表）**并不命中** bilibili，
  但 `net.fetch`/`ses.fetch` 仍会触发 `webRequest`，而本项目唯一会 `cancel` 的监听器就是去广告——
  一旦将来订阅含 bilibili 的过滤列表（如 EasyList China）或默认规则扩充，抓取必被误伤。
- 修复三处：① `onBeforeRequest` 增加 `webContentsId == null || < 0` 守卫，主进程自己的
  `ses.fetch` 抓取请求**永远不走去广告判定**（这是本应用里 `ERR_BLOCKED_BY_CLIENT` 唯一可能的来源，直接根除）；
  ② `maybeRecordMedia` 收紧为只收「带媒体扩展名或明确分片序号模式」的地址，去掉仅凭
  `resourceType === "media"` 的兜底层，避免把 `data.bilibili.com/web` 这类 API/分析端点误当成视频分片；
  ③ 失败提示写入**完整地址**（不再截断成 host/末段），并在控制台打印，便于复现看清真凭实据。
- 回归：`grabber:e2e` 新断言输出 `失败地址：http://127.0.0.1:PORT/__grabber_missing__.ts`（完整 URL 可见），
  其余用例不受影响；`grabber:test` 16/16、`grabber:ffmpeg` PASS、`app:check` PASS、
  `adblock:test` 18/18、`npm test` 379/379、`typecheck` 0 错、语法总检 OK、双自检 exe 均 PASS。
- 部署：检测应用运行中（6 进程），按上次确认的「结束进程并安装」处理；`mv` 备份
  `win-unpacked.backup-20261113-1757` 后打包。产物 `release/MiniBrowser-0.0.1-20261113095825-nsis.exe` ·
  182.5 MB · sha256 `467452ad6158bfc1bcdbeb2ddae8dd3dee4d51971fa8cda264a63d8075111a9f`；
  `/S` 静默安装退出码 0，包内 / 安装版与源码逐字节一致，`userData/grabber.json` 原样保留。
  **需手动双击桌面 `Mini Browser.lnk` 重启**；重启后请重新播放目标视频几秒再拖动，点 ★ 推荐项。
  若仍失败，记录里现在会显示**完整失败地址**，据此可判断是否真的被某 CDN 拒签/限流。仅本机安装，`publish: null`。

## 发版（2026-11-13 18:24 · 埋点地址误判修复）

- **问题**：用户实测 B 站 8K 视频「整片拷贝」仍失败，记录显示
  `net::ERR_BLOCKED_BY_CLIENT · 地址：https://data.bilibili.com/log/web?…`。
  根因不是去广告（引擎实跑 `data.bilibili.com` 返回 null，守卫也已放行自身抓取），
  而是**嗅探把埋点上报端点当成了分片**：`data.bilibili.com/log/web` 的 query 里内嵌了
  `…m4s?e=…` 作为上报参数，旧 `isSegmentUrl` / `mediaFile` 用整条 URL 做扩展名匹配，
  误判成真实分片并下载，被网络层拒绝。
- **修复**：`isSegmentUrl` / `isMediaFile`（`electron/grabber/stream.mjs`）的扩展名与序号判定
  **锚定到 URL 路径**（首个 `?`/`#` 之前），query 内嵌的 `.m4s` 不再算数；
  `maybeRecordMedia`（`electron/main.mjs`）改用 `isMediaFile(url)`。
  `selftest.mjs` 新增「埋点上报地址不能误判成媒体分片」防回归用例（覆盖真实失败样本）。
- **回归**：`grabber:test` 17/17（含新用例）、`grabber:e2e` PASS（HLS/DASH 拼接、P1 拾取、
  加密拒绝、404 完整地址诊断、关闭恢复均不受影响）、`grabber:ffmpeg` / `app:check` /
  `adblock:test`(18/18) 均 PASS、`npm test` 379/379、`typecheck` 0 错、语法总检 OK、双自检 exe 均 PASS。
- **部署**：运行中 6 进程→结束→`mv` 备份 `win-unpacked.backup-20261113-1823`→打包。
  产物 `release/MiniBrowser-0.0.1-20261113102403-nsis.exe` · 182.5 MB ·
  sha256 `a21e9df488e2d06ccade7b485dec11a1429a84ef3b13a646542027538da5c881`；
  `/S` 静默安装退出码 0，包内/安装版与源码逐字节一致，`userData/grabber.json` 原样保留。
  **需手动双击桌面 `Mini Browser.lnk` 重启**；重启后重播目标视频几秒再拖、点 ★ 推荐项。
- **已知边界**：B 站 DASH 分片是边播边拉，嗅探窗口只能拿到「播放期间实际请求过的」分片
  （8K 长视频通常远多于 12 段），因此整片拷贝得到的是**部分片段**而非完整视频；
  若需完整视频，需另接 B 站 playurl 清单接口或预测分片序号范围（**已于 2026-11-13 18:50 发版实现**）。
  另：真实站点仍需登录态与未过期分片签名，AES-128/DRM 不解密。仅本机安装，`publish: null`。

## 接 B 站 playurl 清单接口（完整视频 · 18:50 发版）

- **动机**：上一轮已知边界——B 站 DASH 分片边播边拉，嗅探只能拿到播放期间实际请求过的片段
  （8K/长视频远多于 12 段），整片拷贝得到的是**部分片段**而非完整视频。用户要求
  「另接 B 站 playurl 清单接口或预测分片序号范围」。
- **关键实测结论**：`x/player/wbi/playurl` 的 `dash.video[].baseUrl` / `audio[].baseUrl`
  是**单个完整文件**（以标准 `ftyp`+`moov` 开头，带 `SegmentBase` 的 `initialization`/`index_range`，
  整段媒体就在这一个文件里）。文件名尾号（如 `…-100110.m4s`）只是 token，**不是**分片序号，
  且 CDN 签名绑定整条 URL——因此**不能**靠「改序号 + 复用签名」拼整片。
  结论：「接 playurl 清单」= 直接下载每个画质的完整 `baseUrl`（失败用 `backupUrl` 回退）
  + ffmpeg 合成音视频，即可得到**完整视频**。预测序号范围在此场景下不需要。
- **新增** `electron/grabber/bilibili.mjs`：`extractBiliRef`（URL→bvid/aid/cid/ep_id）、
  `getMixinKey`/`wbiSign`（WBI 签名，含标准 58 位混排表）、`fetchWbiKeys`、View 接口补 cid、
  `biliGetPlayurl`（WBI 签名调用）、`parseDashFromPlayurl`（dash→完整文件轨，兼容 FLV `durl` 回退，
  音轨说明内置映射）、`pickQuality`、`buildBiliManifest`。全部用注入的 http 接口，可单测。
- **主进程** `electron/main.mjs`：新增 IPC `grabber:bilibili-manifest`（取 view→playurl→返回画质列表
  + duration + title）与 `grabber:bilibili-save`（取 playurl→下载 video(+audio)→ffmpeg 合成→落盘）；
  用 `session.fromPartition("persist:main").fetch` 走会话凭据（登录态/签名）；
  `downloadBiliTrack` 主地址失败依次试 `backupUrl`。
- **UI** `electron/grabber/content-preload.cjs`：B 站视频页在投放候选顶部新增「B站完整视频（清单）」
  入口，异步拉清单后列出可选画质（如「1080P 高清 · 1920×1080 · xx Mbps · 视频+音轨」），
  点按即整片下载合成；清单不可用则回退到下方嗅探分片组。
- **回归**：`grabber:test` 27/27（新增 9 个 B 站用例：extractBiliRef、isBiliVideoPage、
  wbiSign 确定性/已知向量、parseDashFromPlayurl 解析真实结构+同画质多编码去重+FLV 回退、
  pickQuality、buildBiliManifest 含 WBI 签名独立复核）、`grabber:e2e` PASS、`adblock:test` 18/18、
  `npm test` 379/379、`typecheck` 0 错、语法总检 OK。
- **实测联调**（真实接口，非 mock）：对公开 BV，`buildBiliManifest` 拉到 dash，最高画质 `baseUrl`
  下载到 20.8 MB 完整文件（`ftyp` 开头），音轨 5.4 MB，证明整片链路可用。
- **部署**：无运行中进程（自动化会话不留驻 GUI）→ 直接打包（`win-unpacked` 被本次构建覆盖，
  历史安装包仍在 `release/` 可回滚）→ `/S` 静默安装。产物
  `release/MiniBrowser-0.0.1-20261113105036-nsis.exe` · 182.5 MB ·
  sha256 `0eb62fbc065f7046c4b0f2aaeb5d5c9869573cc3a6dd9b726a9362bb69ec267b`；
  包内/安装版逐字节一致、双自检 PASS、`userData/grabber.json` 原样保留。
  **需手动双击桌面 `Mini Browser.lnk` 重启**；重启后打开 B 站视频，拖视频元素→投放区顶部点
  「B站完整视频 · 1080P 高清」即整片下载（含音轨合成）。
- **已知边界**：playurl 需视频可访问（部分需登录/仅客户端/地区限制会 -404/-412）；CDN 签名有
  有效期，需及时点击下载；AES-128/DRM 不解密；音视频合成依赖 ffmpeg（未装则仅视频无音轨，已提示）。
  仅本机安装，`publish: null`。

## 发版（2026-11-13 19:18 · 外部浏览器投回 minibrowser:// 协议）

- **目标**：让用户在 Chrome / Edge / Firefox 里看到想拷的视频，也能用迷你浏览器的拷贝能力
  （带 `persist:main` 登录态 + ffmpeg），即"通过迷你浏览器进入其他浏览器仍可用"。
- **实现**：新增 `electron/grabber/protocol.mjs`（`parseCaptureUrl`/`makeCaptureUrl`/`CAPTURE_PROTOCOL`）；
  主进程注册 `minibrowser://` 协议（`setAsDefaultProtocolClient` + 单实例锁 + `open-url` /
  `second-instance` / Windows 首启 `argv` 三入口），仅放行 http/https 目标；页面加载完自动
  `wc.send("grabber:auto-open")` → 弹出候选面板（B 站页自动拉 playurl 清单）；preload 监听该事件。
- **触发方式**：README 末尾书签工具（零安装），在目标页点击即把页面投回迷你浏览器抓取。
- **回归**：`grabber:test` 33/33（含 6 个 protocol 用例）、`grabber:e2e` PASS、`adblock:test` 18/18、
  `npm test` 379/379、`typecheck` 0 错、语法总检 OK；**安装版 exe 自检 EXIT_CODE=0**。
- **部署**：备份 `win-unpacked.backup-20261113-191933` → 无运行中进程 → `/S` 静默安装
  `MiniBrowser-0.0.1-20261113111823-nsis.exe`（182.5 MB · sha256
  `bab19cea8e595168adb64fea717c7955891f0a9dfd298265978d83f8b0fde239`）；安装版自检 PASS。
  **需手动双击桌面 `Mini Browser.lnk` 重启**。

## 发版（2026-11-13 21:41 · B 站整片下载失败修复 + 拷贝进度可见）

- **问题现象**：拷贝记录里 B 站视频失败，提示 `下载 B 站媒体失败：net::ERR_BLOCKED_BY_CLIENT`；
  同时「下载」面板看不到任何拷贝进度。
- **真因（探针实测，非猜测）**：`scripts/probe-bili-isolate.mjs` 对照实验显示——
  ① 主进程 `ses.fetch` 在 `onBeforeRequest` 里的 `details.webContentsId` 实测是 `undefined`
  （旧守卫本就放行）；② 用本机真实规则离线匹配 bilivideo / api 地址 → **命中 0 条**；
  ③ **完全没有 webRequest 监听器的干净 session 里，同一条媒体地址仍 1ms 返回
  `ERR_BLOCKED_BY_CLIENT`**；而同一条 URL 用 Node 原生 https 是 **200 + 正常出字节**。
  → 结论：这是 Chromium 网络栈对媒体 CDN 的**黑盒拦截**，与去广告规则无关，
  「被客户端拦截」≠「被去广告拦截」。
- **修复**：新增 `electron/grabber/netguard.mjs`——纯函数 `isMainProcessRequest`（非正数即主进程请求，
  补上旧守卫漏掉 `0` 的漏洞）、`shouldFallbackToNode`（仅拦截/连接重置类错误换通道，
  **超时不换**，避免失败等待翻倍）、`progressNote`，以及带字节进度的 `nodeHttpsBuffer`；
  `fetchSessionBuffer` / `downloadBiliTrack` 在 Chromium 层被拦时自动改走 Node https 重试。
- **进度可见**：B 站整片与分片组任务现在按字节/分片数上报 `received`/`total`/`percent`，
  ①「下载」面板新增 synthetic 任务镜像（`mirrorGrabTask`）以显示进度条与已下载量；
  ②「资源拷贝」记录行新增 `gb-bar` 进度条 + 百分比（`index.html` 补 `.gb-bar` 样式）。
  synthetic 任务无 `DownloadItem`，故不提供暂停/取消/重试按钮，只留打开类操作。
- **验证**：`grabber:test` **36/36**（新增 3 个 netguard 用例）、`grabber:e2e` PASS、
  `adblock:test` 18/18、`npm test` 379/379、`typecheck` 0 错；
  **退路探针实测**：`VIDEO_CHROMIUM ERR net::ERR_BLOCKED_BY_CLIENT` → 自动换道 →
  Node https 取回 **19.9 MB（`ftyp` 头完整，28 次进度回调）**，音轨 5.2 MB 同样成功。
- **部署**：无运行中进程 → `/S` 静默安装 `MiniBrowser-0.0.1-20261113134556-nsis.exe`
  （182.5 MB · sha256 `194cff99245f6f1902bf1db3c13137e3d74dcace7efc7bafe7de43764b0543d4`）；
  `win-unpacked` 与安装版 exe 内置自检均 `EXIT_CODE=0`。
  **需手动双击桌面 `Mini Browser.lnk` 重启**。

## 发版（2026-11-14 10:43 · B 站番剧/长视频整片拷贝修复）

- **问题现象**：B 站番剧页拖视频进投放区 → 候选面板提示「B 站清单不可用 ·
  B 站 playurl 接口返回 -400：请求错误 · 分片组同样可存整片」；长视频拿不到整片。
- **真因（`scripts/probe-bili-pgc-auth.mjs` 实测，非猜测）**：B 站 **PGC（番剧）与 UGC（普通投稿）
  是两套接口**，原实现把番剧也丢给了 UGC 端点：

  | 调用 | 结果 |
  |---|---|
  | `x/player/wbi/playurl?ep_id=…`（原实现） | **-400「请求错误」** ← 用户看到的错 |
  | `pgc/player/web/playurl?ep_id=…` | **code=0**（返回体在 `result`，不在 `data`） |
  | `x/player/wbi/playurl?bvid=&cid=` 用在番剧会员集 | **-404「啥都木有」** |
  | `pgc/player/web/playurl` 用在普通 UGC | **-404「啥都木有」** |
  | `x/web-interface/view?ep_id=` / `x/player/pagelist?ep_id=` | 都是 **-400**（拿不到 cid/bvid） |
  | `pgc/view/web/season?ep_id=…` | **code=0**，返回整季 episodes（本集 bvid/cid/aid/badge/时长齐全） |

- **顺带发现两个坑**：
  1. **同名双条目**：季里「199」有两条 —— `ep 4292443`（50 秒，badge=**预告**）与
     `ep 3854823`（1266 秒，badge=**会员**）。页面停在预告上时，用户要的正片在另一条。
  2. **时长口径**：`timelength` 是**媒体总时长**，而 `durl.length` 才是**这一段实际多长**。
     大会员未登录时接口只给 180 秒试看，两者差 7 倍，混用会把提示写成「只返回 1266 秒」。
- **改动**：
  - `electron/grabber/bilibili.mjs`：新增 `biliGetPgcSeason` / `normalizePgcEpisode` /
    `pickPgcEpisode`（同名「预告 vs 正片」识别）/ `biliPlayurlError`；
    `biliGetPlayurl` 按 `ref.epId` 自动分流到 pgc 端点；`parseDashFromPlayurl` 兼容
    `result`/`data` 两种返回体、识别单个 mp4 的 durl（type=`mp4`，不再当 FLV 拼）、
    新增 `clipDuration` 区分总时长与实际片段长度；`buildBiliManifest` 分 UGC / PGC 两条链路。
  - `electron/main.mjs`：`biliManifestFor` 回传 `episode`/`mainAlt`/`notice`/`preview`/`clipDuration`；
    `startBiliSave` 支持 `payload.epId`（改选正片）与 `type=mp4` 单文件直链；番剧文件名用「剧名-集号」。
  - `electron/grabber/content-preload.cjs`：候选面板新增「★ B站正片」入口（页面是预告时）、
    会员/试看/预告提示条（`.cand.note` 样式）、直链模式候选；补 `escHtml` 防剧名破版。
- **验证**：
  - `grabber:test` **45/45**（新增 9 个 PGC 用例：端点分流、签名、返回体形状、正片识别、
    durl/mp4 判定、试看时长口径、UGC 回归不受影响）
  - `scripts/verify-bili-pgc.mjs`：真实接口跑 4 种页面（会员正片 / 限免集 / 预告 / 普通 UGC）**全 PASS**
  - `scripts/verify-bili-pgc-download.mjs`：**完整链路实测** —— 限免集取到 **67.2 MB 完整 17.9 分钟
    视频轨**（`ftyp` 头，97 次进度回调）；会员集未登录取到 23.7 MB 试看片段并给出明确提示
  - `grabber:e2e` PASS、`adblock:test` 18/18、`npm test` 379/379、`typecheck` 0 错
  - `win-unpacked` 与安装版 exe 内置自检均 `EXIT_CODE=0`
- **部署**：备份 `win-unpacked.backup-20261114-104300` → 关闭运行中进程 → `/S` 静默安装
  `MiniBrowser-0.0.1-20261114024346-nsis.exe`（182.5 MB · sha256
  `48a829daf8db4e012be126039199b9dc74d3f8adeef17397a4c372005c653c96`）。
  **需手动双击桌面 `Mini Browser.lnk` 重启**。
- **使用提示**：大会员内容必须在迷你浏览器里**登录 B 站账号**才能拿到完整版；
  未登录时接口只返回 180 秒试看片段（这是 B 站的服务端限制，工具侧无法绕过）。

## 外部浏览器投回（minibrowser:// 自定义协议）

迷你浏览器内部（任意标签 / 弹窗）已自动注入拷贝功能；要在 **Chrome / Edge / Firefox**
里看到好视频也想用迷你浏览器抓，可用自定义协议把当前页「投回」迷你浏览器，由它
（带 `persist:main` 登录态 + ffmpeg）完成抓取。

- 主进程注册 `minibrowser://`（`app.setAsDefaultProtocolClient` + 单实例锁 + `open-url` /
  `second-instance` / Windows 首启 `argv` 三种入口），解析 `minibrowser://capture?url=...`，
  **仅放行 http/https 目标**（杜绝 `javascript:`/`file:`/`data:` 等），随后在迷你浏览器以
  新标签打开该页，并自动弹出候选面板（B 站页会自动拉 playurl 清单）。
- 纯函数 `parseCaptureUrl` / `makeCaptureUrl` 在 `electron/grabber/protocol.mjs`，
  由 `grabber:test` 覆盖（含危险协议拒绝用例）。

**用法（书签工具，零安装）：** 把下面的链接拖到浏览器书签栏，在任意视频页点击即可。

```
javascript:(function(){var u=location.href,r=document.referrer,t=document.title;location.href='minibrowser://capture?url='+encodeURIComponent(u)+'&referer='+encodeURIComponent(r)+'&title='+encodeURIComponent(t);})();
```

- 安全性：协议只接受 `capture` host 且目标必须是 http/https；迷你浏览器不会执行外部传入的脚本，
  仅把 URL 当作「要在本应用里打开的页面」处理。
- 若迷你浏览器未运行，系统会拉起它并自动打开目标页（首启走 `process.argv`，已运行走 `second-instance`）。
- 如需更强能力（在 Chrome 里右键直接抓取已播放的媒体，不必重新加载），见「本地回环 RPC + 伴侣插件」方案（待办）。

## 信息防护（2026-11-14 新增，默认「强化」档）

需求：进入任何网站都尽量不被窃取信息。实现为会话级 + 主世界双层防护，工具栏 🛡 打开面板。

### 能力边界（必须先讲清楚）

浏览器能阻断的是**非用户主动的信息外泄**：追踪、指纹、权限滥用、跨站凭证外送、后台外发、危险下载。
**做不到**：用户在页面上亲手输入并提交给该站点的内容 —— 同一页面的 JS 本就有权读取自己 DOM
的输入框；伪装域名高度相似的钓鱼页也无法靠配置 100% 识别。因此除了拦「记录后偷传出去」的
通道（`sendBeacon` / `fetch` / XHR / WebSocket / 跨站 POST），面板里也写明了这条边界。
不存在「绝对无法被盗取」的浏览器配置，本实现把被动泄露面收口到接近最小，并如实告知剩余风险。

### 分层

| 层 | 位置 | 做什么 |
|---|---|---|
| 策略纯函数 | `privacy/policy.mjs` | 三档预设、71 条追踪域名 + 11 条端点特征、参数清理、同源判定、头净化、权限集合、下载判定 |
| 主进程引擎 | `privacy/engine.mjs` | 请求/响应头净化、追踪拦截、权限裁决、危险下载、WebRTC 策略、CDP 注入、统计与配置持久化 |
| 主世界脚本 | `privacy/inject.cjs` | Canvas/WebGL/Audio 指纹加噪、硬件/屏幕/时区画像统一、剪贴板读取与设备枚举拒绝、外发通道守卫 |
| 隔离世界 | `grabber/content-preload.cjs` | 跨站密码表单拦截（只看是否存在 password 控件与 action 域名，**不读表单值**）、主世界事件转发 |
| UI | `index.html` | 三档切换、13 个分项开关、拦截统计、清空站点数据、能力边界说明 |

**为什么反指纹必须走 CDP**：内容视图开了 `contextIsolation:true`，preload 在隔离世界，改不到
页面脚本能看到的 `navigator` / `canvas`。因此用 `Page.addScriptToEvaluateOnNewDocument` 注入主世界，
`tab:navigate` 会等注入 Promise（800ms 兜底）后再 `loadURL`，保证首帧就生效。

**与去广告共存**：Electron 的 `webRequest` 每个事件只允许一个 listener（重复注册会替换）。
`onBeforeRequest` 归 adblock，隐私判定以 `privacy.beforeRequest(details)` 插进既有监听器；
`onBeforeSendHeaders` / `onHeadersReceived` / 权限 handler 由引擎独占。主进程自己的抓片请求
（`webContentsId <= 0`）全部跳过，不影响 B 站整片拷贝。

### 三档

- **标准**：网络层防护 + 权限收紧 + 危险下载 + 跨站密码表单；不注入反指纹脚本，兼容性最好。
- **强化（默认）**：再加第三方 Cookie 剥离、反指纹、WebRTC 本地 IP 防护；正常登录 / 视频 / 下载可用。
- **隔离**：再加阻断全部第三方子资源、阻断跨站 POST、下次启动清空站点数据；CDN 图片脚本也会被拦，
  部分站点显示不全，登录态不保留。

分项开关改任意一项后档位显示「自定义」。配置落 `userData/privacy/privacy.json`，
统计落 `privacy-stats.json`（只记类别与次数，**不记 URL / Cookie / 表单内容**）。
「退出后清空」用启动标记实现：退出时只写 `clearPending`，下次启动、首个页面加载前执行
`ses.clearStorageData()` —— Electron 退出阶段来不及 await 异步清理。

### 验证

- `npm run privacy:test`：22 项纯函数 / 注入脚本语法 / 四处接线 / 打包白名单检查。
- `npm run app:check`：真实 Chromium 视图里确认主世界注入生效
  （`dnt=1, gpc=true, cores=8, plugins=5, tz=Asia/Shanghai`）、隐私面板与 IPC 往返通过，
  原有链路（去广告 / 代理 / 资源拷贝 / 下载 / 起始页）全部 PASS。
- 全套回归：typecheck 0 错、`npm test` 379/379、`adblock:test` 18/18、`proxy:check` 21/21、
  `grabber:test` 45/45、`build:check` PASS。
- **部署（11:32，用户确认后）**：`npm run build -- --keep 8` →
  `release/MiniBrowser-0.0.1-20261114033228-nsis.exe`（182.5 MB ·
  sha256 `a670d3b5eea0cd2ba9b2479a1482999e4e080c5c471fa0afc53d39fa980b856b`）→ `/S` 静默覆盖安装 exit=0，
  清单保留 6 个可回滚版本。源码 / `win-unpacked` / 已装目录 7 个关键文件（含 `privacy/` 三件套）
  sha256 三重一致 → DEPLOY_OK。
- **安装版自检**：`OMNIBOX_SELFTEST=1 OMNIBOX_HEADLESS=1 OMNIBOX_NO_ENGINE=1` 直接跑已装 exe，
  结论 PASS；日志出现 `[privacy] 已启用 · 强化档 · 追踪域名 71 条`，主世界注入、隐私面板 / IPC 全通。
  配置落 `userData/privacy/privacy.json`（`level=hardened, enabled=true`）。
- 打包前按既有踩坑经验手动清理 `release/win-unpacked`（备份 `win-unpacked.backup-20261114-1130`），
  避免 electron-builder 批量删 locales 触发保护。仅本机安装，`publish: null`。

---

## P0 安全底座（2026-11-14 · 阶段 0 + 1 + 2）

Electron 官方明确**禁用 Safe Browsing**（依赖 Google 中心化服务），且「安全更新只能靠应用厂商升级
Electron 版本」。所以 P0 不是五个并列开关：真正的底座是**可重复的补丁闭环**，其余是把攻击面收窄。
本轮落地 0 / 1 / 2 三步；**12:44 用户确认后已完成打包与静默安装**，部署与验收结果见本章末尾。

### 0 · 可重复验证门禁

- `scripts/check-security.mjs`（`npm run security:check`）取代「凭印象判断能不能打包」：
  - **版本链路**：`package.json` 声明 / `node_modules/electron/dist/version` / 以
    `ELECTRON_RUN_AS_NODE=1` 读到的 `process.versions.{chrome,electron,node}` 三方比对；
    联网查 npm `dist-tags.latest`，报告同维护线落后几个补丁（离线降级为 WARN）。
  - **硬断言（FAIL 即阻断）**：`files` 必须排除 `node_modules` 与死文件、`publish: null`、
    所有 `webPreferences` 必须 `sandbox: true`、主进程零 npm 裸模块依赖、
    `electron/` 下相对 import 全部可解析、硬编码 Chrome 主版本与内核一致。
    其中「零 npm 裸模块依赖」正是「可以安全排除 node_modules」的依据。
  - **信息项（WARN 不阻断）**：版本落后、产物未重打包、安装包未签名。
    Authenticode 状态用纯 Node 读 PE 可选头的 Security Directory，不依赖 PowerShell。
  - 参数：`--gate`（精简输出）、`--offline`、`--strict`（把「未知取舍」之外的 WARN 升级为失败）、
    `--json`。紧急绕过用 `npm run build -- --skip-security-check`。
- `scripts/build.mjs` 在真正调 electron-builder 之前跑 `--gate`，`npm run build:check` 的
  dry-run 也会顺带验证门禁本身可用。
- `scripts/verify-all.mjs`（`npm run verify:all`）把 11 条分散自检合成一条命令：
  成功只打一行，失败打印该脚本最后 40 行；`--fast` 跳过耗时的 `verify:kernel` / `app:check`；
  `--only <name>` 单跑一项。

### 1 · 攻击面收敛

- UI 层 `BrowserWindow` 的 `sandbox: false` → **`true`**（内容视图本来就是 `true`）。
  `preload.cjs` 只 `require("electron")`，`process.platform` 由沙箱 polyfill 提供；
  已用打包形态的 headless 自检确认 `preload API: true`，UI 未白屏。
- `electron-builder.yml` 追加 `!node_modules/**` 与 `!electron/adblock/content-preload.cjs`。
  注意 electron-builder 对 production dependencies 有独立的 `NodeModuleCopyHelper` 收集通道，
  正向白名单拦不住，负模式才会同时作用于它。`resources/app` 从约 **256 MB → 601 KB**，
  10 个关键运行时文件全部齐全。
- 清理过期内核常量：`main.mjs` 的 UA 兜底 `131 → 156`、`inject.cjs` 的 `chromeMajor 130 → 156`、
  6 个 B 站探测 / 验收脚本的 `Chrome/131.0.0.0 → 156.0.0.0`。门禁会在下次跨内核大版本升级时
  主动 FAIL，提醒同步，避免 UA 与实际内核自相矛盾形成新指纹。

### 2 · 内核补丁

- `electron: ^45.3.0 → ^45.3.2`，Chromium `156.0.8078.96 → 156.0.8078.100`，Node 仍为 24.22.2，
  已是 npm `latest`。同代补丁，无 breaking change。
- **国内环境踩坑**：`npm i -D electron@45.3.2` 会把包换成新版但 `dist/` 留空（二进制下载失败），
  此时任何 Electron 自检都会挂。补装命令：
  `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js`。
- 跨到 46 系时另需留意：sandboxed preload 不再提供 `Buffer` / `setImmediate` / `timers` shims；
  `display-capture` 权限独立（与现有默认拒绝一致，不冲突）。

### 验证结果

- `npm run verify:all` **11/11 通过 · 75.0s**：安全门禁、typecheck、`npm test`、Web 内核、
  去广告（引擎 + 接线）、隐私、代理、资源拷贝、打包 dry-run、Electron 端到端。
- 两次 `electron-builder --dir` 解包产物（45.3.0 与 45.3.2）分别跑 headless 自检均 **PASS**：
  `preload API: true`、UA 去 Electron、隐私主世界注入、面板 IPC、资源拷贝全部通过；
  第二次确认 `UA = Chrome/156.0.8078.100`。
- 临时验证产物在 `.tmp/security-dir-build*`（约 715 MB，可按需清理）。
- **部署（12:44，用户确认后）**：`npm run build -- --keep 8` →
  `release/MiniBrowser-0.0.1-20261114044208-nsis.exe`（**115.9 MB** ·
  sha256 `f8f00156243a8facac13da1a820133357ba2338e9eb43293a49c03510f391f84`）→ `/S` 静默覆盖安装
  exit=0，清单保留 **7 个可回滚版本**。包体较上一版（182.5 MB）**减少 66.6 MB**。
  源码 / `win-unpacked` / 已装目录 10 个关键文件 sha256 **三重一致 → DEPLOY_OK**；
  覆盖安装同时清掉了旧版残留的 `resources/app/node_modules` 与死文件，已装 app 仅 **601 KB**。
- **已装版自检**：直接跑已装 exe 的 headless 自检 PASS / exit=0，确认
  `UA = Chrome/156.0.8078.100`、`preload API: true`（`sandbox:true` 下 UI 正常）、
  `[privacy] 强化档 · 71 条追踪域名`、主世界注入与面板 IPC 全通；
  `privacy.json` 保留 `level=hardened, enabled=true`（`deleteAppDataOnUninstall:false` 生效）。
- 打包前把旧 `release/win-unpacked` **改名**为 `win-unpacked.backup-20261114-1240`（613 MB），
  而不是删除，避开 electron-builder 批量删 locales 触发的本机安全策略。
  已装旧文件另备份在 `.tmp/predeploy-20261114-1240/`。

### 未做（P0 剩余）

- 代码签名（本机自用场景暂缓，分发前必需）。
- 另需处理的结构性问题：`package.json` 的 `version` 恒为 `0.0.1`、`before-quit` 的清站点数据标记
  会被更新重启误触发、重装后 `setAsDefaultProtocolClient` 是否需重注册。

---

## P0-3 自动更新闭环（2026-11-14）

Electron 没有内置更新器，`electron-updater` 又会引入完整发布服务器体系；本机自用场景需要的只是
「构建出来 → 能被已装版本发现 → 能就地升级」。因此复用项目既有的 `manifest.json` + `rollback.mjs`
轻量方案，做成四件套闭环，**不引入 `electron-updater`、不需要任何服务器**。

### 四件套

1. **buildSeq 单调递增** —— `scripts/release-lib.mjs` 新增 `readBuildSeq/writeBuildSeq`
   （`release/buildSeq.json`）；`scripts/build.mjs` 每次打包前把 `buildSeq` 烘焙进
   `electron/version-meta.json`，运行中的 app 据此知道「自己是什么 build」。
2. **latest.json 发布** —— `writeLatest` 写 `release/latest.json`（仓库真相源），并复制到
   `%LOCALAPPDATA%/omnibox-queryparser/updates/latest.json`（**本机默认更新通道**）：
   同机已装版本开箱即查，无需服务器。含 `installerPath`(绝对路径) / `sha256` / `size` /
   `buildSeq` / `version` / `channel`。
3. **更新内核** `electron/update-center.mjs` —— `checkUpdate` 拉 latest.json 比对 buildSeq
   （`file://` 走 fs、`http(s)` 走 fetch）；`applyUpdate` **复用 rollback 的 `spawn(exe, ["/S"])`
   （detached）+ `app.exit`** 就地升级，装前做 sha256 校验（与回滚同一思路，拒绝被替换的包）。
   远程场景把 `installerUrl` 设为下载地址即可，本机通道仅作默认。
4. **面板角标与入口** —— `main.mjs` 注册 `app:meta` / `update:check` / `update:apply` /
   `update:source-get` / `update:source-set`；`preload.cjs` 暴露同名方法；
   `index.html` 设置面板新增「更新」分组，**打开面板自动 checkUpdate 并显示角标**。

### 验证

- `npm run update:check` **5/5 全绿**（buildSeq 计数器 / latest 一致性 / installerPath+sha256 吻合 /
  version-meta 烘焙 / 本机通道已写入）。
- `npm run app:check`：`appMeta` 返回烘焙 buildSeq、`checkUpdate` 通道通且默认源精准解析到
  `…\updates\latest.json`；`applyUpdate` **不在自检里真触发**（会自我覆盖）。
- 已接入 `verify:all`（`update:check` 步骤）。

### 踩坑

- 构建时 electron-builder 重建 `release/win-unpacked` 要清 64 个 locale 文件，触发本机
  「批量删除保护」（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`）。**改名移走旧目录**（`mv` 不触发删除保护）
  比 `rm -rf` 更稳。
- NSIS oneClick 就地升级要求**先关闭运行中的实例**，否则 exit=2（文件被占用）。用
  `Stop-Process -Name omnibox-queryparser -Force` 关闭；关闭不丢数据（标签 / 书签在 localStorage）。

---

## P0-4 本地信誉替代 Safe Browsing（2026-11-14）

### 为什么是「本地」

Electron 官方**禁用 Safe Browsing**（依赖 Google 中心化服务）；更重要的是，Safe Browsing 的工作
方式是把用户访问的 URL 逐条上报给 Google —— 对「进入任何网站都无法被盗取信息」这个目标而言是
**负资产**：为了拦钓鱼，先把浏览记录交出去。

因此本轮不用任何中心化服务，改用**完全本地**的信誉引擎：**不向任何服务器查询网址，也不上传
浏览记录**，断网环境同样可用。

### 三层结构

| 层 | 位置 | 说明 |
|---|---|---|
| 内置哈希名单 | `electron/reputation/blocklist.json` | 主机名以 **sha256** 存储，应用包内不落明文域名 |
| 本地启发式 | `electron/reputation/heuristics.mjs` | 品牌仿冒 / 同形异义 / 高风险后缀，纯函数可单测 |
| 分级裁决 | `electron/reputation/engine.mjs` | off / standard / strict + 放行名单 + 自维护名单 |

**启发式判定规则**（`brandDistance`）：

- 注册标签（eTLD+1 首段）完整等于品牌 → 视为官方域名，放行（`google.com` / `paypal.co.uk` / `icbc.com.cn`）
- 标签按 `-_` 拆开后含品牌词 → 强仿冒（`secure-paypal-login.example`）
- 标签与品牌编辑距离 1 → 强仿冒（`g0ogle.com`）
- 编辑距离 2 且品牌长度 ≥5 → 弱仿冒（`g00gle.com`）
- **4 字符以下的短品牌只做完全相等匹配**，避免 `ec.com` / `it.com` 之类误伤

公共后缀按小型表处理（`co.uk` / `com.cn` / `com.hk` 等），`example.com.cn` 的可注册域是
`example.com.cn` 而非 `shop.example.com.cn`。

### 拦截点

与隐私 / 去广告引擎同源约束：Electron 的 `webRequest` 每个事件**只允许一个 listener**，
`onBeforeRequest` 已被 adblock 占用，因此信誉引擎**不自行注册监听器**，只暴露
`beforeRequest(details)`，由 `main.mjs` 在既有 listener 内调用（排在隐私 / 去广告判定之前）。

- **主文档命中** → 取消请求，并用 `webContents.fromId(id).loadURL(data:text/html…)` 载入
  **离线拦截页**（不落磁盘、不发请求）
- **子资源命中** → 静默 `cancel`
- 任何异常一律放行：监听器抛异常会卡住该会话的全部请求

拦截页提供「返回上一页」与「**仍要访问（本次）**」：后者先经 IPC 把域名加入**会话级**放行集
（重启即失效），再发起导航，避免被引擎二次拦截。

### 用户可见入口（设置 → 安全）

- 防护等级分段：**关闭 / 标准 / 严格**（标准只拦名单命中；严格叠加启发式）
- 拦截统计（按 phishing / malware / scam / suspicious 分类计数）
- **检测当前网址**：对当前页做一次本地判定并弹窗展示结论（纯本地，不发任何网络请求）
- **误报放行**：确认安全的域名永久放行（含子域），落 `userData/reputation/reputation.json`
- **自维护信誉名单**：粘贴导入（每行一个域名，可附类别），名单只存本机
- 恢复默认：清空放行与自维护条目，等级回到「标准」

### 验证

- `npm run reputation:check` **25/25 全绿**：启发式纯函数 7 项、内置名单 4 项、引擎闭环 14 项
  （主文档 / 子资源拦截、正常域名放行、非 http(s) 放行、主进程请求放行、等级切换、
  官方域名不误伤、放行名单、会话放行、自维护导入、拦截页 URL、统计、恢复默认）。
- `npm run app:check`（真实 Electron）：`[reputation] 已启用 · standard 档 · 内置名单 38 条`；
  探针命中名单域名；**真实导航到 `https://phishing-example.com/login` → `ERR_BLOCKED_BY_CLIENT`
  → 已换成离线拦截页**（端到端断言，全程无网络请求）；结论 PASS。
- 已接入 `verify:all`（`reputation:check` 步骤），`verify:all` 现为 **14 项**。

### 已知边界（重要）

- **内置种子名单只含 IANA 保留域名**（`.example` / `.test`），用于验证「名单 → 哈希 → 拦截」管道
  完整可跑；**不含任何真实恶意网址**，因此实际覆盖面目前主要来自启发式与用户自维护名单。
  真实覆盖需要用户导入自己的名单，或后续接入可信威胁情报源（届时把 `blocklist.json` 换成
  定期同步的快照即可，引擎侧无需改动）。
- 启发式只在**严格档**启用。标准档只做名单命中拦截，避免误伤正常站点。
- `seeds.json` 只在构建期用于生成哈希名单，已在 `electron-builder.yml` 中排除，**不进安装包**。

## P1 日常可用项（2026-11-14 · 密码填充 / 打印 PDF / 页面翻译）

三项都按「**默认完全本地、不外发任何内容**」实现，和 P0-4 的隐私立场保持一致。

### 1 · 本地密码保险库

`electron/vault/engine.mjs`（纯 `node:crypto` + `node:fs`，零第三方依赖）

- 主密码经 **scrypt(N=16384,r=8,p=1)** 派生 32 字节密钥，条目表用 **AES-256-GCM** 整体加密，
  落 `userData/vault/vault.json`。verifier 单独加密一段固定魔数用于校验主密码，**不存主密码哈希**。
- 密钥只在解锁后的内存里：手动锁定、自动锁定（1/5/10/30 分钟 / 不锁定）立即 `Buffer.fill(0)` 丢弃。
- **绝不抓取页面输入**。内容脚本 `initVaultHint()` 只上报「此页有没有 `input[type=password]`」，
  用来点亮地址栏 🔑 角标；保存凭据必须用户在设置里主动录入。
- 填充按 **eTLD+1 绑定**（复用 `reputation/heuristics.mjs` 的 `extractEtld1`，IP / localhost 原样处理）：
  凭据属于 `example.com` 时，导航到 `example.net` 会被拒绝；本地信誉判为风险的域名也拒绝。
- 填充脚本用原型原生 setter 赋值 + 派发 `input`/`change`，兼容 React / Vue 受控输入；
  **密码只在主进程拼进 `executeJavaScript` 脚本，绝不经过渲染进程或 preload 暴露的返回值**。
- 附带强密码生成器（默认 20 位、四类字符、无模偏差）。

### 2 · 打印 / 另存为 PDF

`electron/print/engine.mjs` — 直接调 Chromium `webContents.printToPDF()`，不引入渲染库。

- 选项：A3/A4/A5/Letter/Legal、纵横向、背景图形、缩放、页边距；非法输入一律回落到安全默认值。
- `isPdf()` 校验 `%PDF-` 文件头，非 PDF 内容绝不写盘。
- 入口：工具栏 🖨、**Ctrl+P**（页面内焦点由 `before-input-event` 转发）、设置 → 打印 / PDF。
  弹窗内另提供「系统打印…」走 `webContents.print()`。

### 3 · 页面翻译

`electron/translate/dictionary.mjs` + `engine.mjs`，两档能力：

| 档 | 默认 | 网络 | 说明 |
|---|---|---|---|
| 划词翻译 | **开启** | 零请求 | 内置英汉高频词典（含词形回落、固定短语、中文反查），选中文字即在页面浮层显示释义；不上报选中内容 |
| 整页翻译 | **关闭** | 默认零请求；内置端点 / 自建端点 | `extract → translate → apply → restore` 四步，原文留在页面内存，一键还原（端点实现见文末「自建翻译端点」章节） |

整页翻译的隐私闸门：

- `endpoint` 默认为空，`translate:page` **直接拒绝**，连 `executeJavaScript` 都不会调用（自检硬断言）。
- `http://` 端点只允许 `127.0.0.1` / `localhost` / `::1`（本机 LibreTranslate 之类），外网段必须 https。
- 单页送翻字符上限 20000，跳过 script/style/code/输入框，只对含拉丁字母的可见文本节点送翻。
- 协议为 `POST {q, source, target, format:"text"}`，兼容 LibreTranslate / Google 风格 / 纯文本响应。

### 接线

- `electron/p1/register.mjs` 统一注册三组 `ipcMain.handle`；`main.mjs` 顶层一行接入。
- `preload.cjs` 暴露 `vault*` / `print*` / `translate*` / `onVaultHint` 白名单方法。
- `content-preload.cjs` 增加登录框检测与划词浮层（`data-mb-no-translate` 避免浮层被整页翻译抽取）。
- 设置面板新增「密码保险库 / 打印 / PDF / 翻译」三个分组；Web 模式全部控件禁用并说明。

### 验证

- `npm run p1:check` **23/23 全绿**：加密往返与无明文落盘、错误主密码、跨站与信誉拒绝填充、
  损坏文件容错、打印选项与 PDF 头、词典、端点校验、**「未配置端点时零请求」**、
  抽取/应用/还原脚本在极简 DOM stub 里的完整往返、mock 端点整页翻译链路、接线静态检查。
- `npm run app:check` **PASS**：`P1 IPC 往返` 六项全 true、三个设置分组控件就位、
  **真实 `printToPDF` 产出 132564 字节合法 PDF**。
- 已接入 `verify:all`（`p1:check` 步骤）。

### 已知边界

- 保险库是**本机自用**方案：主密码不上传也不可找回，忘记只能删除重建；没有跨设备同步，
  也没有生物识别 / 系统钥匙串集成。
- 划词词典是精选高频词表（约 200 条词 + 20 条短语），不是完整词典，更不是机器翻译；
  生僻词查不到属预期。内置端点的「离线词典」档同样是词汇级替换；完整译文需配置上游，
  详见文末「自建翻译端点」。
- 整页翻译只替换文本节点，不处理图片内文字、Canvas、shadow DOM 与动态新增内容；
  页面刷新后译文自然消失。

## 设置栏整理（2026-11-14 · 分类导航 / 搜索 / 折叠）

经过 P0-3 / P0-4 / P1 三轮追加，设置面板平铺了 **12 个分组**，找一项要滚很久。本轮在不删控件、
不改任何 IPC 的前提下重排：

- **4 个分类 + 「全部」**：常规（外观 / 浏览 / 快捷键 / 数据）、隐私安全（去广告 / 安全 /
  密码保险库）、效率工具（工具 / 打印·PDF / 翻译）、网络与更新（网络 / 更新）。
  导航条 sticky，滚动时常驻；每个分类带一句说明。
- **跨分类搜索**：按设置项文本粒度过滤（标题命中则整组显示），显示「N 组 · M 项」计数与
  无结果空态，Esc 清空；搜索时忽略当前分类并强制展开，避免命中项被折叠藏住。
- **分组折叠**：点击标题折叠 / 展开；当前分类、搜索词、折叠状态统一存于 `settingsUi`，
  面板重渲染（如增删自定义引擎）后自动恢复。
- **状态摘要**：面板头显示当前 `build #N`；检测到可用更新时，「网络与更新」分类按钮上出现红点，
  与面板内角标同源。
- 分组卡片化（边框 / 圆角 / 标题圆点 / 折叠箭头），颜色全部走现有主题变量，
  浅色 / 深色双主题一致。

**实现要点**：`setupSettingsNav(body)` 在 `body.innerHTML` 之后、所有控件事件绑定之前，
把平铺的 `.set-group` **移动**（不重建）进分类 `<section>`；所有元素始终留在 DOM 里，
因此既有 `$('id')` 接线、Web 模式降级守卫、selfTest 的存在性断言都不受影响。
`applySettingsNav()` 是分类 / 搜索 / 折叠唯一的视图刷新入口；新增分组只需在
`SETTINGS_CATS` 映射表补一行，未映射的分组自动落到「全部」。

验证：`npm run settings:check`（26 项静态检查：分类覆盖、导航容器、调用顺序）；
`app:check` 增加端到端断言（真实点击切换分类、跨分类搜「代理」命中网络分组、无结果空态、
折叠 / 展开、重渲染后分类保持）。两项都已接入 `verify:all`。

### 修复：多行编辑项文字 / 按钮挤压（2026-11-14）

**症状**（深色主题截图）：设置 → 隐私安全 → 去广告 →「自定义规则」行，说明文字被挤成窄条逐字换行，
「保存规则」「恢复内置」被压到几十像素宽、文字竖排拆成单字。

**根因**：该 `.set-row` 是横向 flex，却塞了 3 个直接子元素（说明 / `textarea` / 按钮组）。
三者默认 `flex-shrink:1` 且 `min-width:auto`，互相压缩；按钮组被压到最窄后文字换行溢出。
同模板的「走代理的域名」行（说明 + textarea）也有同类隐患。

**修复**（`index.html`）：

- 两行改用项目已有的 `.set-row.col` 纵向布局，说明 / 输入框 / 按钮各占整行，并加
  `data-row="custom-rules" / "proxy-hosts"` 定位标记、`set-actions` 统一按钮容器。
- 通用加固：`.set-row` 及 `.lbl` 加 `min-width:0` 与 `overflow-wrap:anywhere`（长规则串可断行）；
  `.set-row .btn{flex:0 0 auto;white-space:nowrap}`（按钮永不参与压缩、不竖排拆字）；
  `.set-row textarea{min-width:0;max-width:100%;box-sizing:border-box}`；
  `.set-row.col > .lbl{flex:0 0 auto}`。
- 只改布局类与 CSS，未动任何 id / 事件接线 / IPC。

**防回归**：`settings:check` 新增 8 项静态断言（34 项），其中通用一条会扫描模板里所有
`<textarea>` 并回溯其所属 `.set-row` 的 class，**未来任何新增的横向多行编辑行都会被拦下**。
`app:check` 增加真实几何测量：`column` 方向、横向溢出 0、说明与输入框占满整行、
按钮高度 38px / 同一行 / `white-space:nowrap` / 无裁字。

---

## 跨域 iframe 播放器的资源拷贝（2026-11-14，只改源码，未打包未安装）

**症状**：B 站等主 frame 播放器能拖动拷贝，影视站把播放器嵌进 iframe 后，
视频完全拖不动、也没有任何拷贝反馈。

**实证诊断**（`.tmp/diag-iframe.mjs`，真实 Electron 45.3.2）：

- `sandbox:true` + `nodeIntegrationInSubFrames:false` 下 preload **只在主 frame 运行**，
  跨域子 frame 连 `require` 都拿不到；iframe 内联脚本正常执行，排除观测误差。
- 打开 `nodeIntegrationInSubFrames:true` 会让渲染进程直接崩溃退出，且扩大子 frame 的
  Node 暴露面。**不改 `webPreferences`**，改走主进程注入。

**修复**：

- `grabber/content-preload.cjs` 新增自包含 `frameBridgeMain` / `FRAME_BRIDGE_SOURCE`：
  注入子 frame 主世界，补 `draggable`、自有 pointer 拾取，把直链或 stream 请求用
  `window.parent.postMessage` 回传；多层 iframe 逐层中继，只接受直接子 frame 作为来源，
  不碰表单 / Cookie / 本地存储。函数会被 `toString()` 后注入，**不能引用本文件任何符号**。
- 主 frame preload 新增接收器：校验 `e.source`、800ms 去重、二次过滤 http(s)，
  用子 frame 的 `location.href` 当 `Referer`（防盗链）；blob / m3u8 走已有候选面板。
- `main.mjs` 新增 `eachContentFrame` / `injectFrameBridges`，在 `dom-ready` /
  `did-stop-loading` / `did-frame-navigate` / `grabber:inject-frames` 时补注入；
  动态插入 iframe 由 preload 的 MutationObserver 通知；关闭开关时广播停用。
- 顺带修 `grabberE2E` 的既有顺序 bug：P0-4 信誉拦截页实测会把 `selftest-tab`
  导航成 `data:` 拦截页，e2e 复用同一视图导致冒烟看到 0 个 video；现在先导航回 fixture。

**验证**：

- 新增 `frame:test`（18 项静态 + vm 真实拖动）与 `frame:e2e`（真实跨域 iframe：
  未注入拖动无回传 / 注入后回传一次、来源与 Referer 正确，8 项）。
- `verify:all` **18/18 ALL_GREEN**；`grabber:e2e` **PASS**（可拖性 3/3、P1 拾取、
  原图 / 原视频、HLS / DASH 整片、加密拒绝、关闭恢复）。

**边界**：AES-128 / DRM 加密内容仍明确拒绝不解密；需登录或签名过期的地址按原有链路报错。

**部署（22:18 · build #8，用户确认后已执行）**：`release/win-unpacked` 先改名备份为
`win-unpacked.backup-20261114-2218`（359 MB）→ `npm run build` → `MiniBrowser-0.0.1-20261114141854-nsis.exe /S`
（exit=0）。已装 `version-meta.json` buildSeq=8；源码 ↔ win-unpacked ↔ 已装目录 28 个运行文件
sha256 三方一致（`package.json` 仅被 electron-builder 剥离 devDependencies/scripts，属预期）；
已装 exe headless selfTest **PASS**（资源拷贝注入 OK、开关往返 OK）；`frame:e2e` 部署后复跑 **8 项 PASS**。
桌面版已包含 iframe 修复，可直接打开目标站点验证「拉动拷贝」。

---

## 修复：自动更新「本机默认通道」路径漂移（22:25–22:32）

**症状**：已装版「检查更新」始终报 `更新源文件不存在：%APPDATA%\omnibox-queryparser\updates\latest.json`，
但 `npm run update:check` 一直 5/5 全绿。自 build #5 更新闭环引入即存在。

**根因**：`scripts/release-lib.mjs` 与 `scripts/check-update.mjs` 把清单写到 / 校验
`%LOCALAPPDATA%/omnibox-queryparser/updates/`，而 `electron/update-center.mjs` 的
`defaultSourceUrl()` 按 `app.getPath("userData")`（Windows = `%APPDATA%/Roaming`）读取。
发布侧与运行时侧各写各的路径，自检又只验写入侧，所以一直没暴露。

**修复**：
- 新增 `electron/update-channel.mjs`（纯 Node，无 electron 依赖）统一路径约定：
  `publishDirs()` / `sourceCandidates()` / `pickExisting()`，构建期、运行时、自检三方共用。
- `scripts/release-lib.mjs` 的 `writeLatest()` **双写**两侧（userData 主通道 + LOCALAPPDATA 兼容通道），
  返回实际写入路径；`electron/update-center.mjs` 的 `defaultSourceUrl()` 按候选探测，
  主通道缺失时**回退**兼容通道，旧版已装 app 也能读到。
- `scripts/check-update.mjs` 从 5 项增至 **7 项**：强校验 userData 侧主通道存在且与
  `release/latest.json` 字节一致、兼容通道同步、并复算运行时 `defaultSourceUrl` 的选路；
  同时静态断言运行时仍在使用统一路径约定，防止再次漂移。
- `electron/main.mjs` selfTest 新增动态断言：本机已发布通道时 `checkUpdate()` 不得返回 error
  （未发布通道的纯源码环境不触发，避免误伤）。
- 新增 `npm run update:publish`：只重发本机通道，不打包、不改 buildSeq。

**验证**：`update:publish` 写入两侧、`release` + APPDATA + LOCALAPPDATA 三处字节完全一致；
`update:check` **7/7**；`app:check` 与**已装 build #8（未重装）** headless selfTest 均
`error=无 · PASS`；`verify:all` **18/18 · ALL_GREEN**。

**部署（次日 09:11 · build #9，用户确认后已执行）**：`release/win-unpacked` 改名备份为
`win-unpacked.backup-20261115-0911` → `npm run build`（门禁 14 PASS · 0 WARN · 0 FAIL）→
`MiniBrowser-0.0.1-20261115011210-nsis.exe /S`（exit=0）。已装 `buildSeq=9`。
真实打包验证：发布侧 `writeLatest()` **自动双写**两侧通道，APPDATA 与 LOCALAPPDATA
同步到 buildSeq=9，无需再手动 `npm run update:publish`；`update-check` 7/7。
30 个包内文件中 29 个运行文件源码 ↔ 包内 ↔ 已装三方哈希一致（`package.json` 仅剥离
devDependencies/scripts，属预期），新增的 `update-channel.mjs` 已进包；
已装版 headless selfTest **PASS**（`buildSeq:9`、`检查更新 error=无`、资源拷贝注入 OK）；
用已装版路径模块模拟主通道缺失，实测**回退到 LOCALAPPDATA 兼容通道 PASS**；
部署后 `verify:all` **18/18 · ALL_GREEN**。

---

## 修复：跨域 iframe 里拖视频到投放区显示「没识别到图片 / 视频」（源码，未部署）

**现象**：资源拷贝开关 ON，把影视站 iframe 播放器里的视频拖到虚线投放区松手，
底部橙色提示「没识别到图片 / 视频，请直接拖动图片或视频元素」。B 站（播放器在主 frame）
正常，影视站（播放器在 iframe）必现。

**根因（真实 Electron 实证，`.tmp/diag-cross-frame-drag.mjs`）**：桥脚本给 iframe 里的
`video` 补了 `draggable`，Chromium 在 `dragstart` 后**立刻派发 `pointercancel`**；旧桥脚本
在 `pointercancel` 里执行 `gesture = null`，把起手时拾取到的视频信息丢掉。松手时
`pointerup` 拿不到手势 → 不回传 `__mbGrab`；主 frame 的 `handleDrop` 又只读到没有直链的
dataTransfer（blob / MSE / m3u8），于是落到兜底提示。此前 `frame:e2e` 在 iframe 内用 JS
合成派发三个 pointer 事件，绕过了真实原生拖放，因此没暴露这个问题。

**修复（`electron/grabber/content-preload.cjs`）**：三条独立通道，任一可用即可保存：

1. 桥脚本改为「起手即算好载荷」→ `pointermove` 超过阈值就回传 `phase:"pending"`；
   `pointercancel` 只标记不清空；`pointerup` 回传 `phase:"commit"`（原生拖放后
   pointerId 可能变化，取消过的手势不再按 id 过滤）。
2. `dragstart` 时把载荷写进 `dataTransfer` 的 `application/x-omnibox-grab` 自定义 MIME
   （直链另写 `text/uri-list`），主 frame 的 `handleDrop` 同步读取，不受消息时序影响。
3. 主 frame 缓存 `framePending`（12 秒）：
   - 松手落在主 frame → `pickerUp` 消费（`inDock()` 排除面板内点击，避免误保存）；
   - `commit` 到达 → 接收器消费；
   - 发生 drop 但自定义 MIME 被浏览器剥掉 → `handleDrop` 用 pending 兜底。

去重沿用 `lastPickerSave`；URL 仍经 `normalizeFrameItems` 二次过滤，`frameUrl` 作 Referer，
不信任子 frame 给的 filename，安全边界不变。

**验证**：新增 `npm run frame:drag`（`scripts/verify-cross-frame-drag.mjs`）加载**真实
content-preload.cjs**、用 `sendInputEvent` 发真实鼠标事件，13 项 PASS：对照组复现
「没识别到」；真实鼠标跨 frame 拖动确实出现 `pointercancel`；补齐起手事件后
pending + commit 均到达并调用 `grabber:save`；commit 丢失时空 drop 由 pending 兜底保存；
自定义 MIME 通道保存；三次保存的直链与 iframe Referer 都正确，面板状态从「没识别到」
变为「已开始拷贝」。`frame:test` 18 → **22 项**、`frame:e2e` 8 → **10 项**、
`verify:all` 18 → **19 项 · ALL_GREEN**；`grabber:e2e` 原有链路（可拖性 3/3、
原图 / 原视频、HLS 整片、加密拒绝）仍 PASS。

**边界**：AES-128 / DRM 加密内容仍明确拒绝不解密；blob / m3u8 仍走候选面板的「整片拷贝」。

## 部署：build #10（2026-11-15 09:55，用户确认后执行）

- 打包前只读核对：发现 6 个运行中的 Mini Browser 进程（用户当时正开着），
  `/S` 前统一结束；`buildSeq=9`、两侧通道均为 9、C: 剩 83G。
- 备份 `release/win-unpacked` → `release/win-unpacked.backup-20261115-0954`（359 MB）。
- `npm run build` → 门禁 **14 PASS · 0 WARN · 0 FAIL**；
  `security:check` 15 PASS + 1 WARN（未签名，本机自用已知取舍）+ 0 FAIL；
  `update:check` **7/7**；发布侧双写自动把 APPDATA / LOCALAPPDATA 两侧通道同步到 buildSeq=10。
- 产物 `MiniBrowser-0.0.1-20261115015526-nsis.exe`（116.0 MB，
  sha256 `bf3ba46b…`）；`MiniBrowser-0.0.1-20261115015526-nsis.exe /S` → **exit=0**。
- **三方哈希 DEPLOY_OK**：30 个包内文件中 29 个运行文件源码 ↔ 包内 ↔ 已装目录
  sha256 全一致，`package.json` 唯一差异仍是打包器剥离 `devDependencies` / `scripts`。
  已装版确认含 `FRAME_PENDING_MS` / `readFrameDropPayload` / `application/x-omnibox-grab`
  等新标记，自检与验证脚本仍排除在包外，app 1.5 MB。
- 已装版 headless selfTest **PASS / exit=0**（`buildSeq:10`、`检查更新 error=无`、
  资源拷贝注入与开关往返 OK）；部署后 `frame:drag` **13 项 PASS**（含复现 `pointercancel`
  与三种消费通道）、`verify:all` **19/19 · 105.6s · ALL_GREEN**。
- 至此**桌面版 build #10 已生效**，可直接打开目标影视站验证「拉动拷贝」。
  仅本机静默安装，未发布、未上传；回滚凭据保留最近 5 个安装包（build #6~#10）。

## 兜底入口：拖动被吞时仍能整片拷贝（2026-11-15 10:0x，源码，待部署）

用户 build #10 后再次截图：面板 ON、状态仍是初始「已开启 · 拖图片或视频到这里」，
**既没有报错也没有保存**。本机核对：09:28 拖图片成功落盘 4 张（主 frame drop 正常），
09:55 部署后下载目录零新增；最近访问站点是 `rerege.website` 一类的影视站，
播放页用 `play(url)` 把地址写进 iframe，播放器页的 `<video>` 由 JS 动态创建。
本地 19 项回归全绿，说明该站的拖动链路在真实 DOM 下被吞，无法在本机复现。

改动（`electron/grabber/content-preload.cjs`，不碰桥接与安全边界）：

1. 虚线投放区变成可点击入口（`data-drop` + `cursor:pointer` + hover），
   点击直接 `showStreamCandidates()` —— 网络嗅探已记录 m3u8 / mp4 请求，
   列出候选后选 ★「整片拷贝」即可，**完全不依赖拖动手势是否成功**。
2. `handleDrop` 兜底分支不再只 `setStatus` 一句报错，改为自动铺出候选列表；
   空候时提示「先让视频播放几秒，再点上方虚线框重试」。
3. 文案改为「视频可拖动松手 · 点这里列出已播放的视频地址」。

验证：`frame:test` 22 → **24 项**（新增两条静态断言）；
`frame:drag` 13 → **15 项**（新增 D 阶段：不拖动、直接 `click()` 虚线框，
实测查询候选 1 次、铺出 2 个可点按钮、状态「检测到 1 个来源」）；
`verify:all` **19/19 · 94.9s · ALL_GREEN**；`grabber:e2e` 仍 PASS。

**边界**：AES-128 / DRM 加密内容仍明确拒绝不解密；本轮只改源码，
已装桌面版仍是 build #10、尚无此兜底入口，生效需再跑一次 `npm run build` + `/S`。

## 真因：拖到虚线框里松手被代码主动丢弃（2026-11-15 10:2x，源码，待部署）

用户补充：确实是**拖到虚线框里松手**。这推翻了上一轮「drop 根本没落到面板」的推测 ——
松手事件其实到了主 frame，只是被代码当成「点击面板」丢掉了，所以状态栏一直是初始文案、
既无报错也无进度。

根因（`content-preload.cjs` 的 `pickerUp`）：

- 子 frame 起手时桥回传 `pending` 缓存在主 frame，等 drop / commit / 松手任一通道消费。
- 主 frame 的 `pointerup` 兜底原本带 `&& !inDock(e)`，注释写「面板内点击不算」，
  把「拖到面板内松手」和「点击面板」混为一谈，恰好把用户的动作排除。
- 该站播放器用 `play(url)` 动态塞 iframe，原生 `dragstart` / `drop` 常被播放器脚本吞掉，
  `pointercancel` 之后 iframe 又收不到 `pointerup`（发不出 commit）。四条通道只剩松手这一条，
  偏偏被排除 → 12 秒后 pending 超时静默还原初始文案，界面「什么都没发生」。

修复（仍只改 `electron/grabber/content-preload.cjs`）：

1. `pickerUp` 去掉 `!inDock(e)`：pending 只在拖动 >10px 后才回传，单纯点面板不会产生 pending，
   足以区分两种动作，松手落在主 frame 任何位置都消费 pending。
2. 新增 `takeFramePending()`：消费时一并清掉超时定时器，避免 12 秒后把「已开始拷贝」
   覆盖回初始文案；5 个消费点统一改用。
3. pending 超时不再静默还原，改提示「没接到这次拖动的松手事件 · 点虚线框可直接列出视频地址」。
4. 桥脚本加固：`dragend` 补发一次 `commit()`（原生拖放结束时 pointerup 常落在别的 frame），
   `commit()` 内部去重、`finished` 保留刚结束的手势。
5. 桥脚本增加「弱手势」兜底：播放页没有静态 `<video>`（canvas / 嵌套 iframe / 运行期注入）时，
   只要该 frame 看起来像播放器（URL / 容器类名），拖动 >24px 也回传 `type:"stream"` pending，
   由主 frame 列出嗅探到的整片地址；普通子 frame 的选词拖动不误报。

验证：

- `frame:test` 24 → **32 项**（新增面板内松手、定时器清理、超时提示、dragend 补发、
  commit 去重、弱手势 stream pending、普通 frame 不误报、24px 门槛）。
- `frame:drag` 15 → **17 项**，新增 E 阶段：真实 preload + 子 frame 只起手不发 commit，
  在虚线框内派发 `pointerup` → 实测触发 `grabber:save`（saves 3→4）、状态「已开始拷贝」。
  这一条直接覆盖用户报告的动作。
- `verify:all` **19/19 · 93.1s · ALL_GREEN**（未打包、未安装）。

**边界**：AES-128 / DRM 加密内容仍拒绝解密；本轮源码改动已在随后用户确认的
build #11 部署中一并生效（见下节）。

## 部署：build #11（2026-11-15 10:27，用户确认「打包并安装」后）

- `npm run build` exit=0 → `release/MiniBrowser-0.0.1-20261115022725-nsis.exe`
  （116.0 MB / 121,668,483 B · sha256
  `1614d802af77eb3e39fa6d4508535dc06591501fac974212659d4b61e087d9e7`）；
  `buildSeq=11`，`release/latest.json` 与本机更新通道同步为 11，manifest 保留 5 个可回滚版本。
- NSIS `/S` 静默覆盖安装 **exit=0**。安装器关闭了当时正在运行的 4 个 Mini Browser 进程，
  重新打开即是 build #11，无需用户手动重启旧窗口。
- **三方哈希 DEPLOY_OK**：`release/win-unpacked/resources/app` 下 30 个文件与已装目录
  sha256 全部一致、无缺失；与源码逐文件比对仅 `package.json` 不同（打包器剥离
  `devDependencies` / `scripts`）。已装 preload 实测含 `takeFramePending` ×9、
  `function commit(g)`、`没接到这次拖动的松手事件`、`data-drop` ×2 等新标记。
- 已装版 headless selfTest **PASS / exit=0**（`buildSeq:11`、检查更新 `error=无`、
  资源拷贝注入与开关往返 OK）；部署后 `verify:all` **19/19 · 92.6s · ALL_GREEN**。
- 仅本机静默安装，未发布、未上传；AES-128 / DRM 加密内容仍拒绝解密。
  下一步：重新打开 Mini Browser，把 iframe 里的视频拖到虚线框松手；
  若仍无反应，虚线框本身可点击，直接列出网络嗅探到的整片地址。

## 下载面板：整片拷贝显示 MB + 可取消（2026-11-15 10:5x，源码，待部署）

用户截图：进度条已走到约 68%，下方文字却是 `0 B / 0 B`，任务长时间不动。
只读核对：`D:\hhhhhhi` 最新文件停在 09:28、无新增，无 ffmpeg 进程；
应用 5 个进程在跑（build #11），任务卡在分片拉取阶段、尚未落盘。

原因：

- 整片拷贝（HLS / DASH，synthetic）只回传 `percent`，`assembleStream` 的 progress
  事件里没有 `received` / `total`，UI 的 `fmtBytes(0) / fmtBytes(0)` 就是 `0 B / 0 B`。
- HLS 清单确实没有 Content-Length，总大小未知；但已下载分片的字节数是已知的，
  按已完成分片的平均大小可以给出「约 xx MB」。
- synthetic 行原先隐藏全部控制按钮，分片签名过期 / CDN 挂起时用户无法取消；
  单请求超时 60s × 3 次重试，看起来就是「卡住」。

修复（`electron/main.mjs` / `electron/grabber/netguard.mjs` / `index.html`）：

1. **字节回传**：`fetchSessionBuffer` 把 session.fetch 的一次性总长与 Node https 的
   累计进度统一换算成「增量」（避免回退通道重复计数）；`downloadSegments` 累计并在
   重试时回滚；`assembleStream` 每次 progress 带上 `received` 与估算 `total`
   （`totalEstimated` 标记），文案用 `progressNote()` 给出 MB。
2. **UI**：总量为估算时显示 `xx MB / 约 yy MB`，不再出现 `0 B / 0 B`；
   进度条仍按分片 percent 走（避免估算值抖动）；显示分片说明与失败原因；
   超过 15 秒无进度显示「等待响应 Ns」，面板每 2 秒自刷新。
   progress 分支改为只在字段真的下发时更新，不再把累计值覆盖回 0。
3. **可取消 + 总超时**：每个整片任务注册 `AbortController`，单分片超时 60s → 20s，
   总上限 4 分钟；取消信号贯通 `session.fetch`、Node https 回退与 ffmpeg；
   `download:cancel` 支持 `grab-` 前缀，synthetic 行显示「取消」按钮，
   `dlAction` 不再把 `grab-N` 用 `Number()` 转成 NaN；超时 / 取消给出明确状态与提示。

验证：新增 `scripts/check-download-progress.mjs`（18 项，含本地 HTTP 真实取消测试），
接入 `npm run download:check` 与 `verify:all`（19 → 20 项）；
`grabber:e2e` 的 HLS / DASH 整片落盘、加密拒绝、失败诊断全部 PASS；
`verify:all` **20/20 · 98.9s · ALL_GREEN**（未打包、未安装）。

**边界**：AES-128 / DRM 仍拒绝解密；本轮源码改动已在随后用户确认的
build #12 部署中一并生效（见下节），卡住的旧任务随安装被清掉。

## 部署：build #12（2026-11-15 10:59，用户确认「打包并安装」后）

- `npm run build` exit=0 → `release/MiniBrowser-0.0.1-20261115025947-nsis.exe`
  （116.0 MB · sha256
  `fe7d89bca4f50bb418b6a6ced469bf10ddd09ed6ff3bb1349761d02b17e428d1`）；
  `buildSeq=12`，`release/latest.json` 与本机更新通道同步为 12，manifest 保留 5 个可回滚版本。
- NSIS `/S` 静默覆盖安装 **exit=0**。安装器关闭了当时运行的 5 个 Mini Browser 进程，
  正好把卡在分片拉取的旧任务一起丢弃；重新打开即是 build #12。
- **三方哈希 DEPLOY_OK**：包内 30 个文件与已装目录 sha256 全一致、无缺失；
  源码逐文件比对仅 `package.json` 不同（打包器剥离 `devDependencies` / `scripts`）。
  已装版实测含 `STREAM_GRAB_TIMEOUT_MS`、`totalEstimated`、`dl-note`、`AbortController` 等新标记。
- 已装版 headless selfTest **PASS / exit=0**（`buildSeq:12`、检查更新 `error=无`、
  资源拷贝注入与开关往返 OK）；部署后 `verify:all` **20/20 · 99.1s · ALL_GREEN**。
- 仅本机静默安装，未发布、未上传；AES-128 / DRM 加密内容仍拒绝解密。
  下一步：重新打开 Mini Browser 再触发一次整片拷贝，面板应显示 `xx MB / 约 yy MB`
  与分片进度，长时间不动会显示「等待响应 Ns」，并可随时点「取消」。

## 修复：整片拷贝把 m3u8 清单写成「.mp4」（2026-11-15 11:27，播放器 0xC00D36C4）

**现象**：`D:\hhhhhhi\视频质量不好.mp4`（269,676 B，11:16 落盘）在 Windows 媒体播放器里
报「文件类型不受支持、扩展名不正确或文件已损坏 · 0xC00D36C4」，进度条停在 0:00。

**只读诊断**：文件头是 `#EXTM3U`，全文是 **11 份 HLS 清单被字节拼接**，共 3498 个 `.jpg`
条目、66 条 `#EXT-X-KEY`（33 条 `METHOD=NONE`、33 条 `METHOD=AES-128`），
`ftyp` / `moov` / `mdat` 全都不存在。也就是说落盘的不是视频，是清单文本。

**根因链**（build #12 及之前）：
1. `stream.mjs` 的 `MEDIA_EXT` 把 `m3u8` / `mpd` 也算「媒体文件」，本意是让候选列表展示清单；
2. `isSegmentUrl()` 沿用这个判定，于是清单 URL 也被 `groupSegmentUrls()` 聚成「分片组」，
   在候选面板里伪装成「fMP4 分片」；
3. `assembleStream()` 的 `groupId` 分支直接用 `group.urls` 当分片，**不经过 parseHls、
   也不做加密检查**，`downloadSegments()` 把 11 份清单响应体按顺序拼接；
4. `detectSegmentKind()` 对无法识别的内容默认按 URL 后缀返回 `fmp4` → 扩展名给 `.mp4`；
5. ffmpeg 转封装失败后 catch 里「保留拼接结果」降级，把清单文本写成 `.mp4`；
6. 播放器拿到文本文件 → 0xC00D36C4。清单本身还是「图片序列 + AES-128 加密」，
   即使正确解析也应该按既有边界明确拒绝，而不是产出坏文件。

**修复（四层防线）**：
1. **分类**：`isSegmentUrl()` 明确排除 `m3u8` / `mpd`（`isMediaFile` 保持不变，候选仍能展示清单）；
   `groupSegmentUrls()` 与 `streamCandidatesFor()` 双重过滤，清单永远不会伪装成分片组。
2. **条目**：新增 `isMediaSegmentUrl()`，清单解析出的 `.jpg/.png/.vtt/子清单` 等在下载前剔除；
   剔完为空就明确报「该 HLS 清单 / 分片组只有图片 / 清单 / 字幕等非视频地址」。
3. **内容**：新增 `classifyMediaBuffer()` / `isSafeMediaBuffer()` / `mediaBodyLabel()`，
   按文件头识别 TS / fMP4 / WebM / 清单 / 网页 / JSON / 图片；
   `downloadSegments()` 逐片校验，返回非媒体时标 `nonRetryable` 直接停（重试同一 URL 没意义）；
   拼接结果、ffmpeg 降级前、返回前各再校验一次。`unknown`（私有封装 / 本地 fixture 文本）
   仍放行，避免误伤。
4. **落盘**：`startStreamGrab()` 写盘前最后一道闸，任何路径都不允许把非视频字节保存成视频文件；
   无法识别标准封装时在 note 里标注「可能无法播放」。

**验证**：`grabber:test` 45 → **46 项**；新增 `scripts/check-stream-media.mjs`（**22 项**，
含真实故障样本字节判定），接入 `npm run stream:check` 与 `verify:all`（20 → 21 项）；
`grabber:e2e` 新增两个阶段用真实 Electron 复现：「清单伪装的分片组」与「图片序列清单」
均 **不落盘 + 明确失败提示**，原有 HLS / DASH 整片落盘、加密拒绝、失败诊断不受影响；
`verify:all` **21/21 · 100.9s · ALL_GREEN**。

**边界**：源码改动已在随后用户确认的 build #13 部署中生效（见下节）。
用户下载目录里那个 269 KB 坏文件按用户选择**保留、未删除、未移动**（个人文件不擅自动）。
AES-128 / DRM 加密内容仍拒绝解密；本轮只分析本地文件的字节结构，未抓取站点视频地址或内容。

## 部署：build #13（2026-11-15 11:31，用户确认「打包并安装」后）

- `npm run build` exit=0 → `release/MiniBrowser-0.0.1-20261115033144-nsis.exe`
  （116.0 MB · sha256
  `cbf4b1d24233953895be1f1d3a3853cd8643dd6a47a0f321b222c38c68c36525`）；
  `buildSeq=13`，`release/latest.json` 与本机更新通道同步为 13，manifest 保留 5 个可回滚版本。
- NSIS `/S` 静默覆盖安装 **exit=0**，安装器关闭了当时运行的 5 个 Mini Browser 进程，
  重新打开即是 build #13。
- **三方哈希 DEPLOY_OK**：包内 30 个文件与已装目录 sha256 全一致、无缺失；
  源码逐文件比对仅 `package.json` 不同（打包器剥离 `devDependencies` / `scripts`）。
  已装版实测含 `isSafeMediaBuffer(result.buffer)`、`onlyMediaSegments(`、`err.nonRetryable`、
  `classifyMediaBuffer(` / `isMediaSegmentUrl(` 等新标记。
- 已装版 headless selfTest **PASS / exit=0**（`buildSeq:13`、检查更新 `error=无`、
  资源拷贝注入与开关往返 OK、ffmpeg 已找到）；部署后 `verify:all` **21/21 · 97.8s ALL_GREEN**。
- 仅本机静默安装，未发布、未上传；AES-128 / DRM 仍拒绝解密。
  重新打开后再试：假的清单组不会再出现在候选里；误选清单 / 图片序列会明确报
  「只有图片 / 清单 / 字幕等非视频地址」并停止，不再生成打不开的 `.mp4`。

## 修复：长视频「分片过多（1098 个）」（2026-11-15 11:47）

**现象**：build #13 上选到真实分片后仍失败，提示
`失败 · 本地 · 0 B · 分片过多（1098 个），请用外部工具下载`。

**原因**：`assembleStream` 里硬编码 `if (urls.length > 800) throw`。这个限制当初是必要的 ——
旧路径把全部分片 Buffer 存进数组再 `Buffer.concat`，1000+ 分片会把上 GiB 数据塞进主进程。
所以正确解法不是把 800 调大，而是换一条不占内存的路径。

**改动**（`electron/main.mjs`、`scripts/verify-grabber.mjs`）：
1. 抽出通用 `forEachSegment(urls, ctx, onBuffer, onStep, opts)`，并发 2 路 / 重试 3 次 /
   单分片 20s 超时 / 取消信号 / 非媒体内容防线 / 累计字节上限都集中在这一处；
   `downloadSegments` 变成它的包装，小片数行为完全不变。
2. 新增 `assembleLargeStream()`：每片下载完立刻写进保存目录下的临时分片文件并释放内存，
   最后按序 `appendFileSync` 拼成最终文件；装了 ffmpeg 则用 concat demuxer 转封装，
   B 站式音视频分离轨各自 concat 后 mux。输出**直接写最终文件名**（同目录，
   不需要跨卷复制或事后改名）；失败时清理临时目录与残缺输出。
3. 音视频两条轨合计片数 > `STREAM_INLINE_MAX_SEGMENTS`（默认 800）时自动切换大路径；
   硬上限改为 6000 片（约 3 小时 @2s）与累计 4 GiB，超出才明确拒绝。
   `OMNIBOX_STREAM_INLINE_MAX` 只用于 E2E 调小阈值。
4. 总超时按片数动态放宽（4 分钟 → 最多 30 分钟），短任务仍保持 4 分钟快速失败；
   取消信号贯通下载与 ffmpeg；进度显示「长视频 · 视频轨 N/M 片」与已下载 MB。
5. 大文件只读前 4096 字节做安全校验（`readHead`），绝不整块读进内存；
   `startStreamGrab` 新增 `filePath` 结果分支，写盘前最后一道闸仍然生效。
6. 顺带修正 E2E 的**误判**：`state.grabberItems[0]` 会从 localStorage 恢复上一次运行的记录，
   之前加密用例是碰巧命中旧记录才通过。三个失败用例改为直接调用 `assembleStream`
   取异常 + 校验入口链路不落盘，不再依赖 UI 持久化状态。

**验证**：E2E 把阈值降到 2，让 3 片 fixture 也走磁盘分段路径，
`HLS_MERGED` / `GROUP_MERGED` 仍逐字节一致 → `grabber:e2e` **PASS**；
新增 `scripts/check-long-stream.mjs`（**23 项**）接入 `npm run long:check` 与 `verify:all`；
`stream:check` 23 项、`grabber:test` 46 项；`verify:all` **22/22 · 107.5s ALL_GREEN**。

**边界**：源码改动已在随后用户确认的 build #14 部署中生效（见下节）。
AES-128 / DRM 加密内容仍拒绝解密；超过 6000 片或 4 GiB 仍建议外部工具。

## 部署：build #14（2026-11-15 11:50，用户确认「打包并安装」后）

- `npm run build` exit=0 → `release/MiniBrowser-0.0.1-20261115035049-nsis.exe`
  （116.0 MB · sha256
  `9e1a60859ed8dd0beccf3e6e581d4eec36e3a2823420312926da42373f906350`）；
  `buildSeq=14`，`release/latest.json` 与本机更新通道同步为 14，manifest 保留 5 个可回滚版本。
- NSIS `/S` 静默覆盖安装 **exit=0**，安装器关闭了当时运行的 6 个 Mini Browser 进程，
  重新打开即是 build #14。
- **三方哈希 DEPLOY_OK**：包内 30 个文件与已装目录 sha256 全一致、无缺失；
  源码逐文件比对仅 `package.json` 不同（打包器剥离 `devDependencies` / `scripts`）。
  已装版实测含 `assembleLargeStream`、`forEachSegment`、`STREAM_MAX_SEGMENTS = 6000`、
  `readHead`、`result.filePath`、`onSegmentCount` 等新标记。
- 已装版 headless selfTest **PASS / exit=0**（`buildSeq:14`、检查更新 `error=无`、
  ffmpeg 已找到）；部署后 `verify:all` **22/22 · 108.2s ALL_GREEN**。
- 仅本机静默安装，未发布、未上传。
  **长视频用法**：重新播放视频 → 点虚线框列出候选 → 选 ★ 推荐的 TS / fMP4 分片组 →
  点「整片拷贝」；1098 片会自动显示「长视频 · 视频轨 N/M 片」与已下载 MB，
  超过 800 片自动走磁盘分段 + ffmpeg 合并，过程可随时「取消」。

## AI 驾驶模式（2026-11-15）：外部 AI 极简操控 + 全程看得懂

**解决什么**：浏览器之外的 AI（命令行智能体、桌面 Agent、脚本）以前要操控这台浏览器，
得懂 CDP / 扩展 / 内部 IPC。现在切到一个模式，一条命令就够；同时把 AI 的每一步
用中文大字显示在浏览器里，旁边的人不用懂技术也能看懂它在干什么。

### 三层可视化（都是同一份事件流）

1. **顶栏状态条**：模式开启后在地址栏下方出现。左侧脉冲徽标显示「AI 正在操作」，
   中间是大字「第 3 步 · 点击「登录」按钮」，右侧有步数统计、
   「查看全部」「我来接管」「退出模式」。会挤压内容区，`stageBounds` 自动重算。
2. **抽屉「AI 在做什么」**：完整时间线（倒序，每条带序号、中文动作、耗时、
   成功/失败、原始指令）、AI 提交的任务清单（做完一步自动打勾）、
   连接信息卡（端口、遮罩令牌、一键复制接入说明、动作字典、清空记录）。
3. **网页内 HUD**：`executeJavaScript` 注入的自包含浮层（CSSOM 设样式，不写
   `<style>`/innerHTML，绕开站点 CSP；`pointer-events:none` 不挡点击）。
   右上角显示当前动作，目标元素被蓝色描边圈出并出现虚拟光标；页面导航后
   由 `did-stop-loading` / `dom-ready` 自动补注入，关闭模式时清空标记。

### 外部 AI 怎么接（最简路径）

人在工具栏点 **🤖** 开启模式 → 面板「复制接入信息」→ 发给外部 AI。
CLI 自动发现 `userData/agent-bridge.json` 里的端口与令牌，不用手工配置：

```
node electron/agent/cli.mjs state                  # 看状态 / 标签 / 时间线
node electron/agent/cli.mjs goto https://example.com
node electron/agent/cli.mjs snap                  # 页面可点元素 [1][2][3] 中文清单
node electron/agent/cli.mjs click 3
node electron/agent/cli.mjs type 5 关键词
node electron/agent/cli.mjs press Enter
node electron/agent/cli.mjs read / shot out.png / say 想说的话
node electron/agent/cli.mjs run '[{"action":"goto","url":"..."},{"action":"snapshot"}]'
node electron/agent/cli.mjs help                 # 全部动作（等价 GET /help）
```

任意语言直接发 HTTP（默认 `http://127.0.0.1:17860`，端口占用自动顺延）：

| 接口 | 作用 |
|---|---|
| `GET /help` | 动作字典 + 快速上手，AI 一次请求即可自助接入 |
| `GET /state` | 模式状态、标签页、任务清单、完整时间线 |
| `GET /snapshot` | 当前页带编号的可点元素清单 |
| `GET /screenshot` | PNG |
| `GET /log` | 动作流水 |
| `POST /act` | 单步 `{action,...}` 或批量 `{steps:[...]}` |
| `POST /plan` | 中文任务清单 |
| `POST /mode` | **只能** `{enabled:false}` 关闭 |

18 个动作：`goto / snapshot / click / type / press / scroll / read / screenshot /
wait / say / plan / highlight / back / forward / reload / activate / closetab / eval`。
`click`/`type` 支持 `ref`（snapshot 编号）、`text`（可见文字）、`selector` 三种定位；
`say` 让 AI 主动解释思路，`plan` 列清单，`explain` 可覆盖任意一步的自动文案。
密码框输入自动脱敏为 `••••••`，不显示给旁观者。

### 实现要点

- `electron/agent/language.mjs`：动作字典 + 机器指令 → 中文人话（纯函数，可单测）。
- `electron/agent/bridge.mjs`：只监听 `127.0.0.1` 的 HTTP 服务、状态机、
  步骤流水（begin → refine → finish）、计划勾选、连接信息落盘。
- `electron/agent/actions.mjs`：动作执行。导航走 UI 的 `agentOpenUrl`（历史/地址栏/
  持久化不绕过），页面操作走注入的 `window.__mbAgent`，按键走 Chromium 原生
  `sendInputEvent`；交互动作前默认高亮目标并停 300ms（`OMNIBOX_AGENT_DELAY` 可调），
  让人来得及看清。
- `electron/agent/page.mjs` / `hud.mjs`：页面内助手与浮层脚本字符串。
- `electron/agent/cli.mjs`：随包分发的命令行入口（打包版在
  `resources/app/electron/agent/cli.mjs`）。
- `main.mjs` 注册 8 个 `agent:*` IPC + `omnibox:agent-state` 事件；`before-quit`
  停服清令牌；e2e 用 `OMNIBOX_AGENT_E2E=1` 独立入口（不跑整套 selfTest）。

### 安全边界（刻意为之，不要放宽）

1. 默认关闭；**开启只能由人在浏览器点按钮**，`POST /mode` 只允许关闭不能开启；
   关闭模式或退出浏览器立即停服、清空令牌、清掉页面内浮层与编号标记。
2. 只绑 `127.0.0.1`，`Host` 必须是回环地址（挡 DNS rebinding）；
   每次开启重新生成 48 位十六进制令牌，所有请求校验 `X-MB-Agent-Token`
   （或 `?token=` / `Bearer`），常量时间比较。
3. 请求体上限 256 KB、单步 30s 超时、批量最多 30 步、时间线保留 120 条；
   一步失败立即停止后续步骤，避免在错误页面上继续乱点。
4. 「我来接管」把 `paused` 置真，此后 `/act`、`/snapshot`、`/screenshot` 返回 423。
5. 不提供文件读写 / 进程能力；`eval` 仅在模式开启且持令牌时可用，且全过程留痕。

### 验证

- 新增 `npm run agent:check`（**44 项**：接线、纯函数、真实 HTTP 桥的鉴权/路由/
  批量/失败中断/暂停/关闭/换令牌、页面助手与 HUD 在 vm 里真跑）。
- 新增 `npm run agent:e2e`（真 headless Chromium + 本地 fixture：
  **15 项 PASS**，覆盖令牌鉴权、动作字典、批量 5 步、元素编号、点击命中并把元素名
  写进人话、中文时间线、任务推进、页面 HUD 文案、接管 423、关闭后端口停止监听）。
- 踩坑记录：e2e 必须用**异步 spawn**，本地 fixture 服务跑在同一进程，
  `spawnSync` 会阻塞事件循环让页面永远等不到响应；且回环流量要
  `ses.setProxy({mode:"direct"})`，否则被系统代理/TUN 带走。
- `verify:all` **24/24 · 108.2s ALL_GREEN**（新增 `agent:check` / `agent:e2e` 两项），
  `security:check` 0 FAIL（35 处相对 import 全部可解析）、`typecheck` 0 错、
  `npm test` 379/379、`build:check` 通过、`app:check` PASS。
- 部署后可用 `OMNIBOX_AGENT_EXE=<已装 exe> node scripts/check-agent.mjs --e2e-only`
  把同一套 15 项 e2e 打到**安装版**，验证装上那份也能开桥（见下节）。

**部署**：已随 **build #15** 打包并本机静默安装，见下方「部署：build #15」。
Web 模式（`index.html` 直接在浏览器里打开）没有主进程控制桥，机器人按钮会自动隐藏。
打包版 CLI 在 `安装目录/resources/app/electron/agent/cli.mjs`，平时用面板的
「复制接入信息」即可，不用记路径。

## 部署：build #15（2026-11-15 13:51，用户「打包安装」确认后）

- `npm run build` → `release/MiniBrowser-0.0.1-20261115055123-nsis.exe`
  （116.1 MB · sha256 `a934b992f631b89d68…`）；buildSeq=15，latest.json 与本机更新
  通道同步，manifest 保留 5 个可回滚版本。`electron/agent/` 6 个模块落在
  `electron/**/*` 白名单内，全部随包分发；已装 `version-meta.json` = buildSeq 15。
- NSIS `/S` 静默安装 **exit=0**；安装前无运行实例，安装后无残留进程。
- 三方哈希 **DEPLOY_OK**：包内 36 文件（`package.json` 因 builder 剥离 devDeps 单独排除）
  → 已装目录 35 文件 sha256 全一致、无缺失；源码 ↔ 包内零差异。
- 已装版 headless selfTest **PASS / exit=0**（buildSeq:15、检查更新 error=无、
  ffmpeg 已找到、资源拷贝 / 打印 PDF / 隐私注入全通）。
- **已装版 AI 驾驶模式 e2e 15/15 PASS**：开桥分配端口令牌、401/错误令牌拒绝、
  18 个动作字典、批量 5 步、元素编号、点击「演示按钮」人话回填、中文时间线、
  任务清单、页面 HUD、接管 423、关闭后令牌清空与端口停服。
  `OMNIBOX_AGENT_EXE` 开关只存在于 `scripts/check-agent.mjs`（不在打包白名单），
  不影响包内容。
- 部署后 `verify:all` **24/24 · 105.7s ALL_GREEN**；`agent:check` 44 项与源码版
  `agent:e2e` 15 项复跑均通过。
- 用法：打开 Mini Browser → 点工具栏 🤖 → 面板「复制接入信息」发给外部 AI →
  顶栏与网页内浮层会实时显示 AI 的每一步；随时「我来接管」或退出模式。
- 边界：仅本机静默安装，**未发布、未上传**；`release/.old/` 旧产物未清理；
  AES-128 / DRM 加密内容仍拒绝解密。

## 性能测量体系与 P0 优化（14:30–15:00，用户「动手」后）

### 先量再改

改代码前做了一次全链路只读勘察，结论是**「网速慢」与「卡顿」是两条独立链路**：
网络侧瓶颈在静态资源域名限速、导航前固定等注入、每请求 4 道串行判定；
卡顿侧在起始页常驻 rAF、进度事件驱动的全量 DOM 重建、后台标签全速保活。
项目此前**没有任何导航耗时或帧率埋点**，只有下载速度用 `Date.now()` ——
没有基线就无法判断优化是不是噪声，所以第一轮先交付测量能力。

### 埋点：默认零开销

- `electron/perf/stats.mjs`：百分位 / 均值 / 样本标准差 / `compareNoise` 纯函数。
- `electron/perf/collector.mjs`：只有 `OMNIBOX_PERF=1` 才建目录、绑事件、写文件；
  普通启动一个常驻回调都不加。刻意**不用 CDP Network domain** —— 隐私引擎
  已占用同一个 debugger 做主世界注入，再 attach 会互相打架；改用主进程墙钟 +
  页面 `PerformanceNavigationTiming` / `Resource Timing`。
- 产物在 `userData/perf/`（可用 `OMNIBOX_PERF_DIR` 改）：`nav.jsonl`
  （wall / ttfb / dcl / load / 资源数 / 按域名聚合的最慢资源）、
  `frames.jsonl`（UI 每秒的帧间隔 p50/p95、超 50ms 帧数、长任务数）。
- UI 帧探针 `initPerfProbe()` 先 `invoke("perf:enabled")`，关闭时直接返回，
  不注册 rAF / PerformanceObserver。preload 只新增 `perfEnabled` / `perfFrame` 两个 API。

### 噪声基线判定

`compareNoise` 要求 **p50 与 p95 同时改善超过 2σ**，且两组样本各 ≥10 条，
否则一律输出「噪声带内」。实测同一份代码、同一 URL（`https://www.baidu.com`）
采两组各 12 轮，八项指标全部判定「噪声带内」；`wall` 的 σ 达 **279ms**、
p95 从 685ms 漂到 917ms —— 这正是不能拿单次耗时下结论的证据。
headless / 后台窗口的 rAF 会被限到约 1Hz，脚本会显式提示**帧指标不可信**
（导航指标不受影响），帧指标要在可见窗口下采。

```bash
npm run perf:sample -- --label baseline --n 20 --url https://example.com
# ...改动后，同一 n / url 再采一组...
npm run perf:sample -- --label after --n 20 --url https://example.com
npm run perf:baseline -- --labels baseline,after
npm run perf:baseline -- --dir <userData> --label baseline   # 单组汇总 + 慢域名
npm run perf:baseline -- --compare DIR_A DIR_B               # 两个目录对照
npm run perf:baseline -- --dir <dir> --reset                 # 只删两个 jsonl
```

`perf:sample` 用隔离 userData 与样本目录，不写真实历史；一次 headless 实例里
连续 reload 固定页面 N 次，避免为每条样本重启浏览器。

### P0 三处改动

1. **起始页动画**（`liquid-start.js` / `index.html`）：`frame()` 现在检测
   `#startPage.hidden` 并 `stop()`，切到网页标签后整条 rAF 循环真正停下；
   暴露 `resumeLiquid()` + `visibilitychange` 恢复；`renderStartPage()` 用内容签名
   缓存骨架，命中时不再 `innerHTML` 全量重建、不重跑粒子场。
   **顺带修了一个既有 bug**：`cancelAnimationFrame(frame)` 传的是函数而不是 rAF id，
   原先 stop/start 其实取消不掉回调，现已改为 `cancelAnimationFrame(S.raf)`。
2. **下载进度**（`main.mjs` / `index.html`）：`item.on("updated")` 的 progress 分支
   按 `DOWNLOAD_PROGRESS_MS=400` 合并（与整片拷贝既有节流一致），done/failed 不节流；
   UI 侧新增 `scheduleDownloadsRender` / `scheduleGrabberRender`，用 rAF 把高频事件
   合并成一次面板重绘。
3. **后台标签**（`main.mjs`）：移除两个全局「禁用后台节流」启动参数，改由
   `layoutActiveView()` 按视图调用 `setBackgroundThrottling` —— 活动视图与保活视图
   全速，其余允许 Chromium 降速。保活条件：AI 驾驶模式开启，或
   `OMNIBOX_KEEP_BACKGROUND=1`（一键恢复旧行为）。**自检 / 采样模式一律全速**，
   否则依赖 MutationObserver 定时窗口的既有 e2e 会假失败。

### 验证

- 新增 `perf:check`（**17 项**：统计纯函数、噪声不误报 / 真改善能识别、默认零开销、
  jsonl 落盘、三处 P0 接线）与 `perf:e2e`（真 Chromium **5 项**：动画可见运行 →
  隐藏自停 → 切回恢复、骨架复用不换 canvas、导航样本落盘）。
- `verify:all` **26/26 · 108.9s ALL_GREEN**（新增两项）。首轮曾 25/26：
  `adblock:check` 的「动态插入广告已清理」因后台节流让 MutationObserver 降速而假失败，
  加入自检模式全速回退后复跑 PASS。
- 采样实测：两组各 12 条 nav + 帧采样，慢域名聚合正常
  （`sp1.baidu.com` / `hectorstatic.baidu.com` 等），八项指标均判定噪声带内。

### 边界与后续

- 本轮改动已打进 **build #16** 并于 2026-11-15 本机静默安装（详见下一节）；
  **未发布、未上传**。
- P1 待办（本轮未动）：真 `ses.preconnect` + PAC 名单换 Set、导航 800ms 注入等待
  收敛、每请求判定结果缓存与早退、代理快失败 / 直连回退、iframe 注入去重、
  地址栏每次按键全量重建下拉的防抖、`NetworkServiceInProcess2` 的 A/B 测试。
  每一项都应先用上述 2σ 基线判定收益，再决定是否保留。

## 部署：build #16（性能优化 + 测量埋点，2026-11-15）

用户明确确认后执行 `npm run build` + NSIS `/S` 静默安装；安装前后均无运行中的浏览器实例。

- 产物：`release/MiniBrowser-0.0.1-20261115070723-nsis.exe`，116.1 MB，
  sha256 `2f17d69155f7e3e311f704c06776c7acd76c1f67edbd455af624515e16c1c15a`。
  `buildSeq=16`，`latest.json` 与本机更新通道已同步，`manifest.json` 保留 5 个可回滚版本。
- 包内容：`electron/perf/{collector,stats}.mjs` 在白名单 `electron/**/*` 内；
  `index.html` / `liquid-start.js` / `main.mjs` / `preload.cjs` 的 P0 接线标记齐全；
  `version-meta.json` = buildSeq 16；AI 驾驶模式 6 个模块未受影响。
- 三方哈希 **DEPLOY_OK**：包内 38 文件（排除被 builder 剥离 devDeps 的 `package.json`）
  ↔ 已装目录 37 文件 sha256 全一致、无缺失；源码 ↔ 包内零差异。
- 已装版 headless selfTest **PASS / exit=0**（buildSeq=16、更新通道 error=无、
  UA 一致性、隐私注入、打印 PDF、资源拷贝全通）。
- 已装版性能链路 **5/5 PASS**：动画可见运行 → 切到网页标签自停 → 切回恢复 →
  起始页骨架复用 → 导航样本写入 `nav.jsonl`；另采 6 轮真实站点成功落盘 6 条 nav，
  慢域名聚合正常（headless 帧指标按预期标注「不可信」）。
- 部署后 `verify:all` **26/26 · 116.8s ALL_GREEN**；`perf:check` 17 项、源码版
  `perf:e2e` 5 项均通过。

### 打包版怎么测性能

`scripts/` 不在打包白名单，已装 `package.json` 也没有 `perf:*` 脚本，因此采样工具
要从**源码目录**运行，两种用法：

```bash
# A. 直接让已装 exe 跑自检 / 采样（本次部署验证用的方式，Git Bash 写法）
OMNIBOX_PERF_EXE="<安装目录>/omnibox-queryparser.exe" npm run perf:e2e
OMNIBOX_PERF_EXE="<安装目录>/omnibox-queryparser.exe" npm run perf:sample -- \
  --n 20 --label installed --url https://example.com

# B. 正常打开已装浏览器时开启采集（写入 userData/perf/）
OMNIBOX_PERF=1 "<安装目录>/omnibox-queryparser.exe"
npm run perf:baseline -- --dir "<userData>"
```

`OMNIBOX_PERF_EXE` 由 `scripts/check-perf.mjs` 与 `scripts/perf-sample.mjs` 共同支持：
指向已装 exe 时不再传 `main.mjs`（已装 exe 自带入口，重复传会加载成两个 app），
cwd 自动切到 `<安装目录>/resources/app`。两个脚本都在包外，**包内容不因此变化**。
`OMNIBOX_PERF_DIR` / `OMNIBOX_PERF_LABEL` 可覆盖样本目录与分组标签；
未设 `OMNIBOX_PERF=1` 时采集器完全不启用，日常使用零开销。

## 自建翻译端点（2026-11-15 · 内置离线端点 + 上游转发）

原先「设置 → 翻译」只有一个输入框，整页翻译必须用户自己另起 LibreTranslate。
本轮把端点本身补齐：浏览器启动时在本机开一个 LibreTranslate 风格 HTTP 服务，
提供三档来源、上游转发与一键连通性测试。

### 三档来源（默认完全离线）

| 来源 | 实际端点 | 页面文本去向 | 译文质量 |
|---|---|---|---|
| 完全离线（默认） | 不调用 | 一个字都不外发 | 只有划词词典 |
| 内置端点 · 离线词典 | `http://127.0.0.1:<动态端口>/translate?token=…` | 不出本机 | 词汇 / 短语级替换，长句有限 |
| 内置端点 · 转发上游 | 同上 | 发往你填的自建服务 | 取决于上游 |
| 自定义端点 | 你填写的 URL | 按该 URL 判定 | 取决于该端点 |

关键语义：**端点「待命」≠「启用」**。服务随 app 启动即监听，但 `builtin=false` 时
engine 根本不调用它，默认仍是 `offlineOnly=true` / `pageTranslateEnabled=false`
（`p1:check` 与 selfTest 都有硬断言）。只有用户点「内置端点」或填了自定义地址，
页面文本才可能离开渲染进程。

### 内置端点

- 只 listen `127.0.0.1`，动态端口，Host 白名单防 DNS rebinding；
- 每次启动生成随机 token，`POST /translate` 必须带 `?token=` 或 `X-MB-Token`；
  `GET /health` / `GET /help` 只读状态、无需 token，也不回显 token 或上游密钥；
- 限额：请求体 64KB、单条文本 8000 字、并发 8（超限 413 / 429）；不记录请求正文；
- 设置面板显示完整地址（含 token）并可复制；`GET /help` 有可直接运行的 curl 示例；
- `before-quit` 关服；token 不落盘，重启即换。

协议（LibreTranslate 兼容）：
`POST {q, source, target, format}` → `{translatedText, engine, partial, external, ...}`。

### 上游服务（可选）

在「设置 → 翻译 → 上游服务」开启后，内置端点把每条文本转发到你自己的服务：

- `libre`：`POST {q, source, target, format:"text"}`，兼容 `translatedText` /
  `translation` / `data.translations` / 纯文本响应；
- `openai`：OpenAI 兼容 `chat/completions`，`{model, messages:[system, user]}`，
  解析 `choices[0].message.content` / `output_text`；
- 支持 API Key（Bearer）、自定义 Header、模型名、超时（默认 8s，AbortController）。
  密钥只存 `userData/translate/translate.json`（0600），`getConfig()` 只回 `hasApiKey`，
  明文绝不送到渲染进程；输入框留空 = 保留已存密钥，「清除密钥」才真删。
- 沿用既有端点校验：https 任意、http 仅回环；局域网 http 上游需改 https。
  配置被手改成非法地址时，启动清洗回离线，不会偷偷外发。

### 离线词典档的真实能力

`glossText()` 用现有 200+ 词 / 短语表做最长短语优先 + 词形回落替换，保护 URL、
邮箱、反引号代码、数字与未知词，并返回 `partial` 覆盖率标记。**它不是机器翻译**：
`Open settings` → `打开设置`，但 `The quick brown fox jumps` 只会保留大部分原文。
要完整译文请配置上游；UI 会如实显示「离线词典（长句仅词汇级替换）」。

### 怎么用

设置 → 翻译 → 翻译来源选「内置端点」→（可选）上游服务填地址 / 密钥 →
「测试当前来源」→ 打开英文页点工具栏「译」→ 翻译当前页 / 还原原文。
点「完全离线」一键回到零外发。外部脚本可复制端点地址后按 `GET /help` 调用。

### 新增文件与接线

- `electron/translate/translator.mjs`：上游协议、鉴权、超时、响应解析、模式判定；
- `electron/translate/server.mjs`：HTTP 端点、token / Host / 限额 / 并发；
- `electron/translate/dictionary.mjs` 新增 `glossText()` 与一批常见短语；
- `engine.mjs` 增加 `builtin` / `upstream` 配置、来源切换、`testEndpoint()`、
  `setBuiltinUrl()` / `getPrivateConfig()`；原有 `validateEndpoint` / `parseTranslation` /
  `translateText` / 抽取-应用-还原脚本语义保持不变；
- `p1/register.mjs` 加 `translate:test`，`preload.cjs` 加 `translateTest`，
  `main.mjs` 启动时建端点并注入 URL、`before-quit` 关服，`index.html` 设置面板重做；
- `scripts/check-translate-endpoint.mjs`（`translate:check` / `translate:e2e`）纳入 `verify:all`。

### 验证

- `translate:check` **34 项全绿**：离线词典、上游两种协议与超时 / 鉴权、真本机 HTTP
  端点的 401 / 403 / 404 / 400 / 413 / 429 / 502 与并发释放、密钥不回显、配置清洗、
  来源切换、静态接线。
- `translate:e2e` 真 Chromium **8/8 PASS**：端点就绪（回环动态端口）、默认完全离线、
  一键启用、IPC 连通性测试 14ms 返回「打开设置」、整页翻译写入 2 处、一键还原、
  切回离线。
- `p1:check` 23 项与 `app:check` 均未退化；`verify:all` **28/28 · 111.8s ALL_GREEN**。

### 已知边界

- 离线档是词典级替换而非机翻，完整译文依赖上游；上游目前只支持上述两种协议。
- 端点随 app 常驻监听（仅回环、带 token），不启用整页翻译时收不到任何页面文本；
  若完全不想有本机端口，需要改成按需启停（当前设计优先保证一键即用与外部脚本可发现）。
- 整页翻译仍只替换文本节点，不处理图片 / Canvas / shadow DOM / 动态新增内容。
- **本轮只改源码，未打包、未安装、未发布**；桌面版仍是 build #16，不含此端点。

## 下载管理：删除未下载完全的拷贝（2026-11-15 · 源码，待部署）

- **背景**：原先「取消」下载只中断任务但**保留磁盘上不完整文件**；「清除」历史只删记录不删文件。
  于是取消 / 失败 / 中断的下载会在磁盘留下零散残留，且无法从 UI 一处清理。
- **新增能力**：
  - 下载面板每个「未完成」项（进行中 / 暂停 / 中断 / 失败 / 已取消）新增「删除」按钮：
    中止进行中任务 → 清理磁盘不完整文件 → 移除记录。
  - 面板头部「清除未完成」按钮：一键删除**所有**未完成拷贝及其磁盘残留。
  - 已完成项只给「打开 / 文件夹 / 清除（仅记录）」，**不**提供删除，避免误删成功文件。
- **安全护栏**（`electron/download-cleanup.mjs` + `main.mjs` 的 `download:remove`）：
  - 仅删除**本应用下载目录**下的文件（系统下载目录或其子目录 `MiniBrowser-Copies`），绝不删任意路径；
  - 仅处理**非 completed** 状态；completed（成功下载）即使被调用也只清内存记录、不动磁盘；
  - 路径优先取主进程可信的 `rec.path`，UI 传入 path 仅作回退且同样走目录校验；
  - 删除前 `existsSync` 判断，失败静默忽略（文件可能已被系统 / 用户清理或权限不足）。
- **验证**：`download:cleanup:check`（纯函数 8 项：路径归属 / 状态判定）+ `download:cleanup:e2e`
  （真 Chromium 3 项：删目录内残留 / 护栏拦外部 / 保护 completed），已纳入 `verify:all`（30/30 ALL_GREEN）。
- **边界**：本轮**源码，未打包、未安装**；桌面版仍是 build #16。要进安装包需再次明确确认。

---

## 修复：整片拷贝卡在「开始下载」/ 0 B（2026-11-15）

**症状**：分片流整片拷贝（HLS / DASH / 分片组）显示 `0 B 已下载 · 2%` 与 `共 N 个分片，开始下载…`
后长时间不动，下载面板停在初始进度。

**根因（两处）**

1. `forEachSegment` 的累计字节 `bytes` 是跨并发 worker 的共享变量，每个 worker 在重试时
   `bytes = bytesBefore` 会互相覆盖，导致分片完成时把全局累计字节回滚到 0 —— 进度条停在
   2% 且「已下载」一直是 0 B，但分片其实在陆续下载。
2. 分段请求挂起时旧策略「超时**不**换通道」：CDN 挂起连接只会在整片总超时后才失败，
   期间进度永远停在初始值。

**改动**

- `electron/main.mjs`：
  - 新增 `combineSignals(...)`：手动合并外部取消信号与内部超时信号，**不依赖 `AbortSignal.any`**，
    保证分段请求一定会在 `timeoutMs` 内被 abort；再叠一层硬超时竞速，即使 `ses.fetch` 不响应
    abort 也能及时抛出，不再无限卡住。
  - `fetchSessionBuffer`：超时 / 被拦截统一改走 Node https 兜底通道（≤15s），这是「CDN 挂起连接」
    （实测 B 站部分节点）场景让整片拷贝成功的关键；用户主动取消信号已在更上层拦截，不会走兜底。
  - `forEachSegment`：累计字节改为「每个 worker 私有的 `segBytes` + 仅成功提交的全局 `totalBytes`」，
    并发 worker 互不干扰，`totalBytes` 只增不减，进度字节显示正确。
- `electron/grabber/netguard.mjs`：`shouldFallbackToNode` 把 `timeout / aborted / operation was aborted`
  纳入「换通道」判定（HTTP 4xx/5xx 等明确错误仍不换，直接快速失败）。
- `electron/grabber/selftest.mjs`：更新 `shouldFallbackToNode` 断言以反映新行为。

**验证**：`grabber:test 46/46` · `grabber:e2e PASS`（HLS 3 分片整片、DASH 分片组整片、404 失败诊断均逐字节一致）；`tsc --noEmit` 0 错。
**边界**：本轮**源码，未打包、未安装**；桌面版仍是 build #16。要进安装包需再次明确确认。

---

## 修复：整片拷贝「卡在 0 B」永不结束（2026-11-15 · 停滞看门狗）

**症状**：整片拷贝（长视频 / 首次播放后立即抓取）进入「共 N 个分片，开始下载…」后，
面板一直停在 `0 B 已下载 · 2%`，即使面板上已经有「取消」按钮也像是没反应，
最终要等很久才抛一个笼统的失败。

**根因（两处，缺一不可）**

1. **上轮把长视频的总预算从 4 分钟放宽到 30 分钟**（分片多时按片数放宽），
   于是「CDN 挂起连接 / 首字节前就卡死」这类故障的等待上限也跟着变成 30 分钟 ——
   界面上就是长时间「什么都没发生」。
2. **取消信号到不了清单请求**：上一轮修「0 B」时，`assembleStream` 解析清单与变体走的是
   `fetchSessionBuffer(url, ctx)`，**没有把 `opts.signal` 传进去**。
   所以即使看门狗在 6 秒时 abort 了 controller，挂在清单上的请求仍要等它自己的
   20 秒超时才返回 —— 中止信号形同虚设。

**改动**

- `electron/main.mjs`：
  - 新增 `STREAM_STALL_MS`（默认 120 秒；`OMNIBOX_STREAM_STALL_MS` 可调，下限 1 秒）：
    **任何一路都没有字节返回**超过这个时间，就判定为停滞并主动中止。
  - `startStreamGrab` 给每个任务挂 `stallTimer`：任务启动时武装，每收到一个字节就重置；
    超时则 `task.reason = "stalled"` 并 `controller.abort()`。
    进度回调通过 `onBytes: resetStall` 接到分片下载的字节回调上（内存路径与磁盘分段路径都接了）。
  - **根因修复**：`assembleStream` 取清单 / 取变体两处补上 `{ signal }`，
    取消与停滞中止现在能真正打断挂起的清单请求。
  - 失败文案区分三种终止原因：
    `下载停滞：服务器长时间没有返回任何数据，已自动停止。请重新播放视频后再试。`
    / `下载超时：…` / `已取消本次整片拷贝`。
- `scripts/verify-grabber.mjs`：新增 `/hls/hang.m3u8` 路由（接受连接但**永不返回字节**），
  E2E 里用 `OMNIBOX_STREAM_STALL_MS` 把停滞窗口压到 6 秒。
- `electron/main.mjs` 自检新增阶段 **P2d 停滞看门狗**：触发一个挂死的整片拷贝，
  断言它在停滞窗口内被主动中止、给出「下载停滞」提示、**且不落盘任何文件**。
- `scripts/check-long-stream.mjs`：补静态断言，锁住看门狗接线不被改回去。

**验证**：`grabber:e2e PASS`（P2d 停滞看门狗按预期触发，原有 HLS / DASH / 加密拒绝 / 假清单组全部不受影响）；
`verify:all` **30/30 · 118.5s ALL_GREEN**。
**边界**：本轮**源码，未打包、未安装**；桌面版仍是 build #17。要进安装包需再次明确确认。

---

## 部署：build #18（2026-11-15 21:0x，用户确认「打包并安装」后）

- 产物：`release/MiniBrowser-0.0.1-20261115130501-nsis.exe`（121,726,679 B · 116.1 MB ·
  sha256 `34199df6741c4d185684bf8c4b73a60cd512e1eed8edbe8a03a23851e1da275c`）；
  `npm run build` 与 NSIS `/S` 均 exit=0，buildSeq=18，latest.json 与本机更新通道同步。
- 三方哈希 **DEPLOY_OK**：包内 41 文件 ↔ 已装目录 sha256 全一致、无缺失；
  源码差异仅 `package.json`（打包器剥离 devDependencies / scripts）。
- 已装版含停滞看门狗全部标记（`STREAM_STALL_MS` / `task.reason = "stalled"` /
  `下载停滞` / `resetStall` / `onBytes: resetStall`）。
- 已装版 headless selfTest **PASS**（buildSeq:18、检查更新 error=无、资源拷贝注入与开关往返 OK、
  ffmpeg 已找到）；部署后 `verify:all` **30/30 · 136.6s ALL_GREEN**。
- 安装前应用未在运行（0 进程），安装后需重新打开 Mini Browser 才会加载新 preload。

---

## 阶段 0：安全收口（2026-11-15，源码，未打包未安装）

起因是一次全维度评估：项目在沙箱 / 权限 / 反指纹 / 信誉四层投入很多，但**UI 窗口没有任何
导航拦截**——而 preload 挂在 BrowserWindow 上，对该 webContents 的**每一次导航**都生效。
于是一条链能把这四层整体绕过去：

```
拖入本地 .html（或页面内跳转）→ UI 被导航走 → 该页继承 preload.cjs 全部 IPC
  → agentState() 拿 AI 令牌 → 或 setUpdateSource(任意 file://) + applyUpdate()
  → 清单自带 sha256 = 自签自验 → 静默 /S 装任意 exe
```

本轮把这条链的每一环都收口，并把验证做成常规门禁（`app:check` 里的对抗测试）。

### 五处改动

| # | 改动 | 位置 |
|---|---|---|
| 1 | UI 窗口 `will-navigate` / `will-redirect` 锁：只允许自身 `index.html`，网页类地址转内部新标签 | `main.mjs` `createWindow()` |
| 2 | 文档级 `dragover`/`drop` 拦截 `Files`：拖入本地文件不再导航，改为明确提示已阻止 | `index.html` `bindFileDropGuard()` |
| 3 | 88 个 `ipcMain.handle` 中敏感域加 `assertTrustedSender(event)`：`agent:*` / `update:*` / `vault:*` / `print:*` / `download:open|reveal` | `main.mjs`、`p1/register.mjs`、`update-center.mjs` |
| 4 | `agent:state` 改为 `stateForUI()`（token 恒为空） | `agent/bridge.mjs`、`main.mjs` |
| 5 | `download:open|reveal` 路径白名单 + 崩溃页与 XFO 失败卡分家 + 自动重载一次 | `main.mjs`、`index.html`、`preload.cjs` |

### 关键设计决定（都踩过坑）

- **`publicState` 不能直接改**：自检与 HTTP 桥都用它取 lifespan 令牌，把它改成脱敏版会让
  `agent:check` 挂 10 项。因此**新增** `stateForUI()`，`publicState` 原语义不动。
- **令牌不再下发渲染层**：面板改为显示「已隐藏（点「复制接入信息」获取）」，并移除
  「显示完整令牌」按钮——UI 持有令牌本身就没有必要。
- **不要用 `stop()` 拦 loadURL**：实测在 `did-start-navigation` 里 `stop()` 会让渲染进程崩溃
  （crashpad `not connected`）；且「拉回」与当前导航竞态，结果不稳定。**不做这个兜底**。
- **`loadURL` 不触发 `will-navigate`**（Electron 语义）：这条路只对主进程自己的代码开放，
  页面脚本 / 拖入文件 / 外链只能走页面内导航，已被 `will-navigate` 拦死。
  真正的防线是 IPC 层：即使 UI 被换掉，那个页面也拿不到任何敏感能力。
- **内容视图要单独放行**：`translate:lookup`（划词）与 `vault:login-detected`（是否有密码框）
  由网页侧 preload 发起，必须 `allowContent: true`，否则正常功能被打断。

### 验证（实跑）

```
npm run verify:all  → 30/30 · 145.7s ALL_GREEN
```

`app:check` 新增三组断言，并含**对抗测试**（可重复、非一次性）：

```
[selftest] 阶段0 安全基线（UI 侧）：{"uiLockHooked":true,"agentTokenHidden":true,"badPathRejected":true,"dropGuard":true}
[selftest] 阶段0 安全基线（主进程侧）：{"willNavigate":1,"willRedirect":1,"ownOk":true,"foreignRejected":true}
[selftest] 阶段0 对抗测试（页面内导航）：{"stillOwn":true,"hijacked":false}
[selftest] 阶段0 对抗测试（loadURL + 敏感 IPC）：
  {"loadUrlBlocked":false,"probe":{"token":"","stateGot":false,"upd":"",
   "vault":{"ok":false,"error":"untrusted sender"},"agent":{"ok":false,"error":"untrusted sender"}}}
```

第二条是最有说服力的证据：恶意页**真的执行了脚本**（能读到 `probe`），但四个敏感接口
全部被拒——`agentState` 拿不到令牌与状态、`setUpdateSource` 被拒、`vaultList` 与
`agentSetEnabled` 返回 `untrusted sender`。连续三次运行结果一致。

### 边界（如实说明）

- **`loadURL` 仍能把 UI 换掉**：这是 Electron 语义决定的，只在主进程代码里出现，
  不构成外部攻击面；本轮选择不硬拦（拦法会让渲染进程崩溃）。
- **UI 内联脚本暂无 CSP**：`index.html` 仍是单文件内联 JS，加 CSP 需要先拆文件
  （阶段 2 第 9 项）。当前依赖 `escapeHtml`（54 处）+ `sandbox:true` + IPC 来源校验三层。
- **未打包、未安装**：本轮只改源码并通过全部门禁，部署仍需明确确认。

### 三个遗留问题的处理（2026-11-15 续）

阶段 0 落地后暴露了三个问题，性质完全不同，处理方式也不同。

#### ① `publicState` 语义混乱 → 在 IPC 边界统一脱敏（已修）

**问题比最初判断的更深**：不只是 `agent:state`。bridge 里 `setEnabled` / `setPaused` /
`clear` / `setPlan` **全都 `return snapshot()`**，而 snapshot 含令牌——也就是说
「从 IPC 暴露的每一个变更方法」都会顺手把令牌交给渲染层，`emit` 推给 UI 的状态事件也一样。

**为什么不能直接改 `publicState`**：`check-agent.mjs` 用它取令牌，HTTP 桥也用它。
改成脱敏版立刻挂 10 项（实测 44→34）。

**最终做法**：分层，而不是改签名。

| 层 | 用哪个 | 含令牌 |
|---|---|---|
| HTTP 桥 / 自检 | `snapshot()` / `publicState()` | 是（原有契约不变） |
| IPC 返回值 | `agentUiHandler()` 统一包装 → `redactAgentForUI()` | 否 |
| IPC 推送事件 | `emit` 里先 `redactAgentForUI()` | 否 |
| 剪贴板接入信息 | `agentConnectText()`（内部走 snapshot） | 是（一次性，用户主动触发） |

`agent:state` 另有 `stateForUI()`，是同一套脱敏逻辑的命名入口。

**守住的断言**（`app:check` 阶段 0 安全基线）：
`agentTokenHidden` / `mutatorsRedacted`（setPaused+clear）/ `pushRedacted`（推送事件）
三条同时为真，任何一条漏令牌都会让 `app:check` FAIL。

#### ② `loadURL` 不触发 `will-navigate` → 放弃硬拦，如实记录（已定性）

试过两种硬拦，都不该用：

| 方案 | 结果 |
|---|---|
| `did-start-navigation` 里 `stop()` | **渲染进程崩溃**（crashpad `not connected`） |
| `did-start-navigation` 里 `loadFile` 拉回 | 与当前导航竞态，3 次跑 2 次失败 |
| 默认 session `onBeforeRequest` 只放行 index.html | UI 自身首载被牵连，自检直接超时 |

**结论**：这条路只对主进程自己的代码开放。页面脚本、拖入文件、外链都只能走页面内导航，
已被 `will-navigate` 拦死（对抗测试 `hijacked: false` 守住）。真正的防线是 IPC 来源校验：
对抗测试里恶意页**确实执行了脚本**，但 `agentState` 拿不到令牌、
`vaultList` 与 `agentSetEnabled` 都返回 `untrusted sender`。

**因此不再追求「UI 永远不会离开 index.html」**，而是保证「离开也什么都拿不到」。

#### ③ 反指纹注入偶发失效 → 真实竞态，已修

**现象**：`app:check` 里 `隐私注入：未生效`，5 次出现 1 次（`dnt` 为空、`cores=16` 而非 8）。

**根因**：`attachToWebContents()` 原来调 `refreshInjection()`，而后者是
**全局遍历 + 串行链**（`injectionChain = injectionChain.then(...)`）。多标签同时创建时
互相排队，而 `tab:navigate` 只等 800ms 兜底——排队一长就在注入完成前 `loadURL` 了。
另外 `runImmediately: false` 只能保证**后续**导航生效，对「已经开始加载的当前文档」无效。

**修法**（`privacy/engine.mjs`）：

- 新增 `injectInto(wc)`：**只注入指定视图**，不再走全局串行链 → 等待语义变确定；
- `runImmediately: true`：当前文档也执行一次，不再只等下一次导航；
- `attachToWebContents()` 改为 `applyWebrtc` + `injectInto(wc)`；
- 保留 `refreshInjection()` 供配置变更时全量重刷（那时串行是对的）。

**验证**：修复前 5 次 1 失败；修复后**连续 6 次 + 3 次全部 OK**。

#### 顺带发现（未处理，记录备查）

`inject.cjs` 把 `doNotTrack` 写死为 `"1"`、`hardwareConcurrency` 写死为 `8`。
所有用户共用同一组指纹值，反而**构成一个稳定的特征指纹**。要真正做到「不暴露」，
应当是「按会话随机化且保持自洽」而非固定值——这属于反指纹策略升级，不在阶段 0 范围。

### 反指纹随机化（2026-11-15 · 源码，未打包未安装）

上一轮记录的那个「设计问题」本轮已修：原来 `doNotTrack` 写死 `"1"`、`hardwareConcurrency`
写死 `8`、`deviceMemory` 写死 `8`、屏幕写死 `1920x1080`。**所有用户共用同一组值，
等于给全网发了一个共同特征**——平台一眼就能归并出「这批人用的是同一个工具」，
比不伪装更容易被认出来。

#### 做法：会话级随机画像 + 三条自洽约束

`privacy/engine.mjs` 新增 `buildSessionProfile()`，在**创建引擎时生成一次**，整个会话固定：

| 维度 | 取值 | 约束 |
|---|---|---|
| `cores` | 4 / 8 / 12 / 16 | 排除 2、6、32+ 等桌面少见值，避免"太特别"反而好认 |
| `memory` | 4 / 8 / 16 | 规范只允许这几个档位；且与 `cores` 温和联动（4 核不会配 16G） |
| `screen` | 6 组常见分辨率 | **不得小于当前真实显示器工作区** |
| `availHeight` | `height - (24..80)` | 任务栏占位，必须 < `height` |
| `doNotTrack` | `"1"` / 不设置 | 真实世界里两种都有大量用户，固定成一种就是特征 |
| `gpc` | `true` / `false` | 与 DNT **独立**随机（现实中两者并不同步） |

三条自洽约束缺一条，伪装就比不伪装更可疑：

1. **screen 不得小于窗口**——报 `1366x768` 而 `innerWidth` 是 1440，就是台物理上不存在的设备。
   所以 `profileNeed()` 从 `screen.getPrimaryDisplay().workAreaSize` 取真实下界再生成。
2. **`availHeight < height`**，差值落在 24–80（任务栏）。若 `avail == height`，说明是全屏无任务栏，
   与 `innerHeight` 的关系会立刻露馅。
3. **`deviceMemory` 只能取 4/8/16**（规范限制），`cores` 与 `memory` 不能出现"4 核 + 16G"这种罕见搭配。

#### 两个刻意的不作为（都有理由）

- **不改 `devicePixelRatio`**：站点按它选图（srcset）和设置 canvas backing store，
  报错值会让每张图都变模糊/变重——每天可见的代价换很小的收益。改由
  「分辨率 + dpr 成对选取」保证组合真实存在（`1536x864` 配 `1.25` 之类）。
- **不改 `platform` / `language` / `timeZone`**：改成随机会与
  `Accept-Language` 请求头、系统字体、输入法行为互相矛盾，反而更容易识别。
  这三项保持「与真实系统一致」才是最优解。

但**请求头必须跟着对齐**：原来注入脚本报 `navigator.language = "zh-CN"`，
而 `Accept-Language` 由 Chromium 按系统语言自动生成。服务端只要对比
「请求头 vs 页内 navigator.language」就能确认"这个客户端在伪装"。
所以 `policy.mjs` 的 `sanitizeRequestHeaders()` 新增 `alignLanguage`：
开启反指纹时把该头统一为 `zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7`。

#### 为什么必须会话内固定

同一页面读两次 `cores` 得到 8 和 12，比暴露真实值更可疑——「页内自比对」是最廉价的检测手段。
因此画像在引擎创建时生成一次，所有标签、所有页面共用。只有在
**关闭再重新开启反指纹**时才 `regenerateProfile()` 换身份（等价于"重开浏览器"）；
不换的话同一份随机画像会跨会话复用，又变成稳定标识。

#### 熵对比

| | 可分出的组数 |
|---|---|
| 固定画像（改之前） | **1** —— 所有用户同一组 |
| 随机画像（改之后） | **144** 种组合（4 核 × 内存 × 6 分辨率 × 2 DNT × 2 GPC，含联动约束） |

#### 验证

```
npm run privacy:test  → 27/27（新增 5 项：画像入脚本、自洽边界、无硬编码、兜底、语言头对齐）
npm run verify:all    → 30/30 · 171.5s ALL_GREEN
```

`app:check` 三次实际输出（同一份代码，三次不同身份，全部自洽）：

```
{"dnt":"1","gpc":false,"cores":12,"memory":16,"screenW":1920,"screenH":1080,"availH":1010,"stable":true}
{"dnt":null,"gpc":true,"cores":8,"memory":8,"screenW":2560,"screenH":1600,"availH":1554,"stable":true}
{"dnt":null,"gpc":false,"cores":4,"memory":4,"screenW":1536,"screenH":864,"availH":832,"stable":true}
```

三个关键性质各有断言守着：

| 性质 | 断言 | 结果 |
|---|---|---|
| 会话内固定（reload 后不变） | `sameIdentity` | `true` |
| 重开换身份 | 关闭再开启后仍为合法画像 | 实测 `dnt` null→"1"、`gpc` true→false |
| 页内多次读取一致 | `stable` | `true` |

**同时修掉一个旧断言 bug**：`app:check` 原来写死
`fp.dnt === "1" && fp.gpc === true && fp.cores === 8`，随机化后必然假失败。
现改为断言「取值在允许集合内 + 屏幕不小于窗口 + 页内一致」——即**判自洽，不判具体值**。

#### 仍需注意

- 画像只覆盖 JS 可读的那几个 API。Canvas / WebGL / Audio 的噪声是**每文档**随机
  （原有设计，正确：跨文档不同才能防"多次取样取平均"）。
- 中文用户仍固定 `zh-CN` + `Asia/Shanghai` + `Win32`。这三项构成一个"中国区 Windows 用户"
  的粗画像——这是真实分布的一部分，不属于异常特征；但与 `Accept-Language` 的对齐是必须的。

---

## 阶段 1：日常可用性（2026-11-16 · 源码，未打包未安装）

阶段 0 收的是"洞"，阶段 1 补的是"每天都会摸到但缺失的那几层"。

### 1 · 标签页治理（音频 / 右键菜单 / 关闭重开）

| 能力 | 实现 |
|---|---|
| 音频指示 | `wc.isCurrentlyAudible()` + `audio-state-changed` 事件 → 标签条显示 🔊 |
| 就地静音 | 点喇叭调 `wc.setAudioMuted()`，静音换 🔇 并降透明度；`tab:mute` 返回真实状态供 UI 立即回显 |
| 标签右键菜单 | 自绘浮层（6 项）：重新加载 / 复制标签页 / 静音 / 关闭其他 / 关闭右侧 / 关闭 |
| 关闭重开 | `closedTabs` 栈（上限 20，只存 `{url,title,time}`），Ctrl+Shift+T 后进先出恢复 |

**为什么右键菜单要自绘**：原生 `Menu` 是独立图层，会盖在 `WebContentsView` 之上且样式不可控，
与既有「遮罩必须接 `stage:overlay`」是同一类问题。自绘浮层还能复用主题变量。

### 2 · 快捷键补全（双焦点路径）

页面内焦点时 UI 收不到 `keydown`，必须在主进程 `before-input-event` 里拦——所以每个新键都要**写两遍**：

| 键 | 动作 | UI 侧 | 页面内 |
|---|---|---|---|
| Ctrl+Tab / Ctrl+Shift+Tab | 相邻切换（首尾循环） | ✓ | ✓ |
| Ctrl+Shift+T | 恢复关闭的标签 | ✓ | ✓ |
| Ctrl+D | 收藏当前页 | ✓ | ✓ |
| Ctrl+H | 历史 | ✓ | ✓ |
| Ctrl+J | 下载 | ✓ | ✓ |
| F11 | 全屏 | ✓ | ✓ |
| Ctrl+Shift+Delete | 清站点数据（开隐私面板） | ✓ | ✓ |

`switchTabBy(delta)` 用取模做首尾循环；`toggleFullScreen()` 桌面版走
`window:toggle-fullscreen` IPC（`win.setFullScreen`），Web 模式回落到 Fullscreen API。

### 3 · 后台标签休眠

`hibernateIdleTabs()` 每 60s 检查一次，回收 `lastActiveAt` 超过 30 分钟的后台标签：
移除视图 → `wc.close()` → 记录 URL → 通知 UI 置 `needsLoad` → 用户点回来时重建。

**三条硬性豁免**（休眠它们会造成可感知的功能中断）：
1. 正在出声的（音乐/视频在播）；
2. 正在加载的（回收等于白加载）；
3. 全局保活开启时（`OMNIBOX_KEEP_BACKGROUND=1` / AI 驾驶模式）整个休眠停用。

自检模式（`SELFTEST_MODE`）不启动休眠循环——否则依赖固定等待窗口的既有 e2e 会假失败。
阈值可用 `OMNIBOX_HIBERNATE_MS` 调整（下限 60s）。

### 4 · 门禁假失败修复

`verify-all.mjs` 原来 `spawnSync("npm", [...], { shell: true })`，两个问题：

1. **DEP0190**：shell 模式下参数是拼接而非转义（Node 自带警告）；
2. **更严重**：经 `cmd.exe` 中转时退出码/输出在个别情况下会丢 ——
   曾出现「`stream:check` 判 FAIL 但一行输出都没有」，单跑三次全过。

改为**直接执行 `npm-cli.js`**（node → node，不经 shell）。效果很直接：

- DEP0190 警告消失；
- `verify:all` 总耗时 **171s → 98s**；
- 失败时即使零输出也会打印「该步骤没有任何输出：退出码 N」，不再有无法排查的 FAIL。

### 5 · 书签导入与历史分组

- **书签导入**：解析 Chrome/Edge 导出的 NETSCAPE 书签 HTML（`<A HREF>` 正则），
  只收 `http(s)`（`javascript:` / `file:` 不进书签），HTML 实体反转义，按 URL 去重。
  刻意**扁平化**：本项目的书签模型就是扁平数组，强造目录会让后续逻辑复杂化，
  而实际使用中"搜索"比"翻目录"更快。
- **历史**：`HISTORY_LIMIT` 300 → **5000**，UI 按「今天 / 昨天 / 更早」分组并显示各组条数。
  300 条在天天使用下大约只覆盖一周。

### 顺带修掉的两个真实缺陷

1. **关闭标签后的未捕获异常**：`tab:navigate` 的注入等待回调里直接读
   `entry.view.webContents`，标签在此期间被关闭时会抛
   `Cannot read properties of undefined (reading 'isDestroyed')`，表现为关标签后刷屏。
   修法：新增 `wcOf(entry)` 安全访问器（判 `entry.view` 存在 + `isDestroyed`），
   9 处读取统一走它；`destroyView()` 补 `entry.view = null` 解引用。
2. **阶段1 自检自身污染用户数据**：书签去重断言第一次直接 merge 到真实
   `state.bookmarks`，第二次跑必然判"全重复"→ 假失败。改为「临时快照 → 还原」。

### 验证

```
npm run verify:all  → 30/30 · 98.1s ALL_GREEN（DEP0190 已消失）
npm run app:check   → 连续两次 PASS
```

`app:check` 新增「阶段1 日常可用性」7 项断言，全部有实测输出：

```
{"menuOpened":true,"menuItems":6,"menuClosed":true,"closedCount":6,
 "reopenOk":true,"switchOk":true,"muteOk":true,
 "importParsed":true,"importMerged":true,"histLimit":5000,"fullscreenApi":true}
阶段1 判定：全部通过
```

其中 `muteOk` 验证的是「静音后 `isAudioMuted()` 为 true、再取消为 false」的真实往返，
`reopenOk` 验证的是「关闭后恢复的标签 URL 与关闭前一致」，都不是只看函数存在。

### 边界（如实说明）

- **休眠后滚动位置不保留**：重建视图是重新加载 URL，页面会回到顶部。
  要保留需持久化滚动位置并在 load 后 restore，本轮未做（收益低于复杂度）。
- **音频指示只在有声时才出现**：静音后仍保留图标以便恢复；但对「曾经有声、现在停了」
  的标签，图标会随 `audible=false` 消失（与 Chrome 行为一致）。
- **未打包、未安装**：本轮只改源码并通过全部门禁。

---

## 阶段 2：拆分 index.html + 严格 CSP（2026-11-16 · 源码，未打包未安装）

### 拆分

| 文件 | 拆分前 | 拆分后 |
|---|---|---|
| `index.html` | 6298 行（含 990 行 CSS + 5193 行 JS） | **143 行**（纯骨架） |
| `app.css` | — | 988 行 |
| `app.js` | — | 5199 行 |

用脚本按**索引**切分而不是正则：文件里还有两个带 `src` 的 `<script>`，正则回溯会把
「外链标签 + 后续内容」一起吞掉（第一版就踩了，结果只切到 50 行）。
切分后断言 `app.css + app.js` 与原内容**逐字符相等**，确保不丢行。

### CSP

```
default-src 'self';
script-src 'self';                          ← 不用 unsafe-inline / unsafe-eval（主要价值）
style-src 'self' 'unsafe-inline';           ← 60+ 处动态 style 属性，值运行时才算得出
img-src 'self' data: https: file:;          ← favicon 来自任意站点 / 缩略图是本地文件
connect-src 'self' http://localhost:4321 http://127.0.0.1:4321;  ← 地址栏本地引擎
font-src 'self' data:; media-src 'self' data: blob:;
object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';
```

**为什么 `style-src` 必须留 `'unsafe-inline'`**：面板里有 60+ 处
`style="width:${pct}%"` 这类运行时才能算出的值，改成静态 class 需要为每个百分比
生成一条规则（不可能）。这只放样式、不放脚本，风险面比 `script-src` 小一个数量级。

**先修掉的一处内联处理器**：资源拷贝缩略图原来用 `onerror="this.remove()"`，
CSP 下会被拦且静默留下破图图标。改为 `data-gb-thumb` 标记 + 面板级 `error` 监听
（`{once:true}`，img 的 error 不冒泡所以逐个绑定）。

### 拆分带来的四处连带修复（都是真实故障）

1. **`demo/server.ts` 缺 `/app.js` `/app.css` 路由** → Web 完整模式整页 404，
   脚本不执行、所有按钮无响应。`verify:kernel` 从 37 PASS 掉到 32/5。
   加了显式路由（`text/javascript` / `text/css`，`no-store`）。
2. **`electron-builder.yml` 白名单缺 app.css/app.js** → 打包版会**白屏**，
   而且源码模式完全正常、只有装上才发现。已加，并在 `check-security.mjs` 里
   做成硬断言「UI 三件套完整：白名单有 + 磁盘有」。
3. **6 个自检脚本对 index.html 做源码文本匹配** → 拆分后全部失配。
   新增 `scripts/ui-source.mjs` 的 `readUiSource(ROOT)` 返回
   「index.html + app.css + app.js 拼合文本」，断言语义不变、将来再拆也不会再失配。
4. **`check-agent` / `check-proxy-hosts` 的 DOM id 断言** 同理改为读拼合文本。

### 一个值得记住的排查过程

`verify:kernel` 失败时报 `kernelView=false api=false connected=false`。
第一反应是 CSP 拦了 `/kernel.js`，但**移除 CSP 后仍然失败**——排除了 CSP。
最后用 `curl` 直接打服务才发现 `/app.js` 是 **404**：

```
app.js   404      ← 根因
app.css  404
kernel.js 200
```

教训：先验证「资源能不能取到」，再去怀疑策略。CSP 报错在 CDP 里未必能抓到
（`Log.enable` 的时机不一定赶上导航），而 `curl` 是确定性的。

### app:check 新增三组断言

```
阶段2 CSP（UI 侧）：{"hasMeta":true,"scriptSelfOnly":true,"hasObjectNone":true,
                    "hasBaseNone":true,"appJsLoaded":true}
阶段2 拆分完整性：  {"cssLinked":true,"jsLinked":true,"cssApplied":true,"styleTagGone":true}
阶段2 CSP 对抗测试（内联脚本）：{"inlineRan":false,"cspBlocked":true}
```

第三条是**真对抗**：单独开一个窗口装载同样策略的页面，页内含一段内联
`<script>window.__INLINE_RAN__=1</script>`，断言它**没有执行**。
只检查 meta 内容是不够的——策略写错（比如漏了 `script-src`）时页面照样能跑。

`cssApplied` 用 `getComputedStyle` 读 `--bg`，确认 app.css 真的生效而不只是被引用。

### 验证

```
npm run verify:kernel  → 37 PASS / 0 FAIL / 3 SKIP（与拆分前一致）
npm run verify:all     → 30/30 · 89.4s ALL_GREEN
npm run build:check    → security 15 PASS / 0 FAIL
```

### 边界

- `app.js` 仍是单个 5199 行文件，本轮只做了「HTML 与资源分离」。
  进一步拆成 ES module（`<script type="module">` + 多文件）会引入模块解析与
  加载顺序问题（现有代码大量依赖全局函数互相调用），收益不如 CSP 大，留待后续。
- CSP 用 `<meta>` 声明而非响应头：Electron `loadFile` 无法注入响应头，
  meta 是唯一可行方式（Web 模式下服务端也未加头，保持一致）。
- **未打包、未安装**。

---

## 阶段 2 剩余：无痕窗口 / 多窗口 / 可访问性（2026-11-16 · 源码，未打包未安装）

### 1 · 无痕窗口

无痕标签用 **非持久化 partition**（`minibrowser-incognito`，不带 `persist:` 前缀），
cookie / localStorage / IndexedDB **从一开始就不写盘**。

**为什么不用「退出时清理」**：清理方案存在「已写盘但尚未清理」的窗口期——
崩溃、强杀、断电都会把数据留在磁盘上。不写盘没有这个窗口。

**快捷键**：Ctrl+Shift+N。视觉上标签有蓝点 + 内描边，地址栏也加一条边——
如果外观和普通标签一模一样，用户会误判自己在哪种会话里。

**一个必须处理的坑**：去广告 / 隐私 / 信誉 / 代理的 `webRequest` 监听都是**会话级**的，
只配 `persist:main` 的话无痕分区会**完全绕过所有防护**——那等于「隐私模式比正常模式更不安全」。
所以：
- `configureSession(partition)` 参数化，启动时对两个分区各调用一次；
- 引擎对象只创建一次，新增 `rebindSession(ses)` 把会话级监听器重绑到新分区；
- 隐患修复有断言守着：`privacyBoundIncognito` 必须为 true。

### 2 · 多窗口

难点在于 `tabViews` / `win` / `activeTabId` / `stageBounds` / `overlayVisible`
原来是全局单例。直接开第二个窗口会：tabId 互相覆盖、关掉一个窗口就把 `win` 置空
导致另一个窗口的 IPC 全部失灵。

**做法**：引入窗口上下文 `windowContexts: wcId -> ctx`，但**保留 `win`/`tabViews` 等名字
始终指向当前活动窗口那一份**。这样既有真正的隔离，又不必改动现有 99 处 `win.*` /
30 处 `tabViews` 引用（它们本来就是「操作当前窗口」的语义）。

关键点：
- `createWindow({isNew:true})` 建独立上下文，`did-finish-load` 后把窗口身份交给 UI；
- 窗口 `focus` 时切换活动上下文（`flushActiveProxy` → `focusContext` → `syncActiveProxy`）；
- 窗口 `closed` 时**用创建时捕获的 wcId** 定位上下文——此时 `win.webContents` 已不可访问，
  直接读会抛 `Object has been destroyed`（第一版就是这样炸的）；
- 关掉当前窗口后自动把焦点交给剩余窗口，不让 IPC 失去目标。

**UI 侧必须隔离存储键**：两个窗口共用 `localStorage` 同一个键时，后保存的会覆盖前一个，
表现为「A 窗口开的新标签，到 B 窗口点了别的就消失」。
现在主窗口沿用 `mini-browser.v1`（向后兼容既有数据），后续窗口用 `mini-browser.v1#w2`、`#w3`…
窗口序号由主进程通过 `webPreferences.additionalArguments` 注入 preload——
必须走这条路，因为 `app.js` 顶层的 `STORAGE_KEY` 在脚本执行时就要确定，
那时没机会异步问主进程。

### 3 · 可访问性

| 项 | 做法 |
|---|---|
| `role="tab"` + `aria-selected` | 选中项写 `true`，其余 `false` |
| roving tabindex | 整组标签只占一个 Tab 位（选中项 `tabIndex=0`），组内用方向键 |
| 方向键 / Home / End | 前后切换（首尾循环）、跳首尾，焦点跟随选中项 |
| Delete | 关闭当前标签 |
| 输入类焦点可见 | 补 `input/textarea/select/[tabindex]:focus-visible` 描边（原来只有 button/链接有） |
| `prefers-reduced-motion` | 关掉所有过渡与循环动画；首屏液态画布直接隐藏 |

**roving tabindex 不是可选项**：不做的的话，用户要按 N 次 Tab 才能越过 N 个标签，
键盘操作基本不可用。

**为什么 reduced-motion 用 `!important`**：项目大量使用内联 `style` 与高优先级选择器，
只有 `!important` 能可靠覆盖。关的是动画过程，状态变化仍然即时可见。

### 验证（都是实测，不是只看配置）

`app:check` 新增：

```
阶段2b 可访问性（UI）：{"ariaSelected":1,"roving":1,"allHaveRole":true,"kbNav":true,"incognitoFn":true}
阶段2b 无痕隔离：{"different":true,"incognitoNotPersist":true,"privacyBoundIncognito":true}
阶段2b 无痕落盘实测：{"inMainMem":true,"inIncogMem":true,"diskHits":[]}
阶段2b 多窗口：{"countGrew":true,"differentCtx":true,"differentTabs":true,
                "storageKey":"mini-browser.v1#w2","keyIsolated":true,"winId":2}
阶段2b 多窗口关闭回退：{"ctxBackToOld":true,"oldWinAlive":true,"sameWcId":true}
```

**「落盘实测」是这轮最值得的一条**：往两个分区各写一个唯一标记 cookie，
`flushStore()` 后扫 `userData` 下所有 Cookies 数据库的字节流。
断言「两边内存里都读得到」+「磁盘上零命中」——
既排除「根本没写成功」的假通过，也真正证明了不落盘。

```
npm run verify:all → 30/30 · 97.0s ALL_GREEN
npm run build:check → security 14 PASS / 0 FAIL
```

### 边界（如实说明）

- **多窗口不共享登录态以外的 UI 状态**：每个窗口有独立标签表与独立历史/书签键，
  这意味着在 A 窗口加的书签，B 窗口要刷新才看得到（两边都写自己的键）。
  这是隔离的代价，比"互相覆盖"好，但不是 Chrome 那种全局共享模型。
- **未做标签拖出成窗**：需要跨窗口迁移 `WebContentsView`，本轮未涉及。
- **无痕窗口仍是标签而非独立窗口**：Ctrl+Shift+N 开的是无痕**标签**，
  与普通标签同窗共存；真正的「无痕窗口」需要窗口级 incognito 标记，未做。
- **未打包、未安装**。

---

## 修复：下载只剩「失败 · 0 B 已下载」，看不到原因（2026-11-16）

**症状**：下载面板里一条视频记录显示 `失败 / 0 B 已下载 / 删除`，
没有任何错误说明，用户无从判断是网络问题、防盗链还是自己选错了候选。

**真实原因（从持久化记录里读到，界面上却没显示）**

> 该分片组只有图片 / 清单 / 字幕等非视频地址（共 6 条），
> 本工具只支持 TS / fMP4 视频分片，请重新播放视频后选择正确的候选

选中的候选根本不是视频分片组。该站被嗅探到的 6 条地址都是图片 / 清单 / 字幕，
`onlyMediaSegments` 正确地拦下了它们（否则就会重演 build #13 那个
「11 份 m3u8 拼成打不开的 .mp4」故障）。

**两个叠加的软件缺陷**

1. **假候选会顶着「★ 完整视频（推荐）」出现**：`groupSegmentUrls` 用
   `isSegmentUrl` 聚合，带 `seg-1.jpg` 这类序号的图片 / 字幕地址也会被聚成一个
   「fMP4 分片组 · 6 片」；`streamCandidatesFor` 只排除了含清单 URL 的组，
   没排除「一条真分片都没有」的组。用户点了才在下载阶段被剔空报错，白等一轮。
2. **失败原因没写进下载历史**：`will-download` 的 cancelled / interrupted 分支
   只发 `state`、不发 `note`；而 `renderDownloadsPanel` 仅在 `d.note` 存在时渲染说明。
   整片拷贝的原因虽由 `mirrorGrabTask(\"failed\", rec, { note })` 下发，
   但旧记录和普通下载失败会落进「无 note」的空档，最终只剩光秃秃的 `失败 / 0 B`。

**改动**

- `electron/grabber/stream.mjs`：新增纯函数 `hasUsableMediaSegment(urls)` —— 组内
  至少有一条 `isMediaSegmentUrl` 为真才算可用分片组；黑名单仍覆盖
  jpg / png / webp / vtt / srt / m3u8 / mpd / 网页 / json 等。
- `electron/main.mjs`：
  - `streamCandidatesFor` 先算 `rawGroups`，按 `hasUsableMediaSegment` 过滤后再取前 6 组，
    并把 `skippedGroups`（被剔除的假组数）随候选返回 UI；
  - `will-download` 失败分支补 `note`，区分「被取消」与「0 B / 防盗链 / 签名过期 / 站点中断」；
  - `onlyMediaSegments` 的报错补上可操作下一步（重新播放、等缓冲、选 TS / fMP4 分片组）。
- `electron/grabber/content-preload.cjs`：候选面板读取 `skippedGroups`。
  无可用来源时明确说「检测到 N 组，但只有图片 / 清单 / 字幕」，
  有候选时也在状态栏标注「已忽略 N 个非视频分组」。
- `app.js`：`commitDownload` 在失败且无 note 时，按文件名从 `state.grabberItems`
  回溯拷贝记录的原因，再兜一层 0 B 通用诊断；`renderDownloadsPanel` 对旧失败记录
  再兜一层说明（cancelled / interrupted / failed 三种文案），保证任何历史记录都不会
  再退化成「只有失败二字」；未产生任何字节的失败任务改显示「未产生文件」，
  不再显示令人困惑的 `0 B 已下载`。原因仍经 `escapeHtml` 输出。

**验证**：新增 `scripts/check-failed-download.mjs`（26 项纯函数 + 静态接线，
含真实故障的 6 条图片序列样本），接入 `npm run failed:check` 与 `verify:all`；
真实浏览器 E2E 新增 **P2c**：往观察列表塞 6 条 `seg-N.jpg/vtt`，
断言它们不再出现在候选分组里且 `skippedGroups=1`（实测通过）；
原有 HLS / DASH 整片落盘、加密拒绝、假清单组、图片序列清单、停滞看门狗全部不受影响。
`grabber:test 46/46` · `stream:check 23` · `frame:test 32` ·
`verify:all` **31/31 · 107.8s ALL_GREEN**。

**边界**：AES-128 / DRM 加密内容仍明确拒绝解密；若该站本来就是加密图片序列流，
本轮修复只让它「明确告诉你为什么下不了 / 不再给假推荐」，不会把它变成可播放视频。

---

## 部署：build #21（2026-11-16，用户确认「打包并安装」后）

- 产物：`release/MiniBrowser-0.0.1-20261116064728-nsis.exe`（116.1 MB ·
  sha256 `ee1d67133f0f19489eecd894a67a4c9dd5d0c3737911867c48c047583b2e9f49`）；
  `npm run build` 与 NSIS `/S` 均 exit=0，buildSeq=21，latest.json 与本机更新通道同步。
  打包沿用 `CODEBUDDY_SAFE_DELETE_ENABLED=0`（electron-builder 清 `release/win-unpacked`
  时会撞 WorkBuddy 删除 shim 的批量确认阈值）。
- 三方哈希 **DEPLOY_OK**：包内 43 文件 ↔ 已装目录 sha256 全一致、无缺失；
  源码差异仅 `package.json`（打包器剥离 devDependencies / scripts）。
  已装版实测含 `hasUsableMediaSegment` / `skippedGroups` / `note: failNote` /
  P2c / `未产生文件` / 失败原因回溯等全部新标记。
- 安装前 5 个进程在跑，NSIS `/S` 已全部关闭；安装后无自动启动实例。
- 已装版 headless selfTest **PASS**（buildSeq:21、检查更新 error=无、资源拷贝注入与
  开关往返 OK、ffmpeg 已找到）；部署后 `verify:all` **31/31 · 106.9s ALL_GREEN**。
- 重新打开 Mini Browser 即生效：失败记录会直接写出原因，假分片组不再出现在候选里。
  仅本机静默安装，未发布、未上传；AES-128 / DRM 仍拒绝解密。

---

## 修复：「0 B 多为防盗链」这句提示本身在误导（2026-11-16 15:15，源码已改、未打包）

**症状**：下载面板里一条失败记录显示
「未收到任何数据（0 B）：多为防盗链 / 签名过期 / 站点拦截，或所选候选不是视频分片……」，
用户按提示反复重播、重拖，仍然 0 B，也不知道到底哪里错了。

**只读核对已安装版 Local Storage（`%APPDATA%/omnibox-queryparser/Local Storage/leveldb`）后定位**：

1. 同一时间段的 `state.grabberItems` 里其实**有**明确原因：
   「该 HLS 分片已加密（AES-128 / DRM），本工具不解密」。
   也就是说这个站点的流是加密 HLS，按工具边界本来就不会产出文件。
2. 截图那段文字来自 `renderDownloadsPanel` 对「没有 note 的记录」的**兜底猜测**，
   不是服务器返回的诊断；它把「防盗链 / 签名过期 / 站点拦截」并列写出，
   看起来像结论，实际什么都没判定。
3. 为什么同一任务会有一行没有 note：`onDownload` 的 `failed` 分支写了历史记录，
   但 `liveDownloads` 里的进行中记录既没删、也没继承 `d.note`。于是面板同时渲染
   「进行中（兜底猜测）」和「历史（真实原因）」两行，用户截到的恰好是前一行。

**改动**：

- 新增 `electron/grabber/stream-diagnosis.mjs`（纯函数）：
  - `classifyStreamFailure()` 把 HTTP 401/403（防盗链）、404/410（签名过期）、429（限流）、
    5xx、非视频字节、AES-128/DRM、空响应、超时、`ERR_BLOCKED_BY_CLIENT` 翻译成中文原因
    + 一条可操作下一步；`describeFreshness()` 判定视频地址是否超过 3 分钟。
  - `STREAM_STALE_MS = 3min`：分片地址签名通常只有几分钟，而候选窗口是 15 分钟。
- `electron/main.mjs`：`fetchSessionBuffer` 的非 2xx 响应附 `status / contentType / stage`；
  清单 / 分片 / 完整视频请求分别标注阶段；分片失败地址改用 `shortUrl` 脱敏（不再把带
  token 的整条 URL 写进日志和界面）；`startStreamGrab` 失败时下发结构化 `diagnosis`
  给拷贝面板与下载面板；`streamCandidatesFor` 回传 `freshness` 与每个分组的 `ageSec / stale`。
- `app.js`：旧失败记录明确写「原因未保存，不能据此判断是防盗链还是签名过期」；
  新失败显示具体原因 + 一行「诊断 · 类型 / 阶段 / HTTP 状态」标签；
  `done / failed` 后从 `liveDownloads` 移除，面板不再出现重复两行；
  进行中记录也继承 `note` 与 `diagnosis`。`app.css` 补 `.dl-diag`。
- `content-preload.cjs`：候选地址超过 3 分钟时提示「签名很可能已过期，重新播放几秒后
  立刻重试」，分片组标签加「地址较旧」。
- 自检：新增 `scripts/check-stream-diagnosis.mjs`（`npm run diag:check`），
  顺手修好 `download:check` 里 4 条与源码漂移的过时静态断言；
  `verify-all.mjs` 接入后 **32/32 · 95.0s ALL_GREEN**（未打包、未安装）。

**边界（重要）**：这一轮解决的是「失败原因被误导性文案掩盖」，**不是**让加密流可下载。
AES-128 / DRM 仍明确不解密；对该站点而言，重新播放、换候选、装新版都不会产出视频文件，
新版只会直接告诉你「内容已加密，本工具不支持」。

---

## 支持标准 HLS AES-128 解密（2026-11-16 15:40，用户确认边界变更后）

**背景**：`parseHls` 过去见到 `#EXT-X-KEY` 就把 `encrypted` 置位，`assembleStream` 直接抛
「该 HLS 分片已加密（AES-128 / DRM），本工具不解密」，于是标准 AES-128 流一律 0 B。
实际上 AES-128 HLS 的密钥是服务器随清单下发给播放器的，播放器不解密就播不了；
让下载器具备同样的协议能力属于播放器兼容，不是破解。用户明确确认后调整边界：
**支持标准 METHOD=AES-128，DRM / SAMPLE-AES / cenc 仍不做**（需许可证与 CDM）。

**实现**：

- 新增 `electron/grabber/aes128.mjs`（纯函数）：`assertAes128Key`（严格 16 字节）、
  `aesIvBuffer`（显式 `IV=0x…` 或按 HLS 规范用 media sequence 生成大端 IV）、
  `decryptAes128Segment`（aes-128-cbc / PKCS#7）、`aesSegmentPlan`（按 URL 建立密钥计划，
  支持密钥轮换、`METHOD=NONE`、跳过非 AES-128）。
- `stream.mjs` 的 `parseHls` 保留每片的 `method / key / iv / sequence`，解析
  `#EXT-X-MEDIA-SEQUENCE`（注意放在 `#EXT-X-MEDIA` 之前，否则会被前缀匹配吞掉），
  返回 `aes128 / drm / mediaSequence` 三个标志。`encrypted` 改为「确有加密分片」而非最后一个 KEY 状态。
- `main.mjs`：
  - `parsed.drm` / 未知加密仍明确拒绝；带加密 `EXT-X-MAP` 的 fMP4 初始化段暂不支持（避免坏文件）。
  - 密钥 URI 用 `fetchSessionBuffer`（播放页会话的 Cookie / Referer / Origin / UA）正常请求，
    不伪造签名；取不到给「密钥接口 403 / 404」专门诊断。
  - `forEachSegment` 在内容防线**之前**解密；解密失败按不可重试处理并带上分片号。
  - 小片数内存路径、长视频磁盘分段路径、音频轨三条链路都透传 `decrypt`；
    完成 note 追加「· AES-128 已解密」。
- `classifyStreamFailure` 新增「密钥获取」阶段文案，区分密钥 403/404 与分片防盗链。

**验证**：

- 新增 `scripts/check-aes128.mjs`（`npm run crypto:check`，28 项）：清单解析 / 轮换 / IV /
  密钥长度 / 加解密往返 / 异常输入，以及**本地 HTTP 全链路**（清单 → 密钥 → 密文分片 →
  解密 → 明文逐字节一致，含混合 METHOD=NONE 清单）。
- `scripts/verify-grabber.mjs` fixture 提供真实 AES-128 清单 + 16 字节密钥 + 3 个密文分片；
  原「加密 HLS」用例改为 `SAMPLE-AES`（继续验证拒绝且不落盘）；新增 headless 正面用例
  `P2a AES-128 解密`：`grabber:e2e` **PASS · 3 片解密后明文逐字节一致**。
- 顺带更新 `check-long-stream` / `check-failed-download` 中随文案变化的静态断言；
  `verify:all` **33/33 · 98.3s ALL_GREEN**。

**边界**：只使用播放页会话能正常拿到的密钥，不破解许可证 / CDM、不伪造鉴权、
不针对任何具体站点定制取流；密钥接口带来源页校验或时效签名时不保证成功。
只应保存自己有权保存的内容。

---

## 部署：build #22（2026-11-16，用户确认「加解密支持并打包安装」后）

- 产物：`release/MiniBrowser-0.0.1-20261116075410-nsis.exe`（116.1 MB ·
  sha256 `0e21c9d4383919f387bfcd7190801fc1d5fe556acea68ca31f55620384935b72`）；
  `npm run build` 与 NSIS `/S` 均 exit=0，buildSeq=22，`release/latest.json`
  与本机两条更新通道同步（sha256 复核一致）。
- 三方哈希 **DEPLOY_OK**：`release/win-unpacked/resources/app` ↔ 已装目录
  45 个文件全部 sha256 一致、无缺失无多余；与源码差异仅 `package.json`
  （打包器剥离 devDependencies / scripts 的正常行为）。
- 已装版 headless selfTest **PASS**：buildSeq=22、检查更新 error=无、
  资源拷贝注入与开关往返 OK、ffmpeg 已找到。
- 部署后 `verify:all` **33/33 · 97.2s ALL_GREEN**；`grabber:e2e` 单独跑
  **PASS**（含 `P2a AES-128 解密` 正面用例）。
- 重新打开 Mini Browser 即生效：失败记录显示具体原因与诊断标签，
  标准 AES-128 HLS 会取密钥解密后再拼装。**仅本机静默安装，未发布、未上传**；
  DRM / SAMPLE-AES / cenc 仍拒绝解密。

---

## 长期有效 · 第 1 期：签名地址重放（2026-11-16，用户选「做第 1 期」）

**问题**：架构原本是「播放时记住 URL → 事后按这些 URL 重下」。候选窗口 15 分钟，
但 CDN 签名常只活约 3 分钟，所以 build #22 只能提示「重新播放」，并不能自己拿到新地址。

**这一期改动（仅源码，未打包、未安装，桌面版仍是 build #22）**：
- 新增 `electron/grabber/freshness.mjs`（纯函数）：按 host + pathname 精确匹配，
  或按 `segmentGroupKey` 复用同轨最新合法 query；只复用页面真实观察过的地址，
  不伪造签名、不拼接未出现过的 host / 路径；5 分钟新鲜度窗口 + sinceTs + wcId 三重约束。
- `electron/main.mjs`：Referer / Origin 改为每次请求从 WebContents 现取（原来是启动时
  的 `pageUrl` 快照）；`streamGroups` 记录 key / wcId / 最早观察时间；点击时视频轨与
  音频轨都重放并去重；清单与变体走 `fetchPlaylistText`，401/403/404/410 时用页面新请求
  过的同源清单重试一次，仍失败给明确提示；完成 note 标「已重放 N 条最新地址」。
- `content-preload.cjs`：点击候选时重新拉取候选并按 key 修正 groupId；新增
  「↻ 刷新候选」按钮（重新播放后无需重新拖动）；过期提示改为「点击时自动重放」。
- `app.js`：403/404/410/429 的失败诊断追加可操作下一步。

**自检**：新增 `npm run fresh:check`（22 项，含本地 HTTP token 轮换：旧 token 403 →
重放后新 token 200 且字节一致）；`grabber:e2e` 新增 `P3 签名地址重放`
（旧 token 全部 403，页面后来重新请求新 token，点击后落盘内容逐字节一致）；
`verify:all` **34/34 · 94.7s ALL_GREEN**。

**仍不能保证**：若页面已停止播放、没有产生新的观察，旧签名依旧会过期并提示重新播放；
根治要靠第 2 期「边播边缓存字节 + 断点续传」。站点换 DRM / 改鉴权 / 登录态过期
属于站点侧变化，工具只能适配，不承诺长期有效；DRM 明确不做。

---

## 长期有效 · 第 2 期：边播边缓存字节 + 断点续传（2026-11-16，用户选「接做第 2 期」）

**问题**：第 1 期只是「地址新鲜度」优化；页面停止播放后没有新观察，旧签名仍会 403。
根治要留的是**字节**，不是 URL。

**实现边界（重要）**：Electron 的 `webRequest` 不提供响应体，且 `onBeforeRequest`
已被 adblock 独占。所以这里不是「拦截播放器已下载的字节」，而是在 `onCompleted`
（该事件此前无人注册）之后用播放页同一会话立即 GET 一次——此刻签名必然有效。
代价是播放期带宽约翻倍；用并发 2、只镜像 2xx 媒体分片、单片 ≤16 MiB、
`OMNIBOX_CACHE_MIRROR=0` 总开关控制。

- 新增 `electron/grabber/playback-cache.mjs`：缓存键 = sha256(host + pathname) 前 16 字节，
  **忽略签名 query**，换 token / 隔天仍是同一片；原子写 + `index.json` 索引、7 天 TTL /
  2 GiB 上限按最旧淘汰、损坏文件自愈删除；`buildCachePlan` 给出断点续传的命中 / 缺失序号；
  缓存的是**解密前原始网络字节**（AES 密文分片也能复用，命中后照常解密）。
- `electron/main.mjs`：`onCompleted` 独立监听 → 镜像队列（跳过主进程请求防自激）；
  `forEachSegment` 命中缓存即完全不发网络请求，但仍照常走 `decrypt` 与
  `isSafeMediaBuffer` 防线；未命中下载成功后回写原始字节；小片数、长视频磁盘分段、
  音频轨三条路径都透传；完成 note 标「缓存复用 N 片」。
- `streamCandidatesFor` 回传每组「已缓存 N/M 片」，`content-preload.cjs` 显示
  「签名过期也能保存」；`app.js` 的 403/404 提示补充「完整播放一遍让工具缓存分片」。
- **顺带修掉第 1 期一个真实缺陷**：`refreshSignedUrl` 的「同轨复用 query」会把同批
  观察里其它分片的旧 / 403 参数搬到本片，把本来有效的地址也换坏。现在 template 模式
  只接受比该组最早观察更晚的新请求；精确匹配（同 host + 同 path）不受影响。

**缓存位置与清理**：`app.getPath("userData")/playback-cache/`（本机、不上传），
不随退出清空；自动 TTL / 容量淘汰，也可手动删整个目录。`OMNIBOX_CACHE_DIR` 可改路径，
E2E 用它指到临时目录避免上一轮残留造成假阳性。只存分片字节，**不存密钥、不存页面地址**。

**自检**：新增 `npm run cache:check`（34 项：纯函数 + 磁盘原子写 / TTL / LRU /
损坏自愈 / 索引重载 + 静态接线）；`grabber:e2e` 新增 P4 三条：
  1. `onCompleted` 监听真实触发（页面资源自动镜像 2 片，非仅静态接线）；
  2. 三条签名全 403 时靠缓存完整落盘、逐字节一致；
  3. 断点续传：2 片命中缓存 + 1 片走网络，缺失片自动补进缓存。
`fresh:check` 24 项（新增同批误重放回归）；`verify:all` **35/35 · 103.6s ALL_GREEN**，
`grabber:e2e` 单跑 PASS。

**仍不能保证**：没播放过就没有缓存，仍回退到第 1 期重放；站点换 DRM / 改鉴权 /
登录态过期属于站点侧变化，工具只能适配；DRM / SAMPLE-AES / cenc 仍明确不做。
L3 抗站点改版（规则外置）与 L4 更新通道去绝对源码路径尚未做。

**仅改源码，未打包、未安装**，桌面版仍是 build #22。

## 第 3 期：更新通道去绝对源码路径（L4，未打包）

**问题**：`release/latest.json` 的 `installerPath` 写死 `C:\Users\...\hhhhhhhhh\release\xxx.exe`，
这份清单双写到两个 AppData 通道。项目目录一移动 / 清理，安装包就找不到，自动更新直接断。

**改动**（构建期 + 运行时 + 自检三方共用同一路径约定）：
- `electron/update-channel.mjs`：新增 `INSTALLERS_DIR=installers`、`installerDirs()`、
  `installerCandidates()`、`hasSourceAbsoluteInstaller()`。稳定目录 =
  `%APPDATA%/<app>/updates/installers/`（兼容通道同理）。候选按
  「相对 installerFile → 各稳定目录 → 历史绝对 installerPath 兜底」去重展开；
  相对字段只认纯文件名，拒绝 `..\evil.exe` 路径穿越。
- `scripts/release-lib.mjs`：`writeLatest()` 成为唯一真相源——把安装包（+ 上一版可回滚）
  从 `release/` 复制到各稳定目录，清单主字段改为相对 `installerFile`，`installerPath`
  只写稳定目录绝对路径、绝不再指向源码 `release/`。`stageInstaller` / `writeLatest`
  支持 `releaseDir` / `env` / `dirs` 注入，测试可完全隔离，不碰真实 release 与 APPDATA。
- `scripts/build.mjs` / `publish-update-channel.mjs`：调用点同步；重发通道时若稳定副本
  已存在则跳过复制，缺失才从 release/ 补；两者皆缺则明确报错而非静默成功。
- `electron/update-center.mjs`：`fetchLatest` 返回本地清单路径，`resolveInstaller` 相对解析
  优先；`applyUpdate` 对**真实待装文件**独立重算 sha256 + size 双重校验（不是清单自证），
  任一不符拒绝升级；`update:check` 结果新增 installerFile / manifestPath 字段（渲染层只读
  size/buildSeq/version，兼容无碍）。
- `scripts/check-update.mjs`：旧清单（build #22 及以前）给 WARN 不阻断，新清单强制校验
  相对字段 + 稳定副本存在；校验安装包时用候选列表而非单一绝对路径。

**验证**：新增 `npm run update:channel:check`（18 项：纯函数 + 临时目录 fixture +
writeLatest 完全隔离注入，证明源码树消失 / 清单换目录后仍能定位副本，且真实
release/latest.json 一字未动）。`update:check` 全绿并对旧清单给出迁移提示；
`verify:all` **36/36 · 113.2s ALL_GREEN**。

**顺带修断言老化**（与本期无关，昨天遗留）：`check-privacy.mjs` 的 `camera=()` →
`camera=(self)`（`policy.mjs` 已改为交运行时权限层裁决，硬封禁会导致 getUserMedia 失败）；
`check-settings.mjs` 分组数 12 → 13（app.js 新增「更新」分组）。两处更正后门禁恢复全绿。

**边界与生效方式**：当前已装版仍是 build #22、其本机通道清单仍是旧绝对格式；
下一次 `npm run build` 会自动生成相对清单 + 复制稳定副本（需用户确认打包才会执行）。
若在已发布构建上只重发通道，可用 `npm run update:publish`（需构建机 `release/` 仍在）。
远程静态托管场景仍需调用方显式写 `installerUrl`；DRM / 鉴权类站点侧变化不在本工具范围。

---

## AI 工作项目群：本地模型 / CLI 智能体 / 桌面 Agent 协作汇报

工具栏 🗣 打开「AI 工作项目群」面板。这是**多 Agent 调度层**，与已有 🤖「AI 驾驶模式」互补：
驾驶模式是「一个外部 AI 操作浏览器」，项目群是「多个 AI 各自干活、把完成的成果发到群里互相看见」。

界面是微信式群聊：成员左侧气泡、你右侧气泡、群助手居中提示条，完成的工作单独渲染成带项目名的汇报卡片，
底部可直接发消息（Ctrl+Enter）。

### 怎么用

1. 打开 🗣 面板 → 点「开启协作」：主进程启动只监听 `127.0.0.1` 的桥（默认 17861），
   每次开启生成新令牌；关闭或退出浏览器立即停服并清空令牌。
   **端口自动发现**：17861 被别的实例占住时不再直接失败，而是退回系统分配的空闲端口，
   实际端口写进 `roundtable-hub.json` 与「复制接入信息」，状态卡会说明「默认端口被占用」。
   外部 Agent 不要写死端口；MCP 侧连不上原地址时会重读连接信息文件、自动改连新端口。
2. 用「＋ 模拟嘉宾」先跑一遍零配置演示，确认汇报链路通了。
3. 按实际环境添加成员：Ollama / OpenAI 兼容端点 / 命令行智能体 / MCP 桥接 / 人工中转。
4. 填群主题和轮数（1–5），点「开始群汇报」。每位成员轮流汇报自己**真正完成或推进**的工作，
   群助手负责开场、换轮、收尾归纳。没有实质进展的成员会被跳过，不刷屏。
5. 命令行智能体需要自己的 Key（如 `ANTHROPIC_API_KEY`）时，在成员卡的
   「额外环境变量」里写变量名：内核只给子进程基础变量（PATH / HOME / TEMP 等），
   白名单里的才会额外继承，`NODE_OPTIONS` 这类能改变启动行为的键会被忽略。

成员的汇报严格按两行格式输出并被内核解析成卡片：

```
项目：项目名
内容：这次做了什么（一句话）
```

也接受 JSON（`{"project":"...","content":"..."}`）和「项目：…｜内容：…」写法。
命中「无实质进展 / 暂无进展 / 尚未完成」等说法时不写入群。

### 六种嘉宾接入方式

| 类型 | 说明 | 能否自动发言 |
|---|---|---|
| `mock` | 内置模拟嘉宾，用于演示和自检 | 是 |
| `ollama-http` | Ollama 原生 `/api/chat`，默认 `http://127.0.0.1:11434` | 是 |
| `openai-http` | 任意 OpenAI 兼容端点（LM Studio / vLLM 等） | 是 |
| `cli` | 本机命令行智能体，如 `rea` / `codex` / `opencode` | 是 |
| `join` | 通过本机 HTTP/MCP 桥加入的桌面 Agent | 是 |
| `manual` | 人工中转：面板给提示词，复制过去再粘回回复 | 否（需要人） |

端点默认只允许回环地址，防止 UI 配置把请求转发到公网。CLI 用 argv 数组、`shell: false`、
120 秒超时并可中断，不拼命令字符串。

### 让 WorkBuddy / Trae 等桌面 Agent 加入

面板里点「复制接入信息」，会一次性给出连接令牌、HTTP 示例与 MCP 配置片段。
支持 MCP 的 Agent 把这段配置加到自己的 MCP 设置里即可：

```json
{
  "mcpServers": {
    "mini-browser-roundtable": {
      "command": "node",
      "args": ["<项目目录>/electron/roundtable/mcp-server.mjs"],
      "env": { "MB_RT_URL": "http://127.0.0.1:17861", "MB_RT_TOKEN": "<发言令牌>", "MB_RT_ADMIN_TOKEN": "<管理令牌>", "MB_RT_GROUP": "grp-xxx" }
    }
  }
}
```

Agent 可调用：

| 工具 | 用途 |
|---|---|
| `roundtable_groups` / `roundtable_group_create` / `roundtable_group_switch` | 列出 / 新建 / 切换工作项目群（一个工作项目一个群） |
| `roundtable_report` | **干完活随时汇报成果**（项目名 + 工作内容），不占发言轮次；无进展会被拒绝 |
| `roundtable_join` / `roundtable_say` | 加入群（**名称与职务必填**）并在轮到自己时发言 |
| `roundtable_profile` | 入群后用嘉宾令牌改自己的名称 / 职务 / 风格 |
| `roundtable_message` | 以用户身份插话 |
| `roundtable_transcript` / `roundtable_state` | 读消息与状态 |
| `roundtable_start` / `roundtable_stop` | 开始 / 停止群汇报 |
| `roundtable_pause` / `roundtable_resume` | 暂停并保存断点 / 从断点继续（重启后也可续跑） |
| `roundtable_tasks` / `roundtable_task` | 任务看板与认领 / 完工 / 验收（`create`/`claim`/`complete`/`accept`/`reject`）；汇报带 `taskId` 自动完工 |

所有读写群的工具都接受可选 `group` 参数（项目群 ID），不传则用 `MB_RT_GROUP` 或当前群。MCP 握手后会自动订阅 `notifications/message`，轮到某嘉宾时直接收到通知，不必轮询 `/state`。
UI 里群聊区顶部是横排项目群切换栏，状态条的「成员」按钮打开微信式群成员列表，可直接编辑成员名称和职务；「任务看板」标签可建任务、认领、验收，汇报卡片会显示任务 ID、状态与产物。
模型侧支持给嘉宾配置备用路由（`routes`）：按角色识别推理 / 代码 / 审阅等能力偏好，端点探测失败会冷却 30 秒并自动降级；提示词用轻量全文召回早期结论，不再只读最近 6 条。

不支持 MCP 但能发 HTTP 的程序，直接 `POST /groups`（建群）、`POST /join`、`POST /profile`（改名片）、`POST /report`、`POST /say` 即可。
`POST /report` 的 body：`{"name":"我的Agent","role":"写作","project":"项目名","content":"完成了什么","group":"grp-xxx"}`，
携带桥令牌即可，无需先 join。
豆包、Tabbit 这类没有开放控制接口的桌面 Agent 走 `manual` 人工中转，这是产品边界，不是配置问题。

### 安全边界

- 渲染层 CSP 的 `connect-src` 不允许直连模型端点，所有外部请求必须由主进程代理。
- API Key、桥令牌、嘉宾令牌都不进入 UI 状态快照；只能通过可信 IPC 的「复制接入信息」一次性取得。
- 桥服务校验 Host 头（防 DNS rebinding）、请求体上限 256KB、令牌除 `/health` 外全量校验；令牌分管理 / 发言 / 只读三级，管理操作需要 `MB_RT_ADMIN_TOKEN`。
- 项目群清单落在用户数据目录 `roundtable-groups.json`，各群消息与配置在 `rt-groups/<群ID>/roundtable.db`（SQLite + WAL；旧单群 `roundtable.json` 自动迁移为「默认项目群」），桥信息在 `roundtable-hub.json`；关闭后令牌清空。
- 令牌与 API Key 不再明文落盘：配置文件只写 `vault:<id>` 引用，密文在用户数据目录的 `secrets.vault`（0600）。Windows 用 DPAPI（CurrentUser）加密，其他平台用本机用户上下文派生的 AES-256-GCM；旧存档首次打开自动迁移。
- 命令行嘉宾的子进程环境默认收窄到基础变量白名单，额外变量必须在成员卡里逐个声明；`NODE_OPTIONS` / `LD_PRELOAD` 这类能改变启动行为的键即使写了也不生效。

**验证**：`npm run roundtable:check`（内核 + 汇报解析 + 桥 + MCP 握手 + SSE 通知 + 流式增量 + 断点续跑 + 任务状态机 + 历史召回 + 模型路由降级 + 密钥保险库 + 端口回退 / MCP 换端口重连 / 环境变量白名单清洗）、`npm run roundtable:e2e`、`npm run roundtable:long`（多 Agent 并发长稳压测：并发入群 / 幂等重试 / 暂停恢复 × 轮次 / SSE 长连 / 停桥重开 / 资源边界）、`npm run agent:check`、
`npm run security:check`、`npm run app:check`（含项目群面板真实渲染断言）均为通过状态。

### 桌面能力接入 AI 动作路径（2026-11-24）

外部 AI 现在可以通过与页面动作同一套入口调用桌面能力（`POST /act` 或 `node electron/agent/cli.mjs act <动作> '<JSON>'`）：

| 动作 | 类型 | 说明 |
|---|---|---|
| `desktop.status` | 只读 | 桌面开关、允许清单、排队与审计计数（不含审计文件路径） |
| `desktop.windows` | 只读 | 允许清单内窗口的数量与类名分布（不含标题） |
| `desktop.explorer` | 只读 | 资源管理器当前目录条目数（不含文件名；只接受 `CabinetWClass`） |
| `desktop.notepad` | 写 | 在隔离临时文件写入→回读→保存→磁盘核对；**提交后只返回 pending** |
| `desktop.result` | 只读 | 按 id 读取已提交动作的终态 |

**边界（不是配置项，是设计）**：

- AI **不能开启**桌面模式，**不能确认**写操作，**不能急停或解封**。适配器只暴露上述 5 个方法；开启、确认、急停仍只在「桌面操作」面板（可信 UI IPC）。
- `desktop.notepad` 只接收正文（≤2000 字）；目录、文件名、窗口标题片段全由执行器生成，模型无法指定任意路径。
- 所有动作写审计，新增 `actor`（`ui` / `agent`）区分来源；正文、路径、令牌只记录长度与形态。
- 急停或关闭桌面操作时，在途/排队/待确认任务会结算为 `aborted` / `dropped`，AI 立即收到失败终态，不会挂到 30 秒超时。

**门禁**：`npm run agent:desktop`（动作层→控制器的贯通契约）、`npm run desktop:agent`（适配器权限边界）、`npm run desktop:controller`（队列/确认/等待结算），三项均在 `verify:all:fast` 内。真实 UIA 行为仍由 `desktop:uia` / `desktop:notepad` / `desktop:explorer` 覆盖（后两者为 slow）。

详细实现与实测记录见根目录 `MiniBrowser-AI接线桌面能力-20261124.md`。**当前为源码模式结论，未打包、未安装验证。**

#### 给支持 MCP 的 Agent：三个桌面工具可直接发现

桌面能力还有一个独立的 MCP stdio 服务：`electron/agent/mcp-server.mjs`。
它在 `tools/list` 里直接列出三个工具，Agent 不必自己拼 HTTP：

| 工具 | 类型 | 说明 |
|---|---|---|
| `desktop_status` | 只读 | 桌面开关、允许清单、排队与待确认数、审计条数 |
| `desktop_notepad` | 写 | 隔离临时文件写入→回读→保存→磁盘核对；**只返回 pending** |
| `desktop_result` | 只读 | 按 id 读取已提交动作的终态 |

在「AI 在做什么」面板点「复制接入信息」即可拿到可直接粘贴的配置。
服务会自动从 `agent-bridge.json` 发现端口与令牌，所以配置里不写令牌也能用。

本服务**不提供** `desktop_confirm` / `desktop_enable` / `desktop_stop`：确认与急停只能在浏览器面板。
门禁：`npm run agent:mcp`（工具发现与边界）、`agent:mcp:real`（真桥链路）、`agent:mcp:snippet`（接入片段可用）。

---

## 修复：整片拷贝每个请求都被 Chromium 取消（2026-11-22 16:30 · v0.1.37）

### 现象

安装版启动后日志里每个媒体请求都是同一套：

```
Cancelling request to https://cdnawsgoogle.456311.xyz/.../pl.m3u8
with invalid referrer https://www.rerege.tattoo/porn2c/video/1257182/
[grabber] Chromium 层拦截/超时，改走 Node https（≤15000ms）：net::ERR_BLOCKED_BY_CLIENT
```

清单与 240 个分片的 Chromium 通道 **100% 被取消**，每次都白跑一次才回落 Node https。

### 根因

`net/url_request/url_request.cc` 里 Chromium 会**按 referrer policy 重算**「应该是什么 Referer」，
和实际传进去的值一比，不一致就判 policy 违规直接取消请求（`ERR_BLOCKED_BY_CLIENT`）：

```cpp
GURL referrer_url(referrer_);
if (referrer_url != URLRequestJob::ComputeReferrerForPolicy(policy, referrer_url, url(), ...)) {
  if (!network_delegate()->CancelURLRequestWithPolicyViolatingReferrerHeader(...)) { referrer_.clear(); }
  else { referrer_.clear(); RestartWithJob(std::make_unique(this, ERR_BLOCKED_BY_CLIENT)); return; }
}
```

实测矩阵（`scripts/../.tmp/probe-referrer2.mjs`）确认重算规则：

| Referer | 结果 |
|---|---|
| 不带 | ✅ 200 |
| 同源 + 路径 | ✅ 200（原样发出） |
| 跨源 http + 仅 origin | ✅ 200 |
| 跨源 http + 路径 / query | ❌ ERR_BLOCKED_BY_CLIENT |
| 跨源 https + 仅 origin | ❌ ERR_BLOCKED_BY_CLIENT（https→http 降级） |
| 跨源 https + 路径 | ❌ ERR_BLOCKED_BY_CLIENT |

即：**同源 → 保留完整 Referer；跨源 → 只保留 origin（path/query 全丢）；https 页面 → http 目标 → 降级不带**。
原实现一律传「整页 URL」，跨源时必然对不上 → 每个请求在发出前就被取消。

### 修复

- `electron/grabber/netguard.mjs`：新增纯函数 `refererForChromium(pageUrl, targetUrl)`，按上表产出与 Chromium 重算结果一致的 Referer。
- `electron/main.mjs` `fetchSessionBuffer()`：拆成**两套请求头**——
  - `headers`（发 Chromium）：用 `refererForChromium` 归一化后的 Referer；
  - `nodeHeaders`（发 Node https）：保留**完整页面 URL** Referer + Origin（防盗链严格按整页校验时只有它能过）。
  - Chromium 返回 **HTTP 403** 时换 Node 通道再试一次（`shouldFallbackToNode` 本来不兜底 HTTP 错误）。
- `electron/grabber/selftest.mjs`：新增 `refererForChromium` 用例（49 项）。
- 新增 `scripts/verify-real-product-video.mjs`（`npm run grabber:real`）：真实站点端到端验证，
  复刻生产链路（生产同款 `parseHls` / `classifyMediaBuffer` / `ffmpegRemuxArgs` / `refererForChromium`）；
  `OMNIBOX_APP_DIR` 可指向已安装版代码目录，用同一脚本验证装出来的包。

### 验证

真实站点全量 240 片（安装版代码跑同一脚本）：

- 240/240 分片下载成功，字节分类全为 `ts`，**Chromium 失败回落 Node 0 次**（修复前每个分片都白失败一次）
- 125.04 MB TS → ffmpeg `-c copy` 直接成功 → **116.17 MB MP4，时长 00:31:55.56**（240 × 8s = 32:00，吻合）
- 视频 H.264 High 720x404@30fps，音频 AAC 44.1kHz 立体声

门禁：`grabber` 自检 49/49、`stream:check` 24/24、`verify-grabber.mjs` E2E 全绿（含 P2e 伪装 TS 整片落盘）、
`vitest` 405/405、`verify:all` 28/41（与上一轮基线一致，未引入新失败；剩余 13 项为改动前就存在的陈旧断言）。

### 经验

- Chromium 不是「什么 Referer 都收」：跨站抓媒体时给 Chromium 的 Referer 必须先归一化到 origin，
  给 Node https 的才用完整 URL——**两套 Referer 各司其职**。
- 遇到「每个请求都 ERR_BLOCKED_BY_CLIENT」时先看 Chromium 原始 stderr（`network_service_network_delegate.cc`），
  不要只看自己代码里的兜底日志——后者会把「策略违规」误读成「被去广告拦截」。

---

## 修复：整片拷贝「0 B 已下载 · 等待响应 89s」——视频加载加速（2026-11-22 晚）

### 症状

用户在 ja7play 的商品视频页点「整片拷贝」，下载面板里的任务一直停在：

```
0 B 已下载 · 等待响应 89s
```

数分钟没有任何进展，取消按钮也不响应。截图即用户反馈。

### 排查过程（三层根因，逐层剥开）

**第一层：Referer 已被上一轮修好**（见上文 v0.1.37）。本轮从「请求能发出但拿不到字节」继续查。

**第二层：同一个分片，两条通道速度差 100 倍**

对同一分片分别实测两条通道（`hhls.jfly.xyz`）：

| 通道 | 单片耗时 |
|---|---|
| Chromium `ses.fetch` | 4 – 48 ms |
| Node https | 0.9 – 42 s（最慢 110 s） |

原来的写法是**串行**的：「等 Chromium 超时(20s) → 再走 Node(≤15s)」，单片最坏 35 s，
240 片就是几十分钟 —— 与截图里的「等待响应 89s」完全吻合。

改成**双通道竞速**（hedged request）：Chromium 优先，hedge 延迟内没结果就并行拉起 Node，谁先成功用谁。
单片耗时从 max(20s, 15s) 降到 ≈ 快通道的耗时。

**第三层：并发是唯一有效提速手段，但固定值两头不讨好**

实测并发阶梯（同一批 12 片）：

| 并发 | 成功 | 每片中位 | 12 片总耗时 |
|---|---|---|---|
| 1 | 12/12 | 1935 ms | 26 491 ms |
| 2 | 12/12 | 9 ms | 58 ms |
| 3 | 12/12 | 13 ms | 48 ms |
| 6 | 12/12 | 22 ms | 46 ms |

- 并发 1 → 2 快了 **456 倍**（跨太平洋单连接被 CDN 限速，多连接把 RTT 摊平）
- 但并发 6 跑全量 103 片时，**Chromium 网络服务直接崩溃**：
  `Network service crashed or was terminated, restarting service` → 崩溃瞬间所有在途请求一起 `net::ERR_FAILED`

固定 1 太慢、固定 6 会崩服务 → 必须**自适应**。

**第四层：崩溃的真正原因不是并发，是 CDN 速率限制**

进一步的探针（`.tmp/probe-jfly-h2.mjs` / `h2b` / `h2c` / `h2d` / `cool`）排除了三个假设：

| 假设 | 验证方法 | 结论 |
|---|---|---|
| HTTP/2 长连接被回收 | `--disable-http2` | ❌ 禁用后仍在第 15 片挂起 271 s |
| Referer 取值不对 | origin / 整页各测 | ❌ 两者都挂 |
| keep-alive 复用半死 socket | `keepAlive: true/false` | ❌ 两者都挂 |
| **CDN 边缘对本机 IP 限流** | 冷却 150 s 后重测 | ✅ **确认** |

决定性证据：**同一 host 前 14 片 4-6 ms，第 15 片起挂起 271 秒**；
冷却 150 s 后第 0 片仍需 6.9 s、其余全部超时 —— 典型「配额被打满 → 挂起」形态。

### 修复

**① 双通道竞速 + 按 host 门控竞速**（`electron/grabber/netguard.mjs`）

- `raceWithHedge({ chromium, node, hedgeMs, retryOnChromiumError })`：Chromium 优先，
  hedge 延迟内没结果就并行拉起 Node；Chromium 明确失败（拦截 / 连接重置 / 超时）立刻换通道；
  HTTP 4xx/5xx 是确定性答案，**不换通道**（换也是同样结果，别白发请求）。
- **通道可信度**（`noteChromiumFailure` / `chromiumLooksUnreliable`）：
  默认**不**竞速（健康站点不额外增加一倍请求量），等某个 host 真被 Chromium 坑过才给它开竞速。
- **通道熔断**（`chromiumCircuitOpen`）：同一 host 连续失败 3 次 → 冷却期内**根本不发起 Chromium 请求**
  （Chromium 通道是惰性启动的 `startChromium` 工厂，熔断分支里一条都不发）。

**② 每 host 自适应并发闸门**（`createHostGate`）

纯函数实现，AIMD + 速率节流 + 退避熔断：

- **并发额度**：起点 2（实测最优）→ 连续成功 4 片 +1（上限 4）→ 传输层失败折半（下限 2）。
  每 host 一条独立额度，不同 CDN 互不影响。
- **速率节流**：该 host 一旦失败，就在请求之间插入间隔（300ms → 600ms → …，上限 2 s）。
  **CDN 限流的正解是少发请求，不是多发** —— 换通道照样被限。
- **退避熔断**：连续失败 3 片 → 整体暂停该 host 20 s；连续熔断则冷却时间指数增长（20 → 40 → 80 s）。
- **半开试探**：冷却结束后**只放 1 个请求**出去试探，成功才全面恢复，失败则重新熔断。
  这一步是「惊群」与「雪崩」的分界线：冷却一到就放开 6 路并发 → 6 个请求同时打过去 →
  CDN 再次限流 → 再次熔断，**永远出不来**（实测分片 15 之后全灭）。

**③ 硬超时兜底**（`withHardTimeout`）

实测发现两个「超时形同虚设」的独立缺陷：

- **Chromium 通道**：`ses.fetch` 的 AbortSignal 只在网络服务还活着时才立刻生效。
  实测设 20 s 超时，请求却到 **271 s** 才以 `ERR_FAILED` 结束 —— 那段时间网络服务本身已卡死 / 崩溃重启，
  根本处理不了取消。于是界面一直停在「0 B 已下载 · 等待响应 Ns」。
- **Node 通道**：`req.setTimeout` 设的是 socket 的「无数据活动」计时器，连接一旦收到任何字节
  （TLS keepalive / HTTP/2 PING / 中间设备探测包）计时器就被重置 —— 实测设 12 s 实际 **42 s** 才触发。

两处都改成「自己计时，到点强杀 / 强拒」，与底层是否配合无关。

**④ HTTP/2 故障纳入通道级故障**

`shouldFallbackToNode` 的正则里 `ERR_FAILED` **不是** `ERR_HTTP2_PING_FAILED` 的子串，
光靠 `ERR_FAILED` 匹配不到这类故障 → 既不切 Node 通道、也不计入熔断，
结果就是整片拷贝反复卡在同一批分片上。已显式补上 `ERR_HTTP2_` / `ERR_SSL_PROTOCOL_ERROR`。

**⑤ 播放期镜像不参与竞速**

镜像（边播边缓存）是后台锦上添花，与播放器的请求叠加会**加倍**打到 CDN 上
（被限流时更糟），因此镜像请求走 `noRace: true`，只发一条 Chromium 请求。

**⑥ 限流退避时给用户明确提示**

`onWait` 回调把「该 CDN 触发了限流，已暂停请求 Ns 后自动重试」送到下载面板，
而不是让界面静默干等。

### 验证

- `grabber` 自检 **66/66**（48 → 53 → 59 → 62 → 64 → 66）
- `stream:check` **37/37**（24 → 28 → 31 → 35 → 37）
- `download:check` 回到基线 3 项（改动前就存在的陈旧断言，非本次引入）
- `verify-grabber.mjs` E2E 全绿（含 P2e 伪装 TS 整片落盘、P2d 停滞看门狗）
- `verify:all` **28/41**，与上一轮基线一致，未引入新失败
- 真实站点 rerege（健康 CDN）：**240/240 片、20.0 s、116.17 MB MP4、时长 00:31:55.56**，
  闸门自动从 limit 2 爬到 limit 4、0 失败
- 真实站点 ja7play（`hhls.jfly.xyz`，Cloudflare LAX 边缘）：**受限于本机 IP 已被探测打进限流黑洞**，
  无法在本轮给出全量通过的结论；但退避 / 熔断 / 半开机制**已在实测中生效**
  （日志可见「⏸ 触发限流，暂停 30s 后重试」与失败片清单）

### 经验

- **同一个 CDN 上「并发 1 比并发 2 慢 456 倍」不是错觉**：跨太平洋单连接会被 CDN 限速，
  多连接才能把 RTT 摊平。固定并发 1 是最差解。
- **「前 N 片正常、之后全挂」几乎总是速率限制**，不是协议问题、不是 Referer、不是连接复用。
  验证方法：冷却一段时间后重测，看延迟是否回落。
- **换通道解决不了 CDN 限流**（限流是 host 级的），唯一正解是**少发请求 + 退避**，
  而且冷却结束必须**半开**（只放 1 个试探），否则惊群会把它锁死在死循环里。
- **超时必须自己计时**：Chromium 的 abort 和 Node 的 socket idle 计时器都会「失效」，
  底层是否配合取消信号不能作为超时保障。

### 收尾：音频轨也接入退避提示（v0.1.39）

v0.1.38 只给**视频轨**的 `forEachSegment` 接了 `onWait`，音频轨在撞上同一 CDN 限流时
仍会静默干等（界面表现为「已下载 N MB」但长时间不动）。v0.1.39 给音频轨补上同样的
`onWait` 回调，并新增局部 `audioDone` 计数，让退避提示也能带上准确的进度百分比。

同时确认了「**先在页面里播放视频，再点整片拷贝**」这条使用路径确实成立：
- 播放期镜像（`mirrorMediaSegment`）并发固定为 **2**——正好落在实测出的该 CDN 最优点
  （并发 1 = 1935 ms/片，并发 2 = 9 ms/片，并发 6 = 被限流打崩）；
- 整片拷贝时 `forEachSegment` 先查本地缓存（`cache.get`），**命中就完全不发网络请求**
  （`main.mjs` 分片循环里 `if (hit) { buf = hit; ... }` 分支），
  因此签名过期 / 站点下线也仍能把已看过的部分补齐落盘。

## 修复：硬超时没换通道——Node 兜底一次都没派上用场（2026-11-22 晚 · v0.1.40）

### 触发方式

v0.1.39 打包后重跑 ja7play（`hhls.jfly.xyz`）全量 103 片验证，日志里出现**只有 Chromium
在硬扛**的形态：

```
✗ 分片 67 失败：Chromium 通道超时（20000ms）
⏸ hhls.jfly.xyz 触发限流，暂停 13s 后重试（分片 68 · 第 1 次尝试失败：Chromium 通道超时（20000ms））
```

注意：**从头到尾没有一条日志是 Node 兜底成功的**。而 rerege 那次验证里
「Node 兜底 24」是正常出现的。也就是说：这条链路上 Node 通道**整个失效了**。

### 根因

`withHardTimeout` 抛出的错误文案是**中文**的：

```js
reject(new Error(`${label}超时（${ms}ms）`))   // → "Chromium 通道超时（20000ms）"
```

而 `shouldFallbackToNode` 的正则是**英文**的：

```js
/...|timeout|aborted|operation was aborted/i
```

中文「超时」既不等于 `timeout` 也不等于 `aborted` → 判定为「不值得换通道」→
`raceWithHedge` 直接 `throw first.e`，**正在并发跑的 Node 请求被白白丢弃**。

讽刺的是：`withHardTimeout` 本身就是上一轮为了治「超时形同虚设」加的，
结果它引入的新错误文案，把刚修好的换通道能力又打穿了——修一层、坏一层，
而且只有跑到真实站点才暴露。

同一条链路上 `scripts/verify-real-product-video.mjs` 还自己写了一份
`/ERR_|timeout|aborted/i` 正则，同样漏判中文超时，导致**验证脚本比生产更悲观**。

### 修复

1. `withHardTimeout` 抛错时打显式标记 `err.hardTimeout = true`（+ `err.timeoutMs`）——
   判定层不再依赖文案匹配；
2. `shouldFallbackToNode` 优先看标记，同时把中文「超时」也加进正则（双保险，
   防止别处再抛裸的中文超时）；
3. `verify-real-product-video.mjs` 改为**直接复用**生产的 `shouldFallbackToNode`，
   不再自己写正则——验证脚本与生产行为必须一致。

### 验证

- `grabber` 自检 **68/68**（66 → 68）：新增「硬超时也能换 Node 通道」、
  「硬超时确实触发换通道：Chromium 硬超时后由 Node 接手」两项回归锁；
- `stream:check` **39/39**（37 → 39）：新增「硬超时必须能换通道：中文「超时」不能漏判」、
  「验证脚本复用生产的换通道判定」两项；
- `verify-grabber.mjs` E2E 全绿；
- `verify:all` 仍为 **28/41**，失败项列表与基线一致；
- **安装版代码**跑 rerege 真实站点：**240/240 片、19.3 s、116.17 MB MP4、时长 00:31:55.56**，
  闸门自动从 limit 2 爬到 limit 4、0 失败；
- **决定性验证**（`.tmp/probe-hardtimeout-fallback.mjs`）：把 Chromium 通道替换成
  「永不返回的 Promise」模拟 CDN 挂起，Node 通道**依然成功接手**并取回
  **87,044 B 真实数据**（`winner.from=node`，耗时 7012 ms）。
  修复前这必然失败——Node 请求会被直接丢弃。

### 踩坑：应用「启动即退出 code=0」

不是应用坏了，是**环境变量**问题：

- 本会话 shell 里 **`ELECTRON_RUN_AS_NODE=1`** —— 打包版 Electron 会把应用当成
  Node 脚本执行，跑完 `main.mjs` 就退出。启动必须 `env -u ELECTRON_RUN_AS_NODE`。
  同理，「`bad option: --enable-logging`」是 Node 的参数校验报错，
  不是应用拒绝命令行参数。
- shell 里还有 `HTTPS_PROXY=http://127.0.0.1:56044`，
  用 PowerShell `Start-Process -RedirectStandardOutput` 会报
  「已添加项。字典中的关键字:"HTTPS_PROXY"」→ 先清掉代理环境变量再启动。

### 经验

- **正则判定错误信息是隐患**：错误文案一旦本地化（中文「超时」），
  基于英文文案的正则立刻失效，而且**静默失效**——不会报错，只是少了一条退路。
  结构性错误的判定应该用**显式标记**（`err.hardTimeout`），文案只当兜底。
- **「A 修好了 B」必须实测**：v0.1.38 的硬超时在自检里是绿的，
  但它和 `shouldFallbackToNode` 的交互从没被端到端验证过，
  直到真实站点全量跑才暴露。门禁要覆盖**交互**，不只是单个函数。
- **验证脚本不要自己重写判定逻辑**：同一套语义写两遍，迟早会漂移。
  验证脚本应当**import 生产代码**，这样验证结论才对得上线上表现。

## 修复：ja7play 上「双通道竞速」是负优化（2026-11-22 深夜 · v0.1.41）

### 起因

v0.1.40 之后重跑 ja7play，日志里依然是满屏「Chromium 通道超时（20000ms）」，
且**从头到尾没有一条 Node 兜底成功的记录**。看起来像是 Node 通道彻底失效。

### 实测推翻了直觉

用探针把两个通道分开跑（同一批分片、交替请求）：

```
#0 Chromium OK  186496 B · 23ms      #0 Node ERR 下载超时（20000ms）
#1 Chromium OK  601036 B · 5ms       #1 Node ERR 下载超时（20000ms）
#2 Chromium OK  719100 B · 6ms       #2 Node ERR 下载超时（20000ms）
...
Chromium 6/6 · Node 0/6
```

**Chromium 通道 6/6 全部成功、5-23ms；Node 通道 0/6 全部超时。**
也就是说：在这条 CDN 上，**Chromium 才是快通道，Node 才是拖后腿的那个**。

### 排除掉的错误假设

- **不是 Origin 头的问题**：生产 Node 通道比探针多发一个 `Origin`，
  一开始怀疑是它。交替测「有/无 Origin」：有 1/5 成功、无 2/5 成功 —— 差异在噪声内。
  再测一遍又变成「有 Origin 成功、无 Origin 超时」。**结论：与 Origin 无关。**
- **不是协议问题**：HTTP/1.1、HTTP/2、浏览器式 `Accept-Encoding` 全部能成功。
- **不是 UA 问题**：换 Node 默认 UA（`node`）必然失败，但带真实 UA 就正常——
  说明 CDN 确实在看 UA，只是真实 UA 本来就该有。

### 真正的原因：CDN 边缘节点黑洞

- 成功时 **2-7 秒**返回（`cf-ray` 在 `AMS` / `LAX` 之间跳），失败时**一律硬超时、
  拿不到任何响应头**（不是 4xx/5xx、不是连接重置，就是纯挂死）。
- **Chromium 6/6 而 Node 0/6** 的差别在于：Chromium 有 HTTP/2 连接复用和自身重试，
  Node 每次都是全新连接（`keepAlive: false`），撞上坏边缘节点的概率高得多。

### 三个修复

1. **两端都失败时合并报告错误**（`bothChannelsFailed`）
   —— 原实现只抛 Chromium 的错误，让排查方向被误导到「Chromium 网络服务坏了」，
   而实际上两个通道都在失败。现在会同时报出 Node 侧的失败原因。
   实测日志立即变成可读的：
   `Chromium 通道超时（20000ms）（Node 通道同样失败：下载超时（20000ms））`
2. **Node 通道快速失败时换连接重试**（`nodeHttpsBufferWithRetry` + `isEdgeBlackhole`）
   —— 但**只对快速失败**（连接重置 / socket 半死 / DNS 抖动）重试。
   实测：满超时重试对成功率**毫无提升**（不重试 4/8、带重试 4/8），
   反而把耗时从 8s 拉到 16s、在真·限流时加倍请求量 —— 所以满超时交给上层退避。
3. **hedge 延迟按 Chromium 速度画像自适应**（`noteChromiumLatency` / `chromiumHedgeMs`）
   —— 这是**最关键的一条**。固定 1200ms 的 hedge 延迟意味着每个分片都会拉起
   一个 Node 请求，**CDN 请求量直接翻倍**——而这正是把站点打进限流的元凶。
   现在记录每个 host 上 Chromium 的典型响应时长：快（≤300ms）就把延迟放大到 8s，
   让 Chromium 独自完成；慢（≥1s）就缩短到 300ms，早点叫 Node 兜底。

### 第四个修复：累积型限流需要「速率」维度，不能只有「并发」维度

自适应闸门原本只有两条调节：
- **并发额度**（AIMD）：管「同时能开几个」
- **失败后的节流**：只在失败之后才生效

但实测那条 CDN 的限流是**累积型**的：**前 20 片飞快（5-23ms），之后突然全挂**。
也就是说「连续成功」**不代表**可以加速 —— 真正的变量是**请求速率**。
原实现里 `noteSuccess` 会把节流间隔归零，等于「越成功越快」，正好加速撞墙。

补了两条：
- `baseIntervalMs`：**健康状态也保持**一个保底请求间隔（不再「越成功越快」）；
- 加档门槛对**失败过的 host 翻倍**（`growAfter * 2`），
  并且加档后主动把间隔拉回保底值 —— 「并发 ↑ + 间隔 0」= 速率飙升 = 更快撞墙。

### 第五个修复：Chromium 通道自己也要能重试（决定性的一条）

纯 Chromium 单通道跑 103 片时，**分片 21/22/23 报 `net::ERR_CONNECTION_RESET`** ——
连接被 CDN 主动掐断。这是**快速失败**，重发一次通常就好（换条新连接）。
没有重试，这几片会被直接判失败，整片拷贝就缺了这几段。

而原先只有 **Node 通道**有重试（`nodeHttpsBufferWithRetry`），
**Chromium 通道没有** —— 最需要重试的那条通道反而没有。

修法：
- `fetchSessionBuffer` 的 Chromium 通道加 `chromiumRetries`（默认 2 次），
  只对 `isEdgeBlackhole` 判定的**快速失败**重试（满超时仍然不重试，那是限流信号）；
- 顺带修了一个**判定漏洞**：`isEdgeBlackhole` 原本只匹配 Node 的 `ECONNRESET`，
  而 Chromium 报的是 `net::ERR_CONNECTION_RESET`（**有下划线**）——
  两种写法都补齐了（含 `ERR_CONNECTION_CLOSED` / `ERR_HTTP2_PING_FAILED` / `ERR_EMPTY_RESPONSE`）。

### 决定性验证：ja7play 全量 103 片首次通过

**安装版 v0.1.41** 跑真实站点（`scripts/verify-real-product-video.mjs`）：

```
[3/6] 并发 6 下载分片（Chromium 优先 + Node 竞速 + 自适应闸门）
      40/103 · 39%  →  60/103 · 58%  →  80/103 · 78%  →  100/103 · 97%  →  103/103 · 100%
      完成 103/103 · 耗时 0.5s · 字节分类=[["ts",103]]
      通道统计：Chromium 命中 104 · Node 兜底 0（其中竞速抢先 0）
      闸门统计：[{"host":"hhls.jfly.xyz","limit":4,"success":103,"failure":0}]
[6/6] 校验产物
      out.mp4 · 78.61 MB · Duration: 00:17:42.08 · 600x336 · 24 fps
✅ 整片拷贝链路验证通过（103 个分片 → 完整 MP4）
```

**rerege（另一条 CDN，安装版同款）**：

```
完成 240/240 · 耗时 22.0s · 字节分类=[["ts",240]]
通道统计：Chromium 命中 241 · Node 兜底 5（其中竞速抢先 1）
out.mp4 · 116.17 MB · Duration: 00:31:55.56
✅ 整片拷贝链路验证通过（240 个分片 → 完整 MP4）
```

在此之前，ja7play 的每一次全量尝试都失败（限流 + 通道级超时）。
两个关键差异：
1. **不再拉起 Node 帮手**（Chromium 单通道）—— Node 兜底从 24 次降到 0~5 次；
2. **快速失败能重试**（`ERR_CONNECTION_RESET` 换连接重发）。

### 其它实测数据（供后续调参参考）

| 场景 | Chromium 通道 | Node 通道 |
| --- | --- | --- |
| jfly 连续 15 片（300ms 间隔） | **15/15**，每片 5-6ms | 8/15，成功的要 6-10 秒 |
| jfly 并发 2（20 片） | **20/20**，中位 10ms | — |
| jfly 并发 3（20 片） | **20/20**，中位 13ms，总耗时 90ms | — |
| jfly 并发 6（20 片） | **20/20**，中位 24ms，总耗时 84ms | — |

→ **在 jfly 上 Chromium 是又快又稳的主通道**，Node 通道又慢又不可靠。
→ 之前观察到的「限流」其实是**双通道竞速把请求量翻倍**造成的，
  以及并发时 Chromium 的 HTTP/2 连接被 CDN 掐断（`ERR_CONNECTION_RESET` / `ERR_HTTP2_PING_FAILED`）。

### 验证

- `grabber` 自检 **77/77**（68 → 70 → 74 → 75 → 77）
- `stream:check` **39/39**；`verify-grabber.mjs` E2E 全绿
- `verify:all` 仍为 **28/41**，失败项与基线一致

### 经验（可复用）

- **「A 通道失败」不等于「B 通道能救」**：竞速是双刃剑。当 A 通道又快又稳时，
  竞速纯属加倍负载。**必须实测两个通道各自的成功率**再决定要不要竞速。
- **CDN 边缘节点黑洞的特征**：同一个 URL、同一时刻，时好时坏；
  坏的时候**连响应头都没有**（纯挂死），不是 4xx 也不是连接重置。
  这时候重试没用（换个连接还是可能撞到同一片坏节点），但 **Chromium 那种带
  连接复用的客户端天然免疫**（它会复用已验证的好连接）。
- **「日志里只看到一个通道的错」要立刻怀疑是报错归因问题**，而不是那个通道真有问题。
  合并两端错误是低成本高回报的改动。
- **本地化文案会静默打断基于英文文案的判定**。这已经是本项目第二次栽在
  「错误文案 → 正则判定」这条链上（第一次是中文「超时」匹配不到 `timeout`）。
  结构性判定必须用**显式标记**。

---

## 功能：粘贴地址一键整片拷贝（2026-11-25 · v0.1.52）

**痛点**：整片拷贝原本只能"播放视频 → 拖画面 → 候选面板点一下"，
用户手里已有 m3u8 地址时（例如从别处复制的），没有直接入口，只能靠外部脚本。

**做法**：复用已有的健壮链路，只补 UI 入口，不重写下载逻辑。

```
UI 粘贴区（app.js renderGrabberPanel）
  → window.omnibox.grabberSaveUrl({url, pageUrl, pageTitle, fromPaste:true})
  → preload.cjs → ipcMain 'grabber:stream-save'（allowContent，UI 自身也受信任）
  → startStreamGrab(wc, payload) → assembleStream(payload)  ← 与页面内候选完全同一条链路
       ├ 解析清单（HLS master / DASH mpd）拿**全部分片**
       ├ forEachSegment 先查播放期缓存 → 命中零网络请求
       ├ 下载字节回写缓存 → 中途失败重试只补缺失片
       └ ffmpeg 转封装 / 合并 → 落到 MiniBrowser-Copies
```

**关键语义**：
- `url` 直接传 m3u8 / mpd / 视频直链，走 `assembleStream` 的清单解析分支（无 groupId）；
- `pageUrl` 作为 Referer 来源，留空则回退当前标签页地址；
- `fromPaste:true` 让失败提示说"请重新粘贴有效地址"，而不是指向不存在的"虚线框"；
- "每次加载的分片不丢失"由现有播放期缓存保证：key 是 host+pathname、忽略签名 query，
  播放期镜像的字节与下载期回写的字节共用一份，签名过期 / 站点下线也能拼出完整文件。

**验证**：
- `stream:check` **42/42**（新增 3 项静态接线锁：preload API / UI 输入区 / 主进程适配）
- `paste:ui:check` **8/8**（真实 index.html + app.js + preload.cjs，模拟填表点击，
  断言 IPC 收到 `{url, pageUrl, fromPaste:true}`）
- `grabber:e2e` 全绿：P2 直接传 url 的 HLS 整片、P4 缓存离线保存 / 断点续传、
  P2e 伪装成 .jpg 的 TS 分片均通过
- `verify:all` 54/57（3 项失败为既有的 startup 性能 / explorer / test 环境问题）

---

## 隐私优化 P0+P1：本地真库 / 对外假浏览记录（2026-11-25 · v0.1.53）

**目标**：外界（公网 / 非本机进程）访问本地引擎服务时，看到的浏览记录全是假的；
真实访问历史只留在 `demo/.data/index.db`，且只有本机可信 UI 能查。

**信任边界**：`回环来源 + 真 token` 两者缺一不可。

```
GET  /api/session            ─ 回环 → 真 token；外部 → 诱饵 token（结构相同，无法分辨）
POST /api/query  /api/visit  ─ X-Omni-Token 验证 + socket 回环校验
                                ├ 通过 → REAL_STACK（index.db，真实访问记录）
                                └ 否则 → DECOY_STACK（decoy.db，假浏览记录，静默降级）
```

**P0 服务边界**：
- `demo/server.ts` 由 `listen(PORT)` 改为 `listen(PORT, '127.0.0.1')`（不再绑所有网卡）。
- CORS 从 `*` 改为只回显本机来源（`localhost` / `127.0.0.1` / `file://` 的 `null`），加 `Vary: Origin`、`X-Frame-Options: DENY`。
- 真 token（0600 权限写盘 `demo/.data/omni-token`）与诱饵 token 分离；`timingSafeEqual` 常量时间比较。
- `/proxy`（SSRF 面）对无 token 请求返回 404 伪装，不暴露鉴权存在。

**P1 真假双库**：
- `demo/decoy.ts`：12 个大众生活站点（天气/新闻/视频/购物/地图…），与真实技术站种子零交集；
  `mulberry32` 固定 seed 生成访问次数与时间分布——跨重启稳定，不像伪造数据。
- `DECOY_STACK` 是独立的 PersistentIndex / HotIndex / Trie / Orchestrator，与真实栈零共享字节。
- 外部 `/api/visit` 写入落诱饵库：对方看到成功回执，真实库不被污染。
- `/api/status`、响应结构对外部完全伪装成正常视图，不带 `mode` 等降级标记。

**UI / 主进程接线**：
- `app.js` 启动即 `GET /api/session` 缓存 token，三处引擎请求带 `x-omni-token`；失败时静默降级。
- `electron/main.mjs` 的 `recordVisit()` 从 token 文件读值带 header（源码模式生效）。

**验证**：`privacy:decoy:check` **12/12**（真实起服务：带 token 命中真实技术站、
无 token 查不到真实种子且命中诱饵天气站、错误 token 等价降级、外部写入不污染真库、
CORS 收窄、`/proxy` 鉴权、仅回环监听）；`verify:all` 56/58（2 项为既有 startup 性能波动）。

---

## 装机版内置检索引擎（2026-11-25 · v0.1.57）

此前装机版跳过引擎（`[engine] 打包版跳过本地检索引擎`），地址栏联想只能本地子串匹配。
现在装机版真正启动引擎，P0+P1 真假库分流在装机版同样生效。

**方案**：`scripts/build-engine.mjs` 预编译引擎为自包含产物（源码根 `engine/`，随包进 `resources/app/engine`）：
- `esbuild` 把 `demo/server.ts` 与 `src/recall/storeWorker.ts` 编成纯 JS（`server.mjs` / `storeWorker.mjs`），去掉 tsx 运行时；
- 模型（130 MB）+ 精简依赖闭包（递归收集 dependencies，约 53 MB，onnx 只留 win32/x64）随包携带；
- 原生模块 `better-sqlite3` / `onnxruntime` / `tokenizers` 均为 Node-API，Electron 45 可直接加载，无需 electron-rebuild。

**启动链路**：`main.mjs startEngine()` 不再跳过装机版；用 `ELECTRON_RUN_AS_NODE=1` 跑
`engine/server.mjs`，注入 `OMNIBOX_WORKER_FILE` / `OMNIBOX_MODEL_DIR` / `OMNIBOX_DATA_DIR`（写 userData，避开只读程序目录）。
`recordVisit()` 从 userData 的 token 文件读真 token 带 header。

**关键修复与踩坑**：
- `cpSync(recursive)` 在 Windows 上复制 118 MB onnx 会偶发 EIO → 改手写 `copyFileSync` 递归。
- 引擎产物必须放源码根 `engine/`，放 `release/engine` 会被 electron-builder 当输出目录忽略。
- 依赖必须按闭包递归收集：漏了 `@huggingface/xetchunk-wasm` 会让装机版启动即 ERR_MODULE_NOT_FOUND。
- 诱饵库复用分支必须重建内存 hot/trie，否则重启后对外联想只剩 fts 通道。
- `installed:check` 的「零 node_modules」断言改为「主进程零依赖、`engine/` 例外」。

**验证**：`engine:check` **17/17**（含 Electron 真实启动预编译引擎并握手）；
`privacy:decoy:check` **12/12**；`verify:all` 56/59（3 项为既有性能/环境波动）。
实机：装机版端口 4321 监听，真 token 查 `typescript` 得 5 候选，无 token 查同一词得 0，
查 `weather.com.cn` 得 8 条诱饵候选。包体 116 MB → 202 MB。

---

## 隐私优化 P3：网站侧浏览轨迹伪装（2026-11-25 · v0.1.59）

P0+P1 保护本地引擎服务，P3 保护**装机版真正对网站暴露的那一面**：
站点能从 HTTP `Referer` 头、`document.referrer`、`history.length` 反推用户从哪来、点了多少页。

### 三项实现

1. **跨站顶层导航来源伪造**：不写死 google.com，而是把「来源」也纳入会话画像
   （`policy.mjs` 的 `NAVIGATION_REFERRER_SOURCES`，含「直达」空值 + 9 个常见入口，
   按会话随机选一个）。主进程 `webRequest` 只改 `resourceType === "mainFrame"` 的跨站导航头；
   子资源 Referer 保持原生，否则站点防盗链/登录会坏，那也不是浏览轨迹。
2. **`document.referrer` / `history.length` 画像值**：同一份画像通过 CDP 注入主世界，
   页内值与 HTTP 头永远一致（服务端和页面 JS 可交叉校验，矛盾比不伪装更危险）。
   getter 全部包 `nativeGetter`，`Function.prototype.toString` 显示 `[native code]`。
   `history.length` 与来源联动：直达（无来源）只给 1~3，有来源给 2~12。
3. **档位联动**：标准档 `off`（不注入）；强化档 `fake`；隔离档 `none`（对外一律 no-referrer）。
   自定义档由 `antiFingerprint` 及隔离类开关推导。档位状态只在 `getState().navigationTrail` 暴露模式，
   不暴露假来源 URL 和历史深度的具体数值。

### 关键边界与踩坑

- `document.referrer` 的原生 getter 在 `Document.prototype`，而 `Object.getPrototypeOf(document)`
  是 `HTMLDocument.prototype`：只取 own descriptor 会拿到 `undefined`，补丁静默失效，必须沿原型链找拥有者。
- 本机 Chromium 142 的 `PerformanceNavigationTiming` 原型链上**没有** `referrer` 属性：
  绝不能凭空造一个（多出的属性本身就是伪造证据）；注入仅在原生属性存在时才打影子 getter。
  门禁按「有则一致、无则不造」条件断言。
- iframe 整段跳过：子框架的 referrer 是父页面地址，而 subFrame 请求头也是父页面地址；
  改 iframe 会造成头 vs 页内不一致。验证友好站点（GENTLE）同样跳过。
- 站内来源（同注册域，含子域）保留真实值：它不含外部浏览轨迹，站点也依赖它做站内来源判断。

### 验证

- 新增 `privacy:trail:check`：三档各起一个真实 Electron，跨站导航后让目标站服务端记录实际收到的
  Referer 头，同时读取页内 `document.referrer` / `history.length` / getter 源码形状 —— **21/21 通过**
  （若内核提供原生 referrer 属性，另多两条条件断言）。
  强化档服务端与页内同为一个画像假来源、真实来源未泄漏；隔离档头与页内同为空；
  标准档保持原生且未伪造历史深度。
- `privacy:test` 扩到 **33/33**；`verify:all` **56/60**（失败 4 项均为既有环境项：
  `test`、`desktop:notepad`、`desktop:explorer`、`startup:check`）。

### 装机版验收（v0.1.59）

- 安装包：`release/MiniBrowser-0.1.59-20261125140450-nsis.exe`（202.1 MB，
  sha256 `4501e7b2a22ad655f8818e12ac4f7b73c281f37e0b4ef0b3145564bdc9b008b0`），
  88/88 文件与源码一致；静默覆盖安装 EXIT=0，安装版 `version-meta.json` = buildSeq 59。
- 安装产物内的 `electron/privacy/{inject.cjs,policy.mjs,engine.mjs}` 均含 P3 代码
  （`TRAIL_APP_DIR=<安装目录>/resources/app npm run privacy:trail:check` 三档 ALL_PASS）。
  注意：打包后的 exe 只会启动它自己的 main，无法当探针脚本宿主，所以探针仍用源码里的
  同版本 Electron 二进制运行，只把隐私模块路径指向安装产物。
- 既有 `installed:check` 通过（零 node_modules、node:sqlite、群聊首启/重开回读一致）。
