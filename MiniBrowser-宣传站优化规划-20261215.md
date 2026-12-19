# MiniBrowser 宣传与功能介绍站 · 优化规划

- 日期：2026-12-15
- 状态：**规划稿（待确认后实施，本轮不改代码）**
- 对象：`site/`（纯静态宣传站，已交付 0.1.195 首版：一镜到底 8 章 + 彩带首屏 + 地址栏实时演示 + 确认闸演示 + 断网开关 + 画廊 + 下载卡）
- 硬约束：
  1. **只用 0.1.195 真机素材**。不使用 `MiniBrowser-29Themes-0.1.180/` 下的主题总览图、不使用 `docs/preview/s4-*.png`（0.1.180 预览稿）、不使用 `10套UI风格总览.jpg` 等旧版图片。
  2. 不引入外部字体 / CDN / 统计 / 第三方库；不改 `index.html` / `app.js` / `app.css` 三件套与既有门禁；不宣称启动速度；不伪造 AI 回答。
  3. 不 commit / push；工作树里与本任务无关的未提交改动不碰。

---

## 一、现状与短板

首版已完成并通过 `npm run site:check`（36 项 ALL_GREEN）与六档视口验收。按“更美观、更实用、更可信”三条线复盘，短板如下：

### 1. 实用面

| 位置 | 现状 | 问题 |
|---|---|---|
| 08 下载卡 | 只展示 SHA-256 字符串与「复制」按钮 | 用户下载后无法自证文件与页面公布值一致，只能自己找工具算 |
| 08 下载卡 | 一句“未签名可能触发 SmartScreen” | 没告诉用户点哪里、点完怎么开 AI、驾驶桥怎么起 |
| 全局 ≤1179px | 左侧四色细线隐藏 | 移动端失去章节定位，也没有常驻下载入口 |
| 02 地址栏演示 | 只能点示例或手点输入框 | 键盘用户没有快捷聚焦；确认闸 tabs 缺方向键与 `aria-controls` |
| `<head>` | 有 `og:title` / `og:description` | 缺 `og:image`、`og:url`、`twitter:card`、`canonical`、JSON-LD |
| 主题偏好 | 固定浅色，手动切换才写 localStorage | 未跟随系统 `prefers-color-scheme` |

### 2. 美观面

| 位置 | 现状 | 问题 |
|---|---|---|
| 首屏 → 后文 | 彩带与左侧细线同时存在，但滚动时没有“接续”动作 | “一镜到底”只做到一半 |
| 各章 | 所有章节共用同一蓝色强调 | 章节之间缺少色彩节奏，thread 圆点与导航激活项不区分 |
| 07 界面 | 标题说“29 套主题”，只展示 4 张真机截图 | 名实不符，29 套没有落点 |
| 06 工作方式 | 六格纯文字 | 学术研究是核心卖点却没有画面；信息密度偏高 |
| 03 / 08 | 关键数字静态出现 | 证据章缺少“数出来”的节奏 |
| 04 受控 AI | 单环 + 静态 HANDS ghost | 深色章质感可再上一层 |

### 3. 可信面

| 位置 | 现状 | 问题 |
|---|---|---|
| 全站 | 无“这一版新增了什么” | 0.1.182 → 0.1.195 的 13 个版本号、门禁 66/70 → 86/86 等真实进展没有讲 |
| 08 下载卡 | 不显示打包时间 | `evidence.js` 已有 `builtAt`，未透出 |
| 全局 | 无打印样式、无 `content-visibility` | 打印/存 PDF 会带出彩带和交互控件 |

---

## 二、素材策略

### 2.1 唯一允许的图片来源

- `site/assets/shots/` 现有 4 张 0.1.195 真机截图：`home-light.jpg`、`home-dark.jpg`、`ai-start.jpg`、`real-browse.png`。
- 本轮补拍的 0.1.195 真机截图：`site/assets/shots/v195/v195-<镜头>-<light|dark>.jpg`（见第三节）。
- `site/assets/brand/brand.png`（应用图标）。
- 生成物：`site/assets/og.jpg`（由首屏 0.1.195 真机截图裁切生成，1200×630）。

