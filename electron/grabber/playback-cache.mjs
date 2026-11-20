#!/usr/bin/env node
/**
 * 播放期字节缓存（「长期有效」第 2 期）
 *
 * 第 1 期解决的是「点击时用页面最新地址重放」，但页面停止播放后仍会没有新观察，
 * 旧签名照样过期。这一期的根本做法是把**字节**留在本机：
 *   - 页面播放分片时，主进程在 onCompleted 之后用同一会话把该分片镜像到缓存；
 *   - 用户点「整片拷贝」时，forEachSegment 先查缓存，命中就完全不发网络请求；
 *   - 下载过程中新拿到的分片也回写缓存，中途失败后重试只下缺失片（断点续传）。
 *
 * 设计约束：
 *   1. 缓存键只用 host + pathname，**忽略签名 query**。CDN 换 token 后仍是同一分片，
 *      这正是「隔几分钟 / 隔天再点」还能命中的关键；换清晰度、换轨道不会串。
 *   2. 缓存的是**解密前的原始网络字节**。AES-128 密文分片也能被复用，命中后照常
 *      走 decrypt + 内容防线，绝不因为「缓存看起来像视频」就跳过校验。
 *   3. 只在本机 userData 下，TTL + 总大小上限自动淘汰；不存密钥、不存页面地址、
 *      不上传。密钥仍只在内存会话里。
 *   4. 本模块不 import Electron，纯 Node 可单测；目录由主进程传入。
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  statSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const CACHE_VERSION = 1;
/** 缓存保留 7 天：跨天再打开仍能命中，同时不至于无限占用磁盘 */
export const DEFAULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 会话缓存上限 2 GiB，超过按最旧淘汰 */
export const DEFAULT_CACHE_MAX_BYTES = 2 * 1024 ** 3;
/** 单个分片上限：超过 16 MiB 的多半不是分片（整段 mp4），不进缓存 */
export const MAX_SEGMENT_CACHE_BYTES = 16 * 1024 ** 2;
/** 明确识别为清单 / 网页 / 图片 / 空响应的字节绝不缓存 */
export const NON_CACHEABLE_BODY = new Set(["playlist", "html", "json", "image", "empty"]);
const KEY_RE = /^[0-9a-f]{32}$/;

/**
 * 归一化分片身份：host + pathname 的 sha256 前 16 字节。
 * 刻意丢掉 query（token / expires / signature 都在那里），也丢掉 fragment。
 * 非法或非 http(s) 地址返回空串，调用方必须据此跳过缓存。
 */
export function segmentCacheKey(url) {
  try {
    const u = new URL(String(url || ""));
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const path = u.pathname.replace(/\/{2,}/g, "/").replace(/\/$/, "");
    return createHash("sha256").update(`${u.host.toLowerCase()}${path}`).digest("hex").slice(0, 32);
  } catch {
    return "";
  }
}

/**
 * 断点续传计划：哪些序号已有本地字节、哪些还要走网络。
 * lookup(key) 由缓存实例提供，纯函数便于单测；complete 表示可完全离线拼装。
 */
export function buildCachePlan(urls, lookup) {
  const list = Array.isArray(urls) ? urls : [];
  const keys = [];
  const cached = [];
  const missing = [];
  const hasFn = typeof lookup === "function" ? lookup : () => false;
  for (let i = 0; i < list.length; i += 1) {
    const key = segmentCacheKey(list[i]);
    keys.push(key);
    if (key && hasFn(key)) cached.push(i);
    else missing.push(i);
  }
  return {
    total: list.length,
    keys,
    cached,
    missing,
    complete: list.length > 0 && missing.length === 0,
  };
}

