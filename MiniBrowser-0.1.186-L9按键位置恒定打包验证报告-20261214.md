# MiniBrowser 0.1.186 · L9 配色主题按键位置恒定 打包验证报告

日期：2026-12-14

## 需求

统一主题配色更改时，各主题按键位置不变，只改变配色（用户截图：29 套配色按钮规整 2 列，当前高亮「苔原呼吸」）。

## 改动摘要

根因两层：
1. `.skin-seg` 基础是 `flex-wrap`，仅 8 套 skin 有"2 列 grid"特例 → 切到别的主题按钮乱排。
2. 24 条主题滚动条宽度（6/8/10/12px vs 默认 9px）+ 5 条抽屉边框宽度（2/3px vs 默认 1px）改变容器尺寸 → 按钮整体位移。

修复：
- `app.css` — `.skin-seg` 改为**全部主题统一**的固定 2 列 grid + 长名省略号；删除 8 套特例块；主题滚动条宽归一 9px、抽屉边框宽归一 1px（颜色/背景/圆角全保留）。
- `app.js` — 零改动（`Object.entries(SKINS)` 顺序渲染不变，`applySkin` 从不重排 DOM）。
- 新增门禁/探针：`scripts/check-l9-ui.mjs` + `l9-ui-child.mjs`，`npm script l9:ui:check`；`check-ui-tokens.mjs` +3 条、`check-aichat.mjs` +1 条 L9 契约。

## 安装包

- 文件：`release/MiniBrowser-0.1.186-20261214130919-nsis.exe`
- 大小：150.2 MB
- SHA-256：`81fc1d7d1ce32281146be881a65a72a2ef04b6a59dafbef18af95cb530500d07`
- buildSeq=186，未签名（本机自用；外部分发需 OV/EV）
- 包清单 231/231 与源码一致

## 验证结果（全部实测）

| 项目 | 结果 |
|---|---|
| `ui:tokens:check` | 174/174 通过（171→174，+3 条 L9 契约） |
| `aichat:check` | 242/242 通过（241→242，+1 条 L9 接线） |
| `verify:all:fast` | **72/72 ALL_GREEN** |
| L9 真机探针（源码态） | 5/5 ALL PASS |
| L9 真机探针（打包态 win-unpacked） | 5/5 ALL PASS |
| L9 几何恒定性 | 跨 6 套主题（default/aurora-page/neon/moss/pixel/motion）29 按钮顺序 + x/y/w/h 逐像素一致 |
| `package:hash` | 15 PASS / 2 WARN（未签名） |
| `update:check` | 9 项全过，buildSeq=186 |
| 静默安装 | NSIS 退出码 2（覆盖安装旧卸载步骤），目录写入完整、版本 0.1.186 |
| 安装哈希 | app.js / app.css / index.html 与解包逐字节一致；app.css 含 L9 修复 |
| `installed:check` / `installed:desktop` / `installed:mcp` | 全通过 |
| 安装版启动 | 4 进程正常（注意须清除继承的 `ELECTRON_RUN_AS_NODE`） |

证据：`release/l9-ui-evidence/after.json`（源码态）、`after-packed.json`（打包态）。

## 说明

- **并行构建**：核对时发现 0.1.185（20:55）是并行会话用 20:42 的旧 app.css 打的，不含 L9；L9 于 21:03 落盘，故在 185 基础上重打 186。
- **启动坑**：本会话环境残留 `ELECTRON_RUN_AS_NODE`，直接双击/命令行启动 exe 会被 Electron 当 Node 跑（`--version` 返回 v24.22.2）；启动须 `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS .../omnibox-queryparser.exe`。这只影响本自动化会话，不影响用户正常双击桌面图标。
- **边界**：主题仍可自由改颜色/背景/圆角/字号；滚动条宽与抽屉边框宽被统一为默认值，这是"位置不变"的必要代价。窗口尺寸变化引发的重排属正常响应式行为。
- 本次改动**未提交未推送**；`electron/version-meta.json`（buildSeq=186）需随源码一并 commit，否则 update:check 漂移。
