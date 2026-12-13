# MiniBrowser · W10 提交审核逐步操作卡（2026-12-11）

> 用途：你本人在 Partner Center 照着点、照着填。文案均取自仓库 `docs/MSIX-提交元数据.md` 的真实内容，可直接复制粘贴。
> 界面字段名称以 Partner Center 实际显示为准；本卡给出的是每一项该填什么。

---

## 提交前必须先处理的两件事

### A. 准备截图（✅ 已就绪，2026-12-11 三张全部通过自检）

截图已存入 `D:\hhhhhhhhh\.screenshots\`（gitignored，本地提交素材），按上传顺序：

| 顺序 | 文件 | 画面 | 尺寸 |
|---|---|---|---|
| 1（主图） | `01-隐私面板-开启态.jpg` | 起始页 + 隐私防护**开启态**、统计已清零 | 1920×1198 |
| 2 | `02-真实网页浏览.png` | 豆瓣首页真实浏览（无登录态痕迹） | 3112×1968 |
| 3 | `03-AI模式起始页.jpg` | 「问网页，也问本机」AI 起始页 | 1920×1218 |

首批未过检的图已归档到 `_archive/screenshots-20261211/`（零删除）。旧 `docs/preview/` 图不达标的问题已解决。

**截图红线（W6/W4）**：图中不得出现「命令行智能体」配置入口、6 个圆桌预设（商店版应为 5 个）、「检查更新 / 立即更新 / 更新源」控件（应显示「由 Microsoft Store 管理」）、调试面板、本机绝对路径与个人信息。

#### 截图合规自检（最终三张，全部通过）

| ✓ | 检查项 | 最终状态 |
|---|---|---|
| [x] | 分辨率 ≥ 1366×768 | 三张 1920×1198 / 3112×1968 / 1920×1218，全部达标 |
| [x] | 隐私防护处于「开启」态 | 图1 总开关开启、强化档（首批"已关闭"已修） |
| [x] | 统计已清零、无真实使用痕迹 | 图1「累计拦截 0 次」；HUD 历史读数已清（首批 106 已修） |
| [x] | 至少一张展示"产品实际在做什么" | 图2 豆瓣真实网页；图3 AI 起始页 |
| [x] | 底部 HUD 读数干净 | 标签/快捷/历史为干净态；HUD 是正式 UI 非调试面板 |
| [x] | 无 CLI 入口 / 6 圆桌预设 / 更新控件 | 三张复查均未见 |
| [x] | 无本机绝对路径与个人信息 | 图2 已换成无登录态的中性页面（原 B 站图含头像/昵称，已归档） |

> 底部 HUD 性质备注：源码 `app.js` 注释明确「只显示本机真实读数」，`aria-label="运行状态"`，属正式设计而非调试面板，合规上可保留。

### B. 确认隐私政策页能匿名打开（✅ 已确认，2026-12-11 无痕实测通过）

- 政策 URL：`https://tanxiangchen.github.io/mini-browser/privacy/`
- 2026-12-11 用户用 Chrome **无痕模式**打开，正文可见（中文版，生效日期 2026-11-28、版本 MSIX W8，数据清单表格完整）。审核时此链接可正常打开。
- 备注：助手侧网络直连/代理测到 `000`（超时），属本会话网络限制，与页面本身无关；以用户无痕实测为准。

---

## Step 1 · 进入提交

1. 登录 <https://partner.microsoft.com> → **Apps and games**
2. 找到 `Mini Browser Lite`（Store ID `9N540GXQNR`）→ 点进去
3. 左侧/顶部点 **Start a new submission**（或 `Submit your product`）
4. **Submission name 不需要单独填写**：新版提交页不再显示这个独立字段；左侧是 `Submission 1` + 各步骤菜单，直接从 `Pricing and availability` 开始即可。

## Step 2 · Packages（上传安装包）

1. 进入 **Packages** 页
2. 上传：`D:\hhhhhhhhh\release\store\0.1.157\MiniBrowser-0.1.157-Store.appx`（195.6 MB，**未签名包直接传**，微软认证时会重签）
3. **Device family availability**：勾上 **Windows 10/11 Desktop**；Mobile / Xbox / Team / Holographic / Mixed Reality 都不勾；`Let Microsoft decide whether to make this app available on any future device families` 保持勾选。  
   ⚠️ 页面明确写了：Desktop 不勾，新客户在桌面设备上**无法获取**这个应用（老用户仍可更新）。所以必须勾。
