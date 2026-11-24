# D1 技术方案 · 桌面执行层（定稿）

> 依据：`MiniBrowser-总规划-协作工作台与桌面操作-20261123.md`
> 用户决策（2026-11-23）：
> - 首批应用 = **资源管理器 + Windows PowerShell + 记事本**
> - 原定的微信经实测不可行，**移至 D2**（随视觉兜底一起做）
> - 视觉兜底 **D1 不做**
> - 桌面能力 **进参赛主线**
> 本文所有能力判断均来自 **2026-11-23 本机实测**，不是推演

> **能力状态收口（2026-11-24，D0-03）**：本文是 D1 阶段技术方案与历史实测记录，**不等于已交付产品能力**。
> 当前真正跑通并验收的只有两个闭环——记事本（D0-01）与资源管理器（D0-02），且为源码模式真实窗口自检。
> `shell:run`（PowerShell 子进程执行任意命令）**未产品化、代码里不存在**，属赛后 D1/D3 范围；
> PowerShell 当前仅作为 **.NET UIAutomation 的承载脚本**，不是命令执行产品能力。
> 对外材料一律不得称"三应用闭环已完成"。能力状态以
> `MiniBrowser-G01-基线归因表-20261124.md` / `D0-01-02实机闭环验收` / `P4-04安装版依赖与回读验收` 的矩阵为准。

---

## 0. 结论先行

### 三个应用的能力边界（实测）

| 应用 | 窗口类名 | UIA 节点 | 具名 | 能否读写内容 | 判定 |
|---|---|---|---|---|---|
| **资源管理器** | `CabinetWClass` | **226** | **187** | 地址栏可读写、文件列表可按名枚举 | ✅ 完整可用 |
| **记事本** | `Notepad` | **94** | **85** | **Document 有 ValuePattern，可读可写** | ✅ 完整可用 |
| Windows PowerShell | `CASCADIA_HOSTING_WINDOW_CLASS` | 31 | 21 | ❌ 终端输出区不可读 | ⚠️ 改用子进程 |
| ~~微信 4.x~~ | `Qt51514QWindowIcon` | **3** | 3 | ❌ 无控件树 | ❌ 移至 D2 |

### 三个关键判断

1. **记事本是 D1 最理想的演示载体**——`Document` 控件带 `ValuePattern`，能写入、能回读、能逐字校验。这实现了「可验证的完整闭环」，而微信做不到。
2. **PowerShell 不走 UI，走子进程**——终端输出区是自绘文本，UIA 里是空节点，读不到命令结果。用 `spawn` 读 stdout 更快且结构化，符合「能不用 GUI 就不用」的第 1 层策略。
3. **架构上用 PowerShell 承载 .NET UIAutomation，不引入原生 Node 模块**——避免重蹈 P4 的 `better-sqlite3` 覆辙（原生模块 + 安装包排除 node_modules = 装完就崩）。

---

## 1. 微信为什么不进 D1（技术事实，非偏好）

微信的**完整** UIA 树只有三层：

```
ControlType.Window  name=微信
  ControlType.Pane  name=Weixin
    ControlType.Pane  name=MMUIRenderSubWindowHW   ← 自绘渲染窗口，到此为止
```

`MMUIRenderSubWindowHW` 下面**没有任何控件**。这不是「树太深没扫到」，是「根本没有控件树」。

**根因**：微信 4.x 用 Qt 框架 + 自绘渲染，未实现 Windows UIA Provider。同类还有 QQ、钉钉（Qt 系），以及未加 `--force-renderer-accessibility` 启动参数的 Electron 应用。

**这带来的后果**：
- 无法读取聊天对象名称 → 无法验证「发给了谁」
- 无法读取消息列表 → 无法验证「发出去了」
- 只能靠快捷键（`Ctrl+F` 搜人 → `Ctrl+V` → `Enter`）做粗粒度动作

**决策已定**：微信移至 D2，与视觉兜底一起做。D1 演示用记事本。

---

