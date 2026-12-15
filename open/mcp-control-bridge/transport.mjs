/* global process, AbortSignal */
/**
 * 传输层：解析连接信息 → 发 HTTP → 拆包 → 脱敏。
 *
 * 三条纪律（与主进程 bridge 完全一致，本层不新增任何权限）：
 *   1. 令牌不进日志、不进错误正文，只报「已读取/字符数」；
 *   2. 写操作永远只拿到 pending，本层没有 confirm/急停能力；
 *   3. 等待上限主动收在 25 秒内（bridge 自身的动作超时是 30 秒）。
 *
 * 本文件只依赖 node 内置能力与同目录 discovery，不 import electron。
 */
import { resolveConnection } from './discovery.mjs';

const MAX_WAIT_MS = 25000;

/** 每次调用都重新发现：浏览器可能重启、换端口、换令牌 */
export function connection(env = process.env) {
  const c = resolveConnection(env);
  const explicit = String(env.MB_AGENT_URL || '').replace(/\/+$/, '');
  if (explicit) {
    return { ...c, baseUrl: explicit, token: String(env.MB_AGENT_TOKEN || c.token) };
  }
  return { ...c, token: String(env.MB_AGENT_TOKEN || c.token || '') };
}

/** 令牌绝不进日志：只保留长度 */
export function maskToken(token) {
  return token ? `已读取（${token.length} 字符）` : '未读取';
}

export function boundedWait(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 20000;
  return Math.min(Math.floor(n), MAX_WAIT_MS);
}

export async function hubFetch(
  path,
  body,
  { env = process.env, fetchImpl = globalThis.fetch } = {},
) {
  const c = connection(env);
  if (!c.token) {
    throw new Error(
      '没有可用的桥令牌：请先在 Mini Browser 工具栏点机器人按钮开启 AI 驾驶模式，' +
        '再点「复制接入信息」或确认本机已生成 agent-bridge.json。当前令牌状态：' +
        maskToken(c.token),
    );
  }
  let res;
  try {
    res = await fetchImpl(c.baseUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'X-MB-Agent-Token': c.token,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(32000),
    });
  } catch (e) {
    throw new Error(
      `连不上 Mini Browser（${c.baseUrl}）：${e?.message || e}。` +
        '请确认浏览器已启动且 AI 驾驶模式处于开启状态。',
    );
  }
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text.slice(0, 200) };
  }
  if (!res.ok) throw new Error(parsed?.error || `HTTP ${res.status}`);
  return parsed;
}

/** 只取动作结果本体：兼容 {r} 精简报文与 {steps:[{result}]} 旧形态 */
export function unwrap(r) {
  if (r && r.r !== undefined) return r.r;
  const step = r?.steps?.[0];
  return step?.result ?? step?.r ?? r;
}

function step0Error(r) {
  return r?.steps?.[0]?.error || '';
}

export async function callDesktop(action, params = {}, opts) {
  const r = await hubFetch('/act', { action, ...params }, opts);
  if (r?.ok === false) throw new Error(r?.error || step0Error(r) || '动作失败');
  return unwrap(r);
}
