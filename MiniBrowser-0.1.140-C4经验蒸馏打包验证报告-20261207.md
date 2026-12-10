# MiniBrowser 0.1.140 · C4 经验蒸馏 打包验证报告

日期：2026-12-07　　版本：0.1.140（buildSeq=140）　　通道：stable / NSIS

## 1. 范围

口径：**经验蒸馏**——把一次会话 / 一次自动化运行里的失败与纠正信号，提炼成精简拦网规则，写进既有 `userData/creed/rules.json`，下次任务自动注入。AI 工作模式与 AI 项目群两个入口都接入，共用同一份规则文件与白名单格式。主进程 `electron/main.mjs` 一行未动，仍 **6060/6157**。

## 2. 实现清单

| 能力 | 落点 | 行为 |
|---|---|---|
| 蒸馏内核 | 新 `electron/creed/distiller.mjs` + `.d.mts` | 会话蒸馏只看可见 turn 的失败/纠正信号；运行蒸馏只看任务 note、自检未过项、终检未过项与在途遗留；复用 C3 归类/脱敏/归一化；一次最多 3 条，无信号明确返回 skipped |
| 共用存储 | 新 `electron/creed/rule-store.mjs` + `.d.mts` | 把 manager 里散落的 loadRules/persistRules 收敛成一处；坏 JSON 降级为空；去重与 12 条上限沿用 C2 白名单 |
| 工作模式入口 | `aichat/wire.mjs` 新 `aichat:distill`；preload `aiChatDistill`；输入条「◇」按钮 | 显式点击触发，不烧模型 token；只读内存会话文字，不读工具原文/端点/密钥；工作模式开启时按钮点亮 |
| 项目群入口 | `manager/wire.mjs` 新 `manager:distill`；preload `managerDistill`；面板「蒸馏本次任务」按钮 | 取最近 run 的结构化结果；结果与 C3 回写规则在同一规则区显示、可编辑删除 |
| 隐私同步 | `docs/MSIX-隐私政策.md` → 生成 `docs/privacy/index.html` | 新增「经验蒸馏规则」数据行与 3.6 节说明：只归纳脱敏拦网规则，不保存对话/模型正文、端点或密钥，不额外调用模型 |

## 3. 校验（已实测）

- `verify:all:fast` **60/60 ALL_GREEN**；`creed:hardgate:check` **21/21**（新增 5 项 C4 断言）；`creed:check` 15/15；`manager:check` 38/38
- vitest **930/930**（新增 8 项 C4 单测：会话/运行蒸馏、脱敏、无信号不生成、存储降级、去重上限、注入联动）
- `npm run typecheck` 0 error；新文件 prettier 通过；`store:meta:check` 30/30（公开页与 Markdown 唯一真相源一致）
- 安装包 `release/MiniBrowser-0.1.140-20261207040755-nsis.exe`，150.0 MB，SHA-256 `537825ca6b4bc7d23b80a58e5de4ccd97d7a65118a97a18018f2b65b0a62be18`
- `package:hash` **198/198** 文件哈希一致（15 PASS / 2 WARN / 0 FAIL，WARN 为已知「未签名」与上游版本巡检）；`update:check` **9/9**；`installed:check/desktop/mcp` 三项 PASS
- 包内回读：`electron/creed/` 七模块含 `distiller.mjs`、`rule-store.mjs`；`app.js` 含两个蒸馏按钮；两个 wire 分别含 `aichat:distill` / `manager:distill`

## 4. 状态与边界

- **已静默安装**：用户确认后从 0.1.139 升级到 0.1.140（installer exit=0），已装目录回读确认蒸馏模块与两个入口落地（见第 5 节）
- 蒸馏是显式动作，不自动触发、不额外调用模型；终检可交付且无失败信号时不生成规则
- 只落盘拦网规则与归因，不保存会话正文、成果正文、端点或密钥；写盘失败 fail-closed 且不打断会话/状态机
- 规则总数上限 12 条；所有改动（M7、自动化一/二期、C1–C4）仍未提交、未 push；安装包未签名、未对外发布

## 5. 安装后回读（已实测）

- 已装版本：`0.1.140`，buildSeq=140；exe 已替换为新构建
- 已装 `electron/creed/`：**distiller.mjs、rule-store.mjs** 与 C1–C3 五个模块共七个齐备
- 已装 `app.js` 含两个蒸馏按钮（`aiDistillToggle`、`mgrRuleDistill`）；preload 含 `aiChatDistill`/`managerDistill`
- 已装两个 wire 分别含 `aichat:distill`、`manager:distill` IPC