## 2. 三个应用的实测细节

### 2.1 资源管理器 ✅

**地址栏**（导航的关键）：

```
name=地址栏 | type=Edit | AutomationId=TextBox | 支持 ValuePattern 写入
parent = Group, AutomationId=PART_AutoSuggestBox
```

**文件列表**：

```
List name=项目视图 | items=19（按名字可枚举）
  例：.box-agent / .box-agent-scratch / .cdp-probe / ...
```

**可操作控件（节选）**：

| 类型 | 名称 | 用途 |
|---|---|---|
| `Edit` | 地址栏 | 导航到任意路径 |
| `Edit` | 在 xxx 中搜索 | 搜索文件 |
| `Button` | 后退 / 前进 / 上移到 / 刷新 | 导航控制 |
| `Button` | 新建 / 剪切 / 复制 / 粘贴 / 重命名 / 删除 | 文件操作 |
| `Button` | 查看 / 排序 / 共享 / 更多选项 | 视图控制 |
| `List` | 项目视图 | 文件项容器（子项按名字定位） |

**能做的闭环**：导航 → 列出文件 → 按名字选中 → 新建文件夹 → 复制粘贴 → 重新枚举验证。

### 2.2 记事本 ✅（D1 演示主力）

**Document 控件**：

```
type=Document | name=文本编辑器 | class=RichEditD2DPT
ValuePattern = YES（可读可写）
```

**实测写入与回读**：

| 输入 | 回读结果 |
|---|---|
| `L1\r\nL2`（CRLF） | `L1\rL2` |
| `L1\nL2`（LF） | `L1\rL2` |
| `L1\rL2`（CR） | `L1\rL2` |

**重要发现：记事本把换行统一规范化成单个 `\r`（0x0D），不是 CRLF。**

这意味着：**验证逻辑不能直接字符串相等比较**，必须先做换行归一化。这是本方案最重要的实现细节之一——如果忽略，演示会「看起来写失败」。

**其他可用控件**：

| 类型 | 名称 | 用途 |
|---|---|---|
| `MenuItem` | 文件 / 编辑 / 查看 | 菜单 |
| `Tab` | 标签 | 多标签切换 |
| `Button` | 添加新标签页 | 新建标签 |
| `Text` | 行 X，列 Y / N 个字符 / UTF-8 等 | 状态栏信息（可读） |

**能做的闭环**：打开文件 → 读内容 → 写入新内容 → 回读校验 → 保存（Ctrl+S）→ 重新打开验证。

**注意**：Win11 记事本是打包应用（`ApplicationFrameHost` 机制），**按启动器 pid 找不到窗口**。必须按窗口类名 `Notepad` 定位。这一点已实测踩到。

### 2.3 Windows PowerShell ⚠️

**窗口结构可用**：

```
Window name=Windows PowerShell
  SplitButton  新建标签页
  TabItem      Windows PowerShell
  Button       关闭标签页 / 更多选项
  ScrollBar    垂直
  Text         （空）
```

**终端输出区不可读**——UIA 里是空 `Text` 节点，因为内容是自绘的。

**正确做法**：不用 UI，用 `spawn` 执行命令。

| 维度 | UI 操作 | 子进程 |
|---|---|---|
| 速度 | 需启动窗口 + 输入 + 读屏 | 直接执行 |
| 结果 | 读不到（自绘） | stdout / stderr / exit code 结构化 |
| 可靠性 | 低 | 高 |

**所以 `shell:run` 属于「第 1 层策略」，不是 UI 自动化。** 这个区分答辩时要讲清楚——它体现的是判断力。

---

## 3. 架构：PowerShell 承载 UIA，零原生依赖

```
Electron 主进程 (Node)
    ↓ spawn powershell -NoProfile -File uia-bridge.ps1（或常驻 + stdin/stdout JSON）
PowerShell 5.1（Windows 自带）
    ↓ Add-Type -AssemblyName UIAutomationClient
.NET UIAutomation（Windows 内置）
    ↓
目标应用窗口
```

