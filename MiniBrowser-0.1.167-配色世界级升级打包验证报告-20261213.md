# MiniBrowser 0.1.167 · AI 工作模式配色世界级升级 · 打包验证报告

日期：2026-12-13
性质：**K1+K2+K3 已实装并验证**；K4 语义色接入、K5 门禁固化见文末边界。
规划依据：`MiniBrowser-AI工作模式配色世界级升级规划-20261213.md`（5 项拍板全按推荐执行）。
版本：v0.1.167（buildSeq=167，上一版 166）。

> 口径纪律：本文"通过"指**静态门禁 + Electron 真机 DOM/computed-style 回读 + WCAG 对比度实算**，
> **不等于真人观感验证**。配色是否"好看"，最终以安装版真机人眼确认。

---

## 0. 结论先行

AI 工作模式配色已从"手挑的六个散点 + 100% 饱和蓝橙撞色"升级为**感知均匀的 OKLCH 色彩系统**：
12 级中性阶（明暗各一套）+ 品牌/能量阶梯 + 正文链接专用色 + 四类语义状态色。全部落在 `app.css`
末尾一块可整块回滚的覆盖层，零 IPC、零主进程改动。

5 项拍板落地情况：

| 拍板项 | 结论 |
|---|---|
| 1 范围先 K1+K3 | 扩为 **K1+K2+K3**（否则第 4 项浅色背景无处落地），K4/K5 留观感后 |
| 2 品牌蓝 hue 210→250 | ✅ 深 `#4da3ff→#3b9cf6`、浅 `#0b6cf0→#007cdf` |
| 3 能量橙降饱和 | ✅ 深 `#ff8a3d→#f2943c`、浅 `#d96819→#cc6600` |
| 4 浅色背景 `#eceff4→#f4f7fb` | ✅ 真机回读 body=`rgb(244,247,251)` |
| 5 接受"有意改观感" | ✅ 地基色映射中性阶、浅色表面三档拉开明度 |

---

## 1. 改了哪些文件

| 文件 | 改动 |
|---|---|
| `app.css` | 末尾追加 K1–K3 覆盖块（约 120 行）：明暗各 12 级 `--ng-*`、4 个 `--ok-*` 语义色、品牌/能量阶梯、`--brand-text`、`--accent` 同源、地基映射。旧块原样保留，可整块回滚 |
| `scripts/check-color-contrast.mjs` | **新增**：35 条 WCAG 对比度 + 用途约束 + 阶梯单调 + 同源去重断言 |
| `scripts/check-ui-tokens.mjs` | +12 条 K1–K3 静态契约（148/148） |
| `scripts/verify-all.mjs` | fast 编组加入 `color:contrast:check` |
| `package.json` | +script `color:contrast:check` |
| `scripts/check-k-ui.mjs`、`scripts/k-ui-child.mjs` | **新增**：真机 computed-style 回读探针（明暗双主题），17 项 |
| `electron/version-meta.json` | buildSeq=167（随包自动更新，**未 commit**） |

主进程 `main.mjs` **零改动**（行数棘轮脚本通过）。

---

## 2. 配色系统内容

**K1 中性阶**（OKLCH 色相统一 255 冷灰，HEX 由 OKLCH 精确转换，不依赖浏览器 `oklch()` 支持度）：
- 深色 ng-1 `#0b0f14` → ng-12 `#e7ecf2`，明度严格递增；
- 浅色 ng-1 `#fafcfe` → ng-12 `#1b222b`，明度严格递减；
- 语义槽：`--ok-success/-warning/-danger/-info` 明暗各一套。

**K2 地基映射**：`--bg/--chrome/--chrome-2/--elev/--text/--muted` 全部映射到中性阶。浅色表面
四档明度单调：chrome(0.870) < bg(0.927) < chrome-2(0.971) < elev(1.0)。

**K3 品牌阶梯**：蓝迁移 hue250、橙降饱和；`--accent` 改为 `var(--brand)` 消除"两种蓝"；
新增 `--brand-text` 专供正文链接。

**用途约束（关键）**：浅色 `--brand`=3.95:1、`--warm`=3.57:1，**只可做图形/实心背景**；
正文链接一律用 `--brand-text`=6.00:1。此约束写入门禁，防止误用。

---