### 2.2 禁用清单

- `MiniBrowser-29Themes-0.1.180/.../29套主题总览.jpg`（4860×3394，0.1.180 合集）
- `MiniBrowser-29Themes-0.1.180/.../10套UI风格总览.jpg`、`8-Themes-Overview.png`、`6-Art-Themes-Overview.jpg`、`19-Themes-Overview.jpg`
- `docs/preview/s4-*.png`（0.1.180 设计预览：文献库、论文阅读等）
- `output/real-185-*`、`output/real-186-*`（0.1.185 / 0.1.186 截图）
- 任何渲染图、示意图冒充真机图

### 2.3 补拍规范

- 环境：0.1.195 安装版（或 `npm run app` 起的 0.1.195 源码态），Windows 桌面 100% 缩放。
- 尺寸：1440×900，PNG 原图留存于 `.screenshots/site-v195/`（不进 git），导出 JPEG q82、长边 ≤1600 进 `site/assets/shots/v195/`。
- 命名：`v195-<镜头>-<light|dark>.jpg`，如 `v195-library-light.jpg`。
- 可证性：画面内须能看到 0.1.195 的版本痕迹（状态栏、关于面板或版本号文本），不得后期 P 掉。
- 每个镜头 light / dark 各一张；页面按当前 `data-theme` 取对应图（`<picture>` 或 JS 切 `src`）。
- 降级：拍不成的镜头，对应版块退回纯排版方案，**不放旧图、不放占位假图**。

---

## 三、0.1.195 真机补拍清单（前置步骤）

| 编号 | 镜头 | 画面要求 | 用在哪 | 优先级 | 降级方案 |
|---|---|---|---|---|---|
| S1 | 文献库 | 学术研究抽屉 / 文献库视图：馆藏卡片、标签、导出 BibTeX / CSL-JSON 按钮 | 06-01 双机位左图 | 必需 | 06-01 改纯 CSS 四步条 |
| S2 | 论文阅读 · 页边批注 | 论文正文 + 锚点问答卡片（“引用已核验”或“未标注原文锚点”状态） | 06-01 双机位右图 | 必需 | 同上 |
| S3 | 配色主题面板 | 设置 → 外观 → 配色主题，29 个按钮可见，体现“按键位置恒定” | 07 主题索引墙展开态 | 高 | 索引墙只显示文字条目 + “应用内查看” |
| S4 | 首页本地搜索下拉 | 首页输入 ≥2 字后出现书签 / 历史 / 会话 / 文献分层结果 | 02 章或 06 章配图 | 高 | 02 章不加图 |
| S5 | 工作模式确认卡 | 真机上“待确认 · 写操作”确认卡与批准 / 拒绝按钮 | 04 章“真机实拍”小图 | 中 | 04 章只保留演示组件 |
| S6 | 工作区聚合 / 侧栏 | 工作区五桶聚合或侧栏三态 / 对比两页 | 06-02 配图 | 中 | 06-02 不加图 |

补拍产出后先跑一次人工核对：每张图在 100% 缩放下可辨认、无系统弹窗、无隐私内容（账号、本机路径、真实搜索词），必要时打码后再入库。

---

## 四、P0 · 更实用（不依赖补拍，可先做）

### P0-1 安装包本机自校验

- **目标**：用户在下载卡上把 `.exe` 拖进来，浏览器在本机算 SHA-256 并与页面公布值比对，全程不上传。
- **做法**：
  - 下载卡 SHA 区增加虚线拖放区：`把下载好的安装包拖到这里，在本机核对`；支持点击选择文件。
  - `site/assets/js/sha256.js`：纯 JS 增量 SHA-256（不引第三方库），优先在 Worker 中运行；Worker 不可用时退回主线程，每次读 4 MB 分片并让出事件循环。
  - 进度条显示已处理 MB / 总 MB；完成后给出结论：
    - 一致：✓「与页面公布值一致 · 可以放心安装」
    - 不一致：✗「不一致，请勿安装」并同时显示实际值
  - 旁注一行可复制命令：`certutil -hashfile MiniBrowser-0.1.195-20261215051510-nsis.exe SHA256`（Windows 自带，不依赖页面）。
