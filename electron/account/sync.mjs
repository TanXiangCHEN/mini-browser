/**
 * 账号身份 · 可插拔同步引擎
 *
 * 设计原则（按重要性排序）：
 *   1. 默认离线：offlineOnly=true 时不发任何网络请求，local-first 的核心承诺不被破坏。
 *   2. 可插拔传输：引擎只认 { push, pull } 两个方法的 adapter，不关心它是内存、HTTP 还是别的。
 *      createMemoryAdapter 让合并逻辑在纯 Node 下就能真跑真验；
 *      createHttpAdapter 是给产品化后端用的，端点契约写在函数注释里。
 *   3. 增量 + 版本号：不是全量覆盖。书签 / 快捷入口按 url 合并、time 大者胜；
 *      设置整份按逻辑时钟 + 时间戳决胜。浏览器历史默认不同步（隐私敏感且量大）。
 *   4. 删除用墓碑（tombstones）：否则一端删掉的书签会被另一端同步时"复活"。
 *
 * 零 npm 运行依赖，纯函数 + 注入的 adapter / fetchImpl。
 */

/** 同步范围：历史被刻意排除 */
export const SYNC_KINDS = ["bookmarks", "settings", "shortcuts"];

/** 生成设备 id（注入随机源以便确定性测试） */
export function makeDeviceId(seed) {
  const frac = Number.isFinite(seed) ? Math.abs(seed) : Math.random();
  return "dev-" + Math.floor(frac * 0xffffffff).toString(36);
}

/** 空快照 */
export function emptySnapshot(profileId, deviceId) {
  return {
    profileId: String(profileId || "default"),
    rev: 0,
    deviceId: String(deviceId || ""),
    updatedAt: 0,
    data: { bookmarks: [], settings: {}, shortcuts: [] },
    tombstones: { bookmarks: [], shortcuts: [] },
  };
}

function validSnapshot(s) {
  return !!s && typeof s === "object" && s.data && typeof s.data === "object";
}

/** 决胜规则：rev 大者胜 → updatedAt 大者胜 → deviceId 字典序（确定性平局打破） */
function wins(a, b) {
  if (!validSnapshot(b)) return true;
  if (!validSnapshot(a)) return false;
  if (a.rev !== b.rev) return a.rev > b.rev;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt;
  return String(a.deviceId) >= String(b.deviceId);
}

function mergeList(local, remote, tombstones) {
  const out = new Map();
  const byUrl = (x) => String((x && x.url) || "");
  const deleted = new Set((tombstones || []).map(String));
  for (const item of remote || []) {
    const url = byUrl(item);
    if (!url || deleted.has(url)) continue;
    out.set(url, { ...item, url });
  }
  for (const item of local || []) {
    const url = byUrl(item);
    if (!url || deleted.has(url)) continue;
    const prev = out.get(url);
    if (!prev || (Number(item.time) || 0) >= (Number(prev.time) || 0)) out.set(url, { ...item, url });
  }
  return Array.from(out.values()).sort((a, b) => (Number(b.time) || 0) - (Number(a.time) || 0));
}

/**
 * 合并本地与远端快照。返回 { snapshot, applied }。
 * applied=false 表示远端更旧，本地无需改写（也不该回写 UI）。
 */
export function mergeSnapshots(local, remote) {
  if (!validSnapshot(remote)) return { snapshot: local, applied: false };
  const remoteWins = wins(remote, local);
  const base = remoteWins ? remote : local;

  const tombstones = {
    bookmarks: Array.from(
      new Set(
        [].concat((local.tombstones?.bookmarks) || [], (remote.tombstones?.bookmarks) || []),
      ),
    ),
    shortcuts: Array.from(
      new Set(
        [].concat((local.tombstones?.shortcuts) || [], (remote.tombstones?.shortcuts) || []),
      ),
    ),
  };

  const merged = {
    profileId: String(local.profileId || remote.profileId || "default"),
    rev: Math.max(Number(local.rev) || 0, Number(remote.rev) || 0) + 1,
    deviceId: remoteWins ? remote.deviceId : local.deviceId,
    updatedAt: Math.max(Number(local.updatedAt) || 0, Number(remote.updatedAt) || 0),
    data: {
      bookmarks: mergeList(local.data.bookmarks, remote.data.bookmarks, tombstones.bookmarks),
      shortcuts: mergeList(local.data.shortcuts, remote.data.shortcuts, tombstones.shortcuts),
      settings: remoteWins
        ? { ...(local.data.settings || {}), ...(remote.data.settings || {}) }
        : { ...(remote.data.settings || {}), ...(local.data.settings || {}) },
    },
    tombstones,
  };
  return { snapshot: merged, applied: true };
}

