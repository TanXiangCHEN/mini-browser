# 桌面执行层 · 资源管理器闭环实现说明（2026-11-23）

> 对应方案：`MiniBrowser-D1桌面执行层技术方案-20261123.md` 演示 2
> 状态：**已实现，端到端自检通过，连跑 3 次稳定，零进程残留**

---

## 1. 交付了什么

| 文件 | 变化 |
|---|---|
| `electron/desktop/explorer.mjs` | **新增**：导航 / 新建文件夹 / 选中 / 复制 / 粘贴 / 进入子目录 / 返回上级，以及八步闭环 |
| `electron/desktop/uia-bridge.ps1` | 新增 5 个 op：`type` `selectAll` `menu` `clipboard` `paste`；`Test-Match` 支持 `hwnd` 定位 |
| `electron/desktop/uia-client.mjs` | 对应客户端方法；`focus` 改为**显式 opt-in**；允许 `hwnd` 窗口条件 |
| `scripts/check-desktop-explorer.mjs` | **新增**：`npm run desktop:explorer` |

门禁：`desktop:explorer` 已接入 `verify-all.mjs`，标 `slow:true`（会真实开窗口、建目录、拷文件）。

---

## 2. 八步闭环（实测通过的顺序）

```
open-and-list → new-folder → verify-folder-created → enter-new-folder
  → back-and-select-source → paste-into-folders → verify-file-copied
```

实测输出：

```
✓ open-and-list（1189ms）
✓ new-folder（6731ms）
✓ verify-folder-created（163ms）
✓ enter-new-folder（2640ms）
✓ back-and-select-source（3752ms）
✓ paste-into-folders（5206ms）
✓ verify-file-copied（168ms）
✓ 八步闭环完成，总耗时 19850ms
✓ 磁盘核对：文件夹存在、文件已复制、内容逐字节一致
✓ 反向验证：源文件仍在原处（是复制不是移动）
✓ 新文件夹内容干净：source.txt
```

**耗时约 20 秒**，主要在等 UI 状态稳定（重命名框、工具栏按钮启用、粘贴完成）。

---

## 3. 实现中踩到的八个坑

前两个在方案阶段已预判，后六个是实现时暴露的。**其中三个是「会在演示现场翻车」级别的问题。**

### 坑 1（已预判）：Explorer 多实例，必须按标题定位

新开窗口不会复用旧窗口。第一次验证时用了「按类名取第一个」，结果**把文件夹建到了仓库根目录**（而不是临时目录）。已清理。

### 坑 2（已预判）：新建进入原地重命名态，没有 Edit 控件

重命名框是自绘的，UIA 里看不到独立 `Edit`。只能发键盘 / 粘贴。

### 坑 3：窗口标题会随导航实时变化

进子目录标题变成子目录名；原地重命名时标题立刻变成新名字。
**任何跨步持有旧标题的调用都会在下一步失效。**

**最终解法：锁定窗口句柄 `hwnd`。** 句柄不随标题变化，是整个流程唯一稳定的锚点。

```js
pinned = { className: EXPLORER(), hwnd: w.hwnd };  // 开局锁定
// 之后所有调用都用 pinned
```

### 坑 4：`Get-Hwnd` 定义在 `Test-Match` 之后

PowerShell 按顺序执行，`Test-Match` 用到 `Get-Hwnd` 时函数还不存在，返回空，导致 hwnd 匹配永远失败。
修法：把 `Get-Hwnd` 提前到 `Test-Match` 之前。**这个错误没有任何报错信息，只是静默不匹配。**

### 坑 5（演示级）：Explorer 地址栏的 `ValuePattern` 始终返回空串

本来打算用「读地址栏」验证导航是否成功。实测：无论导航前、`Ctrl+L` 后、`Esc` 后，读出来都是 `""`。

**改用「窗口标题包含目标目录名」做导航旁证**，再由 `listItems` 复核内容，两层验证。

### 坑 6（演示级）：`Ctrl+A` 会打断地址栏输入

直觉写法是「`Ctrl+L` 聚焦 → `Ctrl+A` 全选 → 输入 → Enter」。
实测：**`Ctrl+A` 会把选区丢回文件列表，导致键入被忽略**。

`Ctrl+L` 本身已经全选地址栏内容，所以正确做法是**不要发 `Ctrl+A`**。

### 坑 7（演示级）：中文输入法把 ASCII 组合成汉字

这条最隐蔽，也最危险：

| 想建的名字 | 实际建出来的 |
|---|---|
| `d1-verified` | **`的-verified`** |

本机启用中文输入法时，键入 `d1` 被 IME 组合成「的」。

**试过但无效的方案**：
- `ActivateKeyboardLayout('00000409')` —— 对 Win11 的 TSF 输入法不起作用
- `LoadKeyboardLayout` + `ActivateKeyboardLayout` —— 同上

**最终解法：不用键盘输入名字，改用剪贴板。**

```js
await client.clipboard(name);                       // 写剪贴板
await client.paste(win, { focus: true });           // Ctrl+V
await client.key(win, VK_ENTER);                    // 确认
```

剪贴板是 IME 环境下唯一可靠的文本通道。