- **涉及文件**：新增 `site/assets/js/sha256.js`；修改 `site/assets/js/site.js`、`site/index.html`、`site/assets/css/site.css`。
- **验收**：
  - 拖入真实 150.2 MB 安装包，数秒内得到 `f98bedbc8fbabd96351bd904ceb2e6e432ead4443b2860c24133c54528132f51` 且判定一致；改一个字节的文件判定不一致。
  - `site:check` 断言 `sha256.js` 与 `site.js` 中无 `fetch` / `XMLHttpRequest` / `WebSocket` / `sendBeacon`；页面含 `certutil`。
  - 拖入非 `.exe` 或超大文件有明确提示；中途可取消。

### P0-2 三步开始用 + SmartScreen 指引

- **目标**：下载完不迷路，三步入门，AI 与驾驶桥的开启路径写清楚。
- **做法**：下载卡下方新增「三步开始用」三条编号步骤：
  1. **运行安装包**：出现 SmartScreen 时点「更多信息 → 仍要运行」（未签名内部分发包的预期行为；介意可先做 P0-1 校验或从源码构建）。
  2. **地址栏直接输入**：网址、问题、论文主题或任务，回车即分流；问答 / 任务只预填 AI 输入框，不自动发送。
  3. **要 AI 动手时再开开关**：工作模式在对话里开启；驾驶模式在工具栏点 🤖 开桥，再运行 `node browser-task.mjs`（只监听 `127.0.0.1:17860`，令牌在本机 `%APPDATA%\omnibox-queryparser\agent-bridge.json`）。
- **涉及文件**：`site/index.html`、`site/assets/css/site.css`；命令块复用统一复制组件（见 P0-5 之外的 `copyText` 工具函数）。
- **验收**：`site:check` 断言 `SmartScreen`、`仍要运行`、`127.0.0.1:17860`、`browser-task`、`agent-bridge.json` 均出现；口径与 `AGENTS.md` 一致。

### P0-3 移动端目录 + 常驻下载条

- **目标**：≤1179px 时补回章节定位与下载入口。
- **做法**：
  - 顶栏新增「目录」按钮（仅 ≤1179px 显示），点开下拉列出 8 章编号 + 名称，当前章高亮；点击平滑滚动并收起；`Esc` 与点击外部关闭。
  - 滚出首屏后底部出现轻量固定条：`04 受控 AI · 下载 0.1.195 ↓`，点击下载；回到首屏或到 08 章时隐藏。
  - 桌面端（≥1180px）不出现以上两者，避免与左侧细线重复。
- **涉及文件**：`site/index.html`、`site/assets/css/site.css`、`site/assets/js/site.js`（扩展 `initScrollThread`）。
- **验收**：390 / 768 两档可跳转全部 8 章且高亮正确；无横向溢出；`reduced-motion` 下无过渡动画；底部条不遮挡页脚链接。

### P0-4 键盘与偏好

- **目标**：不靠鼠标也能完整使用；主题默认尊重系统。
- **做法**：
  - 地址栏演示：`/` 或 `Ctrl/⌘+K` 聚焦（焦点已在输入框 / 文本域时不拦截），`Esc` 清空并还原默认示例。
  - 确认闸 tabs 与画廊 tabs：roving tabindex + ←/→/Home/End + `aria-controls` / `aria-labelledby` 关联面板。
  - 首次访问且无 localStorage 时按 `prefers-color-scheme` 取主题；手动切换后写 `mb-site-theme.v1` 并停止跟随。
  - 统一 `:focus-visible` 为 2px 主题蓝环；检查 `--ink-3` 小字与 `--warm` 在浅色底上的对比度，不足则调深。
- **涉及文件**：`site/assets/js/site.js`、`site/assets/css/site.css`。
- **验收**：Playwright 纯键盘走查：`/` 聚焦 → 输入 → 读意图 → `Esc`；Tab 遍历确认闸、画廊、灯箱不丢焦点；`prefers-color-scheme: dark` 且无 localStorage 时首屏为深色。

