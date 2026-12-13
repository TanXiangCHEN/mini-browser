# Microsoft Store · W8 提交元数据（Partner Center 可直接粘贴）

> 整理时间：2026-11-28。依据仓库实读 + W1–W7 实测结论。
> 与 `docs/MSIX-隐私政策.md`、`docs/MSIX-外部依赖披露.md` 配套使用。
> **W1 身份字段状态（2026-12-10 更新）**：四项身份已全部回填真实值（显示名 / 发布者显示名自定，Identity name / Publisher ID 由 Partner Center 分配）。`{{...}}` 仅为字段标签保留，真实值见状态列。
> 支持 URL 与隐私政策 URL 已于 2026-11-28 回填并通过匿名实测（W1 第 3 节，政策页 HTTP 200，验收 28/28）。

---

## 1. 身份与上架字段

| 字段 | 当前值 | 状态 / 提交前动作 |
|---|---|---|
| 显示名称 | **Mini Browser Lite** | ✅ Partner Center 实际预留的产品名（候选 2），已写入 `appx.displayName` |
| Publisher display name | **MiniBrowser** | ✅ 已定（与品牌一致），已写入 `appx.publisherDisplayName` |
| Identity name | `{{IDENTITY_NAME}}` | ✅ 已回填：**MiniBrowser.MiniBrowserLite** |
| Publisher ID | `{{PUBLISHER_ID}}` | ✅ 已回填：**CN=FED36819-3501-4757-AC8F-4EA4991F60D4** |
| 支持 URL | `https://github.com/TanXiangCHEN/mini-browser/issues` | ✅ 已回填；仓库公开后已匿名实测 |
| 隐私政策 URL | `https://tanxiangchen.github.io/mini-browser/privacy/` | ✅ 已回填；Pages 发布后已匿名实测 28/28 |
| 类别 | 主类 `Productivity`，副类 `Utilities + tools`（可选） | 当前微软类目表无 Browsers；浏览器归 Productivity，勿选游戏 |
| 定价 | Free | 个人开发者账号免费 |

> **身份已就绪**：`identityName` / `publisher` 已用真实身份回填（2026-12-10），可用 `npm run build:store` 重打 AppX 提交。`displayName`（Mini Browser Lite）/ `publisherDisplayName`（MiniBrowser）已对齐实际预留信息，无需再动。
>
> ```
> npm run store:identity -- --publisher-id "CN=你的PublisherID" --identity-name "xxxxx.xxxxx" --reserved-date YYYY-MM-DD
> ```
> 该命令会替换配置与两份文档中的四个字段、重生成公开政策页、并跑门禁核对（脚本见 `scripts/fill-store-identity.mjs`）。

---

## 2. 商店描述（短）

**中文（≤200 字符）**

> 本机优先的迷你浏览器：地址栏本地检索与意图识别、标签组、去广告、隐私防护、下载管理、AI 侧栏与本地圆桌。默认离线、无需登录，更新由 Microsoft Store 管理。

**English (≤200 chars)**

> Local-first mini browser: local address-bar search, tab groups, ad blocking, downloads, AI sidebar and local roundtable. Offline by default, no sign-in. Updates via Microsoft Store.

---

## 3. 商店描述（完整，开头含政策 10.2.4 外部依赖披露）

> **重要**：下方第一段的披露文字必须放在描述**最开头**（W6 已核实，不要删改顺序）。

**中文**

> 本应用可独立完成浏览、标签管理、下载、广告过滤与本地数据管理，无需安装额外软件。可选功能说明：①「AI 圆桌」与「内置 AI 对话」可连接您自行配置的 OpenAI 兼容端点（公网仅 https）或本机模型服务（Ollama，127.0.0.1）；Microsoft Store 版本不提供外部命令行智能体接入。内置 AI 对话的聊天记录只保存在内存，关闭浏览器即清空。②媒体解析仅在您机器上已装有 ffmpeg 时自动启用，缺失时自动降级。③记事本、文件管理器与系统浏览器调用使用 Windows 自带组件，且均由您主动触发。④所有更新由 Microsoft Store 管理，本应用不下载或执行安装程序。
>
> MiniBrowser 是本机优先的桌面浏览器。地址栏在本地历史、书签与意图识别之上工作，默认不发网络请求；需要联网建议时必须由您自行配置服务地址。
>
> 主要功能：
> • 标签页与标签组、垂直标签布局、会话恢复
> • 本地检索内核：离线历史 / 书签 / 网页正文召回与意图识别
> • 去广告、站点信誉与三档隐私防护（标准 / 强化 / 隔离）
> • 下载管理与断点续传、媒体播放缓存
> • AI 常驻侧栏：只读当前页标题、网址与正文摘要，可切换本地模型
> • 内置 AI 对话：可引用当前页提问；工作模式可由 AI 操作浏览器，默认关闭、随时可停，聊天记录不落盘
> • AI 圆桌：多模型并行讨论，记录本地保存
> • 可选账号档案：本机快照，云同步默认关闭且需您配置端点
>
> 隐私承诺：不投放广告 SDK，不出售数据，不上传浏览历史；崩溃上报默认只在本机留痕，外发需显式同意并配置端点。隐私政策见应用页面链接。