4. 系统解析后会显示包的身份，**核对三项**是否与下面一致（不一致说明传错包，停下）：
   - Package/Identity/Name = `MiniBrowser.MiniBrowserLite`
   - Publisher = `CN=FED36819-3501-4757-AC8F-4EA4991F60D4`
   - Version = `0.1.157.0`
5. 实测上传后会看到黄色警告 `Package acceptance validation warning: The following restricted capabilities require approval before you can use them in your app: runFullTrust.` 这是**预期警告，不是失败**。点包下方 `Show details` 实测只展示 Languages（`zh-cn` / `en-us`）、Capabilities、File size，**没有输入框**；直接点左下角 **Save**，然后到 `Submission Options` 的 certification notes 里粘贴 Step 6 的 `runFullTrust` 用途说明。不写清楚可能被认证打回。

## Step 3 · Pricing and availability

> 当前提交页实测（2026-12-11）：这一页顶部可能有两条红字 `No PriceSchedule created for purchasable product.` / `You must configure a price for this product.`；**免费应用不必创建付费 PriceSchedule**，按下面把 `Retail price` 设为 `0` 后这两条会消失。不要去点购买计划相关入口。

按当前真实页面从上到下填：

1. **Markets** 保持 `All worldwide markets`（推荐）；`Make my product available in any future market at the base price and general availability date.` 保持勾选。
2. **Visibility** → 保持 **Public audience**（截图已选）。
3. 确认选中 **Make this product available and discoverable in the Microsoft Store**；下面两个“仅供已有用户下载 / 不可发现”的选项不要选。
4. **Schedule → Base schedule** 保持默认：`Release = as soon as possible`、`Stop acquisition = never`；不要点 `Customize for specific markets`。
5. **Pricing** → 默认市场组（如 `Default - 240 markets`）面板里的 **Current**：
   - **Base price → Currency**：选一个基准市场货币即可，实测截图用 `CNY - China`；这个下拉是**计价基准**，不是付费开关，本来就是一长串市场货币对
   - **Retail price**：填 `¥ 0`（实测截图已填好）。**0 元就是免费**，不需要再找 `Free` 选项
   - **Schedule price change(s)** 不勾
   - **Free trial** 不设置（保持 `Show options` 收起）
6. 保存后回到本页顶部，确认两条红色价格错误消失。若底部还有 `Make this product publicly available after certification / publicly available once certified` 一类选项，也勾上。
7. 点底部 **Save**。若出现 `Save and continue / Next` 再继续；也可直接从左菜单进 `Properties`。

> 不填付费价格、不创建付费 PriceSchedule；本产品没有内购、订阅或付费下载。

## Step 3b · Properties（属性页）

按当前截图逐项填：

| 字段 | 值 |
|---|---|
| `Pick a category`（主类） | **Productivity**（微软当前类目表没有 Browsers，浏览器归 Productivity） |
| 主类旁的子类别下拉 | `Productivity` 无子类别，会灰掉/`Pick a subcategory`，保持默认即可 |
| `Pick a secondary category (optional)` | **Utilities + tools**（可选，建议填；也可留空） |
| `Does this product access, collect, or transmit personal information...` | **Yes**（可选崩溃上报 / 同步 / AI 等） |
| 选 Yes 后出现的隐私政策 URL | `https://tanxiangchen.github.io/mini-browser/privacy/` |
| `Website` | `https://github.com/TanXiangCHEN/mini-browser` |
| `Support contact info` | `https://github.com/TanXiangCHEN/mini-browser/issues` |
| 电话 / 地址 / 城市 / 邮编 / 州省 / 国家 | 留空 |
| `Display mode` | **PC 和 HoloLens 都不勾**——这里的 `PC` 指 Windows Mixed Reality 沉浸式头显 PC，不是普通 2D 桌面；浏览器是普通 2D 应用 |
| `Supported tilt PC ranges` | 保持 **Standard**（截图已选） |

> 隐私声明那一行务必确认是 **Yes / my product uses personal information**。若截图里显示的是 `No...`，请改选 Yes；下面的 `Provide privacy policy URL` 和政策 URL 保持填好即可。选 No 与政策 URL 并存会前后矛盾，认证时可能被要求说明。

> `Display mode` 若误勾了 `PC`，会立刻出现红错 `You must select either Minimum hardware or Recommended hardware for Windows Mixed Reality immersive headset...`，并多出 `Boundary setup`。**把 PC 取消勾选即可**，不需要去填头显硬件。

### Product declarations（截图页）