### 为什么不用 nut.js / robotjs

它们都是原生模块。安装包已用 `!node_modules/**` 排除整个 node_modules（主进程按「零 npm 运行依赖」设计），引入原生模块会重蹈 P4 的覆辙——源码能跑、**装完就崩**。

### 优点与代价

| 优点 | 说明 |
|---|---|
| 零原生依赖 | 不破坏「安装包不含 node_modules」的约束 |
| 系统自带 | PowerShell 5.1 + .NET Framework 是 Windows 标配 |
| 可审计 | 每次调用是一条可重放的脚本 |
| 易调试 | 可直接在终端复现 |

| 代价 | 应对 |
|---|---|
| 每次 spawn 约 80–150ms | 先用 spawn 跑通；D2 再改常驻进程 |
| 输出编码坑 | 见下节 |
| 脚本注入风险 | 参数走 stdin 的 JSON，**不拼字符串进命令行** |

### 必须遵守的 PowerShell 编码规约（实测踩坑）

**PowerShell 5.1 按 GBK 读 `.ps1` 文件。带中文注释或中文字符串的脚本会解析失败。**

本轮实测踩了两次：
- `probe-uia.ps1` 带中文注释 → `UnexpectedToken` 解析错误
- `probe-np-write3.ps1` 含中文常量 → 字符串未终止

**规约**：
1. `uia-bridge.ps1` **必须纯 ASCII**（注释也用英文）
2. 需要匹配中文控件名（如「地址栏」）时，用**码点构造**：`([char]0x5730 + [char]0x5740 + [char]0x680F)`
3. 中文只出现在 **JSON 数据**里，不出现在脚本源码里

---

## 4. D1 动作集

### 4.1 通用动作

| 动作 | 参数 | 实现 | 状态 |
|---|---|---|---|
| `desktop:windows` | — | 枚举 RootElement 子节点（pid / 类名 / 标题） | ✅ 已验证 |
| `desktop:snapshot` | `class` 或 `pid` | 广度优先遍历控件树，输出编号 + 类型 + 名称 + aid | ✅ 已验证 |
| `desktop:invoke` | `name` / `controlType` | InvokePattern → ExpandCollapse → SelectionItem 依次尝试 | ✅ 已实现 |
| `desktop:setValue` | `ref` + `value` | ValuePattern.SetValue | ✅ 已验证（记事本） |
| `desktop:readValue` | `ref` | ValuePattern.Value | ✅ 已验证 |
| `desktop:focus` | `class` | ShowWindow(RESTORE) + SetForegroundWindow | ✅ 已实现 |
| `desktop:key` | `vk` + `mods` | keybd_event（仅加速键，如 Ctrl+S） | ✅ 已实现 |
| `desktop:close` | `class` | WindowPattern.Close，失败回退 Alt+F4 | ✅ 已实现 |

### 4.2 应用专属动作

| 应用 | 动作 | 实现 | 可验证性 |
|---|---|---|---|
| **资源管理器** | `explorer:navigate` | 地址栏 SetValue + Enter | ✅ 重新 snapshot 验证 |
| | `explorer:list` | 读「项目视图」List 子项 | ✅ |
| | `explorer:select` | 按名字在 List 内定位 | ✅ |
| | `explorer:newFolder` | Invoke「新建」 | ✅ 重新枚举验证 |
| **记事本** | `notepad:read` | Document ValuePattern | ✅ **已实现并端到端通过** |
| | `notepad:write` | Document SetValue | ✅ **已实现并端到端通过**（换行归一化） |
| | `notepad:save` | `Ctrl+S` | ✅ **已实现，磁盘落盘已校验** |
| **PowerShell** | `shell:run` | **spawn 子进程**，不走 UI | ✅ stdout / exit code |
| | `term:newTab` | Invoke「新建标签页」 | ⚠️ 仅窗口级 |

---

## 5. 安全设计（进主线就必须有）

