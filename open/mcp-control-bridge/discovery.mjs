/* global process */
/**
 * AI 驾驶模式 · 连接信息发现
 *
 * 浏览器每次开启「AI 驾驶模式」都会重新签发令牌，端口也可能顺延（17860 起找空闲）。
 * 因此外部程序不能把端口和令牌写死，必须能从连接信息文件里读到实际值。
 *
 * 本模块只做「读 agent-bridge.json → 推出 baseUrl + token」，不持有网络状态，便于单测。
 * cli.mjs、mcp-server.mjs 与自检共用同一套规则，避免三处各写一份、慢慢漂移。
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(HERE, '..', '..');

export const INFO_FILE = 'agent-bridge.json';
export const DEFAULT_PORT = 17860;
export const DEFAULT_URL = 'http://127.0.0.1:' + DEFAULT_PORT;

/**
 * 连接信息文件的候选目录。
 * 顺序不重要（读的时候按 updatedAt 取最新），但显式目录必须排最前，便于自检与多实例隔离。
 */
export function infoDirs(env = process.env) {
  return [
    env.OMNIBOX_AGENT_INFO ? dirname(env.OMNIBOX_AGENT_INFO) : '',
    env.OMNIBOX_AGENT_USERDATA,
    env.APPDATA ? join(env.APPDATA, 'omnibox-queryparser') : '',
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'omnibox-queryparser') : '',
    join(homedir(), '.config', 'omnibox-queryparser'),
    join(homedir(), 'Library', 'Application Support', 'omnibox-queryparser'),
    join(PROJECT_ROOT, '.tmp'),
  ].filter(Boolean);
}

/**
 * 读连接信息。多个目录都有文件时取 updatedAt 最新的那份——
 * 否则可能读到上一次会话残留的旧端口，表现为「地址对、连不上」。
 */
export function readAgentInfo(env = process.env) {
  const explicit = env.OMNIBOX_AGENT_INFO;
  if (explicit) {
    try {
      if (existsSync(explicit))
        return normalize(JSON.parse(readFileSync(explicit, 'utf8')), explicit);
    } catch {
      /* 显式文件坏了就继续走目录发现 */
    }
  }
  let best = null;
  for (const dir of infoDirs(env)) {
    try {
      const file = join(dir, INFO_FILE);
      if (!existsSync(file)) continue;
      const candidate = normalize(JSON.parse(readFileSync(file, 'utf8')), file);
      if (!best || candidate.updatedAt > best.updatedAt) best = candidate;
    } catch {
      /* 单个目录读不动就跳过：一个坏文件不该让整个发现流程失败 */
    }
  }
  return best;
}

function normalize(info, file) {
  if (!info || typeof info !== 'object') throw new Error('连接信息不是对象');
  return {
    enabled: !!info.enabled,
    baseUrl: String(info.baseUrl || '').replace(/\/+$/, ''),
    port: Number(info.port) || 0,
    token: String(info.token || ''),
    pid: Number(info.pid) || 0,
    updatedAt: Number(info.updatedAt) || 0,
    file,
  };
}

/**
 * 推出有效连接：环境变量显式给了端口／令牌就优先用（自动化与自检场景），
 * 否则用连接信息文件；模式未开启时只给默认地址，让调用方拿到明确的连接失败。
 */
export function resolveConnection(env = process.env) {
  const info = readAgentInfo(env);
  const envPort = Number(env.OMNIBOX_AGENT_PORT) || 0;
  const envToken = String(env.OMNIBOX_AGENT_TOKEN || '');
  const port = envPort || info?.port || DEFAULT_PORT;
  return {
    baseUrl: 'http://127.0.0.1:' + port,
    port,
    token: envToken || (info?.enabled ? info.token : '') || '',
    enabled: !!(info?.enabled || envPort),
    infoFile: info?.file || '',
    updatedAt: info?.updatedAt || 0,
  };
}
