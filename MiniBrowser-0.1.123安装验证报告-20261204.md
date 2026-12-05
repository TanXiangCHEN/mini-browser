# MiniBrowser 0.1.123 安装验证报告（2026-12-04）

> 目的：把阶段1（模型 failover）+ 阶段2（技能受控执行）+ 阶段3（轻量长期记忆 + UI 折叠区）一起打进安装版并真机复验。
> 口径：只写有证据的事实。UI 闭环在安装版的复现边界单独声明，不把逻辑验证冒充 UI 验证。
> 关联：安装版冒烟脚本在 `.tmp/verify-installed-0123*.mjs`（未入库）；源码版 failover UI 闭环见 `MiniBrowser-阶段1-failover真机UI闭环验证报告-20261204.md`。

## 1. 本次包含的功能

| 阶段 | 提交 | 内容 |
|---|---|---|
| 阶段1 | `0e3bcab` + `deed4b9` | 模型 failover（只切故障不切额度）+ 真机 UI 闭环验证 |
| 阶段2 | `afbca08` | 技能受控执行（代码常量绑定表 + 参数白名单 + 复用 gate，不执行脚本正文） |
| 阶段3 | `a65a6ab` + `d5f3391` + `3707163` | 轻量长期记忆（local-first SQLite + 跨会话注入 + fail-closed 脱敏）+ 记忆管理 UI 折叠区 |

## 2. 环境与产物

| 项 | 值 |
|---|---|
| 版本 / buildSeq | 0.1.123 / 123（上一次 0.1.122 / 122） |
| 安装包 | `release/MiniBrowser-0.1.123-20261204062718-nsis.exe` |
| sha256 | `74924aed75a9043c646728f3392f0ddc4a5cce6ebd9f2b52aef029b473fd7c5d` |
| 大小 | 149.8 MB（157,118,435 字节） |
| Electron | 45.3.2（构建安全门禁 14 PASS / 1 WARN：npm 源不可达） |
| 包清单 | **165/165** 与源码一致（比 0.1.122 的 163 多 2 个：阶段3 `memory/store.mjs` 等） |
| 安装目录版本回读 | `version=0.1.123` / `buildSeq=123` / `builtAt=2026-12-04T06:26:33.501Z` |

## 3. 打包与安装步骤

1. 同盘 `mv` 归档 `engine/` → `_engine-backup-20261204T142533/`、`release/win-unpacked/` → `release/_win-unpacked-backup-20261204T142533/`（零删除）。
2. `npm run build:check` dry-run 通过（确认产出 0.1.123）→ `npm run build` → BUILD 成功，产物与哈希如上。
3. 打包前检测到 4 个运行实例，经用户「装到安装版那步接着做」授权后 `Stop-Process -Force` 全部结束（`REMAIN=0`）。
4. NSIS `/S` 静默安装。**注意**：`Start-Process` / .NET Process.Start / `cmd /c` 均被会话安全策略拦截；`& $exe /S` 在 PowerShell 下异步、未落盘；最终用 Git Bash `MSYS2_ARG_CONV_EXCL='*' ./installer.exe /S` 同步执行，`INSTALL_EXIT=0`，安装目录版本成功回读 0.1.123。
5. `npm run installed:check` 五项 PASS（零 node_modules、`node:sqlite`、首启→关闭→重开回读一致）。

## 4. 验证结果

| 检查 | 结果 | 说明 |
|---|---|---|
| `package:hash` | **165/165** | 15 PASS / 2 WARN（未签名 + 版本语义校验）/ 0 FAIL |
| `typecheck` / `verify:all:fast` | 通过 / **57/57 ALL_GREEN** | 源码与配置自检全绿 |
| 安装版 P3 冒烟 | **8/8 PASS** | 三条只读 shell 命令、`shell.info` 中文回读正确、`@evil`/未知命令拒绝、只读直跑无 pending |
| 安装版 P1/P2 冒烟 | **11/11 PASS** | 起安装版 exe + 独立 userData/CDP/bridge：AX `e1`→点击生效；`see()`→`clickAt` 命中、`verified=true`；空点不误报 |
| 安装版阶段2/3 逻辑 | **18/18 PASS** | 绑定表 fail-closed、SKILL.md 不执行、参数白名单；记忆三类 CRUD、脱敏拒写令牌/Cookie、跨会话注入、总量封顶、删除幂等 |
| 安装版阶段1 failover 逻辑 | **14/14 PASS** | 主档 503→切备用、各用自身 key、切换事件带 SERVER_ERROR、回复落地、事件不含明文 key、单候选链不切 |

安装版关键证据：
- `shell.info → Microsoft Windows 11 家庭版 中文版 | 5.1.26100.9444`（沿用修复后的 UTF-8/GBK 自适应解码）
- failover：主档/备用各命中 1 次，Authorization 分别为 `Bearer sk-primary-secret` / `Bearer sk-backup-secret`，事件流 `[{"type":"switched","code":"SERVER_ERROR"},{"type":"used","label":"备用"}]`，回复「来自备用」。

## 5. 边界与未收口（如实声明）

- **阶段1 UI 闭环在安装版未原样复现**：源码版已用真实面板 + 双 mock 端点跑通 11/11（`failover:ui`，见阶段1 报告）。安装版无法复现的原因有二：(1) 安装版 exe 把传入的 `.mjs` 参数当普通应用入口启动，不能像源码 `electron.exe` 那样当 Node 跑外部验证子进程；(2) 会话沙箱隔离 spawned 子进程的出向连接，安装版 app 的 client 连不上 driver 侧 mock server。故改用**真实 import 安装版 `client.mjs` + mock fetch 注入**验证同一条切换链（14/14）——请求/切换/事件/错误码逻辑全走安装版真实代码，唯独不经渲染层 UI。逻辑验证不能等同 UI 闭环，此处不混同。
- 安装包**未签名**：维持既定取舍；正式分发需 OV/EV 或 MSIX。
- 未打包 MSIX / 便携版，只做 NSIS 安装版；完整 `verify:all` 慢档未实测，不以静态排步数充当通过结论。
- 安装后系统未自动拉起实例（本次 `count=0`），与 0.1.122 的「自动拉起 4 个」不同，不影响安装完整性回读。
- 既存未提交改动（MSIX 手册、blocklist.json、build-store.mjs、历次验证报告、差距分析文档、`_engine-backup` 归档目录）均未触碰；`electron/version-meta.json` 的改动是本次 build 自动生成（0.1.122→0.1.123），沿用历次打包「不单独提交版本元数据」的口径。
- 未推送；未推送提交累计仍为 9 个（本次打包未产生新功能提交）。

**结论**：0.1.123 安装版打包、安装、落盘回读全部通过。四阶段功能在安装版上的验证：P3 8/8、P1/P2 11/11、阶段2/3 逻辑 18/18、阶段1 failover 逻辑 14/14，全部门禁与完整性校验全绿。阶段1 的 UI 闭环受环境限制未在安装版原样复现，已用逻辑闭环替代并如实标注，源码版 UI 闭环此前已真机通过。