/** unknown（可能是 AES 密文 / 私有封装）允许缓存，明确非视频的一律拒绝 */
export function cacheBodyAllowed(kind) {
  return !NON_CACHEABLE_BODY.has(String(kind || ""));
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/**
 * 创建缓存实例。索引落 index.json，分片落 seg/<前两位>/<key>.bin；
 * 两者都先写临时文件再 rename，避免进程被杀时留下半截索引或半截分片。
 */
export function createPlaybackCache(dir, opts = {}) {
  const root = String(dir || "");
  if (!root) throw new Error("播放缓存目录不能为空");
  const segDir = join(root, "seg");
  const indexPath = join(root, "index.json");
  const maxBytes = clamp(
    Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : DEFAULT_CACHE_MAX_BYTES,
    1024 ** 2,
    64 * 1024 ** 3,
  );
  const ttlMs = clamp(
    Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : DEFAULT_CACHE_TTL_MS,
    60 * 1000,
    90 * 24 * 60 * 60 * 1000,
  );
  /** key -> { size, ts, host } */
  const entries = new Map();
  const counters = { hits: 0, misses: 0, puts: 0, evicted: 0 };
  let bytes = 0;
  let flushTimer = null;
  let closed = false;

  const fileFor = (key) => join(segDir, key.slice(0, 2), `${key}.bin`);

  function load() {
    if (!existsSync(indexPath)) return;
    try {
      const data = JSON.parse(readFileSync(indexPath, "utf8"));
      if (
        !data ||
        data.version !== CACHE_VERSION ||
        !data.entries ||
        typeof data.entries !== "object"
      )
        return;
      for (const [key, rec] of Object.entries(data.entries)) {
        if (!KEY_RE.test(key) || !rec || !Number.isFinite(rec.size) || rec.size <= 0) continue;
        if (rec.size > MAX_SEGMENT_CACHE_BYTES) continue;
        try {
          if (statSync(fileFor(key)).size !== rec.size) continue;
        } catch {
          continue;
        }
        entries.set(key, {
          size: rec.size,
          ts: Number(rec.ts) > 0 ? Number(rec.ts) : Date.now(),
          host: String(rec.host || "").slice(0, 80),
        });
        bytes += rec.size;
      }
    } catch {
      /* 索引损坏：按空缓存重建，不抛给页面 */
    }
  }

  function flush() {
    try {
      mkdirSync(root, { recursive: true });
      const tmp = `${indexPath}.tmp`;
      writeFileSync(
        tmp,
        JSON.stringify({
          version: CACHE_VERSION,
          updatedAt: Date.now(),
          entries: Object.fromEntries(entries),
        }),
        "utf8",
      );
      renameSync(tmp, indexPath);
    } catch {
      /* 磁盘满 / 权限问题不应影响播放或下载 */
    }
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, 80);
    if (typeof flushTimer.unref === "function") flushTimer.unref();
  }

  function drop(key) {
    const rec = entries.get(key);
    if (!rec) return;
    entries.delete(key);
    bytes = Math.max(0, bytes - rec.size);
    counters.evicted += 1;
    try {
      unlinkSync(fileFor(key));
    } catch {
      /* 文件可能已被外部清理 */
    }
    scheduleFlush();
  }

  /** 过期清理 + 按最旧淘汰；needBytes 表示马上还要写入这么多字节 */
  function prune(now = Date.now(), needBytes = 0) {
    for (const [key, rec] of entries) {
      if (now - rec.ts > ttlMs) drop(key);
    }
    const limit = Math.max(0, maxBytes - Math.max(0, needBytes));
    if (bytes <= limit) return;
    const oldestFirst = [...entries.entries()].sort((a, b) => a[1].ts - b[1].ts);
    for (const [key] of oldestFirst) {
      if (bytes <= limit) break;
      drop(key);
    }
  }

  /** 写入原始网络字节；返回是否真的新增/更新了条目 */
  function put(key, buffer, meta = {}) {
    if (closed) return false;
    const k = String(key || "");
    if (!KEY_RE.test(k)) return false;
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    if (!buf.length || buf.length > MAX_SEGMENT_CACHE_BYTES) return false;
    prune(Date.now(), buf.length);
    const path = fileFor(k);
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(tmp, buf);
      renameSync(tmp, path);
    } catch {
      try {
        unlinkSync(tmp);
      } catch {
        /* 忽略 */
      }
      return false;
    }
    const old = entries.get(k);
    if (old) bytes = Math.max(0, bytes - old.size);
    entries.set(k, {
      size: buf.length,
      ts: Date.now(),
      host: String(meta.host || "").slice(0, 80),
    });
    bytes += buf.length;
    counters.puts += 1;
    scheduleFlush();
    if (bytes > maxBytes) prune();
    return true;
  }

  /** 命中即返回字节并刷新 LRU 时间；索引与文件不一致时自愈删除 */
  function get(key) {
    const k = String(key || "");
    const rec = entries.get(k);
    if (!rec) {
      counters.misses += 1;
      return null;
    }
    try {
      const buf = readFileSync(fileFor(k));
      if (buf.length !== rec.size) throw new Error("size mismatch");
      rec.ts = Date.now();
      counters.hits += 1;
      return buf;
    } catch {
      drop(k);
      counters.misses += 1;
      return null;
    }
  }

  function has(key) {
    const k = String(key || "");
    const rec = entries.get(k);
    if (!rec) return false;
    try {
      return statSync(fileFor(k)).size === rec.size;
    } catch {
      return false;
    }
  }

  function plan(urls) {
    return buildCachePlan(urls, has);
  }

  function stats() {
    return {
      entries: entries.size,
      bytes,
      hits: counters.hits,
      misses: counters.misses,
      puts: counters.puts,
      evicted: counters.evicted,
      maxBytes,
      ttlMs,
    };
  }

  function clear() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    entries.clear();
    bytes = 0;
    try {
      rmSync(segDir, { recursive: true, force: true });
    } catch {
      /* 忽略 */
    }
    try {
      unlinkSync(indexPath);
    } catch {
      /* 忽略 */
    }
    flush();
  }

  function dispose() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flush();
    closed = true;
  }

  load();
  return { put, get, has, plan, prune, stats, clear, dispose, flush, dir: root };
}
