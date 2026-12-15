# MiniBrowser · 隐私政策（Microsoft Store 提交版）

> 状态：文案已完成；支持 URL 与政策 URL 已回填并匿名实测通过（2026-11-28，见文末「提交前必须替换」），**发布主体信息仍待 W1 回填**。
> 依据：2026-11-28 实读仓库代码与 W3–W7 实测结论；与 `docs/MSIX-提交元数据.md` 配套。
> 可托管页面：`docs/privacy/index.html`（纯静态、零外部资源，可直接发布到 GitHub Pages 或任意静态站点）。

---

## 中文版

**生效日期：2026-11-28　|　最后更新：2026-12-08　|　版本：MSIX W8**

MiniBrowser 是**本机优先（local-first）**的桌面浏览器。我们的基本立场是：**不使用你的浏览行为赚钱，不做跨站追踪，不上传你的浏览历史**。绝大多数功能在完全断网、未登录的状态下可用。本政策说明应用会处理哪些数据、何时会发起网络请求、以及你如何关闭或删除它们。

### 1. 我们不做什么（请先读这一条）

- 不投放广告 SDK，不出售或共享个人数据，不用浏览历史做画像。
- 不上传浏览历史、页面标题、页面正文、Cookie、密码、令牌、剪贴板内容或键盘输入。
- 不做跨站追踪；相反，默认拦截追踪器、统计像素、第三方 Cookie、归因参数与浏览器指纹采集。
- 不要求登录：未登录状态下浏览、标签管理、下载、去广告、本地检索、隐私防护、AI 侧栏展示全部可用。
- 商店版**不下载或执行任何安装程序**；更新由 Microsoft Store 管理。

### 2. 数据清单总览

| 数据类别 | 存在哪里 | 默认状态 | 是否外发 | 用户控制 |
|---|---|---|---|---|
| 标签、历史、书签、下载记录、窗口布局 | 本机（渲染层 localStorage / 本地文件） | 始终本地 | **否** | 可清空历史/书签/下载记录 |
| 账号档案注册表与档案快照 | 本机 localStorage | 默认档案即历史数据，零迁移 | **否**（除非主动配置云同步） | 可新建/重命名/删除档案 |
| 身份令牌 | 主进程加密存储（Windows DPAPI） | 无令牌则无同步 | **否** | 可清除令牌 |
| 匿名崩溃事件 | 本机 `crash-events.jsonl` | 本地留痕开启，**外发关闭** | **仅显式同意 + 配置端点后** | 可关闭、可清空、可改端点 |
| 匿名使用统计（默认关闭） | 本机 `userData/stats/usage.json`（0600） | **默认关闭**；关闭态零采集、零写盘 | **仅显式开启 + 填写端点后**（只发聚合计数，不含内容） | 设置 → 数据 可随时开启 / 关闭 / 清空；留空端点即零外发 |
| 地址栏联网建议 | 仅内存 | **默认离线，零请求** | 仅配置建议服务后发送查询词 | 可关闭/改端点 |
| 翻译文本 | 本机回环服务（127.0.0.1） | **默认完全离线** | 仅你配置外部上游后发送页面文本 | 可切回离线、清除密钥 |
| AI 侧栏 / 圆桌上下文 | 会话内存 + 本地记录 | 只读当前页标题、网址与 ≤1200 字正文摘要 | 仅发往你自行配置的服务 | 可清空记录；商店版禁用 CLI |
| 内置 AI 对话 | 会话内存（不落盘、不进档案快照） | 聊天记录关闭浏览器即清空；工作模式默认关闭；正文仅在勾选「引用当前页」时读取 | 仅发往你自行配置的模型端点 | 可清空对话、关闭工作模式、清除密钥 |
| 经验蒸馏规则 | 本机 `userData/creed/rules.json` | 仅你显式点击「蒸馏」后，把失败/纠正信号归纳成脱敏拦网规则；不保存对话正文、端点或密钥 | **否**（蒸馏不额外调用模型） | 可在项目群面板查看、编辑、删除 |
| 语音输入 | 临时音频落在 `userData/aichat/voice-tmp`，转写后**立即删除**；模型与运行环境在 `userData/deps` | 仅你点麦克风后经浏览器录音；转写全程 `HF_HUB_OFFLINE=1` 本地完成，不上传音频或转写结果 | **否**（完全离线） | 松开麦克风即结束；不录音可完全不用此功能 |
| 下载与播放缓存 | 本机 userData 目录 | 7 天 / 2 GiB 自动淘汰 | **否** | 可清除未完成拷贝；卸载后手动删除目录 |
| 站点权限决定 | 本机 | 敏感权限默认拒绝或逐次询问 | **否** | 可逐站清除 |
| 网站登录凭据（密码保险库） | 本机 `userData/vault/vault.json`（AES-256-GCM，0600） | 默认逐次询问，且需先解锁保险库 | **否** | 自动保存可关闭；逐条查看/删除；整库删除 |
| 私密收藏（网址与标题） | 本机 `userData/private-bookmarks/bookmarks.json`（独立密码 + scrypt + AES-256-GCM，0600） | 需主动建立并输入独立密码；锁定态主进程不解密 | **否**（不进历史、不进地址栏联想） | 可逐条删除、清空、锁定或销毁整库 |
| 灰度分桶标识 | 本机 | 默认安装 ID 本地生成 | **否**（外发事件只带哈希前 12 位） | 可覆盖开关 |

