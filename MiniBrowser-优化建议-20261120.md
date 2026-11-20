# Mini Browser 本轮优化建议（实证核查版）

> 核查对象：`C:\Users\谭向晨\Desktop\hhhhhhhhh`（本地 Electron 版）
> 核查时间：2026-11-20 ｜ 代码版本：`package.json` 0.0.1 ／ `release/buildSeq.json` seq=33
> 核查方式：**静态代码审查 + 与 11-15 旧评估（build#18）逐条对照**
> 未做：未启动 GUI 人工点选，未跑完整门禁；因此下文「交互手感」类判断基于代码与文案，不是实测体感

---

## 一、结论摘要

**旧评估里的 6 项 P0/P1 高危项，在当前代码中已全部收口**，这次不应再重复上报。当前真正的短板已从「有洞」转移到**工程基建**与**少数日常能力**上，属于「提升性价比高、但会被一直拖着不做」的那一类。

需要优先处理的三件事：

1. **没有任何 CI / lint / 格式化 / editorconfig** —— 379 个测试与 23 项门禁全靠人工记得跑；
2. **IPC 来源校验只覆盖敏感域，未覆盖全部 85 个 handler** —— 已有统一入口，但仍有约 60 余个未接线；
3. **发版信息仍未收口** —— 版本号恒为 `0.0.1`，安装包未签名，`release/` 已累积 5 个 exe（约 580 MB）。

---

## 二、已在当前版本修复（旧评估结论作废，勿再报）

| 旧问题 | 当前状态 | 证据位置 |
|---|---|---|
| UI 无导航拦截（P0-1） | **已修**：注册 `will-navigate` 白名单锁，并有对抗测试守住 | `electron/main.mjs:2743`；对抗测试 `6285-6362` 含「UI 窗口缺少 will-navigate 导航锁」硬断言 |
| preload 随导航失效 / IPC 无来源校验 | **已修**：统一 `assertTrustedSender()`，校验 UI webContents id + 帧必须停在 index.html | `electron/main.mjs:426` |
| `agent:state` 泄露令牌 | **已修**：拆出 `stateForUI()` 脱敏版，`agent:state` 走脱敏 | `electron/agent/bridge.mjs:439`；`main.mjs:3525` |
| `update:*` 可静默装任意 exe | **已修**：`update:source-set` / `update:apply` 全部套 `guard()` 做来源校验 | `electron/update-center.mjs:230-244` |
| `vault:*` 无来源校验 | **已修**：全部经 `wrap()` 守卫，仅允许 UI 自身帧 | `electron/p1/register.mjs:35-42, 51-64` |
| `download:open\|reveal` 任意路径 | **已修**：`assertTrustedSender` + `isTrustedDownloadPath()` 目录收敛（下载目录 ∪ 资源拷贝目录） | `main.mjs:2951-2968` |
| index.html 无 CSP | **已修**：`default-src 'self'` 等严格策略已落地 | `index.html:30` |
| 前端单文件巨石（5888 行） | **已修**：拆为 `index.html` 144 行 + `app.js` 6356 行 + `app.css` 1391 行 | 文件行数实测 |
| 标签无法判断出声 / 静音 | **已修**：`isCurrentlyAudible` / `setAudioMuted` / `tab:mute` | `main.mjs:3092-3099` |
| 关闭后无法重开 | **已修**：`closedTabs` 栈 + `Ctrl+Shift+T` | `app.js:1064-1077, 5183` |
| 缺 Ctrl+Tab 相邻切换 | **已修**：UI 侧 + 内容视图 `before-input-event` 双侧转发 | `app.js:5180`；`main.mjs:2256` |
| 无无痕 / 无多窗口 | **已修**：`minibrowser-incognito` 非持久 partition + `window:new` + `Ctrl+N` | `main.mjs:2082, 3262`；`app.js:5187` |
| 崩溃页与 XFO 失败卡语义错位 | **已修**：按 `reason` 分流成「页面已崩溃 / 网络失败 / 反嵌入」三套文案，且有 `retryable` 标记 | `app.js:1666-1682`；`main.mjs:2218-2227` |
| 后台标签无休眠 | **已修**：30 分钟阈值 + 三条豁免（出声 / 加载中 / 保活开关） | `main.mjs:505-560` |
| 书签不能导入 | **已修**：`importBookmarksFromFile()` 支持导入 Netscape 书签 HTML | `app.js:1191-1212` |
| 历史仅 300 条、无分组 | **已修**：`HISTORY_LIMIT = 5000` + 「今天 / 昨天 / 更早」三组 | `app.js:112, 2636-2638` |
| 标签右键菜单缺失 | **已修**：已有 contextmenu，含「关闭其他 / 关闭右侧」 | `app.js:1049, 1118-1119` |
| 门禁 `shell:true` 假失败 | **已修**：改为直接 exec npm 入口脚本，注释里明确说明去掉了 `shell: true` | `scripts/verify-all.mjs:88-90` |
| `prefers-reduced-motion` 为 0 | **已修**：已有 reduce 媒体查询块 | `app.css:1333` |