/**
 * 内存适配器：纯内存、零网络，用于自检验证合并与幂等。
 * 语义贴近真实后端：以 profileId 为键保存最新快照。
 */
export function createMemoryAdapter() {
  const store = new Map();
  return {
    kind: "memory",
    async pull(profileId) {
      return store.get(String(profileId)) || null;
    },
    async push(snapshot) {
      if (!validSnapshot(snapshot)) return { ok: false, error: "invalid snapshot" };
      store.set(String(snapshot.profileId), JSON.parse(JSON.stringify(snapshot)));
      return { ok: true };
    },
    snapshotCount: () => store.size,
  };
}

/**
 * HTTP 适配器：给产品化自建后端用。默认不会被构造，除非显式配置 endpoint。
 *
 * 后端端点契约（实现的最低要求）：
 *   GET  {endpoint}/snapshot?profile=<id>&device=<id>
 *     → 200 { snapshot } | 404 无远端快照
 *   PUT  {endpoint}/snapshot
 *     body = snapshot JSON；要求 header x-device-id / x-sync-rev
 *     → 200 { ok:true }；409 表示 rev 落后，需要重新 pull 合并
 * 认证：Bearer <token>，token 由主进程从身份保险库取，绝不经过渲染层。
 * 超时用 AbortSignal.timeout；网络异常一律返回 {ok:false} 由上层静默降级。
 */
export function createHttpAdapter(endpoint, fetchImpl, tokenProvider) {
  const base = String(endpoint || "").replace(/\/$/, "");
  const fetcher = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
  const headers = () => {
    const h = { "content-type": "application/json" };
    try {
      const token = String(tokenProvider?.() || "");
      if (token) h.authorization = "Bearer " + token;
    } catch {}
    return h;
  };
  return {
    kind: "http",
    async pull(profileId, deviceId) {
      try {
        const url =
          base +
          "/snapshot?profile=" +
          encodeURIComponent(String(profileId)) +
          "&device=" +
          encodeURIComponent(String(deviceId || ""));
        const res = await fetcher(url, { headers: headers(), signal: AbortSignal.timeout(15000) });
        if (res.status === 404) return null;
        if (!res.ok) return { error: "HTTP " + res.status };
        const body = await res.json();
        return body && body.snapshot ? body.snapshot : null;
      } catch (e) {
        return { error: e?.message || String(e) };
      }
    },
    async push(snapshot) {
      try {
        const res = await fetcher(base + "/snapshot", {
          method: "PUT",
          headers: {
            ...headers(),
            "x-device-id": String(snapshot.deviceId || ""),
            "x-sync-rev": String(Number(snapshot.rev) || 0),
          },
          body: JSON.stringify(snapshot),
          signal: AbortSignal.timeout(15000),
        });
        if (res.ok) return { ok: true };
        return { ok: false, error: "HTTP " + res.status };
      } catch (e) {
        return { ok: false, error: e?.message || String(e) };
      }
    },
  };
}

/** 墓碑清理：超过窗口的删除标记可以丢弃，避免无限增长 */
export function pruneTombstones(snapshot, now, windowMs = 90 * 86400000) {
  if (!validSnapshot(snapshot)) return snapshot;
  const t = Number(now) || Date.now();
  const fresh = (marks) => {
    const keep = [];
    for (const m of marks || []) {
      if (typeof m === "object" && m.time != null) {
        if (t - (Number(m.time) || 0) <= windowMs) keep.push(m);
      } else {
        keep.push(m);
      }
    }
    return keep;
  };
  return {
    ...snapshot,
    tombstones: {
      bookmarks: fresh(snapshot.tombstones?.bookmarks),
      shortcuts: fresh(snapshot.tombstones?.shortcuts),
    },
  };
}
