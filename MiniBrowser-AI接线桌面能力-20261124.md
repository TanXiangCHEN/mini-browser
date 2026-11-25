# AI 接线 · 桌面能力接入模型调用路径（2026-11-24）

> 范围：把已有的 Windows 桌面受控控制器接到 **AI 驾驶模式**的动作执行链路，让模型能发现、提交并读取桌面动作。
> 状态：源码已实施；`verify:all:fast` **36/36 全绿**（含 3 项新增桌面/AI 拦截自检）；**未打包、未安装、未发版**。
> 前置：`MiniBrowser-总工程任务规划-20261124.md` 的 G-02（桌面安全收口）与 D0-04（受控控制面）。

---

## 1. 这次接的是什么

模型原本只有浏览器页面动作。桌面能力此前由 `electron/desktop/controller.mjs`（D0-04 受控控制器）+ `runners.mjs`（真实执行器）在**主进程可信 UI 一侧**提供，AI 无法调用。本轮把它接到同一条动作流水线：

```text
外部 AI / MCP / CLI
        │  POST /act {"action":"desktop.notepad","text":"..."}
        ▼
bridge.mjs dispatch（鉴权、暂停 423、时间线、HUD、30 秒动作超时）
        ▼
actions.mjs run（动作字典 + 人话 refine）
        ▼
agent-adapter.mjs（唯一桌面入口；**无 enable / confirm / stop**）
        ▼
controller.mjs（默认关闭、允许清单、逐次确认、审计、可验证急停）
        ▼
runners.mjs → uia-bridge.ps1（PowerShell 5.1 + .NET UIAutomation）
```

**没有新开第二条权限通道**：AI 与 UI 共用同一个控制器；AI 只是多了“提交”和“读结果”两个动作，不获得任何管理权。

---

## 2. 新增的 5 个动作

| 动作 | 类型 | 说明 | 是否需确认 |
|---|---|---|---|
| `desktop.status` | 只读 | 桌面开关、允许清单、排队数、审计条数。**不返回审计文件路径** | 否 |
| `desktop.windows` | 只读 | 允许清单内窗口的**数量与类名分布**，不返回标题 | 否 |
| `desktop.explorer` | 只读 | 资源管理器当前目录**条目数**，不返回文件名 | 否 |
| `desktop.notepad` | **写** | 在隔离临时文件里写入 → 回读 → 保存 → 磁盘核对 | **是（用户点确认）** |
| `desktop.result` | 只读 | 按 id 读取已提交动作的终态 | 否 |

`desktop.explorer` 只接受 `CabinetWClass`；传入其他类名或非法 `hwnd` 直接拒绝，模型无法借此定位别的应用。

---

## 3. 四条不可绕过的边界（自检逐条覆盖）

1. **AI 不能开启桌面模式。** 适配器没有 `enable` / `setEnabled`；`desktop.status` 只读。开启仍只能在「桌面操作」面板点开关（`registerUiHandler` 守卫的可信 IPC）。
2. **AI 不能代替用户确认写操作。** `desktop.notepad` 提交后返回 `{pending:true, id}`，控制器进入 pending；只有 `desktop:confirm`（可信 UI）能批准。适配器没有 `confirm`。
3. **AI 不能急停或解封。** 适配器没有 `stop` / `resume`。用户急停或用面板关闭时，控制器把在途/排队/待确认任务结算为 `aborted` 或 `dropped`，等待中的 AI 立刻拿到失败终态，而不是挂到 30 秒超时。
4. **AI 不能提交任意路径或任意应用。** `notepad.demo` 的目录、文件名、窗口标题片段全部由执行器生成，模型只传正文（上限 2000 字）。`explorer.list` 的窗口类名被白名单校验。

另外：所有动作都写审计，新增 `actor` 字段区分 `ui` / `agent`；正文、路径、令牌仍只记录长度与形态。

---

## 4. 实现要点与踩到的坑

### 4.1 写操作不能在 `/act` 里等人工确认

bridge 的每个动作有 30 秒超时，而人工确认时间不可控。因此 `desktop.notepad` **只提交、不等待**，返回 `pending + id`；模型用 `desktop.result` 读终态。这样既不会撞穿超时，也不会让“未确认”被误当成“已执行”。

### 4.2 `waitFor` 的 `unref()` 让自检静默提前退出

最初给等待定时器加了 `unref()`，结果控制器自检只跑到 `⑦c` 就结束——事件循环没有其它句柄时，Node 直接退出，后续断言**一条都没执行，却显示“无失败”**。

这种“自检看似通过、实际没跑完”比红灯更危险。已去掉 `unref()`：有界等待本身应保活到超时或结算。

### 4.3 审计字段新增后必须同步断言

`audit()` 增加 `actor` 后，原有的“审计字段受限”断言（`deepEqual` 固定 9 个键）立刻失败。这正是它应该做的事——**新增字段必须显式经过评审**，不能悄悄扩大审计面。已同步更新为 10 键白名单。

### 4.4 隔离执行器成功才清理

`notepad.demo` 成功且未要求保留时删除临时目录；失败时保留目录作为可排查证据（审计只记 `<N字符:含中文>`，不回显正文）。实测成功路径无残留窗口、无残留目录。

