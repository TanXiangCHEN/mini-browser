/**
 * 圆桌桥地址发现（端口自动发现）
 *
 * 浏览器每次「开启协作」都换令牌，也可能换端口：默认 17861，被占用时退回系统分配的
 * 空闲端口。因此外部 Agent 不能把端口写死，必须能从连接信息文件里读到实际地址。
 *
 * 本模块只做「读连接信息文件 → 推出 baseUrl」，不持有网络状态，便于单测；
 * mcp-server.mjs 与自检脚本共用同一套规则，避免文档与实现漂移。
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const INFO_FILE = "roundtable-hub.json";
export const DEFAULT_URL = "http://127.0.0.1:17861";

/**
 * 连接信息文件的候选目录，按平台惯例排列。
 * OMNIBOX_RT_USERDATA 优先：自检、便携版、多实例联调都靠它把目录指到别处。
 */
export function infoDirs(env = process.env) {
  return [
    env.OMNIBOX_RT_USERDATA,
    join(homedir(), "AppData", "Roaming", "omnibox-queryparser"),
    join(homedir(), ".config", "omnibox-queryparser"),
    join(homedir(), "Library", "Application Support", "omnibox-queryparser"),
  ].filter(Boolean);
}

/**
 * 读连接信息文件。多个目录都留了文件时取 updatedAt 最新的那份——
 * 否则可能读到上一次会话残留的旧端口，表现为「地址对、连不上」。
 */
export function readHubInfo(env = process.env) {
  let best = null;
  for (const dir of infoDirs(env)) {
    try {
      const file = join(dir, INFO_FILE);
      if (!existsSync(file)) continue;
      const info = JSON.parse(readFileSync(file, "utf8"));
      if (!info || typeof info.baseUrl !== "string" || !info.baseUrl) continue;
      const candidate = {
        baseUrl: info.baseUrl.replace(/\/+$/, ""),
        enabled: !!info.enabled,
        port: Number(info.port) || 0,
        defaultPort: Number(info.defaultPort) || 0,
        portFallback: !!info.portFallback,
        updatedAt: Number(info.updatedAt) || 0,
        file,
      };
      if (!best || candidate.updatedAt > best.updatedAt) best = candidate;
    } catch {
      // 单个目录读不动就跳过：一个坏文件不该让整个发现流程失败
    }
  }
  return best;
}

/**
 * 推出桥地址：只有「已开启」的连接信息才算数。
 * 桥关闭后 baseUrl 会被清空，此时退回默认端口，让调用方拿到明确的连接失败，
 * 而不是悄悄连到上一次的地址上。
 */
export function discoverUrl(env = process.env) {
  const info = readHubInfo(env);
  if (info?.enabled && info.baseUrl) return info.baseUrl;
  return DEFAULT_URL;
}
