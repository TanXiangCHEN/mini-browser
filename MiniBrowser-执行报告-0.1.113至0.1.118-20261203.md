# MiniBrowser 执行报告：0.1.113 → 0.1.118（补记于 2026-12-03）

> 补记说明：0.1.113–0.1.117 的实施与打包在 2026-12-02 完成但无独立执行报告，
> 本文据 `git log` 提交链与 `.workbuddy/memory/2026-12-02.md` 当日日志还原，
> 只写有证据的事实。0.1.118 为本次（2026-12-03）收口打包。

---

## 一、版本与提交链

| 版本 | 功能提交 | 发布提交 | 主要内容 |
|---|---|---|---|
| 0.1.113 | `7010819` P1 死 API 接线收口；`d3c67c5` 起始页真三态 tab | `76e851a` | 引文四格式 / 元数据 / 引用复核 / PDF 重抽 / 全局轨迹；三态并列 |
| 0.1.114 | `07e37c0` 浏览模式粒子场竞态修复 | `1d264b7` | 修复 160ms 初始化抢跑 200ms 视图 commit 导致首屏空白 |
| 0.1.115 | `5973d13` 第二批死 API 接线 + 学术深化 9 项 | `7327a7b` | 死 API 4 类 + 学术深化 3 项；19 个死 API 判定 7 可接 / 3 谨慎 / 9 不接 |
| — | `c1095d7` CL 静态检查三项全绿 | `a8c264e`（API 兜底等价提交） | lint 0 error / 格式 / 类型；main.mjs 不入 prettier 保 6057 行棘轮 |
| 0.1.116 | 源码改动：`syncCompanionHint` 浮层同步补丁 | 未单独提交 | 切标签 / 恢复 / 关伴随时重算学术浮层 |
| 0.1.117 | 源码改动：主动选择论文批量导入 | 未单独提交 | `scholar:page-meta-batch`（按 tabId 只读，上限 20）；伴随栏 + 馆藏双入口 |

**推送状态**：截至本次收口前，`git rev-list --left-right --count origin/main...HEAD` = `0 0`，
HEAD `a8c264e` 与远端一致；0.1.116/117 的功能改动尚未提交（见第五节）。

## 二、打包与实装（0.1.113–0.1.117）

| 版本 | 安装包 | sha256 / 实装 |
|---|---|---|
| 0.1.113 | `release/MiniBrowser-0.1.113-20261202094243-nsis.exe`（149.8 MB） | `b7986ff2…55523`；静默安装 EXIT=0，注册表 0.1.113，installed:check 五项 PASS |
| 0.1.114 | 包名见当日日志 | 同盘归档 `…T180003`；常规推送后打包 |
| 0.1.115 | `release/MiniBrowser-0.1.115-20261202114446-nsis.exe`（150 MB） | `a44d1c62…54166`；package:hash 160/160（15 PASS / 2 WARN 未签名），installed:check 五项 PASS |
| 0.1.116 | `release/MiniBrowser-0.1.116-20261202131940-nsis.exe`（149.8 MB） | `48bc0c04…642d9b`；真机 CDP 五项 PASS（浮层同步补丁） |
| 0.1.117 | `release/MiniBrowser-0.1.117-20261202134213-nsis.exe`（149.8 MB） | `32300186…6403`；真机 CDP 六项 PASS（批量导入全链路：0→2 篇真落库） |

各版均含离线合集 `dist/MiniBrowser-0.1.11x-install-bundle.zip`（154 MB 左右，含 Android v0.1.17-recall-drag）。
打包前一律同盘 mv 归档 `engine/` 与 `release/win-unpacked/`（零删除），
因 `build:engine` 会 rmSync 整删 `engine/`；安装前先 `taskkill //PID` 优雅关占用安装目录的进程。

## 三、门禁口径（历史 + 本日实测）

- 0.1.113：`verify:all:fast` 56/56、app:check PASS、lint 0 error、main 6057 行。
- 0.1.115：`verify:all:fast` 56/56（158.2s）。
- CL 静态检查后：lint 0 error（87 既有 warning）、format/typecheck PASS。
- **2026-12-03 本日实测：`verify:all:fast` 57/57 ALL_GREEN（152.1s）**，
  README 的"51 项"与"6050 行/<6150"已改为"57 项"与"6057 行/<6157"。
  完整 `verify:all` 慢档未实测，不写结论。

## 四、0.1.118（本次收口，把 12-02 累积修复固化）

打包前状态：工作区有 12-02 累积的六项源码修复（均未提交）：

1. 综述提取表窄屏右侧裁切（`app.css` min-width:660px + 标题折行；check-workbench +1）
2. 学术面板空态关不掉（`workbenchHead()` 加常驻 ×；空态补抬头与四段导航）
3. WCO caption 安全区视觉层根治（`:root` 变量 + 静态门禁 + selftest 遮挡探针）
4. Alt+I 当前论文一键入库（UI keydown + 主进程 `before-input-event` 双路径；main 行数不变）
5. 主动选择论文批量导入（0.1.117 已打包，源码改动在此前）
6. 键盘注册表 + 统一浮层头部收敛（`app/shortcuts-registry.cjs` UMD 三端共用；`.float-head`/`.float-close`）

打包开始时间：2026-12-03 11:08；归档后缀 `20261203T110811`（同盘零删除）。

**产物**：
- 安装包 `release/MiniBrowser-0.1.118-20261203030858-nsis.exe`（149.8 MB）
  sha256 `6321b9069df6078164c1b87bd82a1c541284106f6741a52b34d4feae5f30da8e`
- 离线合集 `dist/MiniBrowser-0.1.118-install-bundle.zip`（154.2 MB，Windows 0.1.118 + Android v0.1.17-recall-drag）
- 包清单 **161/161**（较 0.1.117 的 160 多 1 个：新增 `app/shortcuts-registry.cjs`）

**实装校验（全 PASS）**：静默安装 EXIT=0；注册表 DisplayVersion=0.1.118；
安装目录 `version-meta.json` buildSeq=118；`installed:check` 五项 PASS；
`package:hash` 161/161 与源码一致（15 PASS / 2 WARN 未签名，既定取舍）。
验证后已优雅关闭 NSIS 自动拉起的实例，无残留。

**安装版真机冒烟（`.tmp/verify-installed-0118.mjs`，7 项全 PASS）**：
① 版本 0.1.118；② 键盘注册表 UMD 在渲染层可用（28 条 combo / 7 条保留键 / 自校验 0 错 / `Alt+F4` 被拒）；
③ Alt+I 双路径 handler 在线；④ 学术面板常驻关闭按钮 26×26 收敛后在视口内；
⑤ 点击即关抽屉；⑥ 综述提取表 `min-width:660px` 生效；⑦ 知网浮层同步函数在线。

## 五、未收口与真人阻塞项

- **S6-2 人工抽检 20 题**：`check-scholar-cite.mjs:59-62` 仍输出 UNTESTED（0/20，门槛 ≥90%）。
  真人跨 ≥5 领域逐题打分，AI 不代做；题单骨架已落盘
  `MiniBrowser-学术引用人工抽检题单-20261203.md`。未达标不得宣称 S4-2/S6-2 完成。
- **后端 URL+token、图标定稿**：需用户提供/拍板，无完成证据。
- **签名**：维持不签名（既定决策，触发条件未满足）。