### 3. 逐项说明

#### 3.1 浏览数据与本地档案
标签、历史、书签、下载记录、代理白名单、权限决定等保存在你的设备上。默认档案直接沿用历史存储键，**老数据无需迁移**。你可以新建多个档案，每个档案是一份独立的本机快照。即使没有账号也能使用全部核心功能。

#### 3.2 账号与可选云同步
账号在本项目中是**可选增强层**，不是入口。若你主动配置同步端点：
- 默认仍是 **offline（零请求）**；只有配置了 endpoint 才会联网。
- 同步范围仅为**书签、设置、快捷入口**；**浏览历史刻意不同步**。
- 身份令牌只由主进程持有，经 Windows DPAPI（其他平台为 AES-256-GCM）加密落盘，文件权限收紧；渲染层没有读取令牌的接口。
- 删除用墓碑标记，避免一端删掉的书签在另一端「复活」。

#### 3.3 匿名崩溃上报
- **默认只在本机留痕，一个字节都不外发。** 只有你同时勾选「同意上报」**并**填写有效端点后才会发送。
- 端点仅接受 **https** 或**本机回路地址**；超时短、批量小、不读取响应正文。
- 事件字段是**白名单**：应用版本、平台、进程、归一化原因、错误类名、退出码、匿名桶。
- **不采集**网址、标题、堆栈、错误消息正文、文件路径、Cookie、令牌、用户输入。
- 本地最多保留 200 条，每小时最多 10 条，同原因 60 秒去重；你可以在设置中「清空记录」。

**匿名使用统计（可选，默认关闭）**：这是一项**默认关闭**的本机功能。开启后先在 `userData/stats/usage.json`（权限 0600）累计四类数字——打开次数、活跃日期、模块使用频次、首次与最近打开时间；**不采集**网址、标题、查询词、页面正文、文件路径、账号或设备指纹。关闭状态下不创建文件、不累计任何计数（零写盘），已记录的数字也不会增长。

外发是**第二道独立开关**：只有你同时开启统计**并**填写上报端点，才会发送聚合数据；端点留空就是零外发。端点仅接受 **https** 或**本机回路地址**，开启后每 20 小时最多自动上报一次，也可手动「立即上报」。报文只含：schema、时间戳、版本、平台、打开次数、**最近 14 天的活跃日期（只到日）**、模块命中次数，以及一个由本机随机串派生的 **12 位匿名哈希**（用于去重计人，不含任何硬件或账号信息）。上报失败不会重试轰炸、不影响使用，也不会清空本机数据。你可以在「设置 → 数据」随时关闭、清空或清掉端点。

#### 3.4 地址栏联网建议
默认**离线**：地址栏只从本机历史、书签和已开标签联想，不发任何网络请求。开启后需填写你自己的建议服务地址（https 或本机）；输入词由主进程代理查询，返回条数与响应体积都有上限。界面 CSP 不因此放宽。

