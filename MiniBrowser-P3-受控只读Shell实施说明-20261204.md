# MiniBrowser P3 · 受控只读 Shell 实施说明（2026-12-04）

> 口径：P3 复用现有 CLI-Anything 受控执行底座，只新增**固定只读模板**，不实现 D0-03 已撤下的 `shell:run` 任意命令。
> 结论先行：PowerShell 在此只是**固定只读脚本的承载**，不是"给模型一个 shell"。

## 1. 为什么不是从零做

工程已有完整底座（`electron/cli/` + `electron/aichat/wire.mjs`）：

| 既有能力 | 位置 | P3 是否改动 |
|---|---|---|
| 固定模板执行器：`exe/args` 全来自常量表、`execFile` 一律 `shell:false` | `cli/runner.mjs` | 只加三条只读模板 |
| `@` 引用只认用户手工选择过的文件白名单 | `aichat/local-files.mjs` + `runner.mjs` | 复用 |
| 输出封顶 4000 字符 / 超时 / 密钥样式串脱敏 | `runner.mjs` | 复用 |
| 能力矩阵 `read / write-sandbox / network / write-user / system`，声明低于实际一律升级 | `cli/capabilities.mjs` | 复用 |
| 确认闸：只读直跑、`mutating` 入 pending、严格 id+token、审计脱敏、急停 | `cli/gate.mjs` | 复用，**不放宽** |
| 4 个通用工具经 hub 统一分发，外部无 confirm/halt/resume | `cli/catalog.mjs`、`cli/hub.mjs` | 不动 |

所以 P3 的改动面只有两张常量表 + 自检 + 文档。**没有新 IPC、没有新执行入口、没有确认闸改动。**

## 2. 新增的三条只读命令

`cli/registry.mjs` 新增 app `shell`（探测 `powershell.exe`，`where` 探测，未装不暴露）；`cli/runner.mjs` 新增模板：

| 命令 | 固定脚本（`& { }` 块，零引号） | 参数 | 能力 | 确认 |
|---|---|---|---|---|
| `shell.version` | `$PSVersionTable.PSVersion.ToString()` | 无 | `read` | 否，直跑 |
| `shell.info` | `(Get-CimInstance Win32_OperatingSystem).Caption; $PSVersionTable.PSVersion.ToString()` | 无 | `read` | 否，直跑 |
| `shell.list` | `Get-ChildItem -LiteralPath $args[0] -File \| Select-Object -First 20 -ExpandProperty Name` | **只能** `@token`，从白名单解析 | `read` | 否，直跑 |

安全设计：

- **exe 常量**：`powershell.exe`，来自模板，模型无法指定 exe。
- **脚本常量**：三条脚本是代码里的字符串，不在任何用户输入路径上；用户只能选"哪条命令"。
- **零引号 + `& { }` 包装**：`execFile` argv 直传不经 shell；`& { }` 让第 2 个 argv 安全绑定为 `$args[0]`（已真机验证： PowerShell 工具调用会剥离双引号，故脚本刻意不用引号）。
- **路径白名单**：`shell.list` 标 `needFile:true`，`@evil` 一律 `REF_NOT_ALLOWED`；不接受路径字面量。
- **`readOnly:true`**：带 `@` 但只读，不建沙箱输出目录、不报误导性的输出路径。
- **超时 8s / 输出封顶 / 脱敏**：沿用 runner 既有约束。
- **无任何写/安装/系统级命令**：`registry.mjs` 里 shell 三条全 `mutating:false`；写操作仍走 `notepad.open`（`write-user`，入闸）与 `libreoffice.convert`（`write-sandbox`，入闸）。

## 3. 对已有安全承诺的影响

- `shell:run` 任意命令**仍未产品化**，D0-03"撤下表述"口径不变；参赛材料不得写"三应用闭环"。
- 桌面 `DESKTOP_ACTIONS` 白名单里没有 `shell:run`（`check-desktop-controller.mjs` / `check-desktop-agent.mjs` 的既有断言继续有效）。
- `tokenize` 仍拒绝 `` ` `` `;` `|` `<` `>` `$(` `${`；`&` 单字符仍为 URL 查询串有意放行。
- 紧凑目录 `compactCatalog()` 不传 installedApps，模型每轮只看得到 browser；shell 只在 `cli_help({topic:'apps'})` 按需展开。

## 4. 改动文件

| 文件 | 动作 |
|---|---|
| `electron/cli/runner.mjs` | 加三条固定只读模板；加 `readOnly` 标记避免只读命令建沙箱目录 |
| `electron/cli/registry.mjs` | 加 shell app + 三条只读命令声明 |
| `scripts/check-cli-anything.mjs` | 加 3 项自检：注册表只读性、执行与白名单/拒绝、收口断言 |
| `scripts/check-cli-shell-e2e.mjs` | 新增：真实 PowerShell 三条命令 + 越权拒绝 + 闸直跑验证 |
| `package.json` | 加 `cli:shell:e2e` |

**未改**：`wire.mjs`（自动注入模板能力）、`catalog.mjs`（自动展开 apps）、`gate.mjs`、`capabilities.mjs`、`AGENTS.md`（工作模式提示不经过它）、任何桌面/IPC/确认闸文件。

## 5. 验证结果

| 检查 | 结果 |
|---|---|
| `npm run cli:check` | **76/76 PASS**（含新增 3 项） |
| `npm run cli:shell:e2e` | **PASS**：真实 PowerShell 5.1.26100，version/info/list 全回读，越权 @ 与未知命令被拒，只读命令直跑无 pending |
| 待跑 | `typecheck` / `verify:all:fast`（提交前） |

## 6. 边界与取舍

- 只做 Windows：非 Windows 上 `cli:shell:e2e` 明确 SKIP（PowerShell 不存在）；`shell` app 靠 `where` 探测，未装不暴露。
- 不做写入命令：D0-03 的"任意/写入/安装命令停在人工确认边界"继续成立，模型没有写 shell 命令可选。
- 不做自动视觉/坐标点击类能力：与 P2 正交，互不干扰。
- 本轮不打包安装版（P3 只改源码与门禁；如需进安装包，另做一次打包发布）。
