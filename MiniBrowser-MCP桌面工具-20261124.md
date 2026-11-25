# 桌面动作 · MCP 工具化（2026-11-24）

> 目标：让支持 MCP 的 Agent 在 `tools/list` 里**直接发现**桌面工具，不必自己拼 HTTP 请求。
> 状态：源码已实施；`verify:all:fast` **39/39 全绿**（含 3 项新增 MCP 门禁）；**未打包、未安装**。
> 前置：`MiniBrowser-AI接线桌面能力-20261124.md`（桌面能力接入 AI 动作路径）。

---

## 1. 交付的三个工具

服务：`electron/agent/mcp-server.mjs`（stdio，serverInfo `mini-browser-desktop`）。

| 工具 | 只读 | 入参 | 行为 |
|---|---|---|---|
| `desktop_status` | ✅ | 无 | 桌面开关、允许清单、排队/待确认数、审计条数 |
| `desktop_notepad` | ❌ | `text`（≤2000 字符） | 提交隔离临时文件写入→回读→保存→磁盘核对；**只返回 `pending` + `id`** |
| `desktop_result` | ✅ | `id`、`waitMs`（≤25000） | 按 id 读取终态（成功 / 失败分类 / 被拒 / 急停中断） |

**为什么只有三个**：它们覆盖「先确认能不能用 → 提交 → 取结果」的完整闭环。
`desktop.windows` / `desktop.explorer` 仍可用 `POST /act` 调用，不占工具表。

工具带 MCP `annotations`：两个只读工具 `readOnlyHint: true`，写工具 `false`，便于客户端做权限提示。

---

## 2. 安全设计：本进程不新增任何权限

MCP 服务只是一个 HTTP 转发器。真正的鉴权、允许清单、确认点、审计、急停全在主进程。

1. **没有确认通道。** 工具表里没有 `desktop_confirm`；`desktop_notepad` 永远只返回 `pending`。确认只能在浏览器「桌面操作」面板点。
2. **没有开启/急停通道。** 没有 `desktop_enable` / `desktop_stop` / `desktop_resume`。
3. **令牌不外泄。** 令牌只用于请求头；不回显到 `serverInfo`、工具清单、正常结果或错误正文（401 也只说“令牌不对或缺失”）。
4. **参数自校验。** 不依赖客户端校验 schema：空正文、超长正文、非法 id、未知工具都在本地拒绝，**不发请求到桥**。
5. **延迟发现。** 每次调用重新读 `agent-bridge.json`，浏览器换端口/换令牌后无需重启 MCP 服务。
6. **等待上限。** 桥的动作超时是 30 秒，MCP 侧主动收在 25 秒，保证错误来自桥而非传输层。

---

## 3. 接入方式

在「AI 在做什么」面板点「复制接入信息」，会直接给出可粘贴的片段：

```json
{
  "mcpServers": {
    "mini-browser-desktop": {
      "command": "node",
      "args": ["<项目目录>/electron/agent/mcp-server.mjs"],
      "env": { "MB_AGENT_URL": "http://127.0.0.1:17860", "MB_AGENT_TOKEN": "<本次令牌>" }
    }
  }
}
```

**env 可以省略**：服务会自动从 `agent-bridge.json` 发现端口与令牌。
只有多实例并存、或想绕过文件发现时，才需要显式写 `MB_AGENT_URL` / `MB_AGENT_TOKEN`。

发现顺序（`electron/agent/discovery.mjs`，cli / mcp-server / 自检共用）：
`OMNIBOX_AGENT_INFO` → `OMNIBOX_AGENT_USERDATA` → `%APPDATA%` → `%LOCALAPPDATA%` → `~/.config` → `~/Library/Application Support` → `<项目>/.tmp`，多份文件取 `updatedAt` 最新。

---

## 4. 验证记录（本轮真实执行）

| 命令 | 结果 |
|---|---|
| `npm run agent:mcp` | **14 项断言全通过**（假 bridge，不开窗口） |
| `npm run agent:mcp:real` | **通过**：真 MCP 子进程 → 真 AI 驾驶桥 → 真受控控制器 |
| `npm run agent:mcp:snippet` | **通过**：按接入信息片段拉起服务并调用成功 |
| `npm run agent:check` | **44 项通过**（页面链路无回归） |
| `verify:all:fast` | **39/39 通过**（约 71–73 秒） |
| ESLint（本轮新增文件） | **0 error / 0 warning** |

