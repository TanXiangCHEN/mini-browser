# CLI-Anything P4 · 外部打通（2026-11-30）

> 状态：已落地，门禁 `cli:check` **34/34**，`verify:all:fast` **51/51**，main.mjs 6398 行（契约 <6400）。
> 本文是 CLI-Anything P1–P3 的延续：把工作模式那套「软件操作变成命令」开放给
> 外部 AI（MCP 客户端 / 命令行 / 任意语言的 HTTP 调用方），**不新开执行链**。

## 1. 做了什么

P1–P3 的 4 个通用工具（`cli_help` / `cli_run` / `cli_batch` / `cli_result`）此前只在
内置 AI 工作模式里可用。P4 让外部 AI 用**同一套命令、同一个执行器、同一个确认闸**：

```
外部 AI ─┬─ MCP (stdio)  electron/cli/mcp-server.mjs ─┐
         ├─ 命令行        electron/cli/cli.mjs        ├─→ POST /cli {tool,args}
         └─ 任意语言      curl / fetch ────────────────┘         │
                                                                ▼
                                      agent/bridge.mjs  (令牌 / 回环 / Host 校验)
                                                                │
                                                                ▼
                                      cli/hub.mjs  进程级单例 cliCall()
                                                                │
                                                                ▼
                                      cli/executor.mjs ──→ cli/gate.mjs ──→ UI 确认
                                      （与内置对话共用 gate / registry / runAction）
```

关键设计：**hub 单例由 `aichat/wire.mjs` 在注册内置对话时安装**，注入的执行器用的就是
内置对话那一份 `cliGate` / `cliRegistry` / `runAction`。所以外部提交的写操作和内置工作模式
进的是同一个 pending、同一张确认卡片、同一个审计——不是两条各管各的链路。main.mjs 零逻辑改动
（只有一处 import 名字扩展 + 一行文案调用），守住行数契约。

## 2. 外部入口

### 2.1 先开启桥

外部入口都走 AI 驾驶模式的本地桥（127.0.0.1，令牌鉴权）。只能由人在浏览器工具栏点机器人
按钮开启；HTTP 侧只能关闭不能开启。开启后点「复制接入信息」拿到服务地址 + 令牌，或读
`userData/agent-bridge.json`。

### 2.2 原生 MCP（推荐）

把下面这段贴进支持 MCP 的桌面 Agent（WorkBuddy / Trae / Claude 等）：

```json
{
  "mcpServers": {
    "mini-browser-cli": {
      "command": "node",
      "args": ["<项目目录>/electron/cli/mcp-server.mjs"],
      "env": { "MB_AGENT_URL": "http://127.0.0.1:17860", "MB_AGENT_TOKEN": "<令牌>" }
    }
  }
}
```

`tools/list` 暴露 4 个工具：`cli_help` / `cli_run` / `cli_batch` / `cli_result`。
连接信息也可省略 env，由 `agent-bridge.json` 自动发现；令牌不进任何日志，错误正文只留长度。

### 2.3 命令行

```bash
node electron/cli/cli.mjs help                    # 看命令目录
node electron/cli/cli.mjs help browser            # 展开某个主题签名
node electron/cli/cli.mjs run "browser goto https://example.com"
node electron/cli/cli.mjs run "browser snap 20"
node electron/cli/cli.mjs run "browser click 3"
node electron/cli/cli.mjs batch '["browser snap","browser read 2000"]'
node electron/cli/cli.mjs result c1               # 写操作终态 / 长结果分页
```

### 2.4 任意语言（HTTP）

```bash
curl -H "X-MB-Agent-Token: <令牌>" http://127.0.0.1:17860/cli/help
curl -H "X-MB-Agent-Token: <令牌>" -H "Content-Type: application/json" \
  -d '{"tool":"cli_run","args":{"cmd":"browser snap 20"}}' \
  http://127.0.0.1:17860/cli
```

- `GET /cli/help`：紧凑目录 + 4 工具签名 + 规则（外部 AI 一次拿到，按需 `cli_help(topic)` 展开）。
- `POST /cli`：`{tool, args}`，`tool ∈ cli_help/cli_run/cli_batch/cli_result`；其他工具名 400。
- 用户点「我来接管」时，`cli_run` / `cli_batch` 返回 423，只读的 `cli_help` / `cli_result` 仍可用。

## 3. 安全边界（没有为新通道放宽任何一条）

| 边界 | 实现 |
| --- | --- |
| 令牌 | 桥每次开启重新签发；外部三种入口都必须带令牌，无令牌 401 |
| 回环 | 只监听 127.0.0.1 + Host 校验，挡 DNS rebinding |
| 工具白名单 | `/cli` 只认 4 个工具；MCP 侧不暴露 `cli_confirm` / `cli_halt` / `cli_resume` |
| 写操作确认 | 本机命令的 mutating 进 pending，外部只拿到 id，必须由人在浏览器面板确认 |
| 急停 / 恢复 | 只有可信 UI 的 `cli:*` IPC 能调；外部通道没有任何确认/急停能力 |
| 暂停 | 「我来接管」时 ACTION 类命令 423，与 `/act` 同一条暂停边界 |
| 不打印令牌 | MCP 错误正文只保留令牌长度；无 `console.log` 污染 stdio |
| 无 shell / 无截图 | 沿用 P1：shell 元字符拒绝，命令映射语义动作层，不截图不猜坐标 |

## 4. 改动文件

- 新增：`electron/cli/hub.mjs`（进程级枢纽）、`electron/cli/mcp-server.mjs`（外部 MCP）、
  `electron/cli/cli.mjs`（命令行）、`electron/cli/connect-text.mjs`（接入文案，避免撑爆 main 行数）、
  `electron/cli/http-client.mjs`（node:http 直连回环，连接行为不依赖 fetch 的代理处理）。
- 修改：`electron/agent/bridge.mjs`（`/cli` + `/cli/help` 端点、暂停边界）、
  `electron/aichat/wire.mjs`（安装 hub 单例、转出文案）、`electron/main.mjs`（接入说明 + import）、
  `scripts/check-cli-anything.mjs`（P4 的 6 项门禁）。

## 5. 验证

- `npm run cli:check`：**34/34**（含 P4 hub 单例、真机桥端到端往返：鉴权 401 / 工具白名单 400 /
  暂停 423 / 正常 pending 回灌、node:http 回环客户端）。
- `npm run verify:all:fast`：**51/51** ALL_GREEN。
- 真机子进程探针：CLI 4 子命令（help/run/batch/result）与 MCP stdio 4 工具都完成往返；
  未知工具 `isError:true`、令牌未进 stderr；桥测试用隔离临时目录 + 独立端口，不碰真实配置。
- main.mjs 6398 行，`prettier --check` 通过。
- 未打包、未安装、未提交、未推送；本机仍是 0.1.89。