| 机制 | D1 实现 | 说明 |
|---|---|---|
| **应用允许清单** | 硬编码 `CabinetWClass` / `Notepad` / `powershell.exe` | 其他窗口一律拒绝快照与操作 |
| **危险动作拦截** | 名称含「删除」「格式化」「关机」「清空」等直接拒绝 | 名称黑名单 |
| **操作审计** | 每次动作写 JSON：时间 / 应用 / 控件 / 动作 / 结果 | 与协作层审计同格式 |
| **急停** | 面板按钮 + 全局快捷键 | D1 至少要有按钮 |
| **敏感脱敏** | 对比度：输入到 `IsPassword` 控件的值不记录 | 与 `page.mjs` 的 `sensitive` 一致 |
| **不做** | 全局键鼠注入、后台静默操作、绕过 UAC | 写进「不做」清单 |

**D1 因为没有微信路径，「需人工确认的动作」为零**——（历史 D1 设计意图）三应用的动作都计划可自动验证。这是换成记事本带来的额外收益。
> 收口（D0-03）：此处"三应用"是 D1 当时的**设计计划**，非当前交付事实。当前仅记事本/资源管理器两闭环已实测（D0-01/02），
> PowerShell 的 `shell:run` 未产品化；该"零人工确认"的设计在赛前**不成立也不作为交付承诺**——受控动作由 D0-04 面板开关 + 急停约束。

---

## 6. 三个演示脚本

### 演示 1 · 记事本（主力，完整可验证）

```
"把这段话写进一个临时文件，保存，然后重新打开确认内容对得上"

→ notepad:open <tmp>
→ notepad:write "项目：D1 演示\n内容：AI 通过 UIA 直接写入并回读校验"
→ notepad:read  → 换行归一化后逐字比对
→ notepad:save（Ctrl+S）
→ 关闭 → 重新打开 → notepad:read → 再次比对
```

**能验证**：能，且双重（写入后回读 + 重开再读）

### 演示 2 · 资源管理器（完整可验证）

```
"在桌面新建一个文件夹叫 D1验证，把这份报告复制进去，然后确认"

→ desktop:snapshot CabinetWClass
→ explorer:navigate "C:\Users\...\Desktop"
→ explorer:newFolder "D1验证"
→ explorer:list → 确认文件夹出现
→ 选中报告文件 → Ctrl+C → 进入 D1验证 → Ctrl+V
→ explorer:list → 确认文件出现
```

**能验证**：能（每一步都能通过重新枚举确认）

### 演示 3 · PowerShell（完整可验证）

```
"统计这个目录下有多少个 .js 文件"

→ shell:run "Get-ChildItem -Filter *.js -Recurse | Measure-Object | Select -Expand Count"
→ 读 stdout 拿数字
```

**能验证**：能（stdout 是结构化结果，可交叉核对）

### 演示的可信度分级

| 演示 | 可自动验证 | 答辩风险 |
|---|---|---|
| 记事本 | ✅ 双重验证 | 低 |
| 资源管理器 | ✅ 每步验证 | 低 |
| PowerShell | ✅ stdout 可核对 | 低 |

**三个演示全部可验证**——这是 D1 相比原方案（含微信）最大的改进。

---

## 7. 三周工作量（D0）

| 任务 | 工作量 | 备注 |
|---|---|---|
| `uia-bridge.ps1`（windows / snapshot） | 1.5 天 | 已有可运行原型 |
| `desktop:setValue` / `readValue` | 1 天 | 已验证可行 |
| `desktop:click`（Invoke + 坐标兜底） | 1.5 天 | 需处理 BoundingRectangle |
| `explorer:*` 四个动作 | 1.5 天 | |
| `notepad:*` 三个动作 | 1 天 | 含换行归一化 |
| `shell:run` | 0.5 天 | 最简单 |
| 允许清单 + 审计日志 | 1 天 | |
| 面板 UI 接入 | 1.5 天 | 可先用 CLI 演示 |
| 演示脚本 + 排练 | 1 天 | |
| **合计** | **约 10.5 天** | 比含微信方案少 1.5 天 |