### P0-5 分享与收录

- **目标**：链接分享有卡、搜索引擎可读、可被识别为软件。
- **做法**：
  - 用 1440×900 首屏真机截图裁切生成 `site/assets/og.jpg`（1200×630，JPEG q85），由 `build-site.mjs` 生成或半自动产出。
  - `<head>` 补 `og:image`（绝对路径可配置，默认相对）、`og:url`、`og:site_name`、`twitter:card=summary_large_image`、`canonical`。
  - JSON-LD `SoftwareApplication`：`name`、`softwareVersion`（取 evidence）、`fileSize`、`operatingSystem: Windows x64`、`downloadUrl`、`sha256`、`offers.price=0`，全部由 `evidence.js` 注入，不手写。
- **涉及文件**：`site/index.html`、`site/assets/js/site.js`（JSON-LD 注入）、`scripts/build-site.mjs`、`scripts/check-site.mjs`。
- **验收**：`site:check` 断言 5 个 meta 与 JSON-LD 存在且 `softwareVersion` 与 `evidence.version` 一致、`og.jpg` 存在且 ≥ 30 KB。

---

## 五、P1 · 更美观

### P1-1 主题索引墙（排印式，替代旧总览图方案）

- **目标**：让“29 套主题”名实相符，且完全不用 0.1.180 图片。
- **做法**：
  - `build-site.mjs` 解析 `MiniBrowser-29Themes-0.1.180/MiniBrowser-29Themes-DeAI-UI10-0.1.180/29套主题目录.md`（或仓库内同内容的稳定副本，若移动则构建时报错提示）生成 `site/assets/data/themes.json`：29 条 `{ key, name, group, tagline }`，四组：原版 5 / 设计风格 8 / 艺术 6 / UI 设计语言 10。
  - 07 章画廊下方新增“29 套主题索引墙”：按四组排印，每条 = 序号 + 中文名 + 英文 key + 一句话；细线分隔；hover / focus 时序号与细线换成本章主题色。
  - 点击条目展开：该主题有 0.1.195 真机图（S3 或后续补拍）则显示真机图与图注；没有则显示“应用内 设置 → 外观 → 配色主题 查看”，不放假图、不用旧图。
  - 数据由构建脚本生成，页面只渲染；`noscript` 下索引墙以静态列表呈现。
- **涉及文件**：`scripts/build-site.mjs`、新增 `site/assets/data/themes.json`（生成物）、`site/index.html`、`site/assets/css/site.css`、`site/assets/js/site.js`。
- **验收**：`site:check` 断言 `themes.json` 共 29 条、四组数量 5/8/6/10、key 唯一、页面出现 29 个主题名；390px 单列不溢出；索引墙无外部图片引用。

### P1-2 首屏收束 + 章节主题色（一镜到底补完）

- **目标**：滚动时彩带“收束”成左侧细线，章节之间有色彩节奏。
- **做法**：
  - 滚动 rAF 写入 `--hero-p`（0→1，首屏高度区间）：彩带画布 `scale(1 + p·0.06)`、`opacity(1 - p·0.9)`、标题 `translateY(-p·40px)`；左侧细线从首屏底部接出，`--thread-progress` 从 0 起算。
  - 每章设 `--sec-accent`：02 蓝 `#0b6cf0`、03 三色渐变（冰青 / 琥珀 / 香槟）、04 暖橙 `#ff8a3d`、05 墨绿、06 墨、07 四色、08 暖橙；驱动 kicker 短线、thread 圆点、导航激活项、章节大序号。
  - `prefers-reduced-motion` 与 `data-motion='off'` 下关闭全部视差。
- **涉及文件**：`site/assets/css/site.css`、`site/assets/js/site.js`。
- **验收**：任意章节 thread 圆点与激活导航同色；滚动仅改 CSS 变量，无布局抖动；reduced-motion 下 `--hero-p` 恒为 0 且彩带不淡出。

### P1-3 学术研究配图