#### 3.5 翻译
默认**完全离线**：只使用内置词典，本机回环服务只监听 127.0.0.1 且需要 token。若你配置外部上游服务，页面文本会发送给**你配置的服务**；连通性测试只发送固定短句「Open settings」，不读取当前页面内容。密钥可一键清除。

#### 3.6 AI 侧栏与圆桌
当前页上下文读取器**只读**当前活动标签的标题、网址和可见正文摘要（≤1200 字），**不读**输入框的值、Cookie 或令牌；读取失败会退化为「空上下文」而不是抛错。使用本地模型时数据不出本机；若你配置外部模型服务，摘要会发往该服务。Microsoft Store 版**禁用外部命令行智能体**，仅可使用你自行安装的本机模型服务（127.0.0.1）。圆桌记录可在面板中清空。

**内置 AI 对话（聊天侧栏）**：聊天记录**只保存在会话内存**，关闭浏览器即清空，**不落盘、不进入档案快照或云同步**。只有你勾选「引用当前页」时，当前标签的标题、网址与最多 **6000 字**可见正文才会随该条消息发往**你自行配置的**模型端点；不勾选就不发送页面内容。端点与模型名保存在本机 `userData/aichat/config.json`，API Key 经 Windows DPAPI（其他平台为 AES-256-GCM）加密存于独立保险库，界面只能看到脱敏值。公网端点必须是 **https**，本机回环（127.0.0.1 / localhost）可用 http。工作模式默认关闭，启用后模型可调用 11 项浏览器操作白名单（无脚本执行、无桌面控制），每一步都显示在对话流中，可随时点「停止」。对话模式本身不需要工作模式，也不会操作页面。

**语音输入（本机转写，完全离线）**：这是一项**可选**功能——只有你主动点输入条上的麦克风才开始录音，浏览器权限未授权或拒绝时不会录音。录下的音频经加密通道交给主进程，写到应用私有目录 `userData/aichat/voice-tmp` 作为临时文件，交给隔离运行环境里的本地语音模型转写；运行时强制 `HF_HUB_OFFLINE=1`，**音频与转写结果都不联网、不上传**，转写完成或失败后临时音频**立即删除**。转写模型（tiny / base）与运行环境只保存在 `userData/deps`，不污染系统 Python。不点麦克风就完全不使用此功能，也不会请求录音权限。

**经验蒸馏（AI 工作模式 / AI 项目群）**：只有你**显式点击**「蒸馏」时，应用才从当前会话的可见对话文字，或最近一次自动化任务的结构化结果里，提取**失败、纠正、自检未过**信号，脱敏后归纳成简短的拦网规则，保存到本机 `userData/creed/rules.json`，下次任务自动带上。**不保存对话正文、模型正文、端点或密钥**，蒸馏本身**不额外调用模型**；规则可在项目群面板查看、编辑或删除。

#### 3.7 下载、媒体缓存与文件访问
下载文件保存在你选择的位置。播放缓存位于本机 userData 目录，缓存键会丢弃 URL 的 query 与 fragment（令牌、过期时间、签名不落盘），按 **7 天 / 2 GiB** 自动淘汰。应用只在**你主动点击**时打开记事本、文件资源管理器或系统浏览器，且只操作应用自建的临时文件。

#### 3.8 隐私防护与站点权限
默认防护等级为**强化（hardened）**：拦截追踪器与统计像素、阻断第三方 Cookie、裁剪跨站 Referer、清除网址归因参数、发送 DNT、反指纹、防 WebRTC 内网 IP 泄露、拒绝敏感权限、拦截危险下载与跨站密码提交。你可在设置中切换「标准 / 强化 / 隔离 / 自定义」；隔离档会阻断全部第三方资源与跨站外发，部分站点可能打不开。站点权限按站点保存，可逐站清除。