> 说明：上表每一项都是我读到当前源码后确认的，不是沿用旧文档。旧评估（11-15）中这些条目的结论**已经过期**。

---

## 三、仍建议优化（按优先级）

### P1-A｜工程基建为零：没有 CI、lint、格式化

**证据**：仓库根目录实测**不存在** `.github/`、`eslint.config.*`、`.eslintrc*`、`.prettierrc*`、`.editorconfig`；`package.json` 只有 `test` / `typecheck` / 各类 `check` 脚本，无 `lint`。

**为什么是 P1**：项目最大的资产是「可执行验证」（27 个测试文件、多项串行自检、打包闸门），但**这些资产只在人记得手动跑的时候才存在**。`tsc --noEmit` 能挡类型错，挡不住未使用变量、隐式 `any` 兜底、拼写错误、`escapeHtml` 漏用这类问题——而 `innerHTML` 场景正是靠人工纪律维持的。

**建议**：
1. 加 ESLint（`@typescript-eslint` + `no-floating-promises`、`no-unused-vars`、`eqeqeq`），先只对 `electron/` 与 `src/` 开，`app.js` 单独一档逐步收紧；
2. 加 Prettier + `.editorconfig`，一次性格式化提交，避免后续 diff 噪声；
3. 加 GitHub Actions（或本地 pre-push hook）：`typecheck` + `test` + `verify:all:fast` 三连，失败即拦；
4. 最低成本替代：如果不想上 CI，至少加 `npm run gate` 把三条命令串起来，并写进 README。

**验收**：故意引入一个未使用变量 → `npm run lint` 退出码非 0；故意改坏一个测试 → 预推送被拦。

---

### P1-B｜IPC 守卫只覆盖敏感域，85 个 handler 中约六成未接线

**证据**：`electron/main.mjs` 中 `ipcMain.handle` 共 **85** 处，`assertTrustedSender` 全文 **21** 处引用（含函数定义与文档注释，实际调用点更少）。已接线的是 `agent:*`、`update:*`、`vault:*`、`download:open|reveal`；以下**仍未校验来源**：

| 未守卫接口 | 敏感度 | 说明 |
|---|---|---|
| `adblock:update` / `adblock:source` (`2795, 2798`) | **中高** | 可让主进程去拉取任意 URL 的规则文件 |
| `proxy:set` (`3151`) | 中 | 可改写全局代理配置 |
| `privacy:clear-data` (`3017`) | 中 | 清数据，误调即不可逆 |
| `grabber:*`（`choose-dir` / `open-dir` / `stream-save` 等） | 中 | 涉及磁盘写入与目录操作 |
| `download:pause|resume|cancel|retry`、`tab:*`、`window:*` | 低 | 破坏性有限，但仍属状态变更 |

**判断**：这**不是**回到 P0——因为 P0 的致命链（导航劫持 → 拿令牌 → 静默装 exe）已经被 `will-navigate` + `assertTrustedSender` 双锁切断。剩下的是**纵深防御的第二层没铺满**。

**建议**：给 `ipcMain.handle` 套一层统一注册器，默认 `guard = true`，只有明确安全的只读接口才显式 `guard: false`。这比逐个补 `if (!assertTrustedSender(e).ok)` 更不容易漏，也便于将来新增接口时天然受保护。

**验收**：新增一个 `ipcMain.handle('x:y')` 时，若未声明 `guard: false`，从内容视图调用必定返回 `untrusted sender`。

---

### P2-C｜下载面板没有搜索/过滤，历史只留 100 条

**证据**：`renderDownloadsPanel()`（`app.js:2805` 起）只有列表渲染与逐条操作按钮（暂停/继续/取消/重试/打开/定位/删除），**未见任何搜索框或状态过滤**；历史条数硬上限 `state.downloads.length > 100` 即截断（`app.js:2749`）。

**问题**：下载面板的诊断信息做得相当细（分片进度、停滞 15s 提示、HTTP 状态归因、签名过期下一步建议），但**找不到某一项**。100 条对重度使用约等于两三周。

**建议**：
1. 顶部加搜索框（按文件名/域名过滤）+ 状态 Tab（进行中 / 已完成 / 失败）；
2. 历史上限提到 1000，并对已完成记录做「超过 90 天折叠」而非直接丢弃；
3. 补「完成后自动打开」开关与「复制下载地址」。

---

### P2-D｜标签治理还剩两项：无固定、无数量上限

**证据**：`grep 'pinned|pin-tab|固定标签'` 在 `app.js` **零命中**；`MAX_TABS` / `tabs.length >` 阈值判断**零命中**（只有 `> 0`、`< 2` 这类逻辑判断）。休眠已有（30 分钟），但**没有「开太多标签时提示」**。

**建议**：
1. 标签右键菜单加「固定标签」（固定后宽度压缩到图标、不参与 Ctrl+Tab 循环、不被「关闭其他」波及）——这一项对天天用的人体感提升最明显；
2. 标签数超阈值（如 20）时给出一次轻提示，引导开休眠或关标签；
3. 顺带：右键菜单补「复制标签页」「静音此标签」（`tab:mute` 接口已有，UI 未挂）。

