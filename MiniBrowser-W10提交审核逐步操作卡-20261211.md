# MiniBrowser · W10 提交审核逐步操作卡（2026-12-11）

> 用途：你本人在 Partner Center 照着点、照着填。文案均取自仓库 `docs/MSIX-提交元数据.md` 的真实内容，可直接复制粘贴。
> 界面字段名称以 Partner Center 实际显示为准；本卡给出的是每一项该填什么。

---

## 提交前必须先处理的两件事

### A. 准备截图（当前缺，必须补）

仓库 `.screenshots/` 目录**不存在**，`docs/preview/` 里的图只有 961×361 和 433×795，**达不到商店要求的 1366×768 起**。你需要从**已装的 0.1.156** 应用里手动截 3–4 张图，建议：

| 序号 | 画面 | 要求 |
|---|---|---|
| 1（主图） | 浏览器主界面 + 隐私面板 | ≥1366×768 |
| 2 | 设置面板（确认无 CLI 入口） | ≥1366×768 |
| 3 | 深色主题 | ≥1366×768 |
| 4（可选） | 窄窗口 / 标签组布局 | 越高越好 |

**截图红线（W6/W4）**：图中不得出现「命令行智能体」配置入口、6 个圆桌预设（商店版应为 5 个）、「检查更新 / 立即更新 / 更新源」控件（应显示「由 Microsoft Store 管理」）、调试面板、本机绝对路径与个人信息。

#### 截图合规自检（上传前逐张过一遍）

首批实拍（2026-12-11 三张 1920×1221）尺寸达标，但内容未过检。根因与修法如下，重截后按此清单逐项打勾：

| ✓ | 检查项 | 为什么 / 怎么改 |
|---|---|---|
| [ ] | 分辨率 ≥ 1366×768 | 实测 1920×1221 达标；保持原尺寸即可 |
| [ ] | **隐私防护处于「开启」态** | 首批图显示「隐私防护 已关闭」——隐私是本产品核心卖点，关闭态自相矛盾。截之前把总开关打开（若做 GitHub 登录实验关过，务必开回来） |
| [ ] | 统计已清零、无真实使用痕迹 | 首批图暴露「累计拦截 437900 次 / Referer 裁剪 76939」，以及「历史 106 / 下载 8 / 密码 1 条 / 项目群 2 / 创建于 2026-12-11」。点隐私面板「统计清零」，并用干净档案或清理后的状态再截 |
| [ ] | 至少一张展示"产品实际在做什么" | 首批三张全是起始页+面板。补 1 张真实浏览网页 / 搜索结果 / AI 回答的实拍，评审更认这个 |
| [ ] | 底部 HUD 读数干净 | HUD（标签/快捷/历史/WINDOW 01）是正式 UI、非调试面板，可保留；但"历史 106"等真实读数应清到干净状态再截 |
| [ ] | 无 CLI 入口 / 6 圆桌预设 / 更新控件 | 商店版隐藏 CLI 入口、更新显示「由 Microsoft Store 管理」；首批图未见这些，重截时复查 |
| [ ] | 无本机绝对路径与个人信息 | 地址栏不要留 `file:///`、本机用户名路径；档案/设置里别带真实姓名、邮箱、手机号 |

**重截顺序建议**：① 主界面（打开一个真实网页）→ ② 隐私面板（**开启态**、统计已清零）→ ③ 档案面板（干净数据）→ ④ 深色主题 / 标签布局（可选）。存到 `D:\hhhhhhhhh\.screenshots\`，按主图在前的顺序上传。

> 底部 HUD 性质备注：源码 `app.js` 注释明确「只显示本机真实读数」，`aria-label="运行状态"`，属正式设计而非调试面板，合规上可保留；只需把读数清干净。

### B. 确认隐私政策页能匿名打开（当前从本会话网络不可达）

- 政策 URL：`https://tanxiangchen.github.io/mini-browser/privacy/`
- 仓库里文件在（`docs/privacy/index.html` 已提交，GitHub API 返回 200），但本会话用直连和代理都返回 `000`（超时）。这可能是本机网络问题，也可能是 Pages 未启用。
- **你自己用浏览器无痕窗口打开一次**，确认能看到政策正文。打不开就去仓库 Settings → Pages 确认 Source 为 `main` / `docs` 或 `/root`，并把这页发布出去。审核时这个链接打不开会直接被拒。

---

## Step 1 · 进入提交

1. 登录 <https://partner.microsoft.com> → **Apps and games**
2. 找到 `Mini Browser Lite`（Store ID `9N540GXQNR`）→ 点进去
3. 左侧/顶部点 **Start a new submission**（或 `Submit your product`）
4. 填 **Submission name**（内部备注，不对外）：如 `0.1.157 首次提交`

## Step 2 · Packages（上传安装包）

1. 进入 **Packages** 页
2. 上传：`D:\hhhhhhhhh\release\store\0.1.157\MiniBrowser-0.1.157-Store.appx`（195.6 MB，**未签名包直接传**，微软认证时会重签）
3. 系统解析后会显示包的身份，**核对三项**是否与下面一致（不一致说明传错包，停下）：
   - Package/Identity/Name = `MiniBrowser.MiniBrowserLite`
   - Publisher = `CN=FED36819-3501-4757-AC8F-4EA4991F60D4`
   - Version = `0.1.157.0`

## Step 3 · Pricing and availability