#### 3.9 密码保险库（网站登录）
只有你主动建立并解锁保险库后才会启用。提交登录表单时，内容脚本只读取该表单中**一个用户名与一个密码**字段，交给主进程暂存；界面只弹出站点与账号的询问框，密码不进入界面、不写日志。你点「保存」后才用 scrypt 派生的密钥以 AES-256-GCM 加密写入本机 `userData/vault/vault.json`（权限 0600），同站点同账号覆盖更新；点「不保存」或 25 秒无操作即丢弃。改密页（多个密码框）、跨站提交、被本地信誉判为风险的站点一律不采集。再次访问同一站点且只有一条凭据、输入框为空时自动填入；多条凭据不做猜测，仍由你点工具栏钥匙选择。查看明文需保险库处于解锁态，界面默认遮盖并在 30 秒后自动隐藏。凭据**永不上传、不参与同步**，关闭自动保存或删除保险库即可停止/清除。

#### 3.10 私密收藏
私密收藏是独立于密码保险库的功能，需你主动用一个**独立密码**建立（与保险库主密码互不相通，忘记无法找回）。网址与标题经 scrypt 派生密钥 + AES-256-GCM 加密写入本机 `userData/private-bookmarks/bookmarks.json`（权限 0600），锁定状态下主进程根本不解密，界面也看不到条数。点地址栏的🔒收藏当前页；打开私密网址时会用无痕标签，**不写入浏览历史、不进入地址栏联想**，也不参与云同步。你可随时逐条删除、清空、手动锁定或销毁整个私密收藏库。

#### 3.11 自动更新
非商店（NSIS）版会读取更新通道描述文件，并在你确认后下载安装包；商店版完全关闭这条链路，设置面板显示「更新由 Microsoft Store 管理」，不读取更新源、不下载、不执行安装程序。

#### 3.12 儿童
本应用不面向 13 岁以下儿童，也不会有意收集儿童个人信息。若你发现儿童提供了个人信息，请通过下方联系方式告知我们删除。

#### 3.13 数据删除与卸载
设置提供「清空浏览历史 / 书签」「清空站点数据」「清空崩溃记录」「删除档案」「清除密钥」「清除权限」「清除下载记录」等入口。卸载应用后，残留的本机数据目录需手动删除。

#### 3.14 政策变更
本政策随版本更新。重大变更会在项目仓库的发布说明中标注生效日期；继续使用即表示接受更新后的政策。

#### 3.14 联系方式
你可以通过 Microsoft Store 应用页面上的「支持」链接联系我们；若项目仓库设为公开，也可以通过仓库的公开 Issues 页面反馈隐私相关问题。请在消息中注明「隐私」字样，我们会尽快处理数据删除与说明请求。

---

## English (for Microsoft Store)

**Effective: 2026-11-28　|　Last updated: 2026-12-08　|　Revision: MSIX W8**

MiniBrowser is a **local-first** desktop browser. Our baseline: **we do not monetize your browsing, we do not cross-site track you, and we do not upload your browsing history.** Core features work offline and without signing in. This policy explains what data the app handles, when it makes network requests, and how you can turn them off or delete data.

### 1. What we do not do
- No advertising SDK; no sale or sharing of personal data; no profiling based on browsing history.
- No upload of browsing history, page titles, page content, cookies, passwords, tokens, clipboard contents or keystrokes.
- No cross-site tracking. Trackers, analytics pixels, third-party cookies, attribution parameters and fingerprinting are blocked by default.
- No login requirement: browsing, tabs, downloads, content filtering, local search, privacy protection and the AI sidebar all work without an account.
- The **Microsoft Store build never downloads or runs an installer**; updates are managed by the Store.

### 2. Data overview

