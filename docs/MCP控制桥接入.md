# MCP 控制桥接入

> 适用：Mini Browser `0.1.190+`。桌面控制桥的 MCP 适配层已抽成零依赖包
> `packages/mcp-control-bridge/`，任何 Node 20+ 客户端都能直接拉起，不需要先装 Electron SDK。

## 1. 先拿到连接信息

1. 打开 Mini Browser，点工具栏机器人按钮开启「AI 驾驶模式」。
2. 点「复制接入信息」（面板里有完整 JSON）。
3. 令牌随开启重新签发：浏览器重启后令牌会变，客户端无需改配置——MCP 进程每次调用都重新发现。

发现顺序（`discovery.mjs`）：
`MB_AGENT_URL` / `MB_AGENT_TOKEN` 环境变量 → `OMNIBOX_AGENT_INFO` 指定的文件 → 用户目录下的 `agent-bridge.json` → 默认 `http://127.0.0.1:17860`。

## 2. 三种客户端配置

### Claude Desktop

```json
{
  "mcpServers": {
    "mini-browser-desktop": {
      "command": "node",
      "args": ["C:/Users/<你>/AppData/Local/Programs/omnibox-queryparser/resources/app/electron/agent/mcp-server.mjs"]
    }
  }
}
```

### Trae

```json
{
  "mcpServers": {
    "mini-browser-desktop": {
      "command": "node",
      "args": ["<仓库绝对路径>/electron/agent/mcp-server.mjs"],
      "env": { "MB_AGENT_URL": "http://127.0.0.1:17860" }
    }
  }
}
```

### WorkBuddy（或任意支持 stdio MCP 的客户端）

```json
{
  "mcpServers": {
    "mini-browser-desktop": {
      "command": "node",
      "args": ["<仓库绝对路径>/packages/mcp-control-bridge/index.mjs"]
    }
  }
}
```

> 三种写法都指向同一份实现：`electron/agent/mcp-server.mjs` 只是薄壳，`packages/mcp-control-bridge/index.mjs` 是本体。

## 3. 三个工具

| 工具 | 读写 | 行为 |
| --- | --- | --- |
| `desktop_status` | 只读 | 桌面开关、已允许动作清单、排队与待确认数、审计条数 |
| `desktop_notepad` | 写 | 写入隔离临时文件 → 回读 → 保存 → 磁盘核对；**只返回 pending id** |
| `desktop_result` | 只读 | 按 id 读终态（成功 / 失败原因 / 被拒绝或急停中断） |

浏览器动作（`desktop.windows`、`desktop.explorer` 等）仍可用 `POST /act` 调用，不放进工具表，避免噪音。

## 4. 确认闸语义（必须理解，否则会以为卡住）

1. `desktop_notepad` 返回 `{ id, status: "pending" }`，此时**什么都没执行**。
2. 用户必须在浏览器「桌面操作」面板点确认。
3. 确认后 `desktop_result(id)` 才会返回 `ok` / 失败原因。
4. 用户拒绝 → `desktop_result` 返回 `kind: "permission"`；急停 → 返回中断原因。

## 5. 超时与错误码

| 情况 | 表现 |
| --- | --- |
| 单个动作超过 30 秒 | bridge 侧超时；MCP 侧等待上限主动收在 25 秒，先于 bridge 返回 |
| 令牌缺失/过期 | 提示「没有可用的桥令牌」，并给出开启驾驶模式的步骤 |
| 401 | 只回 HTTP 401 语义，**不回显令牌** |
| 浏览器未启动 | 提示连不上 `baseUrl`，要求确认已启动且驾驶模式开启 |

## 6. 安全边界（本进程不能做什么）

- 不能开启桌面模式（只能由用户在面板开启）；
- 不能代替用户确认（没有 confirm 通道）；
- 不能急停；
- 不打印、不回传令牌（错误正文只保留长度）；
- 不改允许清单、不写审计（都在主进程）。

## 7. 自检命令

```bash
npm run agent:mcp          # 协议层：发现 / 入参校验 / 脱敏 / 无确认通道
npm run agent:mcp:real     # 真实链路：MCP → 桥 → 控制器（只读工具）
npm run agent:mcp:snippet  # 「复制接入信息」里的片段可直接用
npm run installed:mcp      # 安装版是否也能被客户端发现
```
