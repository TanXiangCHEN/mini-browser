/**
 * AI 对话 · 模型档位持久化与失败冷却（P2-A）
 *
 * 背景：failover 的 modelIndex 只在会话内存，重启后又从坏档位重试；
 *       失败档位没有冷却，同一条坏连接会被反复撞。
 *
 * 本模块只做两件事，且只存"下标 + 时间戳"，绝不写端点 / 密钥 / 正文：
 *   1. index：上次成功锁定的候选链档位，跨会话保留；
 *   2. cooldowns：label -> 冷却到期时间（毫秒），到点自动失效。
 *
 * 纯模块：文件与时间都由参数注入，可被 Node 直接自检，不 import electron。
 * fail-open：读失败一律当作空状态，绝不影响对话启动。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_COOLDOWNS = 32;
const MAX_LABEL = 80;

function clampIndex(raw, chainLength) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return 0;
  return chainLength > 0 ? Math.min(n, chainLength - 1) : n;
}

/**
 * 纯函数：给冷却中的档位打 `cooling` 标记（不重排、不删除）。
 * 保留原链顺序与下标，避免持久化的 startIndex 错位；客户端据此跳过冷却项。
 * 全被冷却时 fail-open：清掉全部标记，让 failover 自己决定。
 */
export function markCooldowns(chain, state, now = Date.now()) {
  const list = Array.isArray(chain) ? chain : [];
  if (list.length <= 1) return list.slice();
  const cd = state && typeof state.cooldowns === "object" && !Array.isArray(state.cooldowns)
    ? state.cooldowns
    : {};
  let active = 0;
  const marked = list.map((c) => {
    const key = String(c?.label || c?.id || "").slice(0, MAX_LABEL);
    const until = Number(cd[key]) || 0;
    const cooling = !!(key && until > now);
    if (cooling) active += 1;
    return { ...c, cooling };
  });
  if (active === marked.length) return list.map((c) => ({ ...c, cooling: false }));
  return marked;
}

export function createModelStateStore({ file, log = () => {}, now = () => Date.now() } = {}) {
  if (!file) throw new Error("model-state 需要文件路径");
  let cache = { index: 0, cooldowns: {}, updatedAt: 0 };

  function load() {
    try {
      if (!existsSync(file)) return;
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (!raw || typeof raw !== "object") return;
      const cooldowns = {};
      const src = raw.cooldowns && typeof raw.cooldowns === "object" && !Array.isArray(raw.cooldowns)
        ? raw.cooldowns
        : {};
      for (const [k, v] of Object.entries(src)) {
        const until = Number(v);
        if (k && until > 0) cooldowns[String(k).slice(0, MAX_LABEL)] = until;
      }
      cache = {
        index: Math.max(0, Number(raw.index) || 0),
        cooldowns,
        updatedAt: Number(raw.updatedAt) || 0,
      };
    } catch (e) {
      log("模型档位状态读取失败，按空状态继续：" + (e?.message || e));
      cache = { index: 0, cooldowns: {}, updatedAt: 0 };
    }
  }

  function persist() {
    try {
      const dir = dirname(file);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify(cache), "utf8");
    } catch (e) {
      log("模型档位状态写盘失败（不影响对话）：" + (e?.message || e));
    }
  }

  function state() {
    const t = now();
    // 顺手清掉过期项，避免文件无限增长
    for (const [k, until] of Object.entries(cache.cooldowns)) {
      if (until <= t) delete cache.cooldowns[k];
    }
    return { index: cache.index, cooldowns: { ...cache.cooldowns } };
  }

  function setIndex(index, chainLength = 0) {
    cache.index = clampIndex(index, chainLength);
    cache.updatedAt = now();
    persist();
    return cache.index;
  }

  function markCooldown(label, ms = DEFAULT_COOLDOWN_MS) {
    const key = String(label || "").slice(0, MAX_LABEL);
    if (!key) return;
    const until = now() + Math.max(0, Number(ms) || 0);
    if (until <= now()) return;
    cache.cooldowns[key] = until;
    const keys = Object.keys(cache.cooldowns);
    if (keys.length > MAX_COOLDOWNS) {
      for (const k of keys.slice(0, keys.length - MAX_COOLDOWNS)) delete cache.cooldowns[k];
    }
    cache.updatedAt = now();
    persist();
  }

  function clearCooldowns() {
    cache.cooldowns = {};
    cache.updatedAt = now();
    persist();
  }

  load();
  return { state, setIndex, markCooldown, clearCooldowns, file };
}