### 坑 8：工具栏按钮名带零宽空格，且未选中时 `Invoke` 报「无法识别的错误」

「复制」按钮的实际名字是 `复制` + 两个零宽空格（U+200B，长度 4）。

- 精确匹配失败 → 必须用 `nameMode: 'contains'`
- 未选中文件时按钮是 disabled，`Invoke` 抛「无法识别的错误」（没有其他提示）
- 选中后**要等约 500ms** 按钮才从 disabled 变 enabled

另外：`Ctrl+C` 在这台机器上不可靠——剪贴板读回来是空串，且后续粘贴确实没产出文件。

**最终解法**：用工具栏「复制」按钮（`InvokePattern`），并在 `selectItem` 后固定等一拍。

---

## 4. 一个重要的设计修正：`focus` 改为 opt-in

原先 `key` / `type` / `selectAll` 会自动 `Focus-Element(窗口)`。
**这会破坏原地重命名**：`SetForegroundWindow` 把焦点从重命名框抢回窗口，键入全部丢失。

改为**默认不碰焦点**，调用方需要时显式传 `focus: true`：

| 场景 | 是否要 focus |
|---|---|
| 导航（`Ctrl+L`） | 要 |
| 进入文件夹（Enter） | 要 |
| 复制 / 粘贴 | 要 |
| **原地重命名** | **不要** |

---

## 5. 为什么每一步都要独立验证

这是本模块的核心设计原则：**不依赖「看起来对了」**。

| 步骤 | 验证方式 |
|---|---|
| 新建文件夹 | 重新 `listItems` 确认名字出现 |
| 进入子目录 | 读窗口标题确认含子目录名 + 列内容 |
| 复制 | 检查 `copyVia`（toolbar / ctrl-c） |
| 粘贴后 | 重新 `listItems` 确认文件出现 |
| 最终 | **磁盘核对**：`existsSync` + 内容逐字节比对 + 源文件仍在原处 |

**坑 7 就是被「回读列表校验」抓出来的**——如果没有这一步，错误会一直潜行到最后一刻，表现为「粘贴后找不到文件」这种离真正原因很远的现象。

---

## 6. 安全边界（沿用记事本那套，已自检）

| 机制 | 说明 |
|---|---|
| 应用允许清单 | 只放开 `CabinetWClass` / `Notepad` / `CASCADIA_HOSTING_WINDOW_CLASS` |
| 危险动作拦截 | 控件名 / 菜单项名含「删除 / 格式化 / 清空 / 关机」一律拒绝 |
| `type` 字符约束 | 挡掉 SendKeys 控制字符 `+ ^ % ~ ( ) { } [ ]` |
| 无全局钩子 | 只用 `SetForegroundWindow` + `keybd_event`，不注册钩子、不模拟鼠标移动 |
| 参数不走命令行 | 全部经 stdin 的 JSON |

**注意**：本模块会**真的建目录、真的拷文件**。自检用 `mkdtempSync` 建独立临时目录，结束清理；`--keep` 可保留。

---

## 7. 已知边界

| 边界 | 说明 |
|---|---|
| 路径必须纯 ASCII | 改名已走剪贴板，但 `navigate` 的 `type` 对中文路径仍需额外处理；当前自检用 ASCII 临时目录 |
| 空目录判定 | 空目录 `names: []` 是合法的，用状态栏「N 个项目」交叉验证 |
| 耗时较长 | 20 秒/次，因为每一步都要等 UI 稳定；不适合高频调用 |
| 依赖中文控件名 | 「新建」「地址栏」「项目视图」是中文名，英文系统需改常量 |
| DPI 缩放 | 未测 125% / 150% |

---

## 8. 验证记录

| 项 | 结果 |
|---|---|
| `desktop:explorer` 连跑 3 次 | 全通过，总耗时 20.0 / 20.0 / 19.9 秒 |
| 磁盘核对 | 文件夹存在、文件已复制、内容一致、源文件仍在 |
| `desktop:uia` | 全通过（6 项断言） |
| `security:check` | 14 PASS / 0 FAIL，63 处相对引用可解析 |
| 进程残留 | bridge 0 / explorer 0 / notepad 0 |
| 临时目录残留 | 0（已清理调试期遗留） |
| Prettier | 全部合规 |

---

## 9. 下一步（未做）

| 项 | 说明 |
|---|---|
| `shell:run` | PowerShell 走子进程（最简单，方案已定） |
| 面板 UI 接入 | 现在只能 CLI 调用 |
| 答辩演示脚本封装 | 把两个闭环包成一条命令 |
| 中文路径支持 | 当前 `type` 对纯 ASCII 安全，中文路径需改走剪贴板 |

---

**边界说明**：
- 实测环境：Windows 11（中文界面 + 中文输入法激活）+ PowerShell 5.1
- 「中文输入法」这一条是必要条件：在纯英文输入法环境下，坑 7 不会出现，但为了可复现，代码统一走剪贴板
- 未测 DPI 125%/150%、多显示器、远程桌面会话
- 20 秒/次是含完整八步的耗时，单动作在 150–800ms 量级