**English (for Partner Center)**

> This app performs all core browsing, tab management, downloads, content filtering and local data management without additional software. Optional features: (1) the AI roundtable and the built-in AI chat can connect to an OpenAI-compatible endpoint you configure yourself (https required for public hosts) or a local model service you install yourself (Ollama, 127.0.0.1); the Microsoft Store build does not launch external CLI agents. Built-in AI chat history stays in memory and is cleared when the browser closes. (2) Media parsing is automatically enabled only if FFmpeg is already installed on your device, and gracefully degrades otherwise. (3) Notepad, File Explorer and the default browser are Windows built-in components, invoked only by your explicit action. (4) All updates are managed by the Microsoft Store; the app never downloads or executes an installer.
>
> MiniBrowser is a local-first desktop browser. Its address bar works on local history, bookmarks and intent recognition, with no network request by default; online suggestions require a service endpoint you configure yourself.
>
> Features:
> • Tabs, tab groups, vertical tab layout and session restore
> • Local search engine: offline history, bookmarks and page-body recall with intent detection
> • Content filtering, site reputation and three privacy levels (Standard / Hardened / Lockdown)
> • Download manager with resume, and local playback cache
> • Persistent AI sidebar: read-only page title, URL and text summary, with optional local model
> • Built-in AI chat: ask questions about the current page; optional work mode lets the AI operate the browser (off by default, stoppable), with no chat history written to disk
> • AI roundtable: parallel multi-model discussion with locally stored records
> • Optional profiles: local snapshots; cloud sync is off by default and requires your endpoint
>
> Privacy: no ad SDK, no data sale, no upload of browsing history. Crash reporting records locally by default; sending requires explicit consent and an endpoint. See the privacy policy link on this listing.

---

## 4. 功能声明（Capabilities & declarations）

| 声明项 | 是否声明 | 用途说明（可直接填 Partner Center） |
|---|---|---|
| `runFullTrust` | **是（唯一必需）** | 见下方第 5 节完整说明 |
| Internet access | 是 | 加载用户访问的网页；可选的联网建议 / 翻译上游 / 云同步 / AI 服务均由用户主动配置 |
| broadFileSystemAccess | **否** | 不申请。下载与缓存仅落在本机 userData 或用户明确选择的路径 |
| Documents / Pictures / Videos library | 否 | 不申请库范围访问；通过系统文件对话框按次授权 |
| Webcam / Microphone / Location | 否 | 应用代码对这些敏感权限默认拒绝或逐次询问，不声明常驻能力 |
| Background tasks / 开机自启 | 否 | 无常驻后台任务 |
| 外部 CLI 智能体 | 否（商店版禁用） | W6 三层禁用，见披露文档 |

---

## 5. `runFullTrust` 用途说明（可直接粘贴）

**中文**

> 本应用是基于 Chromium 的完整桌面浏览器（Electron 45 / Chromium 156），运行模型为 mediumIL 桌面应用，需要 `runFullTrust` 才能创建原生内容视图、管理多窗口与标签、访问系统 DPAPI 加密存储、读写自身的 userData 目录（书签、历史、崩溃队列、缓存）以及把用户下载的文件写到用户选择的路径。所有文件访问都限于应用自身数据目录或用户通过系统对话框明确选择的路径；本应用不申请 broadFileSystemAccess，不扫描用户文档，不修改系统设置。`setAsDefaultProtocolClient` 在商店版已跳过，自定义协议由 AppX manifest 的 `windows.protocol` 扩展声明。

**English**

> This app is a full Chromium-based desktop browser (Electron 45 / Chromium 156). As a mediumIL desktop application it requires `runFullTrust` to create native content views, manage multiple windows and tabs, access Windows DPAPI-protected storage, read/write its own userData directory (bookmarks, history, crash queue, cache), and save downloaded files to a path the user explicitly chooses. All file access is limited to the app's own data directory or paths selected by the user via system dialogs. The app does not request broadFileSystemAccess, does not scan user documents, and does not modify system settings. Protocol registration is declared through the AppX `windows.protocol` extension instead of `setAsDefaultProtocolClient` in the Store build.

---

## 6. 年龄分级问卷（建议答案）

> 以下按 Partner Center 常见 IARC 问题逐项给出**建议答案**；以实际问卷字段为准。审核重点是「是否含成人内容 / 赌博 / 暴力 / 用户生成内容」。

