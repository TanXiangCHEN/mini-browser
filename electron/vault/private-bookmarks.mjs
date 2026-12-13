/**
 * 私密收藏：独立密码保护的网址收藏夹。
 *
 * 与密码保险库（vault/engine.mjs）物理隔离：
 *   - 独立文件（userData/private-bookmarks/bookmarks.json）
 *   - 独立主密码与独立 salt，两个密码互不解锁对方
 *   - 独立 verifier，密码错误或文件损坏一律 fail-closed
 *
 * 设计底线：
 *   - URL / 标题明文只在解锁态驻留内存；落盘一律 scrypt 派生密钥 + AES-256-GCM 加密。
 *   - 锁定时 list() 返回 null，主进程根本不解密，渲染层拿不到任何明文。
 *   - 自动锁定到点立即把密钥清零、内存列表清空。
 *   - 零网络、零第三方依赖，纯 node:crypto + node:fs。
 */
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, createCipheriv, createDecipheriv, scryptSync } from "node:crypto";

const FILE = "bookmarks.json";
const MAGIC = "minibrowser-private-bookmarks-v1";
const KDF = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const AUTO_LOCK_OPTIONS = [0, 60000, 300000, 600000, 1800000];
const MAX_ITEMS = 500;
const MIN_PASSWORD = 8;

function derive(master, saltHex) {
  return scryptSync(String(master), Buffer.from(saltHex, "hex"), 32, KDF);
}

function seal(key, plainText) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(plainText, "utf8"), c.final()]);
  return {
    iv: iv.toString("hex"),
    tag: c.getAuthTag().toString("hex"),
    data: data.toString("hex"),
  };
}

function unseal(key, box) {
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "hex"));
  d.setAuthTag(Buffer.from(box.tag, "hex"));
  return Buffer.concat([d.update(Buffer.from(box.data, "hex")), d.final()]).toString("utf8");
}

/** 只接受 http(s) URL，拒绝 javascript:/file:/data: 等，避免收藏危险协议。 */
export function normalizeUrl(input) {
  const url = String(input || "").trim();
  if (!/^https?:\/\//i.test(url)) return "";
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.href;
  } catch {
    return "";
  }
}