`agent:mcp` 覆盖：握手与 `tools/list` 恰好三个工具、无确认/开启/急停工具、`inputSchema` 与 `annotations` 正确、三个工具都转发到 `/act`、写操作只回 `pending`、非法参数被本地拒绝且不打到桥、令牌不出现在任何响应或错误正文、无连接信息时给出可操作提示。

真实链路实测输出：

```text
✓ MCP 客户端可发现：desktop_notepad, desktop_result, desktop_status
✓ 桌面关闭时如实回传 enabled=false
✓ 桌面开启后：允许动作 4 项，auditCount=1
✓ MCP 提交写操作 → pending id=2（未执行）
✓ 用户拒绝后，MCP 侧读到 kind=permission
```

---

## 5. 顺带修掉的两处实现问题

### 5.1 连接发现被复制了三份

`cli.mjs` 原本自己实现了一套目录遍历，新 MCP 服务又要一套 —— 这正是“规则漂移”的典型来源
（`discovery.mjs` 里已写明优先级，但 cli 没有复用）。现已抽到 `electron/agent/discovery.mjs`，
cli / mcp-server / 自检共用，`--info=` 仍可用。

### 5.2 一条恒真断言（等于没测）

`agent:mcp` 初版里“令牌不外泄”写成了
`assert.ok(!fb.seen.some(...) === false || true)` —— 因为 `|| true`，它永远通过。
这类断言比没有断言更糟：它给出“已验证”的假信号。
已改为真实检查：遍历桥收到的全部参数、触发一次失败调用、并检查工具清单，三处都不得出现令牌。

---

## 6. 改动文件

| 文件 | 类型 | 说明 |
|---|---|---|
| `electron/agent/mcp-server.mjs` | 新增 | MCP stdio 服务：三工具、参数自校验、延迟发现、令牌不外泄 |
| `electron/agent/discovery.mjs` | 新增 | 连接信息发现（目录优先级 / 取最新 / 环境变量覆盖） |
| `electron/agent/cli.mjs` | 改 | 删除自建目录遍历，改用共享发现；`--info=` 保留 |
| `electron/main.mjs` | 改 | 「复制接入信息」追加可粘贴的 MCP 配置与边界说明 |
| `scripts/check-agent-mcp.mjs` | 新增 | 工具发现与边界自检（假 bridge） |
| `scripts/check-agent-mcp-real.mjs` | 新增 | 真 MCP 子进程 → 真桥链路 |
| `scripts/check-agent-mcp-snippet.mjs` | 新增 | 接入信息片段可用性 |
| `scripts/verify-all.mjs`、`package.json` | 改 | 新增三项快速门禁 |
| `README.md`、`electron/README.md` | 改 | 门禁项数更新；补 MCP 章节 |

---

## 7. 已知边界

1. **未打包、未安装。** 安装版是否包含 `electron/agent/mcp-server.mjs` 与 `discovery.mjs` 尚未验证（打包白名单是 `electron/**/*`，预期包含，但须实机确认）。
2. **只暴露三个工具。** 资源管理器只读、窗口快照仍走 `/act`；若后续需要，可再补 `desktop_explorer`，但要有明确的工具表预算。
3. **stdio 单进程。** 每个 MCP 客户端各起一个进程，互不共享缓存；对延迟影响很小（每次调用一次 HTTP）。
4. **需要本机 Node。** MCP 配置里的 `command: "node"` 依赖目标机 PATH 有 Node；若分发环境没有，需改为随包携带的运行时。
5. **令牌写进配置即落盘。** 「复制接入信息」给出的片段含令牌，粘贴到 Agent 配置文件后会以明文存在；不写 env 而依赖文件发现可避免这一点。
6. **`desktop_notepad` 的正文会经 MCP 客户端 → 本服务 → 桥**，全在回环与本机进程内，不出本机；但会被 Agent 的对话上下文记录，敏感内容不宜走这条通道。

---

**边界说明**：本文记录“桌面动作已可被 MCP 客户端发现并调用”，不等于桌面能力已达稳定交付标准。
真实应用覆盖、安装版验收与长稳仍按总工程任务规划推进。