| 问卷主题 | 建议答案 | 依据 |
|---|---|---|
| 暴力 / 血腥 | No | 应用不含游戏或暴力内容；仅拦截危险下载 |
| 裸露 / 性内容 | No | 应用自身不提供此类内容 |
| 粗俗语言 | No | 界面文案与内置词典无粗俗语言 |
| 赌博 / 彩票 | No | 无赌博功能 |
| 烟酒 / 毒品 | No | 无相关内容 |
| 在线交互 / 用户生成内容 | **Yes（有限）** | 用户可访问任意网站（浏览器固有），AI 圆桌可输入自定义提示词；建议如实选「有用户生成内容 / 无聊天房」 |
| 可购买数字商品 | No | 应用内无支付；订阅/付费未实现 |
| 广告 | No | 无广告 SDK，且默认拦截广告 |
| 数据收集 | Yes（有限） | 崩溃上报需用户显式同意；可选同步 / 建议 / 翻译 / 内置 AI 对话均需用户配置端点 |
| 建议分级 | **12+ / Teen**（保守） | 因可浏览任意网站 + 用户生成提示词；若Partner Center 无 12+ 档，选最低的非儿童档 |

> 若问卷允许「工具 / 生产力」豁免路径，可据实选择，但仍须如实回答「访问互联网」与「用户生成内容」两项。

---

## 7. 截图清单（提交素材）

现有可直接复用的截图（位于 `.screenshots/`）：

| 文件 | 尺寸 | 用途建议 |
|---|---|---|
| `01-隐私面板-开启态.jpg` | 1920×1198 | 主图：浏览器主界面 + 隐私面板 |
| `02-真实网页浏览.png` | 3112×1968 | 功能图：真实网页浏览 |
| `03-AI模式起始页.jpg` | 1920×1218 | 功能图：AI 模式起始页 |

> 以上为 `.screenshots/` 中当前真实存在的 3 张素材（12-11 生成）。旧命名 p3-hero / p3-panel / p2-after 已废弃——它们从未入库（`.screenshots/` 被 gitignore），本地亦不存在。若商店需要补足第 4 张截图，须新增真实截图并同步本表，不要虚列文件名。

提交前自查：
- [ ] 截图**不含**「命令行智能体」配置入口与 6 个圆桌预设（W6 要求：商店版应为 5 个）。
- [ ] 截图**不含**「检查更新 / 立即更新 / 更新源」控件（W4 要求：应显示「由 Microsoft Store 管理」）。
- [ ] 截图无第三方占位图、无调试面板、无本机绝对路径与个人信息。
- [ ] 至少 1 张 1366×768 或更高分辨率。

---

## 8. 其他提交字段

| 字段 | 建议值 |
|---|---|
| 关键词 | `browser`, `local-first`, `privacy`, `offline search`, `tabs`, `AI` |
| 发布说明（中） | 本地优先浏览器；默认离线，隐私防护强化；更新由 Microsoft Store 管理。 |
| 发布说明（英） | Local-first browser, offline by default, hardened privacy. Updates managed by Microsoft Store. |
| 最低系统要求 | Windows 10 版本 1809（build 17763）或更高；x64 |
| 测试账号 | **无**——应用无需登录，全部核心功能可匿名使用；审核时选择「No sign-in required」 |
| 外部依赖披露 | 见 `docs/MSIX-外部依赖披露.md`，已放在描述开头 |
| 隐私政策 URL | 见第 1 节，发布 `docs/privacy/index.html` 后回填 |
| 引擎版本说明（政策 10.2.1） | Chromium 156（随 Electron 45.3.2）；按 Electron 大版本升级节奏维护，落后不超过 2 个大版本 |

---

## 9. 提交前总检查清单

- [x] W1-a：显示名 Mini Browser Lite / 发布者显示名 MiniBrowser 已定（2026-12-10）。
- [x] W1-b：开发者账号实名通过；名称 `Mini Browser Lite` 预留成功（Store ID `9N540GXQNR`）；`npm run store:identity` 已回填 Identity name / Publisher ID（2026-12-10）。
- [ ] `electron-builder.store.yml` 身份字段已为 Partner Center 分配值；待 `npm run build:store` **重新构建并重签** `.appx`。
- [ ] `docs/privacy/index.html` 已发布到公开 https URL，浏览器可匿名打开（无登录墙）。
- [ ] 隐私政策 URL 与支持 URL 在 Partner Center 填写正确。
- [ ] 描述开头含外部依赖披露段（第 3 节），商店版截图与描述一致。
- [ ] 年龄分级问卷按第 6 节填写；`runFullTrust` 说明按第 5 节填写。
- [ ] `npm run store:meta:check` 全绿；`npm run verify:all:fast` 全绿。
- [ ] 真机：商店包安装 → 设置面板显示「更新由 Microsoft Store 管理」→ 无 CLI 入口 → 自检 PASS。
