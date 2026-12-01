/**
 * CLI-Anything · 外部接入说明文案（P4）
 *
 * 从 main.mjs 抽出来，避免主进程行数契约（S0-1 上限 6500）被一段文案撑爆。
 * 纯函数：只拼字符串，不碰网络 / 令牌加密，可被 Node 直接导入自检。
 */
import { join } from "node:path";

export function cliConnectText({ baseUrl = "", token = "", root = "" } = {}) {
  const mcp = {
    mcpServers: {
      "mini-browser-cli": {
        command: "node",
        args: [join(root || process.cwd(), "electron", "cli", "mcp-server.mjs")],
        env: { MB_AGENT_URL: baseUrl, MB_AGENT_TOKEN: token },
      },
    },
  };
  return [
    "\nCLI-Anything（软件操作变成命令，不靠截图猜坐标）同样打通：",
    "  node electron/cli/cli.mjs help",
    '  node electron/cli/cli.mjs run "browser goto https://example.com"',
    '  node electron/cli/cli.mjs run "browser snap 20"',
    '  node electron/cli/cli.mjs run "browser click 3"',
    "  node electron/cli/cli.mjs batch " +
      '\'[{"cmd":"browser goto https://example.com"},{"cmd":"browser read 2000"}]\'',
    "  node electron/cli/cli.mjs result c1",
    "原生 MCP（工具：cli_help / cli_run / cli_batch / cli_result）：",
    JSON.stringify(mcp, null, 2),
    'GET /cli/help 看命令目录；POST /cli {"tool":"cli_run","args":{"cmd":"..."}} 调用。',
    "写操作只回 pending，需你在浏览器面板确认；外部 AI 不能自确认、不能急停。",
  ].join("\n");
}