| Category | Where it lives | Default | Sent out? | Your control |
|---|---|---|---|---|
| Tabs, history, bookmarks, downloads, layout | On device (localStorage / local files) | Always local | **No** | Clear history / bookmarks / downloads |
| Profile registry and snapshots | On-device localStorage | Default profile reuses legacy data | **No** unless you configure sync | Create / rename / delete profiles |
| Identity token | Encrypted in main process (Windows DPAPI) | No token, no sync | **No** | Clear token |
| Anonymous crash events | Local `crash-events.jsonl` | Local recording on, **upload off** | **Only after explicit opt-in and endpoint** | Disable, clear, change endpoint |
| Address-bar suggestions | Memory only | **Offline, zero requests** | Query term only, after you configure a service | Disable / change endpoint |
| Translation text | Local loopback service (127.0.0.1) | **Fully offline** | Only if you configure an external upstream | Switch back to offline, clear key |
| AI sidebar / roundtable context | Session memory + local records | Read-only title, URL and ≤1200 chars of visible text | Only to services you configure | Clear records; CLI adapters disabled in Store build |
| Built-in AI chat | In-memory only (not written to disk, not part of any profile snapshot) | Chat history is cleared when the browser closes; work mode is off by default; page text is read only when "Reference current page" is checked | Only to the model endpoint you configure | Clear conversation, turn off work mode, clear key |
| Downloads and playback cache | Local userData directory | 7 days / 2 GiB auto-eviction | **No** | Clear incomplete copies; delete folder after uninstall |
| Site permissions | On device | Sensitive permissions denied or asked | **No** | Clear per site |
| Website logins (password vault) | On-device `userData/vault/vault.json` (AES-256-GCM, 0600) | Ask every time, and only after you unlock the vault | **No** | Turn off auto-save; reveal/delete individual entries; delete the whole vault |
| Rollout bucket ID | On device | Locally generated install ID | **No** (events carry only a 12-char hash) | Override flags |

### 3. Details

**3.1 Browsing data and local profiles.** Tabs, history, bookmarks, downloads, proxy rules and permission decisions stay on your device. The default profile reuses the legacy storage key, so existing data needs no migration. Profiles are independent local snapshots. All core features work without an account.

**3.2 Accounts and optional cloud sync.** Accounts are an optional enhancement, not an entry gate. Sync is **offline by default (zero requests)** and requires an endpoint you configure. Only bookmarks, settings and shortcuts are synced; **browsing history is deliberately excluded**. Identity tokens are held only by the main process, encrypted with Windows DPAPI (AES-256-GCM elsewhere), with tightened file permissions; the renderer has no API to read them. Deletions use tombstones so removed bookmarks do not reappear.

**3.3 Anonymous crash reporting.** Local recording is always on, **upload is off by default**. Data is sent only if you explicitly opt in **and** provide a valid endpoint. Only https or loopback endpoints are accepted, with short timeouts and small batches. The event allowlist contains app version, platform, process, normalized reason, error class, exit code and anonymous buckets. **No** URLs, titles, stack traces, error messages, file paths, cookies, tokens or user input. At most 200 local events, 10 per hour, deduplicated within 60 seconds; records can be cleared in Settings.

**3.4 Address-bar suggestions.** Offline by default: suggestions come from local history, bookmarks and open tabs with no network request. Enabling it requires your own https/loopback endpoint; the query term is proxied by the main process with bounded item count and response size. The UI CSP is not relaxed.

**3.5 Translation.** Fully offline by default using a built-in dictionary; the local loopback service binds only 127.0.0.1 and requires a token. If you configure an external upstream, page text is sent to **the service you configured**. The connectivity test sends only the fixed phrase "Open settings" and never reads the current page. The key can be cleared at any time.

**3.6 AI sidebar and roundtable.** The context reader is **read-only**: current tab title, URL and up to 1200 characters of visible body text. It never reads input values, cookies or tokens, and degrades to empty context on failure. Local models keep data on your device; if you configure a remote model service, the summary is sent there. The **Microsoft Store build disables external CLI adapters** and can use only a local model service you install yourself (127.0.0.1). Roundtable records can be cleared in the panel.

**Built-in AI chat (chat sidebar).** Chat history lives **only in session memory** and is cleared when the browser closes; it is **not written to disk** and **not included in profile snapshots or cloud sync**. Only when you check "Reference current page" are the current tab's title, URL and up to **6,000 characters** of visible body text sent with that message to **the model endpoint you configured yourself**; otherwise no page content is sent. The endpoint and model name are stored locally in `userData/aichat/config.json`, while the API key is encrypted in a separate vault with Windows DPAPI (AES-256-GCM elsewhere) and shown only in masked form in the UI. Public endpoints must use **https**; loopback endpoints (127.0.0.1 / localhost) may use http. Work mode is off by default; when enabled, the model may call an allowlist of 11 browser actions (no script execution, no desktop control), each shown in the chat stream and stoppable at any time. Plain chat does not require work mode and never operates the page.

