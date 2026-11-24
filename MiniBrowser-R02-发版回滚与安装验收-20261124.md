# MiniBrowser R-02 · 发版回滚与安装验收报告（2026-11-24）

> 任务 ID：R-02／P0（来自 `MiniBrowser-总工程任务规划-20261124.md` §4）
> 本次范围：重新打包（含 D0-04 桌面控制面）→ 安装版桌面复验 → 同步 update 通道；并补齐规划要求的备份、升级/回滚/冷启动与数据库迁移校验、哈希与失败清单。
> 结论口径：**“通过”指本机当前工作树与隔离安装产物的可核验证据；不是全绿，不是真实桌面静默安装，不是线上部署。** 未签名、未部署、未提交。

---

## 0. 一句话结论

- **0.1.43 新包已生成并含 D0-04 桌面能力**：sha256 `733cd694…cdcd79`，116.3 MB，未签名（维持既有决策，SmartScreen 风险见 §7）。
- **安装版桌面复验通过**：6 个桌面模块、6 条受守卫 IPC、preload 与 UI 面板齐全；用安装版自带 Electron 实跑控制器，默认关闭／白名单／在途可见／可验证急停／审计脱敏／恢复全部通过。
- **update 通道已同步到 0.1.43**：真实 `%APPDATA%` 与 `%LOCALAPPDATA%` 双通道、稳定目录安装包副本齐备；`update:check` 从红灯转为 **8/8 全过**。
- **升级/冷启动/迁移校验通过**：新包运行时读回本机真实项目群（2 群 / 19 条消息 / 3 位嘉宾），关闭重开一致；真实 userData 源文件哈希前后未变。
- **门禁**：快检 20/33、完整 32/45，失败项与 G-01 基线 13 项完全一致（含 `update:channel:check` 的测试断言格式失配），**本轮引入 0 个新产品缺陷**。

---

## 1. 动手前现状核对

| 核对项 | 结果 |
|---|---|
| 源码树 D0-04 | 在：`electron/desktop/controller.mjs`+`runners.mjs` 未跟踪；主进程 6 条 `desktop:*` IPC 走 `registerUiHandler` |
| 0.1.42 包内容 | **不含** D0-04：`win-unpacked/resources/app/electron/desktop/` 只有 4 个旧模块；preload/UI 无桌面标记 |
| 真实 update 通道 | 仍为 **0.1.41**（buildSeq 41），`installers/` 无 0.1.42 副本 → 这是 fast 中 `update:check` 红灯根因 |
| 可回滚产物 | `release/` 有 6 个历史包；真实通道 `installers/` 有 20 个历史包 |
| 本机项目群存档 | `%APPDATA%\omnibox-queryparser\roundtable-groups.json` 有效（version=2，2 群），`rt-groups/grp-…/roundtable.json` 36 KB |

---

## 2. 备份与隔离

- 备份目录：`release/r02-backup-20261124-161020/`
  - `release-latest.json` / `buildSeq.json` / `manifest.json` / `version-meta.json` / 两份通道 `latest.json`，逐项 sha256 记于 `BACKUP-SHA256.txt`。
  - 旧安装包**原位保留**：`release/` 构建后共 7 个可回滚包（`--keep 10` 未清理任何历史包）；通道 `installers/` 的历史包未动。
- 构建子进程隔离：`APPDATA` / `LOCALAPPDATA` 重定向到 `%TEMP%\r02-iso-1795507828`，`ELECTRON_BUILDER_CACHE` 指向真实缓存（离线）；打包后环境变量已恢复。构建期清单只写隔离通道，真实通道由 §5 的显式发布步骤同步。
- 构建守卫处置：electron-builder 清理 gitignore 构建目录 `release/win-unpacked` 时触发批量删除守卫，沿用既有处置——**仅对该构建子进程**临时关闭守卫，范围严格限于构建产物目录。

---

## 3. 重新打包

