# 桌面执行层 · 记事本闭环实现说明（2026-11-23）

> 对应方案：`MiniBrowser-D1桌面执行层技术方案-20261123.md` 第 6 节演示 1
> 状态：**已实现，端到端自检通过，五次连跑稳定，零进程泄漏**

---

## 1. 交付了什么

| 文件 | 作用 |
|---|---|
| `electron/desktop/uia-bridge.ps1` | 常驻 PowerShell 桥：读 stdin 的 JSON 指令，调 .NET UIAutomation，写 stdout 的 JSON 结果 |
| `electron/desktop/uia-client.mjs` | Node 侧客户端：进程生命周期、JSON 协议、超时、允许清单、危险动作拦截 |
| `electron/desktop/notepad.mjs` | 记事本闭环编排：写入 → 回读 → 保存 → 关窗 → 重开 → 再校验 |
| `scripts/check-desktop-notepad.mjs` | 端到端自检（`npm run desktop:notepad`） |
| `scripts/check-desktop-uia.mjs` | 协议与安全边界自检（`npm run desktop:uia`） |

门禁接入：`desktop:uia` 进 `verify:all:fast`；`desktop:notepad` 标 `slow:true`（会真的开关窗口，不进快速门禁）。

---

## 2. 闭环七步（实测通过的顺序）

```
focus → write → verify-after-write → save → close → reopen → verify-after-reopen
```

每次跑完额外做一次**磁盘落盘校验**：读文件内容，确认预置的 `SEED-CONTENT-DO-NOT-KEEP` 已被覆盖。
这一步很重要——它证明「Ctrl+S 真的生效了」，而不只是内存里的控件值变了。

实测输出：

```
✓ 换行归一化与比对（CRLF / CR / LF 等价，差异定位准确）
✓ UIA 桥握手（PowerShell 5.1.26100.9444）
✓ 闭环七步：focus → write → verify-after-write → save → close → reopen → verify-after-reopen
✓ 写入后回读一致（3990ms）
✓ 保存 + 重开后再次一致
✓ 磁盘落盘校验（原内容被覆盖，Ctrl+S 生效）
```

**耗时**：约 4 秒（含两次开窗、保存、重开）。主要在等窗口就绪，不是算法慢。

---

## 3. 实现中踩到的六个坑（这是本文档最有价值的部分）

前两个在方案阶段已预判，后四个是实现时才暴露的。

### 坑 1（已预判）：换行被规范化成单个 CR

记事本把 `\r\n` / `\n` / `\r` 全部收敛成 **单个 `0x0D`**。

应对：`toNotepadText()` 写入前把 `\n` 换成 `\r`；`compareWritten()` 比对前统一归一化成 `\n`。
**这一条不做，「写入成功」会被误判成失败。**

### 坑 2（已预判）：Win11 记事本按 pid 找不到窗口

`Start-Process -PassThru` 拿到的 pid 与实际窗口进程不同（打包应用机制）。

应对：一律按窗口类名 `Notepad` 定位，`waitForNotepadWindow()` 轮询窗口列表直到出现。

### 坑 3：StrictMode 2.0 下访问不存在的属性会抛错

`Set-StrictMode -Version 2.0` 让 `$obj.missingField` 直接抛 `找不到属性`。
`ping` 请求没有 `match` 字段，第一行就炸了。

应对：新增 `Get-Field($obj, $name, $default)`，全部可选字段走它。
**教训**：严格模式很有用，但和「可选字段」天然冲突，必须有一个统一的取值入口。

### 坑 4：`$el.Current.$name` 动态成员访问不可靠

`Get-Prop` 原本写 `$el.Current.$name`，某些 UIA Provider 下会失败。

应对：改为 `$ci.PSObject.Properties[$name]` 显式查。

### 坑 5：PowerShell 函数返回单元素数组会被展开成标量

`Find-TopWindows` 返回 0 或 1 个元素时，`$wins.Count` 直接报「找不到属性 Count」。
更糟的情况是静默把元素当成窗口用。

应对：`return ,$out`（前置逗号强制不展开）。**这是 PowerShell 的经典陷阱。**

### 坑 6：`close()` 之后桥进程不退出（真实泄漏）

最初只做 `stdin.end()` 指望 EOF 让 `ReadLine` 返回。实测：**PowerShell 5.1 的阻塞 `ReadLine` 不会因为 stdin 关闭就立刻返回**，进程挂住。

应对：加一条显式 `{"op":"quit"}` 指令，桥的主循环读到就 `break`；客户端先发 quit，等 600ms，仍未退出才 `kill`。

**排查过程值得记录**：一开始以为泄漏很严重，用 `Get-CimInstance` 查进程时每次都显示「残留 1 个」，但 pid 每次不同、创建时间正好是查询那一刻——**是查询命令自己的父进程匹配到了 `uia-bridge.ps1` 字符串**。加上 `-notlike '*CimInstance*'` 后确认真实残留为 0。

> 这个误判本身是个教训：**验证泄漏时，查询动作不能污染被查对象。**