| 声明项 | 勾不勾 |
|---|---|
| `This product allows users to make purchases, but does not use the Microsoft Store commerce system` | **不勾**（无内购） |
| `This product has been tested to meet accessibility guidelines` | **不勾**（未做完整无障碍认证） |
| `Customers can install this product to alternate drives or removable storage` | 默认已勾，可保留 |
| `Windows can include this product's data in automatic backups to OneDrive` | 默认已勾，可保留（若你不想让应用数据进入 OneDrive 自动备份，也可取消） |
| `Customers can use Windows 10/11 features to record and broadcast clips of this game` | **必须取消**——这是游戏类目专用，我们是 Productivity |
| `This product supports pen and ink input` | **不勾**（不支持手写笔） |
| `This product incorporates generative AI features` | **勾上**——商店版有 AI 侧栏/圆桌；若商店版实际禁用了 AI 才不勾 |

> 你截图里第 6 行 `record and broadcast clips of this game` 被默认勾上了，务必取消。

### System requirements（截图页）

`Touch screen` / `Keyboard` / `Mouse` / `Camera` 等 Minimum / Recommended 全部**留空不勾**；本产品无特殊硬件要求。最低系统要求（Windows 10 1809 / x64）如另有其它字段再填。

## Step 4 · Store listings（名称、描述、截图、链接）

进入 `Store listings` 先看到 **Manage Store listing languages**：包里已带 `Chinese (China)` 和 `English (United States)`，两项都保留，别点 `Remove`，也不用 `Manage additional languages`。逐个点语言链接进入填写详情，填完回到这里状态会从 Incomplete 变 Complete。

选择中文（简体中文）和 English 两个语言分别填：

> 当前新版 listing 顶部 `Description` 是完整描述，`What's new in this version` 是发布说明；原来的「简短描述」在页面底部 **Supplemental fields → Short description**（实测填好 93 字），并不是没有。`Product features` 仍是可选。

**显示名称**：`Mini Browser Lite`（预留名，通常已自动带出，勿改成别的）

**简短描述**（≤200 字符，复制）：

> 中文：本机优先的迷你浏览器：地址栏本地检索与意图识别、标签组、去广告、隐私防护、下载管理、AI 侧栏与本地圆桌。默认离线、无需登录，更新由 Microsoft Store 管理。

> English: Local-first mini browser: local address-bar search, tab groups, ad blocking, downloads, AI sidebar and local roundtable. Offline by default, no sign-in. Updates via Microsoft Store.

**完整描述**（⚠️ 必须以外部依赖披露段开头，顺序勿改——这是过审关键点）：

中文完整描述见 `docs/MSIX-提交元数据.md` 第 48–64 行；英文见第 66–82 行。两段的**第一句**都是"本应用可独立完成浏览……无需安装额外软件。可选功能说明：①……④所有更新由 Microsoft Store 管理，本应用不下载或执行安装程序。"/"This app performs all core browsing... without additional software. Optional features: ... (4) All updates are managed by the Microsoft Store..."。**不要删这段，也不要把它挪到后面。**

**截图**：上传 A 段 `.screenshots/` 三张，按 `01-隐私面板-开启态.jpg` → `02-真实网页浏览.png` → `03-AI模式起始页.jpg` 顺序（主图放第一张，已全部通过自检）。

> Store listing 页常见红字 `At least one screenshot is required.`：这是截图没传，滚到 **Screenshots** 区上传上面三张即可。上传成功后显示 `Desktop (3)`；缩略图顺序应为「隐私面板 / 豆瓣网页 / AI 起始页」。`Add image caption` 可选，跳过。`Product features` 可选；若要填，可逐条加：本机优先浏览 / 地址栏本地检索 / 标签组与垂直标签 / 去广告与三档隐私防护 / 下载管理与断点续传 / AI 侧栏与本地圆桌 / 默认离线无需登录 / 更新由 Microsoft Store 管理。`Store logos` / `Store display images` 已由包内图标提供，桌面应用可不另传（仅 Xbox 展示才要求）；`Trailers and additional assets` 全部跳过。

**关键词**：在 `Additional information → Keywords` 里**逐个输入并回车**，不是一次性粘贴逗号串：

- `browser`
- `local-first`
- `privacy`
- `offline search`
- `tabs`
- `AI`

（最多 7 个，已用 6 个；`Short title` / `Voice title` / `Copyright and trademark info` / `Additional license terms` / `Developed by` 都可留空，或 `Developed by` 填 `MiniBrowser`。）

**隐私政策 URL**：`https://tanxiangchen.github.io/mini-browser/privacy/`

**支持 URL**：`https://github.com/TanXiangCHEN/mini-browser/issues`

