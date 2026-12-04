# MiniBrowser 阶段6：受控技能包实施说明

日期：2026-12-04  
基线：`ae38cf6`（阶段5 已进安装版 0.1.125 并已推送）  
本阶段提交：`10ddfc0`、`ffec617`（本地未推送）  
边界：源码与自检落地，**未打包、未安装、未推送**；安装版仍是 0.1.125。

## 1. 目标与不变量

把「技能广度」从 2 个内置绑定扩到 4 个可选技能包 / 10 条命令，同时保持阶段2 的安全模型：

1. **可执行声明只来自代码常量**：`SKILL_BINDINGS` + 新增 `SKILL_PACKS`；`SKILL.md` 仍只做名称/描述只读发现，脚本正文与 `allowed-tools` 不解析、不执行。
2. **本地清单只是开关**：`userData/skills/skill-packs.json` 只允许 `version` 与 `enabled` 两个字段，enabled 里的 id 必须命中代码常量；文件不能写 `target` / `preset` / `mutating` / 参数。
3. **target 必须已注册**：每条绑定仍经 `invalidBindingReason()` 校验 runner 的 `TEMPLATES`，未注册即丢弃；没有注入模板时一条命令都不暴露。
4. **同一条执行链**：`executor → capabilityFor → classify → gate.submit → bundled → runner`。只读直跑，写沙箱进 pending，模型无法自确认。
5. **渲染层零执行权**：设置面板只调 `cliSkillPacks*`，不下发 target/preset，不碰 `ipcRenderer` / `cliToolCall` / `gate.confirm`。

## 2. 改动文件

| 文件 | 改动 |
|---|---|
| `electron/cli/runner.mjs` | 新增 4 个只读固定模板：`shell.disks` / `shell.processes` / `shell.services` / `shell.hotfix` |
| `electron/cli/skills.mjs` | 新增 `SKILL_PACKS`（4 包 / 10 命令）、`SKILL_MANIFEST_VERSION`、`validateSkillManifest()`；`createSkillBindings({enabledPackIds})` 合并已启用包并提供 `packs()` 审阅视图 |
| `electron/cli/skill-packs.mjs`（新） | 本地 JSON 开关存储：坏文件 fail-closed、启停持久化、导入导出、写失败回滚 |
| `electron/aichat/wire.mjs` | 技能绑定门面 + `rebuildSkillBindings()` 热切换；注册 4 个 `cli:skillpacks-*` IPC |
| `electron/preload.cjs` | 新增 4 个 `cliSkillPacks*` API |
| `app.js` / `app.css` | 设置页「本机技能包」审阅区：逐项启停、导出/导入清单、状态与提示 |
| `scripts/check-cli-anything.mjs` | +3 块自检：清单 fail-closed / 持久化往返 / 执行面与闸复用 |
| `scripts/check-aichat.mjs` | +2 块自检：接线与 UI 契约 / 真实 IPC 端到端 |

`main.mjs` 一行未改，仍守 6057 / 6157 行数棘轮。

## 3. 技能包清单

| 包 ID | 名称 | 命令 | 性质 |
|---|---|---|---|
| `sys-probe` | 系统状态探查 | disks / processes / services / hotfix | 只读，固定 PowerShell 脚本，无参数 |
| `env-probe` | 软件版本探查 | libreoffice / blender / gimp | 只读，依赖未装时如实失败 |
| `doc-more` | 文档格式扩展 | txt / html | 写沙箱，需人工确认，只接受 @引用 |
| `media-transcribe` | 本机语音转写 | transcribe | 写沙箱，需人工确认，只接受 @引用 |

本地文件格式：

```json
{ "version": 1, "enabled": ["sys-probe", "doc-more"] }
```

导入时会剥掉导出文件的 `exportedAt` 元信息，再按同一份白名单校验；任何额外字段（尤其 `target`、`preset`、`mutating`）整份拒绝。

**踩坑记录**：`runner.parseFlags()` 只解析 `--key=value` 取值。若 preset 写成 `["--to","txt"]`，`flags.to` 会是布尔 `true`，`libreoffice.convert` 再回落到默认 `pdf`。本阶段新包统一用 `--to=txt` / `--to=html`；既有 `doc-tools` 的 preset 保持原样，避免改变既有自检契约。

## 4. 热切换实现

`registerAiChat()` 里创建 `cliSkillPacks` 存储，先 `rebuildSkillBindings()`，再构造一个门面对象交给 `bundled` 与 `automation`：

- 门面方法每次转发到 `currentSkillBindings`，改清单后只替换内部指针；
- 实例不重建、gate 不重建、确认队列不残留；
- `cli:tool-list` 立即反映新增/消失的命令；
- 未知包 id 在 `createSkillBindings()` 内再过滤一次，即使绕过 UI 也不进入执行面。

## 5. UI

设置 → AI 工作模式 · 插件 → 本机技能包：

- 列出 4 个包的名称、命令数、需确认条数、命令标签、启用状态；
- 每项可启用/停用，结果即时反映到工作模式工具清单；
- 导出 JSON / 导入 JSON；导入失败回显原因，不部分生效；
- 面板只调 `window.omnibox.cliSkillPacksList/Set/Export/Import`。

## 6. 自检与验收

| 检查 | 结果 |
|---|---|
| `cli:check` | 92/92 |
| `aichat:check` | 95/95（恢复既存方舟预设改动后再跑仍 95/95） |
| `ui:tokens:check` | 53/53 |
| `typecheck` | 通过 |
| `verify:all:fast` | 57/57 ALL_GREEN |

关键判据：坏文件 fail-closed；写盘失败回滚；未启用包不可调用；只读包直跑且不触发额外进程；写沙箱包进 pending，确认前不执行；导入文件携带 `target` 字段被拒；面板源码不得出现 IPC / 对话发送 / 闸调用 / target / preset。

## 7. 边界与后续

- 未打包、未安装、未推送；安装版仍 0.1.125，本阶段源码尚未进安装包。
- 未推送提交累计 2 个（`10ddfc0`、`ffec617`）。
- 既存未提交改动（方舟模型预设、MSIX 手册、blocklist、version-meta、build-store、历史报告、备份目录等）未触碰；方舟预设在提交期间临时隔离，提交后已恢复，未纳入本阶段提交。
- 下一步若让用户真正用到阶段6，需要另行授权打包安装版；若要同步远端，也需要另行授权推送。
