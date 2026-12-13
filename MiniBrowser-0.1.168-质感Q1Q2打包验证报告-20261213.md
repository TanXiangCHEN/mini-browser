# MiniBrowser 0.1.168 · 质感升级 Q1+Q2 打包验证报告

日期：2026-12-13
版本：v0.1.168（buildSeq=168）
范围：**Q1 光影阶梯 + Q2 表面精修（轻盈阴影档）**，按用户拍板执行。K/L/P/W 既有功能零改动。

> 口径纪律：本报告所有"验证"为门禁脚本 + Electron 真机 computed-style 回读 + 安装版截图，**不等于真人观感评价**。阴影/高光是装饰层，无 WCAG 对比度约束；"是否高级"以安装版人眼为准。

---

## 1. 做了什么

### 1.1 Q1 光影阶梯（全局 elevation 系统）

在 `app.css` 末尾追加可整块回滚的 Q 覆盖块，建立四级表面光影（明暗各一套）：

| Token | 深色 | 浅色 | 用途 |
|---|---|---|---|
| `--shadow-rgb` | `0,0,0` | `30,50,80`（深蓝黑，避免死灰） | 阴影基色，明暗分流 |
| `--el-1` | 双层 rgba，α .20/.14 | 双层，α .07/.05 | 对话气泡（贴底纸片微浮起） |
| `--el-2` | α .22/.16 | α .09/.07 | 确认卡 / 结果区 |
| `--el-3` | α .24/.20 | α .11/.10 | 浮层面板（最重） |
| `--specular` | `inset 0 1px 0` 顶边高光（亮色 12%） | `inset 0 1px 0` 白 92% | 所有抬升层同向高光 |

- **轻盈档已落实**：深色 6 层 α 上限实测 `.24`（≤.30）、浅色 `.11`（≤.15）；ambient 层 y 偏移 1/2/4px 递增，direct 层 blur 6/18/36px 递增——视重三级单调，不厚重。
- **四级分配**：`el-0` 顶栏/侧栏结构面**不挂阴影**；`el-1` 挂 `.ai-log .rt-bubble`（承载背景的真实元素，非布局容器 `.rt-bubble-main`）；`el-2` 挂 `.ai-confirm`（替换旧单条 `0 6px 22px`）；`el-3` 挂 `.ai-ext-panel` / `.ai-preview-win`。
- **同向高光纪律**：所有抬升层统一 `inset 0 1px 0`（顶部），消除"拼贴假界面"感。

### 1.2 Q2 表面精修

- **玻璃只点状用于浮层**：`--glass-bg`（半透明底）+ `--glass-blur: blur(12px) saturate(1.2)` 只挂 `.ai-ext-panel` / `.ai-preview-win`；**消息流 `.ai-log` 内 0 处 backdrop-filter**——保长文本可读性与性能。
- **hairline 核对不重复改**：K2 已把边框统一走 ng 阶 / color-mix，Q 块仅断言不回退，避免双轨打架。
- **克制边界**：不碰 `liquid-start.js`、不改 K 配色值、不改 L 排版节奏、`main.mjs` 零加行、零 IPC、零数据层。

### 1.3 改动文件

- `app.css`：末尾追加 Q1–Q2 覆盖块（约 55 行）。
- `scripts/check-quality.mjs`（新）：静态结构门禁 20 项。
- `scripts/check-quality-ui.mjs` + `scripts/quality-ui-child.mjs`（新）：真机 computed-style 回读 17 项。
- `scripts/check-ui-tokens.mjs`：+10 条 Q 静态契约（158/158）。
- `scripts/verify-all.mjs`：fast 编组加入 `quality:check`。
- `package.json`：+`quality:check` / `quality:ui:check` 两个 script。
- `scripts/shot-k-colors-child.mjs`：截图通道修两处已知问题——`capturePage` 偶发 `UnknownVizError` 加重试；切主题改走 `setTheme()`（起始页视觉层从内部状态读主题，直接设 `data-theme` 会被改回深色）。

---

## 2. 验证结果

### 2.1 门禁（客观）