> 实测新版 Store listing 页可能不再出现这两个 URL 字段；它们已在 **Properties → Support info** 填过，不必重复找。若页面确实有同名输入框，再按上面填一遍即可。

**发布说明（Release notes）**：
- 中文：本地优先浏览器；默认离线，隐私防护强化；更新由 Microsoft Store 管理。
- English: Local-first browser, offline by default, hardened privacy. Updates managed by Microsoft Store.

## Step 5 · Age rating（年龄分级问卷）

当前提交页会提示 `IARC has recently updated the age ratings questionnaire...`（你截图里已出现）。**即使之前填过，也要重新进入 Age ratings 页**，把新增/标红项按下面答案逐项核对并保存。

进入 Age ratings 后先选：

- 顶部保持 **I'm ready to complete the international Age Rating Coalition (IARC) questionnaire.**（截图已选）
- `App Type` → 选 **All Other App Types**（浏览器是工具类，不是 Game / Social or Communication）
- `Will this product use ratings obtained directly from a rating board...` → **No**

点 **Save draft** 进入正式问卷，再按下面答（详见元数据文档第 6 节）：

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

### 当前 IARC 页面可见问题的逐项答案

| 页面问题 | 答 |
|---|---|
| Downloaded Apps — 包内是否含 rating-relevant 内容（sex/violence/horror/language） | **No** |
| User Content Sharing — 是否允许用户通过语音/文字/图片音频与他人创建或生成内容 | **Yes**（可访问任意网站、AI 可输入提示词；无自建聊天房） |
| User Content Sharing — 共享 UGC 是否是应用主要内容来源 | **No**（主要是网页内容，不是 UGC） |
| User Content Sharing — 是否允许公开分享裸体 | **No** |
| User Content Sharing — 是否允许公开分享真实世界血腥暴力（非新闻语境） | **No** |
| User Content Sharing — 是否能屏蔽用户或 UGC | **Yes**（去广告/隐私过滤可拦截页面内容） |
| User Content Sharing — 是否能举报用户或 UGC | **No** |
| User Content Sharing — 是否有聊天审核 | **No** |
| User Content Sharing — 互动是否仅限受邀好友 | **No** |
| Online Content — 是否包含初始下载之外、可从应用访问的内容（网页/生成式 AI 内容等） | **Yes**（浏览器加载网络内容） |
| Online Content → Violence（应用目录内是否含暴力内容，不含 UGC） | **No** |
| Online Content → Sexuality（性内容/裸露） | **No** |
| Online Content → Language（攻击性语言） | **No** |
| Online Content → Controlled Substance（非法/娱乐性药物） | **No** |
| Online Content 后续同类题（赌博、武器、仇恨等） | 一律 **No**（问的是应用自身目录内容，不含用户网页/UGC） |
| Promotion or Sale of Age-Restricted Products or Activities | **No** |
| Miscellaneous — 分享用户当前/历史位置给其他用户 | **No** |
| Miscellaneous — 是否允许购买数字商品 | **No** |
| Miscellaneous — 是否含现金/贷款/礼物/小费/加密货币等 | **No** |
| Miscellaneous — **Is the app a web browser or search engine?** | **Yes**（关键项） |
| Miscellaneous — Is the app primarily a news or educational product? | **No** |

> 答完这一屏继续往下，遇到数据收集 / 广告 / 生成式 AI 等后续题，按上面总表的口径答；最后提交问卷，回到 Age ratings 页确认状态变成 Complete。

**保存后核对（2026-12-11 实测全绿）**：IARC 页从上到下 `Downloaded App`、`User Content Sharing`、`Online content`、`Promotion or Sale of Age-Restricted Products or Activities`、`Miscellaneous` 五段都应显示绿色 **Complete**；顶部 `I'm ready...` 选中、`App Type = All Other App Types`、底部 rating board = No。任一段显示 `Incomplete` 就回到该段补选。全部 Complete 后，底部按钮会从 `Save draft` 变成 **Preview ratings**——点它生成分级，不要点 `Cancel`。

进入 **Age ratings preview** 后：实测生成 `IARC 3+`、`Microsoft Store 3+`、`ESRB Everyone`、`PEGI 3`、`USK 0` 等，交互元素含 `Users Interact / Unrestricted Internet`。这是浏览器的合理结果，**不用回头改答案**。勾选底部 `By checking this box, I hereby agree to the IARC Terms of Use...`，灰色 `Save` 会变亮，点它。

回到 **Age ratings** 摘要页后，`Current Rating ID` 显示 **Pending** 是正常的（还没提交认证），不用管；点右下角蓝色 **Continue** 返回 Application overview，`Age ratings` 应变为 Complete。