---

## 5. 验证记录（本轮真实执行）

| 命令／操作 | 结果 |
|---|---|
| `npm run agent:check` | **44 项通过 / 0 失败**（既有页面动作链路未受影响） |
| `desktop:controller` | **全部通过**，含新增 5 组等待/归属断言（`⑦c`–`⑦h`） |
| `desktop:agent`（新增） | **全部通过**：只读可提交 / 写需确认 / 不可开启急停 / 状态脱敏 / 参数受限 |
| `agent:desktop`（新增） | **全部通过**：未开启拒绝 / 只读直通 / 写操作待确认 / HTTP `/act` 同路径 / 急停不可自解 |
| `verify:all:fast` | **36/36 通过**（68–72 秒） |
| ESLint（本轮改动文件） | **0 error**；仅剩 1 条既有 warning（未改动的 token 比较代码） |
| Prettier（本轮改动文件） | 全部合规（仓库要求 LF） |

### 真实 UIA 实测（非假执行器）

在本机 Windows 11 上经真实 `uia-bridge.ps1` 跑通：

```text
✓ 未开启时被拒绝：桌面操作未启用…（AI 不能自行开启）
✓ 真实窗口快照：1 个已授权窗口（559ms）
✓ 写操作已待确认（id=7），未执行
✓ 用户确认后执行结果：ok=true
✓ 审计已落盘且不含正文（1904 字节）
✓ 成功路径：无残留记事本窗口、无残留临时目录
```

拒绝与急停路径（不实际执行任何被拒动作）：

```text
✓ 用户拒绝后 AI 立即收到 permission 终态（id=2）
✓ 急停后 AI 收到 aborted，而不是超时或成功
✓ 急停期间动作被拒，且适配器没有 resume / enable
```

审计抽样（12 条）：只读快照与记事本演示均标 `actor:"agent"`，正文出现次数 **0**。

---

## 6. 改动文件

| 文件 | 类型 | 说明 |
|---|---|---|
| `electron/desktop/agent-adapter.mjs` | 新增 | AI 唯一桌面入口；5 个动作、参数校验、状态脱敏；无 enable/confirm/stop |
| `electron/desktop/agent-notepad-runner.mjs` | 新增 | 隔离临时文件演示：写入→回读→保存→磁盘核对；路径由执行器生成 |
| `electron/desktop/controller.mjs` | 改 | `notepad.demo` 动作；`waitFor(id)` 结果等待；`settle`／`dropQueued` 结算；审计 `actor`；`agentAllowed` |
| `electron/desktop/runners.mjs` | 改 | 注册 `notepad.demo` 真实执行器（急停时关闭 UIA 客户端） |
| `electron/agent/language.mjs` | 改 | 动作字典 22 → **23**：新增 5 个 desktop 动作 + 中文人话 |
| `electron/agent/actions.mjs` | 改 | 转发受控适配器；未接线时明确报错，**不直连 UIA** |
| `electron/main.mjs` | 改 | 创建适配器并以闭包懒注入动作层；`requireConfirm: true` |
| `scripts/check-desktop-agent.mjs` | 新增 | 适配器权限边界自检（假执行器） |
| `scripts/check-agent-desktop.mjs` | 新增 | 动作层→控制器→HTTP 贯通自检 |
| `scripts/check-desktop-controller.mjs` | 改 | 同步白名单/允许清单；新增等待、结算、归属断言 |
| `scripts/verify-all.mjs`、`package.json` | 改 | 新增三项快速门禁 |
| `.gitignore` | 改 | 忽略实测临时审计目录 |

---

## 7. 已知边界

1. **未打包、未安装。** 以上结论均为源码工作树 + 本机源码模式实测；安装版是否包含这些文件尚未验证（须 `installed:desktop` 复验）。
2. **未接入 MCP 工具名。** 桌面动作走 `POST /act` 与 CLI 的通用动作入口；MCP 侧没有独立的 `desktop_*` 工具，需由 Agent 发 `/act`。
3. **动作超时仍是 30 秒。** `desktop.notepad` 只提交不等待，所以不受影响；但 `desktop.windows` / `desktop.explorer` 在极慢窗口上可能撞到 30 秒（`waitMs` 上限 30000）。
4. **写操作只有记事本演示。** 资源管理器侧目前只开放只读列表；新建/复制等仍仅限 UI 侧七步闭环，未对 AI 开放。
5. **单实例串行。** 同一时刻只有一个桌面动作；有待确认项时，AI 再提交写操作会被拒绝。
6. **未在英文系统 / DPI 缩放 / 多显示器验证**，与既有 D1 边界一致。
7. **`desktop.windows` 返回类名分布**（如 `Notepad × 1`），对熟悉系统的用户可推断存在哪些应用；不含标题与内容，但如需更严格，可改为只返回总数。

---

**边界说明**：本文档记录的是“模型调用路径接通”，不是“桌面能力已达 D1/D2 稳定标准”。真实应用覆盖、安装版验收、长稳与英文系统适配仍按总工程任务规划推进。
