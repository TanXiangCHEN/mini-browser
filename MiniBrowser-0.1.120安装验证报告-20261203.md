# MiniBrowser 0.1.120 安装验证报告（2026-12-03）

> 目的：把 P1（CDP AX 语义快照）/ P2（视觉兜底）从「已提交源码」推进到「已打包、已安装、真机闭环验证」。
> 关键：0.1.119 安装版不含 P1/P2；本版是两者首次进入可运行安装包的版本。
> 口径：只写有证据的事实。未跑的慢档门禁、未签名、真人外部效度缺口单独声明，不合并宣称通过。
> 关联：冒烟脚本 `.tmp/verify-installed-0120.mjs`（独立 userData + CDP 9346，bridge 17860，真实令牌）。

## 1. 环境与产物

| 项 | 值 |
|---|---|
| 版本 / buildSeq | 0.1.120 / 120（`release/latest.json`、`electron/version-meta.json`） |
| 安装包 | `release/MiniBrowser-0.1.120-20261203154247-nsis.exe` |
| sha256 | `b85dc4dddfc00d1ed734f8440e71957ff5bbeb74dac10f420fa8ba21a25929aa` |
| 大小 | 157,091,811 字节量级（149.8 MB） |
| Electron | 45.3.2（构建时安全门禁 1 条 WARN：npm 源不可达，改跑 `security:check` 手动确认） |
| 安装目录 | `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser\` |
| 本批纳入的新实现 | P1 `ax.mjs`（AX 语义树 + eN ref + 导航失效）；P2 `vision.mjs`（截图标注 + 缩略图坐标 + 坐标点击 + 回读） |

## 2. 打包与安装步骤

1. 打包前同盘 `mv` 归档 `engine/` 与 `release/win-unpacked/`（后缀 `20261203T234125`，零删除）。
2. `npm run build` → 前置安全门禁 14 PASS / 1 WARN / 0 FAIL → OK；`build:engine` 产物 77.5 MB / 依赖闭包 48 包；包清单 **163/163 与源码一致**（较 0.1.119 的 161 多 2 个，正是 `ax.mjs` + `vision.mjs`）。
3. 确认无运行中的安装实例后执行 `installer.exe /S`，**EXIT=0**（Git Bash 下 `START /WAIT` 会给假成功，故不用）。
4. `HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*` 回读：`DisplayName = omnibox-queryparser 0.1.120`、`DisplayVersion = 0.1.120`。
5. 安装目录 `resources/app/electron/version-meta.json` 回读：`version=0.1.120`、`buildSeq=120`、`builtAt=2026-12-03T15:41:55.603Z`、`channel=stable`。
6. 安装目录 `electron/agent/{ax,vision}.mjs` 均存在。

## 3. 门禁与一致性

| 检查 | 结果 | 说明 |
|---|---|---|
| `npm run installed:check` | **五项 PASS** | 零 `node_modules`（engine 例外）、`node:sqlite` 后端、模块动态 import、首启→关闭→重开回读一致 |
| `npm run package:hash` | **163/163** | 15 PASS / 2 WARN（未签名 + 版本文件走语义校验）；0 FAIL |
| `npm run verify:all:fast` | 源码档 57/57 ALL_GREEN（见上一批提交） | 非安装版运行结论 |
| 完整 `verify:all` 慢档 | **未实测** | 不以静态排步数充当通过结论 |

## 4. 安装版真机冒烟（11 项全 PASS）

脚本：`.tmp/verify-installed-0120.mjs`。启动独立 userData + CDP 9346，通过 UI 入口 `agentSetEnabled(true)` 开桥（等价人工点机器人按钮），用 `agentConnectText()` 取真实 48 位令牌，全部动作走 `POST /act?verbose=1`。页面为 `about:blank` + CDP 注入 DOM，不触碰用户资料。

| # | 项 | 证据 |
|---|---|---|
| 1 | 版本 0.1.120 | `version-meta.json` + UI 标题 |
| 2 | P1/P2 模块随包 | `ax.mjs=true` / `vision.mjs=true` |
| 3 | 桥可由 UI 入口开启 | `enabled=true`、`baseUrl=http://127.0.0.1:17860` |
| 4 | 接入文本含令牌 | 长度 48 |
| 5 | compact 帮助含新能力 | `snapshot([limit,mode])` / `see([maxEdge])` / `clickAt(ref,x,y[,source])` |
| 6 | bridge `goto about:blank` | `tabId=tab-1-…` |
| 7 | **P1** `observe(mode:"ax")` | `ref=e1`、`role=button`、`name=点这里`、`mode=ax` |
| 8 | **P1** `click(e1)` 真实生效 | 页面 `out=AX_CLICKED` |
| 9 | **P2** `see()` | `ref=v1`、缩略图 1024×526、`imageScale=0.8205`、标注图 base64 约 45.9 KB |
| 10 | **P2** `clickAt(v1,197,158)` | CDP 点 `(240.1,192.57)` → `verified=true`、`out=AX_CLICKED` |
| 11 | **P2** 空点不误报成功 | 点 `(5,5)` 命中 `HTML` 背景 → `verified=false`（符合「没变化不算已证明」口径） |

## 5. 边界与未收口

- 安装包**未签名**：首装触发 SmartScreen，维持既定决策；正式分发需 OV/EV 或走 MSIX。
- **运行中的旧实例仍用旧代码**：安装前用户自带浏览器进程（默认 userData）未关闭，磁盘已是 0.1.120，但内存里仍是 0.1.119。要实际用上 P1/P2，需**完全退出并重启**浏览器。
- 冒烟脚本在 `.tmp/`，未纳入版本库；`docs/MSIX-OV-Sideload签名手册.md` 与 `scripts/build-store.mjs` 的既存未提交改动未触碰。
- 本轮未打包 MSIX / 便携版，只做 NSIS 安装版。

**结论**：0.1.120 达到「已安装验证」口径，是 P1/P2 首个可运行安装版；11/11 真机判据全绿，安装完整性与首启回读无回归。
