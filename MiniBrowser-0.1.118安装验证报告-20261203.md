# MiniBrowser 0.1.118 安装验证报告（2026-12-03）

> 目的：把 0.1.118 的"已打包"补齐为"已安装、已回读、已冒烟"的独立留痕（R-2）。
> 口径：只写有证据的事实；未运行的慢档门禁、未签名、人工抽检红灯均单独声明，不合并宣称通过。
> 关联：`MiniBrowser-执行报告-0.1.113至0.1.118-20261203.md` 第四节；冒烟脚本 `.tmp/verify-installed-0118.mjs`。

---

## 1. 环境与产物

| 项 | 值 |
|---|---|
| 版本 / buildSeq | 0.1.118 / 118（`release/latest.json`、`electron/version-meta.json`） |
| 安装包 | `release/MiniBrowser-0.1.118-20261203030858-nsis.exe` |
| sha256 | `6321b9069df6078164c1b87bd82a1c541284106f6741a52b34d4feae5f30da8e` |
| 大小 / 构建时间 | 157,090,119 字节（约 149.8 MB）/ 2026-12-03T03:08:26.580Z |
| Electron | 45.3.2 |
| 安装目录 | `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser\` |
| 离线合集 | `dist/MiniBrowser-0.1.118-install-bundle.zip`（约 154.2 MB，含 Android v0.1.17-recall-drag） |

## 2. 安装步骤与回读

1. 打包前同盘 `mv` 归档 `engine/` 与 `release/win-unpacked/`（后缀 `20261203T110811`，零删除），
   因 `build:engine` 会整删 `engine/`。
2. 先 `taskkill //PID <pid>`（不加 `/F`）优雅关闭占用安装目录的进程，再执行 `installer.exe /S`，
   **EXIT=0**（Git Bash 下 `START /WAIT` 会给假成功，故不用）。
3. `HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*` 回读：
   `DisplayName = omnibox-queryparser 0.1.118`，`DisplayVersion = 0.1.118`。
4. 安装目录 `resources/app/electron/version-meta.json` 回读：
   `version=0.1.118`、`buildSeq=118`、`builtAt` 与产物一致。
5. 验证后优雅关闭 NSIS 自动拉起的实例，无残留进程。

## 3. 门禁与一致性

| 检查 | 结果 | 说明 |
|---|---|---|
| `npm run installed:check` | **五项 PASS** | 安装产物零 `node_modules`（engine 例外）、`node:sqlite` 后端、模块动态 import、首启→关闭→重开回读；本轮指向安装目录复跑通过 |
| `npm run package:hash` | **161/161** | 与源码一致；15 PASS / 2 WARN 均为"未签名"既定取舍；本轮复跑一致 |
| `npm run verify:all:fast` | **57/57 ALL_GREEN**（2026-12-03 实测） | 源码档快速门禁，非安装版运行结论 |
| 完整 `verify:all` 慢档 | **未实测** | 不以静态排步数 82 充当通过结论 |

## 4. 安装版真机冒烟（7 项全 PASS）

脚本：`.tmp/verify-installed-0118.mjs`（独立 userData + CDP 端口 9344，不污染用户资料）。

1. 安装版版本号 = 0.1.118；
2. 键盘注册表 UMD 在渲染层可用：28 条 combo / 7 条保留键 / 自校验 0 错 / `Alt+F4` 被拒；
3. Alt+I 当前论文入库双路径 handler 在线（UI keydown + 主进程 `before-input-event`）；
4. 学术面板常驻关闭按钮 26×26 收敛后在视口内；
5. 点击关闭按钮即关抽屉；
6. 综述提取表 `min-width:660px` 生效（窄屏不再裁切）；
7. 知网伴随浮层同步函数 `syncCompanionHint` 在线。

## 5. 边界与未收口

- 安装包**未签名**：首装触发 SmartScreen，维持既定决策；正式证书需用户提供 OV/EV 或改走 MSIX。
- S4-2 / S6-2 人工引用抽检仍 **UNTESTED 0/20**（门槛 ≥90%）：真人任务，AI 不代判定；
  题单见 `MiniBrowser-学术引用人工抽检题单-20261203.md`。
- S1-2 内容侧划词、S1-4 页面内卡片、S5-3 十个真实任务基线未收口，
  见 `MiniBrowser-学术工作台未实现盘点与完善规划-20261201.md` 第 8 节。
- 后端 URL+token、图标定稿仍待用户提供/拍板。

**结论**：0.1.118 已达到"已安装验证"口径；不代表 S 线全部收口，上述红灯项按各自流程处理。
