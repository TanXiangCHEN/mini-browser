# MiniBrowser 0.1.121 安装验证报告（2026-12-04）

> 目的：把 P3（受控只读 Shell）从「已提交源码」推进到「已打包、已安装、真机闭环验证」。
> 关键：0.1.120 安装版只含 P1/P2；本版是 P3 首次进入可运行安装包的版本。
> 口径：只写有证据的事实。未跑的慢档门禁、未签名、显示层瑕疵单独声明，不合并宣称通过。
> 关联：P3 冒烟 `.tmp/verify-installed-0121.mjs`（安装版 CLI 模块 + 真实 PowerShell，隔离临时目录）；P1/P2 回归 `.tmp/verify-installed-0121-p1p2.mjs`（独立 userData + CDP 9346，bridge 17860，真实令牌）。

## 1. 环境与产物

| 项 | 值 |
|---|---|
| 版本 / buildSeq | 0.1.121 / 121（`release/latest.json`、`electron/version-meta.json`） |
| 安装包 | `release/MiniBrowser-0.1.121-20261204045710-nsis.exe` |
| sha256 | `9142e0acee83689718a988346bd3e83d3f0fed7b746bccb84e638a09a9dd9e59` |
| 大小 | 149.8 MB |
| Electron | 45.3.2（构建时安全门禁 14 PASS / 1 WARN：npm 源不可达，改跑 `security:check` 手动确认） |
| 安装目录 | `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser\` |
| 本批纳入的新实现 | P3：`electron/cli/runner.mjs` 三条 `shell.*` 只读模板 + `registry.mjs` 的 `shell` app（均为既有文件内容更新，故包清单文件数仍为 163） |

## 2. 打包与安装步骤

1. 打包前同盘 `mv` 归档 `engine/` 与 `release/win-unpacked/`（后缀 `20261204T125610`，零删除；历史归档目录全部保留）。
2. `npm run build` → 前置安全门禁 OK；`build:engine` 产物 77.5 MB / 依赖闭包 48 包；包清单 **163/163 与源码一致**，`BUILD_EXIT=0`。
3. 打包前检测到用户浏览器 4 个实例在运行。经用户明确授权后 `Stop-Process -Force` 全部结束（`REMAIN=0`），再执行 `installer.exe /S`，**EXIT=0**。
4. `HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*` 回读：`DisplayName = omnibox-queryparser 0.1.121`、`DisplayVersion = 0.1.121`。
5. 安装目录 `electron/version-meta.json` 回读：`version=0.1.121`、`buildSeq=121`、`builtAt=2026-12-04T04:56:35.336Z`；`electron/cli/{runner,registry}.mjs`、`electron/agent/{ax,vision}.mjs` 均存在且时间戳为安装时刻。

## 3. 门禁与一致性

| 检查 | 结果 | 说明 |
|---|---|---|
| `npm run installed:check` | **五项 PASS** | 零 `node_modules`（engine 例外）、`node:sqlite` 后端、模块动态 import、首启→关闭→重开回读一致 |
| `npm run package:hash` | **163/163** | 15 PASS / 2 WARN（未签名 + 版本文件走语义校验）；0 FAIL |
| `npm run cli:check` | 源码档 76/76（见 P3 提交 `13a62ea`） | 非安装版运行结论 |
| 完整 `verify:all` 慢档 | **未实测** | 不以静态排步数充当通过结论 |

## 4. 安装版 P3 真机冒烟（8 项全 PASS）

脚本：`.tmp/verify-installed-0121.mjs`。从安装目录 `file://` 动态 import `runner.mjs` / `gate.mjs` / `registry.mjs`（零 `node_modules` 环境），用真实 `execFile` 调用系统脚本宿主；`@` 白名单指向隔离临时目录，用后即删，不触碰用户文件。

| # | 项 | 证据 |
|---|---|---|
| 1 | 版本回读 | `version=0.1.121`、`buildSeq=121` |
| 2 | CLI 模块齐全 | `runner/registry/gate/capabilities/deps.mjs` 均在；runner 含 `shell.version/info/list`，registry 含 `shell` app |
| 3 | 注册表三条全只读 | 命令集恰为 `version/info/list`，全部 `mutating:false` |
| 4 | `shell.version` | 真实回读 `5.1.26100.9444` |
| 5 | `shell.info` | 回读系统标题与版本（中文标题在本机终端显示有编码瑕疵，见第 5 节） |
| 6 | `shell.list(@data)` | 列出白名单临时目录内 `alpha.txt`、`beta.txt` |
| 7 | 越权与未知命令拒绝 | `@evil` → `REF_NOT_ALLOWED`；`shell delete` → `UNKNOWN_LOCAL_COMMAND` |
| 8 | 确认闸只读直跑 | `version`/`info` 经 `gate.submit` 直接执行，`pending=undefined`、`ok=true` |

## 5. 安装版 P1/P2 回归（11 项全 PASS）

脚本：`.tmp/verify-installed-0121-p1p2.mjs`（由 0.1.120 冒烟脚本按版本号派生）。走真实桥接链路：UI 入口开桥 → 48 位令牌 → `POST /act?verbose=1`，`about:blank` + CDP 注入 DOM，不触碰用户资料。

| # | 项 | 证据 |
|---|---|---|
| 1–5 | 版本、模块随包、开桥、令牌、compact 帮助 | `ax.mjs=true`、`vision.mjs=true`；帮助含 `mode` / `see` / `clickAt` |
| 6–7 | **P1** `observe(mode:"ax")` → `click(e1)` | `ref=e1 / role=button / name=点这里`；点击后 `out=AX_CLICKED` |
| 8–10 | **P2** `see()` → `clickAt(v1,197,158)` | 缩略图 1024×526、`imageScale=0.8205`；换算到 `(240.1,192.57)`，`verified=true`、`out=AX_CLICKED` |
| 11 | **P2** 空点不误报 | 点 `(5,5)` 命中 `HTML` → `verified=false` |

## 6. 边界与未收口

- **显示层瑕疵（未改代码）**：`shell.info` 回读的中文系统标题在终端呈乱码。根因是 `runner.mjs` 的 `capture()` 用 `exec` 默认 UTF-8 解码，而本机系统脚本宿主（PS 5.1）中文输出为系统 ANSI 编码。影响仅限可读文本展示，`shell.version` / `shell.list` 的 ASCII 输出不受影响，不改变命令功能与安全边界。修复需改 `capture()` 的解码策略并重新打包，**本轮未做**。
- 安装包**未签名**：维持既定取舍；正式分发仍需 OV/EV 或 MSIX。
- 安装前的用户浏览器实例按用户授权已关闭；安装后系统自动拉起的 4 个实例为默认 userData 的正常运行实例。冒烟端口 17860 已释放（9346 仅 `TimeWait` 残留，无持有进程）。
- 冒烟脚本在 `.tmp/`，未纳入版本库；既存未提交改动（MSIX 签名手册、blocklist.json、version-meta.json、build-store.mjs、0.1.120 报告、P1 后变更规则文档、差距分析文档、归档的 `_engine-backup` 目录）均未触碰。
- 本轮未打包 MSIX / 便携版，只做 NSIS 安装版。

**结论**：0.1.121 达到「已安装验证」口径，是 P3 首个可运行安装版；P3 8/8 与 P1/P2 回归 11/11 真机判据全绿，安装完整性与首启回读无回归。中文标题乱码为已记录的显示层瑕疵，不影响上述结论。
