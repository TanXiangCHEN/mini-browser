# MiniBrowser 0.1.139 · C3 驳回理由自动归类回写 打包验证报告

日期：2026-12-07　　版本：0.1.139（buildSeq=139）　　通道：stable / NSIS

## 1. 范围

在 C1（准则单一真相源）与 C2（五层硬闸）基础上完成 C3：**每次模型驳回或人工否决，把理由自动归类回写成可复用规则**，并提供**面板查看/编辑/删除入口**。主进程 `electron/main.mjs` 一行未动，仍 **6060/6157**。

## 2. C3 实现清单

| 能力 | 落点 | 行为 |
|---|---|---|
| 理由归类 | 新 `electron/creed/rule-writer.mjs` + `.d.mts` | `classifyLayer` 判五层，`matchScene` 判场景；文本带「[第N层·标签] …判定能发」前缀；审美→`aesthetic`，其余→`style-guide`，不扩 rules.json schema |
| 隐私脱敏 | `sanitizeReason()` | 去人工前缀；`sk-…`、`Bearer …`、URL、`key/token/secret/password=` 一律替换成占位后再落盘；过短或只剩占位返回 null，不制造噪声规则 |
| 去重与上限 | 复用 C2 `mergeRules()` | 稳定 id `reject-<层>-<哈希>`；同理由二次驳回 `added=false` 不重复写；总规则封顶 12 条 |
| 自动回写 | `orchestrator.mjs` → `wire.mjs` | 编排器只发 `ruleSink({reason,title,goal,origin,runId})` 回调；wire 统一 `persistRules()` 写 `userData/creed/rules.json`，推 `manager:rule-added` 事件；写失败只记审计 `creed:rule-failed`，绝不打断验收/回炉 |
| 两种来源 | `origin: model / human` | 模型驳回写 `reject:model`；人工否决写 `reject:human`，审计可追溯 |
| 下次注入 | C2 既有链路 | 回写规则随 `loadRules()` 进入 `agentCreed()` / `styleRulesText()`，验收器逐条判定；侧栏 AI 与三个 agent 自动带上 |
| 面板入口 | `manager:creed` 扩 `view/add/save/remove`；`app.js` 规则区 | 显示层/来源/场景/文本；可改文本、类别、场景，可增/删，显式保存；CSS 复用现有主题变量，兼容明暗主题 |

## 3. 校验（已实测）

- `verify:all:fast` **60/60 ALL_GREEN**；`creed:hardgate:check` **16/16**（新增 5 项 C3 断言）；`creed:check` 15/15；`manager:check` 38/38
- vitest **922/922**（新增 7 项 C3 单测：脱敏、五层归类、去重上限、注入联动、驳回触发、异常不中断、人工来源）
- `npm run typecheck` 0 error；新文件 prettier 检查通过；`main.mjs` 仍 6060/6157
- 安装包 `release/MiniBrowser-0.1.139-20261207035118-nsis.exe`，150.0 MB，SHA-256 `871da447b2cc95db7c192add7e8043029ff1f8c1d48bfad47424cfbb4df467be`
- `package:hash` **196/196** 文件哈希一致（15 PASS / 2 WARN / 0 FAIL，WARN 为已知「未签名」与上游版本巡检）；`update:check` **9/9**；`installed:check`、`installed:desktop`、`installed:mcp` 三项 PASS
- 包内回读：`electron/creed/` 五个模块含新增 `rule-writer.mjs`；`app.js` 含 `mgr-rule-row`；preload 含 `managerCreed`；编排器含 `ruleSink`

## 4. 状态与边界

- **已静默安装**：用户确认后从 0.1.138 升级到 0.1.139（installer exit=0），已装目录回读确认 C3 模块落地（见第 5 节）
- C3 自动回写只沉淀「拦网规则」，不保存任务正文、端点或凭据；写盘失败不阻塞任务
- 规则上限 12 条，超出后新规则会被丢弃（不淘汰人工规则：人工规则在合并序列中优先）
- 所有改动（M7、自动化一/二期、C1/C2/C3）仍未提交、未 push；安装包未签名、未对外发布

## 5. 安装后回读（已实测）

- 已装版本：`electron/version-meta.json` → `0.1.139`，buildSeq=139；exe mtime 2026-12-07 11:51
- 已装 `electron/creed/`：creed.mjs、workspace-store.mjs、style-rules.mjs、final-check.mjs、**rule-writer.mjs** 五个模块齐备
- 已装 `app.js` 含 `mgr-rule-row`（面板规则编辑区）；preload 含 `managerCreed`；编排器含 `ruleSink`
- 安装后 `update:check` 9/9，运行时通道 buildSeq=139 自洽