---

### P2-E｜没有阅读模式

**证据**：`grep 'reader|readability|阅读模式'` 命中的全是 `FileReader`（书签导入用），**无阅读模式实现**。

**判断**：属于「非致命但影响留存」。一个主打「干净、可控、隐私」的浏览器缺阅读模式，逻辑上有点绕——阅读模式本质就是把页面剥到纯文本，正好契合这个项目的定位，而且**不需要联网、不违背隐私立场**。

**建议**：用 Electron 内置的 `webContents.executeJavaScript` 注入一个轻量正文提取（标题 + 正文 + 图片），输出到应用内的阅读视图，不做云服务。

---

### P2-F｜`main.mjs` 仍是 6450 行单文件

**证据**：`electron/main.mjs` 实测 **6450 行**（旧评估时 4487 行，反而更长）；`app.js` 6356 行。

**判断**：前端已经拆开了，**主进程没拆**。这类文件的成本不在「现在跑不动」，而在「每次改动都要重新读懂上下文」，也是 P1-B 守卫漏铺的根因之一（85 个 handler 挤在一个文件里，靠人眼保证不遗漏本身就不现实）。

**建议**：按域拆成 `ipc/agent.mjs`、`ipc/tabs.mjs`、`ipc/downloads.mjs`、`ipc/privacy.mjs` 等注册模块（`p1/register.mjs` 已经是这个模式的样板，照抄即可），`main.mjs` 只留应用生命周期与装配。

---

### P2-G｜发版信息未收口 + release 目录在膨胀

**证据**：
- `package.json` `version` 恒为 `0.0.1`；更新通道靠 `release/buildSeq.json`（现 `seq=33`）比对，功能上能跑，但**系统卸载项、崩溃日志、安装包名全都显示 0.0.1**；
- 安装包**未签名**（`release/*.exe` 5 个，均在 121 MB 左右未带签名）；
- `release/` 已累积 **5 个 exe（约 580 MB）** + 多个 blockmap。

**建议**：
1. 版本号跟随 buildSeq 语义化（如 `0.33.0`），至少让「装的是哪一版」在系统里可读；
2. 若要给别人装，必须签名（否则 SmartScreen 直接拦）；
3. 加一条清理脚本：只保留最近 2 个安装包，其余归档或删除。

---

### P3-H｜仓库没有 README

**证据**：根目录 `ls | grep -i readme` 无结果。旧评估里提到「README 已论证隐私立场」，但当前目录下**没有 README 文件**（可能在别处或已删）。

**建议**：补一份 README，至少写清：这是什么、怎么跑（`npm run app`）、怎么验证（`npm run gate`）、隐私取舍（为什么不接 Safe Browsing / 不做 HTTPS 中间人）、已知边界（不签名、`0.0.1`）。

---

## 四、建议路线图

| 阶段 | 事项 | 预估 | 验收口径 |
|---|---|---|---|
| 本周 | README + `npm run gate`（typecheck+test+verify）串联 | 2h | 一条命令跑完三道闸，失败退出码非 0 |
| 本周 | release 目录清理脚本（保留最近 2 个） | 0.5h | `release/` 从 580 MB 降到 ~240 MB |
| 两周 | ESLint + Prettier + editorconfig 落地 | 1d | lint 退出码可控，格式化一次性提交 |
| 两周 | IPC 统一注册器，默认 `guard: true` | 1d | 未声明 `guard:false` 的新接口从内容视图调用必被拒 |
| 两周 | 标签固定 + 标签数提示 + 右键补「复制/静音」 | 1d | 固定标签不参与 Ctrl+Tab 循环、不被「关闭其他」波及 |
| 一个月 | 下载面板搜索 + 状态 Tab + 上限 1000 | 1d | 1000 条记录下搜索响应 < 100ms |
| 一个月 | 阅读模式（本地正文提取，不联网） | 2d | 打开长文页面可切阅读视图，图片保留 |
| 一个月 | `main.mjs` 按域拆分 IPC 注册 | 2-3d | `main.mjs` 降到 2000 行以内，`verify:all` 全绿 |
| 视需要 | 代码签名 + 语义化版本 | 2d | `signtool verify` 通过；版本随 buildSeq 递增 |

---

## 五、这份建议的边界

- **全部结论来自源码阅读**，我没有启动 GUI 做人工点选，所以「交互手感」「动画流畅度」类判断不是实测体感；
- **未跑完整门禁**：`npm test` / `verify:all:fast` 我只确认了脚本结构与修正痕迹，没有实际执行，因此「测试是否全绿」不在本报告断言范围内；
- **旧评估的评分（75/100）我不沿用**：它基于 11-15 的 build#18，而当前代码已修复其中 19 项，直接套用会低估现状，也会把已修项误报成待办；
- 若需要，我可以再单独跑一次门禁并用真实输出给出新的分维度评分——但那属于另一轮工作。

---

*本报告由 Tabbit 基于当前源码实证生成，每一条待办均可通过文中标注的文件与行号复核。*