| 检查 | 结果 |
|---|---|
| `quality:check`（Q1–Q2 静态护栏，新） | **20/20 通过** |
| `ui:tokens:check` | **158/158**（新增 10 条 Q 契约） |
| `color:contrast:check`（K 配色无回归） | **35/35** |
| `main-line-budget` | 通过（`main.mjs` 零加行） |
| `verify:all:fast` | **64/65**，`quality:check` 在编组 PASS |
| 唯一 FAIL | `store:meta:check` → 截图清单 `.screenshots/p3-hero-1366x768-veil.png` 不存在。**既有问题，与 Q 无关，历次如此，未动。** |

### 2.2 真机回读（Electron computed-style，非真人观感）

`quality:ui:check` **17/17 ALL PASS**，三个状态各一遍：

| 状态 | 结果 |
|---|---|
| 源码态（`node scripts/check-quality-ui.mjs`） | 17/17 |
| 打包态（`... release/win-unpacked/resources/app`） | 17/17 |
| 安装态（`... 安装目录/resources/app`） | 17/17 |

关键读数（深色实测）：
- 气泡 `__bubbleShadow` = `inset 高光 + rgba(0,0,0,.2) 0 1px 2px + rgba(0,0,0,.14) 0 2px 6px`
- 确认卡 = `inset + .22 0 2px 4px + .16 0 8px 18px`
- 浮层 = `inset + .24 0 4px 8px + .20 0 16px 36px`
- 三级阴影各不相同、各含双层 + 顶边高光；浮层 `backdrop-filter: blur(12px)`、气泡 `none`；明暗 token 同名同构、阴影基色分流。

证据 JSON：`release/quality-evidence/after{,-packed,-installed}.json`。

### 2.3 打包与安装

| 项 | 结果 |
|---|---|
| 产物 | `release/MiniBrowser-0.1.168-20261213022148-nsis.exe`，150.1 MB |
| sha256 | `6f2da5507564e7c589dabb9fa8bcdd059c4b0d7523d0be81c2a9ff01315b928b` |
| 包清单 | 226/226 与源码一致 |
| `update:check` | 9/9（buildSeq=168 闭环自洽） |
| `package:hash` | 15 PASS / 2 WARN（未签名，本机自用已知取舍） |
| 静默安装 `/S` | 返回码 0 |
| 安装目录 app.css 哈希 | `ce246f04…7979e`，与解包产物逐字节一致 |
| `installed:check` / `installed:desktop` / `installed:mcp` | 全 PASS |
| 安装版质感回读 | 17/17 ALL PASS |
| 打包前归档 | 旧 `win-unpacked` 同盘 move → `release/.old/win-unpacked-20261213102048`（零删除） |

### 2.4 安装版截图

`release/quality-evidence/colors-{dark,light}{,-thumb}.png`（明暗双主题，真实渲染自安装目录）。
- 深色：起始页暖光层次如常（Q 不作用于起始页，观感不变是预期）。
- 浅色：搜索框白卡片已见柔和浮起阴影（el-1 ambient+direct 落地）；切主题走 `setTheme()` 后视觉层正确重绘。

---

## 3. 边界与待办

- **Q3 动效编排 / Q4 排版精度**：本轮未做，按规划留待观感确认后再定。其中 Q4 的 `tabular-nums` 项目里已局部使用（如 `.rt-bubble-time`），但未全局铺开。
- **未提交 / 未推送**：`electron/version-meta.json`（buildSeq=168）随包更新但未 commit；本轮新增/修改的脚本与 `app.css` 同样待 commit。记得随源码一并提交。
- **签名**：本机自用未签名；外部分发需 OV/EV 证书。
- **观感最终判据**：安装版已启动（5 进程），请在**对话页**实际发几条消息看气泡阴影层次、点开确认卡和产物浮层看 el-2/el-3 的浮起感。脚本只证明"光影阶梯落地"，好不好看需要你看一眼。

---

## 4. 一句话结论

Q1+Q2 已实装、打包、安装、验证完毕：全局 elevation 阶梯（轻盈档）+ 同向顶边高光 + 浮层点状玻璃，全部落在可整块回滚的覆盖层，零主进程改动。静态门禁 20/20、真机回读三态各 17/17、包哈希与安装检查全绿；唯一 fast FAIL 是与本轮无关的既有截图命名问题。质感是否到位，请在已启动的安装版对话页人眼定夺。