- **目标**：06-01 有画面，但只用 0.1.195 真机。
- **做法**：
  - 拍成 S1 + S2：01 格做“双机位”两张竖图并排（浅色取 light、深色取 dark），图注「0.1.195 真机 · 文献库 / 论文阅读 · 页边批注」。
  - 未拍成：01 格改为纯 CSS 四步条（找文献 → 读论文 → 做笔记 → 写综述），四步用序号 + 细线 + 主题色点。
  - 其余五格保持编辑式文字，加悬停微交互：序号变主题色、分隔细线从左延伸；不做假图、不放图标库。
- **涉及文件**：`site/index.html`、`site/assets/css/site.css`、`site/assets/shots/v195/*`。
- **验收**：图片有 `width/height` 与准确 `alt`；390px 单列；`site:check` 断言 v195 图片存在时 alt 非空、且页面不引用 `docs/preview` 或 `29Themes-0.1.180` 路径。

### P1-4 数字入场与深色章质感

- **目标**：证据“数出来”，深色章更有层次。
- **做法**：
  - 03 章 metrics 与 08 章 proof 数字进入视口时 count-up 到终值（0.9981 四位小数、27.15 两位、0.9971 四位、86/86、240/240、29、5、6），时长约 900ms；`reduced-motion` 直接显示终值。
  - 04 章加第二条反向慢环（60s）与 `HANDS` 的轻微滚动视差（±16px）；确认卡加高光边。
  - 首屏提示 6 秒后淡出一次（只淡出一次，不循环）；每章末尾加一行轻量「下一章 ↓」链接。
- **涉及文件**：`site/assets/js/site.js`、`site/assets/css/site.css`、`site/index.html`。
- **验收**：count-up 终值与 HTML 静态文本一致（JS 关闭时仍显示终值）；reduced-motion 无动画；无额外 rAF 常驻。

### P1-5 画廊扩为真机镜头集 + 灯箱

- **目标**：画廊按主题分组成“真机镜头集”，可放大看细节。
- **做法**：
  - 现有 4 张 0.1.195 真机 + 补拍到的 S3–S6，按「主页 / AI / 研究 / 主题 / 驾驶」分组渲染；按实际拍到的张数生成，不硬编码总数。
  - 灯箱：点击放大到视口 90%，支持 2× 放大（点击或 `+`）、←/→ 翻页、`Esc` 关闭、焦点圈闭、关闭后焦点回到触发按钮。
  - 深色模式下按 `data-theme` 取同镜头的 dark 图（无则回退 light）。
- **涉及文件**：`site/index.html`、`site/assets/css/site.css`、`site/assets/js/site.js`。
- **验收**：1920 / 1440 / 390 三档灯箱不溢出；键盘可完成打开 → 翻页 → 放大 → 关闭全流程；`site:check` 断言每个画廊图片文件存在且宽高属性齐全。

---

## 六、P2 · 更可信

### P2-1 “这一版新增”时间线（0.1.182 → 0.1.195）

- **目标**：把 27 小时、13 个版本号的真实进展讲给访客。
- **做法**：
  - 从 `MiniBrowser-0.1.182至0.1.195-版本更新交接分析-20261215.md` 提炼 7 条用户可感知变化：
    1. 整页主题导航：25 套整页主题头部统一三按钮
    2. 按键位置恒定：配色主题 2 列固定 grid，滚动条与抽屉宽度归一
    3. 自绘窗口三键：关闭键三态、焦点环、最大化图标随状态切换
    4. AI 读取增强：递归同源 iframe（深度 6 / 帧 24）+ 条件等待
    5. 意图预览与提交分流：问答 / 任务只预填 AI 输入框，不自动发送
    6. 页面五态与自动分组、最近工作卡三源合流
    7. 跨源搜索合流（网页 → 文献 → AI 内部）与工作区五桶聚合
  - 头部数字条：`27 小时 · 13 个版本号 · 门禁 66/70 → 86/86 · 包清单 230/230 → 240/240 · main.mjs 6070 → 6075 行（预算内）`。
  - 位置：06 工作方式之后、07 界面之前；桌面端横向时间线，移动端纵向列表。
