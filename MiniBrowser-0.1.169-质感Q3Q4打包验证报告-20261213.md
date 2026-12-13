# MiniBrowser 0.1.169 · Q3 动效编排 + Q4 排版精度 打包验证报告

日期：2026-12-13
版本：0.1.169（buildSeq=169）
范围：Q3 动效编排、Q4 排版精度（继承 Q1/Q2 轻盈阴影档与 K 系列配色）
约束：先只打包验证；用户随后要求安装，已补做静默安装、安装版回读与启动（见第 5 节）。

---

## 1. 交付产物

| 项 | 值 |
| --- | --- |
| 安装包 | `release/MiniBrowser-0.1.169-20261213024501-nsis.exe` |
| 大小 | 150.1 MB |
| SHA-256 | `da078d7754a8910c41bd249d465f7652b4436d73e3a7d9e0c9b0d421b63002a8` |
| 包清单 | 226/226 全部与源码一致 |
| 签名 | 未签名（本机自用已知取舍；分发需 OV 证书） |

---

## 2. 本轮做了什么

全部改动集中在 `app.css` 末尾新增的一块 **Q3–Q4 覆盖层**（紧接 Q1–Q2 块之后），旧块原样保留，可整块回滚。零 IPC、`main.mjs` 零加行、不动 `liquid-start.js`。

### Q3 · 动效编排
- **首次加载/模式切换 stagger**：`app.js:16666` 只对流式追加的新节点打 `[data-fresh]`，全量重建不带该标记。据此让普通消息行按渲染顺序错峰 `0/30/60/90/120/150ms`，第 7 条起与第 6 条同时出现（上限 6 条）。
- **流式追加不 stagger**：带 `[data-fresh]` 的行强制 `animation-delay: 0ms !important`，时长收敛到 `--dur-1`（120ms）短落位，避免刷屏变慢。
- **事件卡收敛**：`.ai-action` / `.rt-bubble-sys` 从旧 420ms + 90ms 错峰改为 `q-row-in` + `--dur-2`（180ms）+ 零延迟。
- **按压微反馈**：`.ai-send:active` / `.ai-followups button:active` 从 `scale(.9)` 收敛到 `scale(.98)`；可点确认卡 hover 上移 1px、阴影升一级（el-2 → el-3）。
- **纪律**：只动 `transform/opacity`，零 rAF，不引入 JS 库；所有新动画 ≤ 280ms（`--dur-3` 上限），复用 `--ease-out`。
- **降效兜底**：`prefers-reduced-motion` 下 `animation/transition/transform` 全部 `none !important`。

### Q4 · 排版精度
- 数字 `font-variant-numeric: tabular-nums`：覆盖 `.find-count`、`.ai-file-change`、`.ag-progress`、`.mgr-progress` 及 `[class*='count'] / [class*='token'] / [class*='timer']`。
- 标题 `text-wrap: balance`：预览窗标题、`.ag-title`、`.as-title`、`.wb-companion-title`、`.ai-main h1/h2/h3`、浮层面板 h2/h3。
- 正文 `text-wrap: pretty`：`.ai-log .rt-bubble p`、`.ai-rich p`、`.ai-md p`。
- 字号、行宽、字体栈一律未动（L 系列已定）。

---

## 3. 改动文件清单

**视觉**
- `app.css` — 末尾追加 Q3–Q4 覆盖块（可整块回滚）

**门禁与探针**
- 新增 `scripts/check-motion.mjs` — Q3/Q4 静态门禁（37 项）
- 新增 `scripts/check-motion-ui.mjs` + `scripts/motion-ui-child.mjs` — 真机 computed-style 回读（17 项）
- 修改 `scripts/check-ui-tokens.mjs` — 补 Q3/Q4 契约（+6 项）
- 修改 `package.json` — 新增 `motion:check` / `motion:ui:check`
- 修改 `scripts/verify-all.mjs` — `motion:check` 并入 fast 编组
- 修复 `scripts/quality-ui-child.mjs` / `scripts/k-ui-child.mjs` — 探针不再假定启动主题为深色，先切深色举证、结束恢复原主题（只动脚本，未动 CSS）

---

## 4. 验证结果

### 静态门禁
| 门禁 | 结果 |
| --- | --- |
| `motion:check`（Q3/Q4 静态） | **37/37 ALL PASS** |
| `ui:tokens:check`（含 Q3/Q4 契约） | **164/164 通过** |
| `quality:check`（Q1/Q2 回归） | 20/20 通过 |
| `color:contrast:check`（K 系列回归） | 35/35 通过 |
| `main-line-budget` | 退出码 0（主进程零加行） |

### 真机 computed-style 回读（源码态 / 打包态）
| 探针 | 源码态 | 打包态 |
| --- | --- | --- |
| `motion:ui:check` | **17/17 ALL PASS** | **17/17 ALL PASS** |
| `quality:ui:check` | **18/18 ALL PASS** | **18/18 ALL PASS** |
| `k-ui`（配色） | **18/18 ALL PASS** | **18/18 ALL PASS** |

实测关键值：6 行错峰延迟 `0/0.03/0.06/0.09/0.12/0.15s`，第 7 行同 `0.15s`；`[data-fresh]` 行 `0s / 0.12s`；事件卡 `0.18s / 0s`；数字 `tabular-nums`；标题 `balance`；正文 `pretty`；明暗双主题同构，探针结束已恢复用户原主题。

### 全量门禁
- `verify:all:fast` **65/66**，唯一失败是既有截图命名问题（`store:meta:check` → `.screenshots/p3-hero-1366x768-veil.png` 不存在），与 Q3/Q4 无关，历次报告均记录为无关项，本轮未动。
- 新增 `motion:check` 已确认在 fast 编组执行并 PASS。

### 打包产物
- `update:check` 9/9，buildSeq=169 通道自洽。
- `package:hash` 15 PASS / 2 WARN（未签名，本机自用已知取舍）/ 0 FAIL。

---

## 5. 安装验证（用户随后要求安装，已补做）

- 静默安装 `installer.exe /S` 返回码 **0**；安装前无运行实例。
- 安装目录 `resources/app/electron/version-meta.json` = **0.1.169 / buildSeq=169**。
- 安装目录 `app.css` SHA-256 `b7ce9e6805a565ce9ac559704671931ee434f0625c5e06056fac07730a737d3c`，与 `release/win-unpacked/resources/app/app.css` **逐字节一致**。
- 安装版三套真机回读：`motion:ui:check` **17/17**、`quality:ui:check` **18/18**、`check-k-ui.mjs` **18/18**，均 ALL PASS；证据留档 `release/{motion,quality,k-ui}-evidence/after-installed.json`。
- `installed:check` / `installed:desktop` / `installed:mcp` **全部通过**。
- 安装版已启动（4 进程），供人工在对话页实际看 stagger、按压微缩与数字/标题排版。

---

## 6. 口径与待办

- 脚本只能证明「计算样式落地、时长/延迟正确、对比度达标」，**动效是否顺滑、排版是否高级最终仍需安装版人眼与手感定夺**。安装版已启动，观感确认后再决定是否继续 Q5 收口。
- `version-meta.json`（buildSeq=169）与本轮全部改动**尚未 commit**，记得随源码一起提交。
- 探针修复只改脚本，未触碰任何视觉层；上一轮「截图通道」的 `UnknownVizError` 重试与 `setTheme()` 切题逻辑保持不变。