---

## 4. 安全边界（已实现并自检）

| 机制 | 实现位置 | 自检断言 |
|---|---|---|
| **应用允许清单** | `APP_ALLOWLIST`（explorer / notepad / terminal） | 未列出的窗口 `snapshot` 直接拒绝，不发起 RPC |
| **必须显式指定窗口** | `assertAllowedWindow` | `{}` 与 `null` 都被拒绝，不允许「任意窗口」 |
| **危险动作拦截** | `DANGEROUS_NAME_RE` | 删除 / Delete / 格式化 / 清空 / Shutdown 全部拒绝 |
| **业务方法二次校验** | 每个 client 方法内部再校验一次 | 不只依赖调用方 |
| **无全局钩子** | 桥只用 `SetForegroundWindow` + `keybd_event` | 不注册钩子、不模拟鼠标移动 |
| **参数不进命令行** | 全部走 stdin 的 JSON | 无拼接、无 eval |

`desktop:uia` 自检的六项输出：

```
✓ 握手：PowerShell 5.1.26100.9444
✓ 窗口枚举：6 个顶层窗口，字段完整
✓ 允许清单：3 个应用放行，未列出的一律拒绝
✓ 危险动作：删除 / 格式化 / 清空 / 关机类控件名一律拒绝
✓ 越权防护：业务方法自身校验，未授权窗口不发起 RPC
✓ 失败快速返回：找不到窗口 < 5s 明确报错
```

---

## 5. 为什么不用原生模块

安装包用 `!node_modules/**` 排除了整个 node_modules（主进程按「零 npm 运行依赖」设计）。
引入 `nut.js` / `robotjs` 会重蹈 P4 的 `better-sqlite3` 覆辙——**源码能跑、装完就崩**。

PowerShell 5.1 + .NET UIAutomation 是 Windows 标配，零依赖。代价是每次进程启动约 100ms，
所以做了常驻进程（一请求一响应，复用同一个子进程）。

`security:check` 已验证：`electron/` 下 62 处相对引用全部可解析，无裸模块导入。

---

## 6. 硬约束：脚本必须纯 ASCII

**PowerShell 5.1 按 ANSI 代码页（zh-CN 下是 GBK）读 `.ps1` 文件。**

带中文注释或中文字符串的脚本会直接解析失败（`UnexpectedToken` / `字符串未终止`）。
本轮实测又踩了两次。

规约：
1. `uia-bridge.ps1` **纯 ASCII**（已加脚本头注释说明原因）
2. 需要匹配中文控件名（如「地址栏」）时用**码点构造**：`([char]0x5730 + [char]0x5740 + [char]0x680F)`
3. 中文只出现在 **JSON 数据**里——两个管道都显式设成 UTF-8

验证方式：`node -e` 遍历字节，确认无 >127 的字节。

---

## 7. 怎么用

```bash
npm run desktop:uia       # 协议与安全边界（不需要开应用）
npm run desktop:notepad   # 记事本完整闭环（会开关真实窗口）
npm run desktop:notepad -- --keep   # 保留临时文件便于人工查看
```

代码里调用：

```js
import { createUiaClient } from "./electron/desktop/uia-client.mjs";
import { runNotepadRoundTrip } from "./electron/desktop/notepad.mjs";

const client = createUiaClient();
try {
  const report = await runNotepadRoundTrip({
    client,
    text: "项目：D1\n内容：写入并双重校验",
    titlePart: "d1-notepad",
    openFileForReopen: () => openWithNotepad(file),
  });
  console.log(report.ok, report.steps.map((s) => s.name));
} finally {
  await client.close();
}
```

---

## 8. 验证记录

| 项 | 结果 |
|---|---|
| `desktop:uia` 连跑 3 次 | 全通过 |
| `desktop:notepad` 连跑 5 次 | 全通过，耗时稳定约 4 秒 |
| 进程泄漏 | 0（suspended 查询误报已排除） |
| 窗口残留 | 0（自检自己关窗） |
| `security:check` | 14 PASS / 0 FAIL |
| `build:check` | 0 FAIL（`electron/**/*` 会收录 `.ps1`，asar 已关闭） |
| Prettier | 全部合规 |

---

## 9. 下一步（未做）

| 项 | 说明 |
|---|---|
| 资源管理器三个动作 | 方案已定（地址栏可写、项目视图 List 可按名枚举），未实现 |
| `shell:run` | 最简单（spawn 子进程），未实现 |
| 面板 UI 接入 | 现在只能从 CLI 调用，未接渲染层 |
| 演示脚本封装 | 把闭环包成一条命令给答辩用，未做 |

---

**边界说明**：
- 实测环境：Windows 11 + PowerShell 5.1 + Win11 记事本（打包版）
- 未测 DPI 缩放 125%/150%、多显示器、远程桌面会话
- 耗时约 4 秒是含两次开窗的完整闭环；单动作（读值 / 写值）在 100–300ms 量级，未系统测量
- `desktop:notepad` 会真实开关窗口，不适合在无人值守环境跑