## Step 6 · App capabilities（能力声明）

只声明两项，**其余全部 No**（详见元数据文档第 4 节）：

- `runFullTrust` → **Yes**，用途说明粘贴下面这段：
  > 本应用是基于 Chromium 的完整桌面浏览器（Electron 45 / Chromium 156），运行模型为 mediumIL 桌面应用，需要 `runFullTrust` 才能创建原生内容视图、管理多窗口与标签、访问系统 DPAPI 加密存储、读写自身的 userData 目录（书签、历史、崩溃队列、缓存）以及把用户下载的文件写到用户选择的路径。所有文件访问都限于应用自身数据目录或用户通过系统对话框明确选择的路径；本应用不申请 broadFileSystemAccess，不扫描用户文档，不修改系统设置。`setAsDefaultProtocolClient` 在商店版已跳过，自定义协议由 AppX manifest 的 `windows.protocol` 扩展声明。

- **Internet access** → Yes（加载用户访问的网页；可选联网功能均由用户主动配置）

**明确选 No / 不申请**：`broadFileSystemAccess`、Documents/Pictures/Videos 库、Webcam/Microphone/Location、后台任务/开机自启、外部 CLI 智能体。

**引擎版本说明（政策 10.2.1，若问卷有此栏）**：Chromium 156（随 Electron 45.3.2）；按 Electron 大版本升级节奏维护，落后不超过 2 个大版本。

## Step 7 · 测试账号 / 提交前自检

- **Submission Options** 页实测：`Publish this submission as soon as it passes certification` 保持选中；`Notes for certification` 只是链接到 Additional Testing Information 页，本页没有输入框。
- **Restricted capabilities → `Why do you need the runFullTrust capability, and how will it be used in your product?`** 是红框必填项，粘贴下面完整段落：本应用是基于 Chromium 的完整桌面浏览器（Electron 45 / Chromium 156），运行模型为 mediumIL 桌面应用，需要 `runFullTrust` 才能创建原生内容视图、管理多窗口与标签、访问系统 DPAPI 加密存储、读写自身的 userData 目录（书签、历史、崩溃队列、缓存）以及把用户下载的文件写到用户选择的路径。所有文件访问都限于应用自身数据目录或用户通过系统对话框明确选择的路径；本应用不申请 broadFileSystemAccess，不扫描用户文档，不修改系统设置。`setAsDefaultProtocolClient` 在商店版已跳过，自定义协议由 AppX manifest 的 `windows.protocol` 扩展声明。
- **Additional Testing Information** 页实测已无 `Sign-in required` 单选；`Credentials` 保持 `No credentials entered`，不要点 `New credential`。`Notes for Certification` 可选但建议填一句英文说明：
  ```text
  No sign-in is required. All core browsing features are available anonymously, and no test credentials are provided. The runFullTrust capability is justified in Submission Options.
  ```
- 最低系统要求（若问）：Windows 10 版本 1809（build 17763）或更高，x64
- 提交前最后确认：截图已备齐并通过自检（A 段三张）、完整描述以披露段开头、政策页无痕可打开（B 段 2026-12-11 已实测）、隐私政策 URL 与支持 URL 已填。**两个前置项均已就绪，可开始 Step 1 提交。**

## Step 8 · Submit

当所有必填步骤都显示 **Complete** 后，点右侧 **Submit for certification**（当前提交页按钮名；旧界面可能叫 `Submit to the Store`）。审核一般 1–3 工作日，反馈按需整改。

**2026-12-11 实测提交成功状态**：产品徽标变 `In certification`，进度条 `Submission ✅ → Pre-processing（当前）→ Certification → Publishing`；Product submission 显示 `In certification (Submission 1 · Last modified on 12/11/2026)`。右下角可能弹出 `Your feedback matters to us` 反馈卡，**点 X / Cancel 关掉即可，不用填**。页面提示有 3 天可 `Cancel certification` 撤回，之后不能再改本次提交；不要误点。

---

## 提交后验收

- 上架后，商店版「检查更新」入口显示「由 Microsoft Store 管理」
- 商店版运行时无 CLI 入口、自检 PASS（这些已由 `msix:check:built` 静态验证过）

## 边界（如实说明）

- 本卡的步骤基于你提供的 Partner Center 真实截图整理；字段名称以实际页面为准，遇到对不上的把那一屏截图发我，我帮你定位。
- 提交动作由你本人完成；助手侧已完成的是：身份回填、AppX 重打、manifest 核对、静态门禁。
- 截图素材与政策页可达性两个前置项均已解决（2026-12-11）。