- **涉及文件**：`site/index.html`、`site/assets/css/site.css`。
- **验收**：每条可在交接文档中回溯；`site:check` 断言 `86/86`、`240/240`、`66/70`、`0.1.182` 出现；不出现“最快 / 第一”等绝对化用语。

### P2-2 打包时间透出 + 打印样式 + 渲染性能

- **做法**：
  - 下载卡规格表增加「打包」一行：由 `evidence.builtAt`（`2026-12-15T05:14:42.450Z`）格式化为 `2026-12-15 05:14 UTC`；页脚显示 `generatedAt`（站点产物生成时间）。
  - `@media print`：隐藏 `.hero__stage` / `.thread` / `.topbar` / `.hero__hint` / 交互按钮与拖放区；链接展开 `href`；章节避免跨页断裂；输出白底黑字可读 PDF。
  - 04–08 章加 `content-visibility: auto` + `contain-intrinsic-size` 占位，降低首屏渲染成本。
- **涉及文件**：`site/assets/js/site.js`、`site/assets/css/site.css`、`site/index.html`。
- **验收**：打印预览（Playwright `page.pdf`）无彩带、无遮挡、无空白页；下载卡出现 UTC 时间；滚动时 04–08 章占位不引起滚动条跳动。

---

## 七、实施顺序

| 阶段 | 内容 | 依赖 | 完成标志 |
|---|---|---|---|
| 0 | 真机补拍 S1–S6，导出到 `site/assets/shots/v195/`，人工核对 | 本机 0.1.195 | 每张图可辨认 0.1.195 版本痕迹；拍不成的镜头登记降级 |
| 1 | P0-1 安装包自校验 | 无 | 真实安装包校验一致 + 篡改样本不一致 |
| 2 | P0-2 / P0-3 / P0-4 / P0-5 | 无 | 三步上手、移动目录、键盘、meta 全绿 |
| 3 | P1-2 首屏收束与章节主题色、P1-4 数字入场与深色章 | 无 | 六档视口 + reduced-motion 通过 |
| 4 | P1-1 主题索引墙、P1-3 学术研究配图、P1-5 画廊与灯箱 | 阶段 0 | 29 条索引全、真机图带 alt、灯箱键盘全流程通过 |
| 5 | P2-1 时间线、P2-2 打包时间 / 打印 / 渲染性能 | 无 | 打印 PDF 无彩带；数字断言全绿 |
| 6 | 收尾回归 | 全部 | `site:check` 全绿 + 六档视口 + 键盘 + 拖入校验 + 无外链 |

每阶段结束跑一次 `npm run site:check`；涉及构建产物变化时先 `npm run site:build`。

---

## 八、文件改动清单

| 类型 | 路径 | 说明 |
|---|---|---|
| 新增 | `site/assets/js/sha256.js` | 纯 JS 增量 SHA-256（Worker 优先，主线程分片回退） |
| 新增 | `site/assets/data/themes.json` | 由构建脚本从 29 套主题目录生成（29 条，四组） |
| 新增 | `site/assets/og.jpg` | 1200×630 分享图（由首屏真机截图生成） |
| 新增 | `site/assets/shots/v195/*.jpg` | 0.1.195 真机补拍（按实际拍到的镜头） |
| 修改 | `site/index.html` | 三步上手、拖放区、目录按钮、常驻条、索引墙、时间线、meta、灯箱 |
| 修改 | `site/assets/css/site.css` | 新组件样式、`--sec-accent`、首屏视差、灯箱、打印样式、`content-visibility` |
| 修改 | `site/assets/js/site.js` | 校验、目录、键盘、主题跟随系统、灯箱、count-up、JSON-LD、builtAt |
| 修改 | `scripts/build-site.mjs` | 生成 `themes.json`；可选生成 `og.jpg` 与 v195 图片清单 |
| 修改 | `scripts/check-site.mjs` | 新增约 15–20 条断言（见第九节） |
| 不改 | `index.html` / `app.js` / `app.css` / `electron/*` / `eval/*` / `release/*` | 红线 |