**3.7 Downloads, media cache and file access.** Downloads are saved where you choose. The playback cache lives under local userData; cache keys drop URL query and fragment (tokens, expiry and signatures are not stored) and are evicted after **7 days / 2 GiB**. Notepad, File Explorer and the system browser are opened only by your explicit action and only on app-created temporary files.

**3.8 Privacy protection and site permissions.** The default level is **hardened**: trackers and analytics pixels, third-party cookies, cross-site referrers, attribution parameters, DNT, fingerprinting, WebRTC local IP, sensitive permissions, dangerous downloads and cross-site password submissions are handled. You can switch to Standard / Hardened / Lockdown / Custom; Lockdown blocks all third-party resources and cross-site posts, which may break some sites. Site permissions are stored per site and can be cleared.

**3.9 Password vault (website logins).** Available only after you create and unlock a vault. On form submission, the content script reads exactly one username and one password from that form and hands them to the main process for temporary holding. The UI dialog shows only the site and account name — the password never reaches the renderer or any log. It is encrypted with AES-256-GCM under a scrypt-derived key into on-device `userData/vault/vault.json` (0600) only after you choose Save; same site plus same account overwrites rather than duplicates. Choose "Don't save" or leave the prompt for 25 seconds and the candidate is discarded. Password-change forms (multiple password fields), cross-site submissions and sites flagged by the local reputation engine are never captured. Revisiting a site auto-fills only when there is exactly one matching credential and the input is empty; multiple credentials are never guessed — you pick one from the toolbar key icon. Revealing plaintext requires an unlocked vault; the UI masks it by default and hides it again after 30 seconds. Credentials are **never uploaded or synced**; turn off auto-save or delete the vault to stop/remove them.

**3.10 Updates.** The NSIS build reads an update-channel manifest and downloads an installer only after your confirmation. The Store build disables this path entirely: Settings shows "Updates are managed by the Microsoft Store" and never reads an update source, downloads or executes an installer.

**3.11 Children.** The app is not directed at children under 13 and we do not knowingly collect children's personal information. Contact us if you believe a child has provided information.

**3.12 Deletion and uninstall.** Settings provides clear actions for history/bookmarks, site data, crash records, profiles, keys, permissions and downloads. After uninstall, remaining local data folders must be deleted manually.

**3.13 Changes.** This policy is updated with releases; material changes are annotated with an effective date in the repository release notes. Continued use constitutes acceptance.

**3.14 Contact.** Use the Support link on the Microsoft Store listing, or the public Issues page of the project repository if it is made public. Please mark privacy-related messages as "Privacy" so we can prioritize deletion and clarification requests.

---

## 提交前必须替换（W1 阻塞项）

以下占位符**不得**原样提交到 Partner Center；脚本 `npm run store:meta:check` 会锁住此约束：

| 字段 | 填写内容 | 来源 |
|---|---|---|
| **MiniBrowser** | 发布者显示名 | W1 已定（2026-12-10），写入 `appx.publisherDisplayName` |
| **MiniBrowser** | 最终商店显示名 | W1 已定（2026-12-10），写入 `appx.displayName` |
| `{{IDENTITY_NAME}}` / `{{PUBLISHER_ID}}` | Partner Center 分配的身份 | ✅ 已回填：**MiniBrowser.MiniBrowserLite** / **CN=FED36819-3501-4757-AC8F-4EA4991F60D4** |

已回填的两个非身份 URL（不再是占位符）：
- 支持 URL：`https://github.com/TanXiangCHEN/mini-browser/issues`
- 政策 URL：`https://tanxiangchen.github.io/mini-browser/privacy/`

发布步骤零成本备选（2026-11-28 已完成）：仓库已设为 Public → GitHub Settings → Pages → Source 选 `main / docs` → 政策页 `https://tanxiangchen.github.io/mini-browser/privacy/` 匿名 HTTP 200，与本地生成文件一致，`--url` 验收 28/28 通过。剩余阻塞只有 Partner Center 身份字段。

## 官方出处

- 政策 10.5.1（隐私政策要求）：<https://learn.microsoft.com/en-us/windows/apps/publish/store-policies>
- Microsoft Store 提交指南（隐私政策 URL 字段）：<https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/>
