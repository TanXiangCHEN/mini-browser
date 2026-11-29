# Microsoft Store · 外部进程依赖披露（W6）

> 依据商店政策 **10.2.4**（应用依赖非随包分发的软件时，必须在应用描述开头披露），
> 基于当前代码实读整理，2026-11-28。提交 Partner Center 时把下方「可直接粘贴的元数据」放在描述第一段。

## 1. 结论

- 商店版**不依赖任何用户另外安装的软件即可完成全部核心浏览功能**。
- 唯一需要用户自行安装的可选软件是 **本机回环模型服务（Ollama / OpenAI 兼容端点）**，以及仅在非商店版可用的 **命令行智能体 CLI**。商店版已把 CLI 入口从 UI、配置层和运行时三层关闭。
- `ffmpeg.exe` 只在用户机器上已存在（PATH 可发现）时被用于媒体解析；**不随包分发、不下载、缺失时降级**，不构成必需依赖。
- 其余外部调用均为 **Windows 自带系统组件**（notepad.exe / explorer / PowerShell / icacls）或 **用户主动点击的系统浏览器打开链接**，属于操作系统集成而非第三方软件依赖。

## 2. 依赖清单（逐项核对代码）

| 依赖 | 触发条件 | 随包分发 | 商店版状态 | 代码位置 |
|---|---|---|---|---|
| **命令行智能体 CLI**（REA / Codex / OpenCode 等任意用户指定命令） | 用户在圆桌面板添加「命令行智能体」嘉宾 | 否，用户自装 | **已禁用**：预设按钮与适配器下拉隐藏；`roundtable:add`/`config` 拒绝 `cli`；调度层 `allowCli=false` 时不进入 `spawn` | `electron/roundtable/adapters.mjs`、`engine.mjs`、`groups.mjs`、`app.js` |
| **本机模型服务**（Ollama `http://127.0.0.1:11434`、OpenAI 兼容端点） | 用户主动配置「本地模型 / 兼容模型」嘉宾 | 否，用户自装 | 可选，默认关闭；端点强制回环地址，API Key 只经系统 DPAPI 加密落盘 | `electron/roundtable/adapters.mjs`、`electron/roundtable/secrets.mjs` |
| **用户自行配置的 OpenAI 兼容端点 / 本机模型服务**（内置 AI 对话） | 用户在聊天侧栏填写 API 地址与模型名 | 否，用户自装或自购 | 可选，默认未配置；公网必须 https、回环可 http，API Key 经 DPAPI / AES-256-GCM 加密，聊天记录只在内存 | `electron/aichat/config.mjs`、`electron/aichat/client.mjs` |
| **ffmpeg.exe** | 抓取媒体时按 PATH 查找；找不到就降级 | 否 | 可选；应用不下载、不安装 | `electron/main.mjs` 的 `findFfmpeg()` / `runFfmpeg()` |
| **notepad.exe** | 用户在 AI 面板执行「隔离记事本演示」 | Windows 自带 | 可用；只操作应用自建临时文件，不读取用户文档 | `electron/desktop/agent-notepad-runner.mjs` |
| **Windows 资源管理器** | 用户点「打开下载目录 / 定位下载文件 / 打开抓取目录」 | Windows 自带 | 可用；路径经白名单校验后才交给 `shell.openPath` | `electron/main.mjs` 的 `download:open` / `download:reveal` / `grabber:open-dir` |
| **系统默认浏览器** | 用户点击 `mailto:` / `tel:` / `http(s)` 链接且应用判定为外部链接 | Windows 自带 | 可用；`isSafeExternal()` 只放行这四类协议，自定义协议一律拒绝 | `electron/main.mjs` 的 `setWindowOpenHandler` / `isSafeExternal()` |
| **PowerShell、icacls** | 保存密钥/凭据时调用 DPAPI；收紧桥接信息文件 ACL | Windows 自带 | 可用；`-NoProfile -NonInteractive`，固定脚本、固定参数，不执行用户字符串 | `electron/account/vault.mjs`、`electron/roundtable/secrets.mjs`、`electron/roundtable/hub.mjs` |
| **自更新安装程序 EXE** | 仅 NSIS 版检查/应用更新 | 否，运行时下载 | **商店版完全关闭**：`update:check`/`apply` 短路，UI 显示「更新由 Microsoft Store 管理」 | `electron/update-center.mjs`、`app.js` |

不由本应用启动、但会与之交互的外部组件：支持 MCP / HTTP 的桌面 AI Agent 可通过 **127.0.0.1** 的回环协作桥主动接入圆桌；桥默认关闭、每次开启换令牌，且只能由用户点界面按钮启动（`electron/roundtable/hub.mjs`）。

## 3. 可直接粘贴的元数据（描述开头）

### 中文

> 本应用可独立完成浏览、标签管理、下载、广告过滤与本地数据管理，无需安装额外软件。
> 可选功能说明：①「AI 圆桌」与「内置 AI 对话」可连接您自行配置的 OpenAI 兼容端点（公网仅 https）或本机模型服务（Ollama，127.0.0.1）；Microsoft Store 版本不提供外部命令行智能体接入。内置 AI 对话的聊天记录只保存在内存，关闭浏览器即清空。②媒体解析仅在您机器上已装有 ffmpeg 时自动启用，缺失时自动降级。③记事本、文件管理器与系统浏览器调用使用 Windows 自带组件，且均由您主动触发。④所有更新由 Microsoft Store 管理，本应用不下载或执行安装程序。

### English (for Partner Center)

> This app performs all core browsing, tab management, downloads, content filtering and local data management without additional software.
> Optional features: (1) the AI roundtable and the built-in AI chat can connect to an OpenAI-compatible endpoint you configure yourself (https required for public hosts) or a local model service you install yourself (Ollama, 127.0.0.1); the Microsoft Store build does not launch external CLI agents. Built-in AI chat history stays in memory and is cleared when the browser closes. (2) Media parsing is automatically enabled only if FFmpeg is already installed on your device, and gracefully degrades otherwise. (3) Notepad, File Explorer and the default browser are Windows built-in components, invoked only by your explicit action. (4) All updates are managed by the Microsoft Store; the app never downloads or executes an installer.

## 4. 提交前自查

- [ ] 上述披露文字放在 Partner Center 描述**开头**（政策 10.2.4 要求显著位置）。
- [ ] 商店截图不含「命令行智能体」配置入口；圆桌面板展示的是 5 个预设，不是 6 个。
- [ ] 商店版 `npm run msix:check` 通过，静态契约锁住 CLI 三层禁用。
- [ ] 真机 `app:check` 日志出现 `[selftest] 商店版外部 CLI：已禁止启动`。
- [ ] 10.2.1 引擎说明：Chromium 156（Electron 45），随 Electron 大版本升级维护。
- [ ] `runFullTrust` 用途说明：需读写浏览器档案、DPAPI 凭据与下载目录；不申请 `broadFileSystemAccess`。