---

## 九、验收门禁与测试矩阵

### 9.1 `site:check` 新增断言（在现有 36 项之上）

1. `sha256.js`、`site.js` 无 `fetch` / `XMLHttpRequest` / `WebSocket` / `sendBeacon`
2. 页面含 `certutil`、`SmartScreen`、`仍要运行`、`127.0.0.1:17860`、`browser-task`、`agent-bridge.json`
3. `og:image`、`og:url`、`twitter:card`、`canonical`、JSON-LD `SoftwareApplication` 存在且版本与 `evidence.version` 一致
4. `og.jpg` 存在且 ≥ 30 KB
5. `themes.json` 共 29 条、四组 5/8/6/10、key 唯一、页面含全部 29 个主题名
6. 页面与 CSS 不引用 `docs/preview`、`29Themes-0.1.180`、`real-185`、`real-186`、`s4-` 等旧版素材路径
7. v195 图片存在时 `alt` 非空且 `width` / `height` 齐全
8. 时间线数字 `0.1.182`、`66/70`、`86/86`、`240/240` 出现
9. `builtAt` 格式化后的 UTC 时间出现在下载卡
10. `@media print` 规则存在；`--sec-accent` 覆盖 02–08 章
11. 移动端目录按钮、常驻条、灯箱挂载点存在
12. 无绝对化用语（沿用现有断言）

### 9.2 人工 / Playwright 矩阵

| 项 | 档位 / 条件 | 通过标准 |
|---|---|---|
| 视口 | 1920 / 1440 / 1366 / 1024 / 768 / 390 | 无横向溢出、无重叠、无控制台错误 |
| 主题 | 浅色 / 深色 / 跟随系统 | 彩带、细线、章节色、截图同步切换 |
| 动效降级 | `prefers-reduced-motion: reduce` | 彩带静态点阵、无 count-up、无视差、内容全可见 |
| 键盘 | 纯键盘 | `/` 聚焦、Esc 清空、tabs 方向键、灯箱开合与翻页 |
| 校验 | 真实安装包 + 篡改 1 字节样本 | 一致 / 不一致判定正确，无网络请求 |
| 打印 | `page.pdf` | 无彩带、无交互控件、无空白页 |
| 素材 | 全站扫描 | 仅 0.1.195 真机图与生成物，无旧版图片 |

---

## 十、风险与回退

| 风险 | 影响 | 缓解 / 回退 |
|---|---|---|
| 真机补拍不成功（窗口难截、原生视图遮挡） | P1-1 展开态、P1-3、P1-5 无图 | 按降级方案走纯排版；不放旧图；补拍可后续单点补上，不影响其他项 |
| 纯 JS SHA-256 在低端机偏慢 | 150 MB 校验可能 > 10 秒 | Worker + 分片 + 进度条 + 可取消；旁注 `certutil` 作为零依赖替代 |
| `content-visibility` 导致锚点滚动位置偏移 | 跳章落点不准 | 给各章设 `contain-intrinsic-size`；仅对 04–08 启用，跳章后 `scroll-margin-top` 校正 |
| 视差与彩带 rAF 叠加 | 滚动掉帧 | 视差只写 CSS 变量、节流到每帧一次；与 `__liquid` 生命周期共用 IntersectionObserver |
| 29 套主题目录文档被移动 / 改名 | 构建失败 | 构建脚本找不到时明确报错并提示路径；`themes.json` 随 `site/` 提交，不阻断已生成产物 |
| 索引墙 29 条在小屏过长 | 07 章过长 | 默认只展开当前组，其余组折叠为一行标题 + 数量 |

---

## 十一、不做清单

- 不加外部字体、CDN、统计、第三方库（含图标库）。
- 不改 `index.html` / `app.js` / `app.css` 三件套，不改任何既有门禁、评测基线、考卷。
- 不使用 0.1.195 之外版本的截图或预览图。
- 不写启动速度、不写“替代 Chrome”等对比性绝对化表述。
- 不伪造 AI 回答、不做真实外发请求；演示一律标注“演示”。
- 不 commit / push；`site/downloads/*.exe` 保持被 `site/.gitignore` 忽略。

