# MiniBrowser 0.1.119 安装验证报告（2026-12-03）

> 目的：把 0.1.119 的"已打包"补齐为"已安装、已回读、已冒烟"的独立留痕。
> 关键：这是 S1-2 / S1-4 / S5-3 / S4-2/S6-2 转绿后的**首个包含新实现的安装包**，
> 此前 0.1.118 安装版不含这些改动。
> 口径：只写有证据的事实；未运行的慢档门禁、未签名、真人外部效度缺口均单独声明，不合并宣称通过。
> 关联：冒烟脚本 `.tmp/verify-installed-0119.mjs`（独立 userData + CDP 端口 9345）。

---

## 1. 环境与产物

| 项 | 值 |
|---|---|
| 版本 / buildSeq | 0.1.119 / 119（`release/latest.json`、`electron/version-meta.json`） |
| 安装包 | `release/MiniBrowser-0.1.119-20261203042718-nsis.exe` |
| sha256 | `757c8c287ef4da3d5ac29d3e44c232ff10ff24a28a86959b41ecd5d4a6856f39` |
| 大小 / 构建时间 | 157,091,811 字节（约 149.8 MB）/ 2026-12-03T04:26:47.441Z |
| Electron | 45.3.2（上游最新 45.6.0、维护线 45.3.4，构建时安全门禁给 1 条 WARN） |
| 安装目录 | `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser\` |
| 本批纳入的新实现 | S1-2 内容侧划词、S1-4 页面内卡片；S5-3/S4-2/S6-2 为评测数据与门禁口径（不属运行态功能，随源码归档） |

## 2. 安装步骤与回读

1. 打包前同盘 `mv` 归档 `engine/` 与 `release/win-unpacked/`（后缀 `20261203T122631`，零删除），
   因 `build:engine` 会整删 `engine/`、electron-builder 会清 `win-unpacked`。
2. `npm run build`：前置安全门禁 14 PASS / 1 WARN / 0 FAIL → OK；
   `build:omni` + `build:reputation` + `build:engine`（引擎产物 77.5 MB / 依赖闭包 48 包）+ 打包。
3. 无运行中的安装实例，直接执行 `installer.exe /S`，**EXIT=0**
   （Git Bash 下 `START /WAIT` 会给假成功，故不用）。
4. `HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*` 回读：
   `DisplayName = omnibox-queryparser 0.1.119`，`DisplayVersion = 0.1.119`。
5. 安装目录 `resources/app/electron/version-meta.json` 回读：
   `version=0.1.119`、`buildSeq=119`、`builtAt=2026-12-03T04:26:47.441Z` 与产物一致。
6. 冒烟后优雅关闭所有残留实例（PID 6612 / 15408 / 16740 / 17660），无遗留进程。

## 3. 门禁与一致性

| 检查 | 结果 | 说明 |
|---|---|---|
| `npm run installed:check` | **五项 PASS** | 安装产物零 `node_modules`（engine 例外）、`node:sqlite` 后端、模块动态 import、首启→关闭→重开回读；指向安装目录复跑通过 |
| `npm run package:hash` | **161/161** | 包内文件哈希全量一致；15 PASS / 2 WARN 均为"未签名"或"版本文件走语义校验"既定取舍 |
| `npm run verify:all:fast` | 源码档实测（见本日工作日志） | 非安装版运行结论 |
| 完整 `verify:all` 慢档 | **未实测** | 不以静态排步数充当通过结论 |

## 4. 安装版真机冒烟（8 项全 PASS）

脚本：`.tmp/verify-installed-0119.mjs`（独立 userData + CDP 端口 9345，不污染用户资料）。

1. 安装版版本号 = 0.1.119；
2. **S1-4** `showScholarCardFloat` 函数随包在线；
3. **S1-4** 实际调用后 `[data-scholar-inline-card]` 挂载到 `#stage`，
   class=`scholar-inline-card`，关闭按钮与"复制引文"按钮齐备；
4. **S1-4** `.scholar-inline-card` 样式表随包发布；
5. **S1-2** preload 暴露 `omnibox.scholarCardFromSelection`（内容侧划词取数通道随包在线）；
6. 学术面板可开启且常驻关闭按钮在线；
7. 点击关闭按钮即关抽屉；
8. 键盘注册表 UMD 不回归（28 条 combo / 自校验 0 错 / `Alt+F4` 被拒）。

## 5. 边界与未收口

- 安装包**未签名**：首装触发 SmartScreen，维持既定决策；正式证书需用户提供 OV/EV 或改走 MSIX。
- S5-3（10 题基线）与 S4-2/S6-2（20 题抽检）均为**用户明确授权改签的代理口径**，
  标注 `operator=agent`、`humanExternalValidity=false`，**无真人外部效度**；
  不能替代真人任务基线或真人引用抽检，若学院验收要求真人证据仍需另做。
- 后端 URL+token、图标定稿仍待用户提供/拍板。

**结论**：0.1.119 达到"已安装验证"口径，且是本批 S1-2/S1-4 新实现的首个可运行安装版；
评测类代理口径数据无真人效度，见上节声明。
