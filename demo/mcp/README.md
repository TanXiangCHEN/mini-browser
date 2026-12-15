# demo/mcp/ · 三场景可复现脚本

对应 90 天计划第 61–90 天「3 个场景 demo 的可复现脚本」：

1. `01-cli-autofill.mjs`：命令行 agent 自动填表。
2. `02-mcp-batch-collect.mjs`：MCP 客户端批量采集。
3. `03-scheduled-patrol.mjs`：定时巡检。

每个脚本都必须：单命令可跑、支持 `--dry-run`、把证据写到 `evidence/*.json`、失败时退出码非 0。
录屏与脚本一一对应，录屏里的每一步都要能在脚本里找到同名的动作名。