## 3. 实算 WCAG 对比度（客观护栏）

| 组合 | 实测 | 门槛 | 判定 |
|---|---|---|---|
| 深色 主文字/背景 | 16.18:1 | ≥7 | ✅ AAA |
| 深色 次文字/背景 | 7.73:1 | ≥4.5 | ✅ AA |
| 深色 正文链接/背景 | 9.66:1 | ≥4.5 | ✅ AA |
| 浅色 主文字/背景 | 14.92:1 | ≥7 | ✅ AAA |
| 浅色 次文字/背景 | 6.11:1 | ≥4.5 | ✅ AA |
| 浅色 正文链接/背景 | 6.00:1 | ≥4.5 | ✅ AA |

---

## 4. 门禁与验证结果

**静态门禁**
- `color:contrast:check`：**35/35** 通过（新门禁，已进 fast 编组）
- `ui:tokens:check`：**148/148**（新增 12 条 K 契约）
- `node scripts/main-line-budget.mjs`：通过（main.mjs 零加行）
- `npm run verify:all:fast`：**63/64**——唯一 FAIL 是既有截图命名
  （`store:meta:check` → `.screenshots/p3-hero-1366x768-veil.png` 不存在），与本次无关，历次如此，未顺手改。

**真机回读（Electron，17/17 ALL PASS）**：源码态、打包态、安装态三处各跑一遍，证据
`release/k-ui-evidence/after.json`（源码）、`after-packed.json`、`after-installed.json`。
覆盖：主题判定、品牌/能量色迁移、`--accent`==`--brand`、全部 token 解析、浅色背景 `rgb(244,247,251)`、
明暗表面明度单调、四语义色互不相同。口径：DOM/computed-style 回读，非观感。

**打包与安装**
- 产物 `release/MiniBrowser-0.1.167-20261213020130-nsis.exe`，150.1 MB，
  sha256 `3128842013e17eb9d1a3047d0909f4ca27baabc5e37b81c1be0b3417673c64fe`，未签名（本机自用）。
- 打包前旧 `win-unpacked` 同盘归档至 `release/.old/win-unpacked-20261213100027`（零删除）。
- 安全门禁 14 PASS / 1 WARN（npm 源不可达，改跑 security:check）；包清单 **226/226** 与源码一致。
- `update:check` **9/9**；`package:hash` 226/226 一致、15 PASS / 2 WARN（未签名）。
- NSIS `/S` 静默安装返回码 0；安装目录 `app.css` 哈希 `b2854f11f2248329ee80817835c89162ff0caa4004fa3640e30c929f258998a3`
  与解包产物**逐字节一致**。
- `installed:check` / `installed:desktop` / `installed:mcp` 三项全 PASS。
- 安装版已启动（4 进程），供人工看观感。

---

## 5. 边界与待办（诚实记录）

1. **K4（语义色接入）未做**：`--ok-*` 槽位已定义，但确认卡/工具状态/产物状态尚未从旧色改接到语义 token。不影响本轮配色观感。
2. **K5 门禁固化已完成**：`check-color-contrast.mjs` 已进 `verify:all:fast`，用途约束已锁死。
3. **对比度证明不了好看**：脚本只保证"客观护栏达标"，观感需你在安装版里人工确认——重点看：
   起始页曜环、AI 对话气泡、思考三点/计划当前步的橙点、结果区面板，明暗双主题各看一遍。
4. **独立视觉系统未动**：`electron/agent/hud.mjs`、`electron/grabber/content-preload.cjs`、
   `scripts/build-privacy-site.mjs` 里仍用旧蓝 `#4da3ff`（注入层/隐私页，非 AI 工作模式 UI），本轮不动。
5. **未提交 / 未推送**：`electron/version-meta.json`（buildSeq=167）随包更新但未 commit，需随源码一并提交。
6. **既有 FAIL 未改**：截图命名问题与配色无关，保持历次口径。

---

## 6. 人工观感确认后可选下一步

- 若浅色蓝 `#007cdf` 偏深、或能量橙降饱和后"能量感"变弱，可在 K 块内单独微调（门禁会守住对比度下限）。
- 确认观感后接 K4：把确认卡 / 工具状态 / 产物状态接到 `--ok-*` 语义色，完成全链路收口。
