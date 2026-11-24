# G-02 · 桌面接入安全收口（2026-11-24）

> 工单：G-02／P0（来自 `MiniBrowser-总工程任务规划-20261124.md`，依赖 G-01，已完成）
> 性质：**安全修复 + 反向测试**。修复 UIA 客户端三处安全差距，不动主进程接线、不打包、不安装。
> 对应规划 §2 标注的「必须优先处理的安全差距」与 §8「桌面句柄越权与误操作」停机线。

## 1. 修复前的安全差距（已核实）

| 差距 | 原实现 | 风险 |
|---|---|---|
| `assertAllowedWindow()` 的 hwnd 分支 | 收到任意正整数 hwnd 即 `return`，不校验句柄对应窗口的类名 | 伪造/复用的句柄可绕过允许清单，触达清单外应用窗口 |
| `raw` 原始调用 | 无条件挂在返回对象上（`raw: call`） | 任何持有 client 的代码都能绕过全部 `assertAllowedWindow` 校验，直接发任意 op |
| `paste()` | `if (window) assertAllowedWindow(window)` —— window 可省略 | 无窗口时 Ctrl+V 打到系统当前焦点，可能粘进非授权应用 |
| 日志/错误回显 | 控件名、键入文本、桥原始行、stderr 直接拼接进日志/错误 | 用户正文与敏感值可能落日志 |

## 2. 修复内容

### 2.1 句柄双绑定（客户端 + 桥两侧强制）

- **`electron/desktop/uia-client.mjs` `assertAllowedWindow()`**：
  - hwnd 必须搭配 `className`（来自 `windows()` 真实枚举的类名），裸句柄直接拒绝；
  - className 必须在 `APP_ALLOWLIST` 内；
  - hwnd 只接受十进制正整数或纯十进制数字字符串，拒绝 `0x10` / `12abc` / 负数 / 小数 / 超大值 / 0。
- **`electron/desktop/uia-bridge.ps1` `Test-Match()`**：hwnd 命中后**不再直接 return**，而是继续校验 `ClassName` 是否匹配——即使 Windows 复用了句柄、指向另一个应用的窗口，类名不符也会拒绝，不触达目标。其余条件（名称/控件类型）仍按 AND 应用。

这样「调用方先 `windows()` 确认过类名」从口头约定变成两侧共同强制的不变量。

### 2.2 raw 默认不可达

`raw` 不再默认暴露；仅当 `createUiaClient({ allowRaw: true })` 时挂上，供协议自检/调试使用。现有业务调用方（notepad/explorer）均未使用 `raw`，不受影响。

### 2.3 paste / 动作目标边界

`paste(window, extra)` 强制 `assertAllowedWindow(window)`，不允许无窗口的全局粘贴。key / type / setValue / invoke / focus / selectAll / menu / closeWindow 等原本就强制授权窗口，保持不变。

### 2.4 正文不写日志

新增 `redact()`：只保留长度与「含中文/ASCII」形态，不回显内容。覆盖点：控件名危险动作报错、`type()` 控制字符报错、菜单项危险动作报错、桥非 JSON 返回日志、桥退出 stderr。

## 3. 反向测试（`scripts/check-desktop-uia.mjs`）

新增两组断言，全部通过：

- **句柄与类名**：裸 hwnd 拒绝、hwnd+未授权类名拒绝、非法句柄值（0/-1/1.5/'abc'/MAX+1/'0x10'）拒绝、合法 hwnd+允许类名放行。
- **目标边界与日志**：`paste()` 无窗口拒绝、`paste()` 未授权窗口拒绝、`raw` 默认为 undefined、`allowRaw:true` 时可用；含正文的错误路径不回显正文原文、日志不含正文。

「危险目标」沿用既有断言（删除/格式化/清空/关机类控件名与菜单项一律拒绝）。

## 4. 验证证据（本轮实际执行）

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run desktop:uia` | **PASS**（含 G-02 全部断言） | PowerShell 5.1.26100.9444 真实桥；协议/枚举/允许清单/危险拦截/越权防护/G-02 反向 |
| `npm run desktop:explorer` | **PASS** | 八步真实窗口闭环 18s；**new-folder 的 paste 步骤通过**，证明 hwnd+className 双绑定不破坏真实业务 |
| `npm run desktop:notepad` | **PASS**（首跑偶发失败、重跑通过） | 七步闭环（写入/回读/保存/重开）。首跑 focus 报 `window not found`，重跑全绿——与前一次 explorer 自检窗口清理时序重叠有关，非本次改动引入（notepad 用 className 定位，不走 hwnd 分支） |
| `npm run verify:all:fast` | **20/33**（与 G-01 基线一致） | `desktop:uia` 项 PASS；失败项仍是 G-01 归因表所列 13 项，**无新回归** |
| Prettier / `node --check` / ps1 Parser | **PASS** | 两个 JS 文件与 PowerShell 桥脚本语法与格式均通过 |

## 5. 边界与未覆盖（不夸大）

- **「已失效句柄」无法在客户端层静态验证**：句柄复用发生在真实窗口生命周期中。本轮通过「hwnd+className 双绑定 + 桥侧类名二次校验」在运行期拒绝句柄复用，但**真实失效句柄的复现演示属于 D0 实机验收**，本工单未做。
- **未接入主进程/面板**：本轮只收口 `uia-client` 库与协议层。桌面动作要成为产品能力，仍需 D0-04（最小用户可见控制面、审计、急停）与重新打包安装验证。
- **未改其它调用方**：业务侧 `explorer.mjs` 的 `pinned = { className, hwnd }` 天然满足新校验，`notepad.mjs` 用 className，均无需改动。
- 未打包、未安装、未签名；未提交任何改动。

## 6. 交付物与改动文件

- `electron/desktop/uia-client.mjs` — hwnd 双绑定校验、raw 默认禁用、paste 目标边界、redact 脱敏
- `electron/desktop/uia-bridge.ps1` — Test-Match 双绑定（hwnd 命中后继续校验类名）
- `scripts/check-desktop-uia.mjs` — G-02 两组反向断言
- 本报告 + `.workbuddy/memory/2026-11-24.md` 工作日志

## 7. 下一依赖

G-02 过门后，B1 批次的 P4-01/02/03（端口发现、envAllowlist、多 Agent 长稳）与 D0-01/02（记事本/资源管理器实机闭环）的前置安全条件已具备。任何桌面能力接入主进程前，仍须完成 D0-04 的最小控制面与审计。

---
*未经真实安装与实机验收，不把本轮「源码安全收口 + 自检通过」写成「安装版可用」。*
