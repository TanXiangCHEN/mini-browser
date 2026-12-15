#!/usr/bin/env node
/**
 * AI 驾驶模式 · MCP 桌面工具服务（stdio）—— 薄壳
 *
 * 实现已抽到 `packages/mcp-control-bridge/`（零依赖、不 import electron），
 * 好处是第三方客户端可以脱离本仓库直接拉起该包，而不必先装一个 Electron 应用。
 *
 * 这里保留原路径与启动方式，是为了让 `agent:mcp` / `agent:mcp:real` /
 * `agent:mcp:snippet` / `installed:mcp` 四条门禁与既有接入文档不用改路径。
 *
 * 协议、工具表、安全边界、脱敏规则全在包里，本文件不新增任何行为。
 */
export * from "../../packages/mcp-control-bridge/index.mjs";
import { main } from "../../packages/mcp-control-bridge/index.mjs";

main();
