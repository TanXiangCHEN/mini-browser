#!/usr/bin/env node
/**
 * Mini Browser 桌面控制桥 · MCP（stdio）适配层
 *
 * 定位：让任何支持 MCP 的桌面客户端（Claude Desktop / Trae / WorkBuddy 等）
 * 在 `tools/list` 里直接发现三个桌面工具，不必自己拼 HTTP。
 *
 *   desktop_status   只读：桌面开关、允许清单、排队与审计计数
 *   desktop_notepad  写：写入→回读→保存→磁盘核对（提交后只返回 pending）
 *   desktop_result   只读：按 id 读取已提交动作的终态
 *
 * 与仓库内版本的关系：本包是唯一实现，`electron/agent/mcp-server.mjs` 只是薄壳；
 * 因此这里**不 import electron**，也不读主进程内存，只依赖本目录的 transport/discovery。
 *
 * 安全边界：本进程不能开启桌面模式、不能代替用户确认、不能急停；
 * 令牌不打印、不回传；写操作只返 pending，确认只能由用户在浏览器面板点。
 */
import readline from 'node:readline';
import { boundedWait, callDesktop } from './transport.mjs';

export const SERVER_NAME = 'mini-browser-desktop';
export const SERVER_VERSION = '1.0.0';

export const INSTRUCTIONS =
  '桌面能力：先调 desktop_status 确认是否已由用户开启；desktop_notepad 只提交、' +
  '需用户在浏览器确认，再用 desktop_result 取终态。' +
  '本服务不能开启桌面模式、不能代替用户确认、不能急停。';

export const TOOLS = [
  {
    name: 'desktop_status',
    description:
      '查看桌面能力是否可用：开关状态、已允许的动作清单、排队与待确认数量、审计条数。' +
      '只读，不执行任何操作。桌面模式默认关闭，只能由人在浏览器「桌面操作」面板开启。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'desktop_notepad',
    description:
      '让记事本在隔离临时文件里写入一段正文，随后回读校验、保存并核对磁盘。' +
      '写操作：调用后只返回待确认的 id（pending），必须由用户在弹出的确认点批准才会执行；' +
      'AI 不能代替用户确认。之后用 desktop_result 按 id 读取结果。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要写入临时文件的正文（必填，上限 2000 字符）' },
        waitMs: {
          type: 'number',
          description: '仅对只读等待生效；写操作提交后立即返回，不在此等待人工确认',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    name: 'desktop_result',
    description:
      '按 id 读取一个已提交桌面动作的最终结果（成功 / 失败原因 / 是否被拒绝或急停中断）。' +
      '只读；不会确认、不会开启、不会急停。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'desktop_notepad 等写操作返回的 id' },
        waitMs: { type: 'number', description: '等待上限毫秒（默认 20000，最大 25000）' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
];

/** 入参在这里再收一次边界：MCP 客户端可能不校验 schema */
export function requireText(args) {
  const raw = String(args?.text ?? '');
  if (!raw.trim()) throw new Error('desktop_notepad 需要非空 text');
  if (raw.length > 2000) throw new Error(`text 过长（上限 2000 字符），当前 ${raw.length}`);
  return raw;
}

export function requireId(args) {
  const id = Number(args?.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('desktop_result 需要正整数 id');
  return id;
}

export async function callTool(name, args, opts) {
  switch (name) {
    case 'desktop_status':
      return callDesktop('desktop.status', {}, opts);
    case 'desktop_notepad':
      return callDesktop('desktop.notepad', { text: requireText(args) }, opts);
    case 'desktop_result':
      return callDesktop(
        'desktop.result',
        { id: requireId(args), waitMs: boundedWait(args?.waitMs) },
        opts,
      );
    default:
      throw new Error(`未知工具：${name}`);
  }
}

/**
 * 处理一行 JSON-RPC，返回要写回的行（可能为空数组）。
 * 抽成纯函数是为了让门禁能在不启动 stdio 的情况下断言协议行为。
 */
export async function handleLine(line, opts) {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return [
      JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }),
    ];
  }
  if (req.jsonrpc !== '2.0') return [];
  const id = req.id;
  const notify = id === undefined || id === null;
  try {
    let result;
    switch (req.method) {
      case 'initialize':
        result = {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions: INSTRUCTIONS,
        };
        break;
      case 'ping':
        result = {};
        break;
      case 'tools/list':
        result = { tools: TOOLS };
        break;
      case 'tools/call': {
        const r = await callTool(req.params?.name, req.params?.arguments, opts);
        result = { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
        break;
      }
      default:
        return notify
          ? []
          : [
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                error: { code: -32601, message: 'Method not found' },
              }),
            ];
    }
    return notify ? [] : [JSON.stringify({ jsonrpc: '2.0', id, result })];
  } catch (e) {
    if (notify) return [];
    return [
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `调用失败：${String(e?.message || e)}` }],
          isError: true,
        },
      }),
    ];
  }
}

/** 启动 stdio 服务（被 electron/agent/mcp-server.mjs 薄壳调用） */
export function main({ input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    void handleLine(line).then((lines) => {
      for (const l of lines) output.write(`${l}\n`);
    });
  });
  rl.on('close', () => process.exit(0));
  return rl;
}

if (process.argv[1] && import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) main();
/* global process */
