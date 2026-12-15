# MCP 控制桥（独立包）

零依赖 stdio MCP 服务：把 Mini Browser 的桌面能力暴露成三个工具，任何支持 MCP 的客户端都能直接拉起。

## 为什么开放

桌面控制桥的安全边界全在主进程（鉴权、允许清单、确认点、审计、急停），
这一层只是**转发 + 脱敏**。开放它不会削弱边界，反而让别人能审计「令牌有没有被写进日志」。

## 怎么跑

```bash
node index.mjs          # 以 stdio 方式启动，按 MCP 协议收发 JSON-RPC
```

客户端配置见 `examples/`：`claude-desktop.json`、`trae.json`、`workbuddy.json`。

## 三个工具

| 工具 | 读写 | 行为 |
| --- | --- | --- |
| `desktop_status` | 只读 | 桌面开关、允许动作清单、排队与待确认数、审计条数 |
| `desktop_notepad` | 写 | 写入隔离临时文件→回读→保存→磁盘核对；**只返回 pending id** |
| `desktop_result` | 只读 | 按 id 读终态（成功 / 失败原因 / 被拒绝或急停中断） |

## 边界（本包不能做什么）

- 不能开启桌面模式、不能代替用户确认、不能急停；
- 不打印、不回传令牌（错误正文只保留长度）；
- 不改允许清单、不写审计。

## 连接信息发现

`MB_AGENT_URL` / `MB_AGENT_TOKEN` 环境变量 → `OMNIBOX_AGENT_INFO` 指定文件 →
用户目录 `agent-bridge.json` → 默认 `http://127.0.0.1:17860`。

## 与主仓库的关系

主仓库 `packages/mcp-control-bridge/` 是唯一实现，本目录是同一份代码的开放副本，
由 `npm run open:check` 断言「零依赖 + 三工具可加载」。改动需两边同步（同一次提交内完成）。