- **Pricing** → Free
- **Availability** → 上架地区全选或按需；勾选「Make this product publicly available after certification」

## Step 4 · Store listings（名称、描述、截图、链接）

选择中文（简体中文）和 English 两个语言分别填：

**显示名称**：`Mini Browser Lite`（预留名，通常已自动带出，勿改成别的）

**简短描述**（≤200 字符，复制）：

> 中文：本机优先的迷你浏览器：地址栏本地检索与意图识别、标签组、去广告、隐私防护、下载管理、AI 侧栏与本地圆桌。默认离线、无需登录，更新由 Microsoft Store 管理。

> English: Local-first mini browser: local address-bar search, tab groups, ad blocking, downloads, AI sidebar and local roundtable. Offline by default, no sign-in. Updates via Microsoft Store.

**完整描述**（⚠️ 必须以外部依赖披露段开头，顺序勿改——这是过审关键点）：

中文完整描述见 `docs/MSIX-提交元数据.md` 第 48–64 行；英文见第 66–82 行。两段的**第一句**都是"本应用可独立完成浏览……无需安装额外软件。可选功能说明：①……④所有更新由 Microsoft Store 管理，本应用不下载或执行安装程序。"/"This app performs all core browsing... without additional software. Optional features: ... (4) All updates are managed by the Microsoft Store..."。**不要删这段，也不要把它挪到后面。**

**截图**：上传 Step 0 准备的 3–4 张（主图放第一张）。

**关键词**：`browser`, `local-first`, `privacy`, `offline search`, `tabs`, `AI`

**隐私政策 URL**：`https://tanxiangchen.github.io/mini-browser/privacy/`

**支持 URL**：`https://github.com/TanXiangCHEN/mini-browser/issues`

**发布说明（Release notes）**：
- 中文：本地优先浏览器；默认离线，隐私防护强化；更新由 Microsoft Store 管理。
- English: Local-first browser, offline by default, hardened privacy. Updates managed by Microsoft Store.

## Step 5 · Age rating（年龄分级问卷）

进入 IARC 问卷，按下面答（详见元数据文档第 6 节）：

| 题目 | 答 |
|---|---|
| 暴力 / 血腥 | No |
| 裸露 / 性内容 | No |
| 粗俗语言 | No |
| 赌博 / 彩票 | No |
| 烟酒 / 毒品 | No |
| 在线交互 / 用户生成内容 | **Yes（有限）**——用户可访问任意网站、AI 可输入自定义提示词；无聊天房 |
| 可购买数字商品 | No |
| 广告 | No |
| 数据收集 | **Yes（有限）**——崩溃上报需显式同意；可选同步/建议/翻译/AI 均需用户配置端点 |
| 建议分级 | 12+ / Teen；若没有 12+ 档，选最低的非儿童档 |

## Step 6 · App capabilities（能力声明）

只声明两项，**其余全部 No**（详见元数据文档第 4 节）：

- `runFullTrust` → **Yes**，用途说明粘贴下面这段：
  > 本应用是基于 Chromium 的完整桌面浏览器（Electron 45 / Chromium 156），运行模型为 mediumIL 桌面应用，需要 `runFullTrust` 才能创建原生内容视图、管理多窗口与标签、访问系统 DPAPI 加密存储、读写自身的 userData 目录（书签、历史、崩溃队列、缓存）以及把用户下载的文件写到用户选择的路径。所有文件访问都限于应用自身数据目录或用户通过系统对话框明确选择的路径；本应用不申请 broadFileSystemAccess，不扫描用户文档，不修改系统设置。`setAsDefaultProtocolClient` 在商店版已跳过，自定义协议由 AppX manifest 的 `windows.protocol` 扩展声明。

- **Internet access** → Yes（加载用户访问的网页；可选联网功能均由用户主动配置）

**明确选 No / 不申请**：`broadFileSystemAccess`、Documents/Pictures/Videos 库、Webcam/Microphone/Location、后台任务/开机自启、外部 CLI 智能体。

**引擎版本说明（政策 10.2.1，若问卷有此栏）**：Chromium 156（随 Electron 45.3.2）；按 Electron 大版本升级节奏维护，落后不超过 2 个大版本。

## Step 7 · 测试账号 / 提交前自检

- **Sign-in required** → 选 **No sign-in required**（应用无需登录，核心功能全部匿名可用；不提供测试账号）
- 最低系统要求（若问）：Windows 10 版本 1809（build 17763）或更高，x64
- 提交前最后确认：截图合规（Step 0 红线）、完整描述以披露段开头、政策页能打开、隐私政策 URL 与支持 URL 已填

## Step 8 · Submit

点 **Submit to the Store**。审核一般 1–3 工作日。反馈按需整改。

---

## 提交后验收

- 上架后，商店版「检查更新」入口显示「由 Microsoft Store 管理」
- 商店版运行时无 CLI 入口、自检 PASS（这些已由 `msix:check:built` 静态验证过）

## 边界（如实说明）

- 本卡的步骤基于仓库真实字段文案整理；**Partner Center 的具体界面布局我无法看到**，字段名称以实际页面为准，遇到对不上的把那一屏截图发我，我帮你定位。
- 提交动作由你本人完成；助手侧已完成的是：身份回填、AppX 重打、manifest 核对、静态门禁。
- 截图素材缺失、政策页当前不可达是**提交前真实存在的两个缺口**，必须先解决，否则大概率被拒。