---

## 附录 A · 29 套主题清单（来源：`29套主题目录.md`）

| 组 | 数量 | key — 名称 |
|---|---|---|
| 原版 | 5 | `default` 原版；`argentina` 阿根廷；`aurora` 极光；`dusk` 暮紫；`aurora-page` AURORA |
| 设计风格 | 8 | `swiss` 网络宣言；`glitch` 故障频道；`ink` 留白帖；`pixel` 像素驿站；`jelly` 果冻泳池；`moss` 苔原呼吸；`air` 空气层；`brass` 黄铜弥散 |
| 艺术主题 | 6 | `star` 星轨观测站；`neonfox` 霓虹神狐；`magiclib` 魔法书库；`deepsea` 深海回声；`sakura` 樱花通学路；`pixelpub` 像素勇者酒馆 |
| UI 设计语言 | 10 | `bento` 便当盒；`glass` 玻璃拟态；`ainative` AI 原生；`brutal` 新粗野；`clay` 黏土拟态；`materialyou` 动态色彩；`spatial` 空间感；`editorial` 编辑极简；`neon` 暗黑霓虹；`motion` 动效叙事 |

## 附录 B · 事实口径表（页面可引用，须与出处一致）

| 事实 | 值 | 出处 |
|---|---|---|
| 当前版本 | 0.1.195（buildSeq 195，stable） | `electron/version-meta.json` |
| 打包时间 | 2026-12-15T05:14:42.450Z | `electron/version-meta.json` |
| 安装包 | `release/MiniBrowser-0.1.195-20261215051510-nsis.exe`，157,516,516 字节（150.2 MB），未签名 | `release/`、`scripts/build-site.mjs` 哈希 |
| SHA-256 | `f98bedbc8fbabd96351bd904ceb2e6e432ead4443b2860c24133c54528132f51` | 同上 |
| 快速门禁 | 86/86 ALL_GREEN（0.1.195 交接实测约 174.6 s） | 交接文档 §四 |
| 包清单 | 240/240 逐文件哈希一致 | 交接文档 §四 |
| 地址栏评测 | 554 条查询 / 524 条正向，nDCG@10 0.9981，p95 27.15 ms | `docs/检索评测-结果-20261214.md` |
| 第六留出集 | 160 条 / 128 条正向，nDCG@10 0.9971，Top1 0.9922 | 同上 |
| 留出集数量 | 6 份（hard + holdout2–6） | 同上 |
| 主题 / 插件 | 29 套主题；5 个内置插件 | `29套主题目录.md`、交接文档 |
| 版本跨度 | 0.1.182 → 0.1.195：约 27 小时、13 个版本号（185/187/189/191 为并行跳号或作废） | 交接文档 §二 |
| 门禁 / 包清单演进 | 66/70 → 86/86；230/230 → 240/240；main.mjs 6070 → 6075 行 | 交接文档 §四 |
| 驾驶桥 | 仅 `127.0.0.1:17860`；令牌 `%APPDATA%\omnibox-queryparser\agent-bridge.json`；`node browser-task*.mjs` | `AGENTS.md` |
| 不宣称 | 启动速度（`docs/性能对比-20261214.md` 中启动 p50 为 FAIL 口径） | 该文档 |

## 附录 C · 首版站点资产与命令

- 页面：`site/index.html`；样式 `site/assets/css/site.css`；脚本 `site/assets/js/site.js`、`liquid-start.js`（根目录同源副本）、`omnibox-engine.js`（`src/queryParser.ts` 打包）、`evidence.js`（构建生成）。
- 真机截图：`site/assets/shots/home-light.jpg`、`home-dark.jpg`、`ai-start.jpg`、`real-browse.png`；品牌图 `site/assets/brand/brand.png`。
- 命令：`npm run site:dev`（默认 `http://127.0.0.1:4310/`）、`npm run site:build`、`npm run site:check`（当前 36 项）。