| 项 | 值 |
|---|---|
| 命令 | `npm run build -- --keep 10` |
| 版本 / buildSeq | **0.1.43 / 43**（上一版 0.1.42） |
| 产物 | `release/MiniBrowser-0.1.43-20261124081059-nsis.exe` |
| 大小 | 121,925,412 字节（116.3 MB） |
| sha256 | `733cd6941254f968e476442aeec3b50cc1b946dc2fd2c5e4e7fa68966ecdcd79`（本地复算与清单一致） |
| 目标 | NSIS · oneClick · perMachine=false · **不签名** |
| 打包前置门禁 | 安全门禁 14 PASS / 1 WARN / 0 FAIL（上游版本巡检 npm 源不可达，WARN 不改判） |
| 可回滚版本 | 7 个（`release/manifest.json`，current=0.1.43） |

新包内容核对：`electron/desktop/` 6 个模块齐全（controller / runners / uia-client / uia-bridge.ps1 / notepad / explorer）；preload 含 7 处桌面标记；`index.html` 有桌面入口徽标；`app.js` 有 `renderDesktopPanel` / `面板急停` / `ds-audit`；`app.css` 有面板样式；roundtable 11 个模块齐全；**零 `node_modules`**。

---

## 4. 安装版桌面复验

新增 `scripts/check-installed-desktop.mjs`（`installed:desktop`），在**安装产物目录 + 安装版自带 Electron**（`ELECTRON_RUN_AS_NODE=1`）上执行：

- 静态接线（4 组）：6 个桌面模块、6 条 `desktop:*` 全部走 `registerUiHandler`、preload 6 方法 + 状态订阅、UI 面板/急停/审计/样式。
- 动态实跑（安装产物里的 `controller.mjs`）：动作白名单恰为 `explorer.list` / `notepad.roundtrip` / `windows.snapshot`（**无 `shell:run`**）；默认关闭时 run 被拒；启用后 `shell:run` 与非法目标被拒；在途状态可见 `notepad / notepad.roundtrip`；`stop()` 后队列清空、在途动作未走到 done、新动作被拒；`resume()` 后可提交；审计文件不含 `机密正文` / `KEY=abc123` / `KEY=xyz` 等哨兵；真实 runner 模块在无 `node_modules` 环境可加载。

结果：**PASS（静态 4 组 + 动态 1 组，退出码 0）**。
边界：本脚本不启动 PowerShell、不开用户窗口；GUI 级“按下急停→PowerShell 进程立即终止”的录屏未做（D0-04 已注明）。

---

## 5. 升级 / 回滚 / 冷启动 / 迁移与通道同步

### 5.1 升级 + 冷启动 + 项目群数据库迁移

新增 `scripts/check-r02-migration.mjs`（`r02:migration`）：**只读复制**本机真实 userData（`roundtable-groups.json`、`roundtable.json`、`roundtable-hub.json`、`rt-groups/`、`vault/`）到隔离目录，用 0.1.43 安装版 Electron 加载新包模块：

1. 读回 2 个项目群、活动群 `grp-mwofzapg-3a3c25`、**19 条消息 / 3 位嘉宾**，群数据库目录存在。
2. `closeAll()` 模拟退出后重开：群摘要、消息数、嘉宾数、注册表 `deepEqual` 一致。
3. hub 重签会话令牌（≥32 位），连接文件仍为 `vault:` 引用，无明文令牌。
4. 真实 userData 源文件哈希前后一致（4 项），证明未写回用户数据。

结果：**PASS（退出码 0）**。

### 5.2 回滚预演

`npm run rollback -- --to 0.1.41`（**未加 `--apply`**）：清单 7 个可回滚产物；目标 0.1.41 sha256 `c471823d…` 本地复算通过；静默安装命令已打印；预演模式未执行安装。真实回滚需用户显式确认后加 `--apply`。

### 5.3 update 通道同步