**与材料的冲突仍在**。3 周内要同时做材料与代码，建议：
- **保**：snapshot / setValue / readValue / notepad 三动作 / explorer 导航与列表 / shell:run / 审计
- **缓**：`desktop:click` 的坐标兜底、面板 UI（先用 CLI）、常驻进程优化

---

## 8. 风险清单

| 风险 | 严重度 | 现状 | 应对 |
|---|---|---|---|
| 记事本换行被规范化成 `\r` | **中** | 已实测确认 | 验证前统一归一化（本方案已写明） |
| Win11 记事本按 pid 找不到窗口 | 中 | 已实测 | 按窗口类名 `Notepad` 定位 |
| PowerShell 5.1 GBK 读脚本 | 中 | 已踩两次 | 脚本纯 ASCII + 码点构造中文 |
| 3 周做不完 | **高** | 10.5 天净工作量 | 按第 7 节砍范围 |
| UIA 在答辩机器上行为不同 | 中 | 未验证 | **必须提前在答辩机器跑探测** |
| 安全软件拦截 | 中 | 未测 | 优雅失败 + 提示，不绕过 |
| 演示时窗口不在前台 | 中 | 常见 | 演示前先 `desktop:focus` |
| Explorer 窗口莫名关闭 | 中 | 本轮多次遇到 | 演示脚本每步前重新定位窗口 |

---

## 9. 答辩可用的表述

**如果被问「桌面能力做到什么程度」**：

> 已完成**两个闭环**的真实窗口验证（2026-11-24 D0-01/02）：资源管理器可完成导航、列表与文件操作闭环（含中文路径），记事本可通过 UIA 直接读写文档内容、保存并重开逐字校验。
> 技术上用 PowerShell 承载 .NET UIAutomation，不引入原生模块，安装包零 npm 依赖；**PowerShell 在这里只是 UIA 的承载脚本，不是命令执行能力**。
> `shell:run`（子进程执行任意命令）**尚未产品化**，属赛后 D1/D3 范围，赛前不宣称、不演示。
> 同时识别出一类技术边界：Qt 自绘应用（如微信）没有 UIA 控件树，只能走快捷键且无法验证结果，需视觉兜底，属下一阶段。
> 桌面能力目前是源码模式真实窗口自检；接入主进程控制面（D0-04）后仍需重新打包并在安装版复验，方可称"安装版可用"。

**为什么这样答有效**：既说清了做成的，也说清了做不到的和为什么。后者更难伪装。

---

## 附：本轮实测原始数据

```
=== 资源管理器 CabinetWClass ===
Scanned=226  Named=187
地址栏: name=地址栏 type=Edit aid=TextBox ValuePattern=YES
文件列表: List name=项目视图 items=19（名称可读）

=== 记事本 Notepad ===
Scanned=94  Named=85
Document: name=文本编辑器 class=RichEditD2DPT ValuePattern=YES
写入 "L1<CRLF>L2" → 回读 hex 4C 31 0D 4C 32（即 L1<CR>L2）
换行三种输入均被规范化为单个 0x0D

=== Windows PowerShell CASCADIA_HOSTING_WINDOW_CLASS ===
Scanned=31  Named=21
终端输出区: Text 节点为空（自绘，不可读）

=== 微信 Qt51514QWindowIcon ===
Scanned=3  Named=3
Window 微信 → Pane Weixin → Pane MMUIRenderSubWindowHW（无子控件）
```

---

**边界说明**：
- 实测环境：Windows 11 + PowerShell 5.1 + Win11 记事本（打包版）+ 微信 4.x
- **未测**：DPI 缩放 125%/150%、多显示器、远程桌面会话、非 Win11 记事本
- 微信具体小版本号未记录（进程未提供版本信息）
- 10.5 天是净工作量估算，不含调试意外
- 记事本换行规范化行为在旧版（Win10）记事本上**可能不同**，若答辩机器是 Win10 需重新验证