export function createPrivateBookmarks({ dir, now = () => Date.now() } = {}) {
  if (!dir) throw new Error("private-bookmarks: 缺少 dir");
  const file = join(dir, FILE);
  let key = null;
  let items = [];
  let saltHex = null;
  let autoLockMs = 600000;
  let lastActivity = 0;

  const readDisk = () => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  };

  function writeDisk() {
    if (!key || !saltHex) return false;
    mkdirSync(dir, { recursive: true });
    const box = {
      v: 1,
      kdf: { salt: saltHex, ...KDF },
      verifier: seal(key, MAGIC),
      payload: seal(key, JSON.stringify(items)),
      meta: {
        autoLockMs,
        updatedAt: new Date(now()).toISOString(),
        count: items.length,
      },
    };
    writeFileSync(file, JSON.stringify(box), { encoding: "utf8", mode: 0o600 });
    return true;
  }

  function touch() {
    if (!key) return false;
    if (autoLockMs > 0 && now() - lastActivity > autoLockMs) {
      lock();
      return false;
    }
    lastActivity = now();
    return true;
  }

  function lock() {
    if (key) key.fill(0);
    key = null;
    items = [];
    lastActivity = 0;
  }

  function getState() {
    const raw = readDisk();
    return {
      exists: !!raw,
      initialized: !!raw,
      locked: !key,
      count: key ? items.length : (raw?.meta?.count ?? 0),
      autoLockMs: raw?.meta?.autoLockMs ?? autoLockMs,
      autoLockOptions: AUTO_LOCK_OPTIONS,
      minPassword: MIN_PASSWORD,
    };
  }

  function setup(password) {
    if (String(password || "").length < MIN_PASSWORD)
      return { ok: false, error: `密码至少 ${MIN_PASSWORD} 位` };
    if (readDisk() || key) return { ok: false, error: "私密收藏已建立，请直接解锁" };
    saltHex = randomBytes(16).toString("hex");
    key = derive(password, saltHex);
    // 先落一次盘把 salt + verifier 固定下来（与 vault 同构，避免解锁时 salt 漂移）
    mkdirSync(dir, { recursive: true });
    const seed = {
      v: 1,
      kdf: { salt: saltHex, ...KDF },
      verifier: seal(key, MAGIC),
      payload: seal(key, "[]"),
      meta: { autoLockMs, updatedAt: new Date(now()).toISOString(), count: 0 },
    };
    writeFileSync(file, JSON.stringify(seed), { encoding: "utf8", mode: 0o600 });
    items = [];
    lastActivity = now();
    return { ok: true, state: getState() };
  }

  function unlock(password) {
    const raw = readDisk();
    if (!raw) return { ok: false, error: "私密收藏尚未建立" };
    const candidate = derive(password, raw.kdf?.salt || "");
    try {
      if (unseal(candidate, raw.verifier) !== MAGIC) throw new Error("mismatch");
      const list = JSON.parse(unseal(candidate, raw.payload));
      if (!Array.isArray(list)) throw new Error("bad payload");
      key = candidate;
      saltHex = raw.kdf.salt;
      items = list.filter(
        (x) => x && typeof x.url === "string" && /^https?:\/\//i.test(x.url),
      );
      autoLockMs = raw.meta?.autoLockMs ?? 600000;
      lastActivity = now();
      return { ok: true, state: getState() };
    } catch {
      candidate.fill(0);
      return { ok: false, error: "密码不正确或私密收藏已损坏" };
    }
  }

  function setAutoLock(ms) {
    const n = Number(ms);
    if (!AUTO_LOCK_OPTIONS.includes(n)) return { ok: false, error: "不支持的自动锁定时间" };
    autoLockMs = n;
    if (key) writeDisk();
    return { ok: true, autoLockMs };
  }

  /** 收藏一个网址；已在列表里则只更新时间与标题，不重复新增。 */
  function add(input) {
    if (!touch()) return { ok: false, error: "私密收藏已锁定，请先解锁" };
    const url = normalizeUrl(input?.url);
    if (!url) return { ok: false, error: "只能收藏 http(s) 网址" };
    const title = String(input?.title || "").trim().slice(0, 200) || url;
    const ts = now();
    const hit = items.find((x) => x.url === url);
    if (hit) {
      hit.title = title;
      hit.time = ts;
    } else {
      if (items.length >= MAX_ITEMS) return { ok: false, error: "私密收藏已满（500 条）" };
      items.push({
        id: randomBytes(9).toString("hex"),
        url,
        title,
        time: ts,
      });
    }
    writeDisk();
    return { ok: true, updated: !!hit, state: getState() };
  }

  /** 只返回明文列表给可信 UI；锁定态返回 null，主进程不解密。 */
  function list() {
    if (!touch()) return null;
    return items.slice().sort((a, b) => (b.time || 0) - (a.time || 0)).map((x) => ({ ...x }));
  }

  function has(url) {
    if (!touch()) return false;
    const normalized = normalizeUrl(url);
    return !!normalized && items.some((x) => x.url === normalized);
  }

  function remove(id) {
    if (!touch()) return { ok: false, error: "私密收藏已锁定，请先解锁" };
    const before = items.length;
    items = items.filter((x) => x.id !== id);
    if (items.length === before) return { ok: false, error: "条目不存在" };
    writeDisk();
    return { ok: true, state: getState() };
  }

  function clear() {
    if (!touch()) return { ok: false, error: "私密收藏已锁定，请先解锁" };
    items = [];
    writeDisk();
    return { ok: true, state: getState() };
  }

  /** 彻底销毁：删除密文文件并清零内存密钥，不可恢复。 */
  function destroy() {
    lock();
    try {
      unlinkSync(file);
    } catch {
      /* 文件不存在也算销毁成功 */
    }
    return { ok: true };
  }

  return {
    getState,
    setup,
    unlock,
    lock,
    setAutoLock,
    add,
    list,
    has,
    remove,
    clear,
    destroy,
    normalizeUrl,
  };
}
