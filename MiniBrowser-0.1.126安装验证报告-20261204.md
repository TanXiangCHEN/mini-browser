# MiniBrowser 0.1.126 安装验证报告（阶段6 受控技能包）

日期：2026-12-04
基线：HEAD `8d3da99`（阶段6 三个提交 `10ddfc0` / `ffec617` / `8d3da99`），安装前远端 `origin/main = ae38cf6`，ahead=3。

## 一、安装包

| 项 | 值 |
|---|---|
| 文件 | `release/MiniBrowser-0.1.126-20261204084522-nsis.exe` |
| 大小 | 157,135,936 B（149.9 MB） |
| SHA-256 | `ee47ba3b21d021d67e8a0fa02c143e307ddd10653ad07b5274fbd6660f6507fe` |
| 版本 / buildSeq | 0.1.126 / 126 |
| 包清单 | 167/167 全部与源码一致 |
| `package:hash` | 15 PASS / 2 WARN / 0 FAIL（WARN：上游 npm 巡检不可达、安装包未签名，均为既有取舍） |

流程：`build:check` dry-run 通过 → 旧 `engine/`、`release/win-unpacked/` 同盘归档（零删除，归档戳 `20261204T164432`）→ `build` → `package:hash` → 独立 `sha256sum` 复核。

阶段6 文件确认进包：`electron/cli/skill-packs.mjs`、`electron/cli/skills.mjs`、`electron/cli/runner.mjs`、`electron/aichat/wire.mjs`、`electron/preload.cjs`、`app.js`、`app.css`。

## 二、安装

- 经授权安装：安装前 0 个运行实例。
- `/S` 静默安装 EXIT=0；注册表 `DisplayVersion = 0.1.126`。
- 安装目录 `electron/version-meta.json` 回读 `0.1.126 / buildSeq=126`。
- 安装后未自动拉起实例；全部验收结束后残留实例 0。

## 三、阶段6 真机验收

方式：安装版 exe 入口固定、不能加载外部 `.mjs`，故用同版本 Electron 启动器加载**安装目录里的真实文件**（`index.html` / `app.js` / `preload.cjs` / `registerAiChat` → wire → skills → skill-packs），隔离 userData，不碰用户真实配置。

结果：**11/11 闭环通过**（`release/skillpack-ui-evidence/`）

1. 设置抽屉技能包审阅区渲染 4 个包（sys-probe / env-probe / doc-more / media-transcribe）
2. 清单 API 只返回 id / label / 命令性质，无 `target` / `preset` / `mutating` 执行字段
3. 首次启动全部停用（fail-closed）
4. UI 启用只读包后 `sys-probe.disks` 进入工作模式工具清单
5. UI 停用后该命令从工具清单消失
6. 写沙箱包启用后命令标记 `mutating=true`（需确认）
7. 导出清单 `version=1`，`enabled` 与当前开关一致
8. 导入携带 `target` 的清单被拒
9. 导入未知技能包 ID 被拒
10. 经 UI 文件选择导入合法清单后即时热切换
11. 审阅区显示“需确认”性质与“已导入并生效”提示

截图：`release/skillpack-ui-evidence/skillpacks-ui.png`（另存缩略图 `-small.png`）；DOM/清单证据在 `evidence.json`，判据汇总在 `result.json`。截图停在设置页顶部，审阅区内容以 `evidence.json` 的 HTML 快照为准。

## 四、回归

| 检查 | 结果 |
|---|---|
| `installed:check` | PASS（安装包内运行依赖与首启/重开回读） |
| `installed:desktop` | PASS（桌面控制面、写操作只 pending、急停、审计脱敏） |
| `installed:mcp` | PASS（包内 MCP 三工具可发现调用） |
| 安装目录 P3 冒烟 | 8/8（`shell.info` 中文标题无乱码，越权 @evil 与未知命令被拒） |
| 源码 `aichat:check` | 95/95 |
| 源码 `cli:check` | 92/92 |
| 源码 `verify:all:fast` | 57/57 ALL_GREEN |

## 五、边界与遗留

- 安装包未签名，本机自用可接受；对外分发仍需 OV 证书。
- `version-meta.json` 随构建更新到 0.1.126，但未单独提交。
- **未推送**：阶段6 三个提交仍为 ahead=3。按约定等授权后再推送。
- 既存未提交改动（方舟模型预设 `config.mjs` / `check-aichat.mjs`、MSIX 手册、blocklist、build-store、历史验证报告、备份目录）未提交、未推送；其中方舟预设属产品代码，已随工作目录源码进 0.1.126 安装包但不在远端，远端与本机安装包在该处存在差异。
- 阶段6 的安全线保持不变：本地清单只是开关，不定义命令；`main.mjs` 未改（6057 / 6157 行数棘轮）。