`npm run update:publish`：以 `release/latest.json` 为真相源，写入
`%APPDATA%\omnibox-queryparser\updates\latest.json` 与 `%LOCALAPPDATA%\omnibox-queryparser\updates\latest.json`，并把 0.1.43 安装包复制到两侧 `updates/installers/`（各 1 份，历史副本保留）。

`npm run update:check`：**8/8 PASS** —— buildSeq 计数器 / 清单一致 / 安装包 sha256 吻合 / 相对 `installerFile` + 稳定副本 / `version-meta` 烘焙 / 主通道同步 / 兼容通道同步 / 运行时默认源解析到有效清单。旧通道 0.1.41 → 新通道 0.1.43，`update:check` 红灯消除。

---

## 6. 门禁与回归证据

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run verify:all:fast` | **20/33** | 与 G-01 基线一致；`update:check` 已转绿 |
| `npm run verify:all` | **32/45** | 45 项完整门禁；13 项失败与 G-01 归因表逐项一致 |
| `npm run update:check` | **8/8 PASS** | 本轮由 FAIL 转 PASS |
| `npm run installed:check` | PASS | 新包零 node_modules / node:sqlite / 项目群首启重开回读 |
| `npm run installed:desktop` | PASS | 本工单新增，安装版桌面控制面复验 |
| `npm run r02:migration` | PASS | 本工单新增，真实存档升级/冷启动迁移 |
| `npm run roundtable:long` | PASS | 6 Agent / 真实 20s soak / 198 条并发汇报 / SSE 231 事件不断 |
| `npm run desktop:uia` / `desktop:notepad` / `desktop:explorer` | PASS | 完整门禁中真实窗口两闭环通过 |
| `npm run rollback -- --to 0.1.41` | PASS（预演） | sha256 校验通过，未安装 |
| `node --check` + Prettier | PASS | 两个新增脚本与 package.json 格式通过 |

### 6.1 失败清单（13 项，均非本轮引入）

`test`（vitest 不识别 `node:test` 写法的 11 个 android-bridge 用例）、`update:channel:check`（2 处静态断言写死双引号/单行格式，源码实为单引号/换行，属测试断言失配；其 15 项功能与 fixture 检查全过）、`settings:check`（4）、`failed:check`（3）、`diag:check`（6）、`crypto:check`（4）、`fresh:check`（6）、`cache:check`（4）、`long:check`（8）、`frame:test`（6）、`agent:check`（3）、`perf:check`（2）、`translate:check`（1）。逐项归因见 `MiniBrowser-G01-基线归因表-20261124.md`，本工单未改这些测试。

---

## 7. 风险与边界

- **未签名**：按既有决策维持不签名；新包首次运行会触发 Windows SmartScreen 警告，参赛/演示时需准备说明或改用已信任通道；本报告不宣称已签名。
- **未做真实 NSIS 静默安装到用户桌面**：验收基于 `release/win-unpacked/resources/app` + 安装版自带 Electron 的隔离等价环境；未接管用户已安装版本，未执行 `--apply` 回滚。
- **GUI 级急停录屏未做**：可验证急停在安装版运行时以 AbortSignal 中断证明，非屏幕录制。
- **桌面面板定位**为“开发者演示”，默认关闭；`shell:run` 未产品化（D0-03 走撤下表述路径），不得宣称“三应用闭环”。
- 只同步了**本机**更新通道，未部署到线上服务器；未在 WorkBuddy 中提交或推送任何改动。

---

## 8. 本轮改动文件

- 新增：`scripts/check-installed-desktop.mjs`、`scripts/check-r02-migration.mjs`、本报告。
- 修改：`package.json`（新增 `installed:desktop`、`r02:migration` 两条脚本）。
- 构建脚本正常推进：`release/manifest.json`、`release/buildSeq.json`、`release/latest.json`、`electron/version-meta.json`（0.1.42 → 0.1.43）；真实 update 双通道清单与稳定副本已更新。
- 工作树中他人未提交改动未触碰；未提交、未推送。
