# MiniBrowser 29 主题版更新验证报告

日期：2026-12-14
来源包：`MiniBrowser-29Themes-DeAI-UI10-0.1.180-Portable.zip`（微信临时目录，197,121,344 字节）
版本：0.1.180 · 29 主题 / 去 AI 化 / UI10 几何统一增强版

## 一、执行内容（按用户选择）

用户选择两项：**解压为独立绿色版** + **同步源码到工作区**。未覆盖 `%LOCALAPPDATA%\Programs\omnibox-queryparser` 安装版（桌面快捷方式仍指向旧版，如需切换另行确认）。

### 1. 独立绿色版
- 解压至：`D:\hhhhhhhhh\MiniBrowser-29Themes-0.1.180\MiniBrowser-29Themes-DeAI-UI10-0.1.180\`（451 MB，2509 文件）
- ZIP CRC 全量校验通过（`testzip()` 返回 None）；UTF-8 中文文件名正常，无乱码。
- 启动：双击目录内 `Start MiniBrowser.bat` 或 `omnibox-queryparser.exe`；SmartScreen 选「更多信息 → 仍要运行」。
- 数据隔离：默认沿用 `%APPDATA%\omnibox-queryparser`（保留上次主题/设置）；完全隔离可加 `--user-data-dir="<解压目录>\UserData"`。

### 2. 源码同步到工作区 `D:\hhhhhhhhh`
逐文件 hash 比对后，仅同步真正变化的 7 个文件（`package.json` 与各 `node_modules/*/package.json` 的打包精简版未覆盖工作区完整版）：

| 文件 | 变化 |
|---|---|
| `app.js` | 1081521 → 1118758 |
| `app.css` | 394435 → 625592（29 套主题代码） |
| `electron/main.mjs` | +6 行：`window:chrome-theme` 支持自定义 hex 配色（白名单校验） |
| `electron/preload.cjs` | `setChromeTheme` 增加 color/symbolColor 参数 |
| `assets/deai/sakura-branch.svg` 等 3 个 SVG | 新增，去 AI 位图的手绘替代 |

- 同步前备份：`D:\hhhhhhhhh\.workbuddy\backups\source-before-29themes-20261214-184024\`
- 同步后 7 个文件 SHA-256 与 zip 内**逐字节一致**（ALL MATCH）。
- 29 套主题终检：`data-skin` 28 + default 基础态 = 29；去 AI 化 SVG 路径 `assets/deai/*.svg` 3 处引用正确。

## 二、门禁验证（verify:all:fast）

结果 **66/70**。经"旧文件基线对照"精确归因：

| 失败项 | 归因 | 处理 |
|---|---|---|
| `manager:check` M5 棘轮等式 | **本次引入**：main.mjs 6064→6070 | ✅ 已修：`scripts/main-line-budget.mjs` 预算 93→87（上限 6157 不变，符合只降不升）；复验 44/44 |
| `test` 棘轮等式 | **本次引入**：同上 | ✅ 已修；复验该项通过 |
| `test` 决策文档 ENOENT | 工作区原有（文档从未纳入 git、本机无副本，基线同样失败） | 未动，不编造文档 |
| `aichat:check` 起始页 opacity | 工作区原有（基线同样失败） | 未动 |
| `ui:tokens:check` 169/172 | **本次引入**：新 app.css 带来 207 处未收敛字号 / 151 处圆角 + Q2 blur | 新主题固有特征，为保持与 zip 源码逐字节一致未改；如需收敛须单独决策 |

修复棘轮后预计 **68/70**（余 2 项为工作区原有问题 + ui:tokens 新主题特征，均非功能回归）。

## 三、主进程行数契约

- 实测 6070 / 上限 6157 / 预算 87（只降不升纪律保持）。
- 真相源 `scripts/main-line-budget.mjs` 已同步更新注释与常量。

## 四、后续可选

1. 桌面快捷方式切到 29 主题绿色版（现仍指向旧安装版，未改）。
2. 若要把 29 主题做成正式安装包（NSIS/MSIX），用更新后的工作区源码重新打包。
3. ui:tokens 收敛（207 字号 / 151 圆角）如需处理，单独排期，避免与 zip 源码一致性冲突。
