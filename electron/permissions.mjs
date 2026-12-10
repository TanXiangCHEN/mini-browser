/**
 * 站点权限：运行时询问 + 按站点记忆。
 *
 * 与 privacy 引擎的分工：
 *   - privacy 的静态策略按**权限类型**裁决（全屏/写剪贴板/DRM 等基础能力放行，
 *     硬件隔离项拒绝），这部分继续静默生效；
 *   - 敏感权限（摄像头/麦克风、通知、定位、剪贴板读取、MIDI、屏幕共享）不在
 *     静态白名单里，交给本模块询问用户，并按站点记住选择。
 *
 * 本模块刻意不 import electron：主进程只注入存储目录与「怎么弹提示」，
 * 判定逻辑可以脱离 Chromium 单独验证。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const STORE_FILE = "site-permissions.json";

/** 需要询问用户的权限（Electron 的 permission 名称） */
export const ASKABLE_PERMISSIONS = new Set([
  "media",
  "camera",
  "microphone",
  "notifications",
  "geolocation",
  "clipboard-read",
  "clipboard-read-write",
  "midi",
  "midiSysex",
  "display-capture",
  "speaker-selection",
]);

/**
 * 本地硬件 / 系统级接口：即使进入询问层也不该给网页。
 * MIDI 不在此列——它是用户可感知的媒体接口，按本次需求走询问。
 */
const HARD_DENY_PERMISSIONS = new Set([
  "serial",
  "usb",
  "hid",
  "bluetooth",
  "fileSystem",
  "nfc",
  "smart-card",
  "vr",
  "ar",
  "hand-tracking",
  "local-network",
  "loopback-network",
  "top-level-storage-access",
  "web-app-installation",
  "keyboardLock",
  "sensors",
]);

const PERMISSION_LABELS = {
  media: "摄像头和麦克风",
  camera: "摄像头",
  microphone: "麦克风",
  notifications: "通知",
  geolocation: "位置",
  "clipboard-read": "读取剪贴板",
  "clipboard-read-write": "读取剪贴板",
  midi: "MIDI 设备",
  midiSysex: "MIDI 设备",
  "display-capture": "屏幕共享",
  "speaker-selection": "音频输出设备",
};

const PERMISSION_DETAILS = {
  media: "网页将可以访问你的摄像头 / 麦克风画面与声音。",
  camera: "网页将可以访问你的摄像头。",
  microphone: "网页将可以访问你的麦克风。",
  notifications: "网页将可以向系统发送通知。",
  geolocation: "网页将可以获取你当前的位置。",
  "clipboard-read": "网页将可以读取你剪贴板里的内容。",
  "clipboard-read-write": "网页将可以读取你剪贴板里的内容。",
  midi: "网页将可以访问你的 MIDI 设备。",
  midiSysex: "网页将可以访问你的 MIDI 设备。",
  "display-capture": "网页将可以捕获你的屏幕内容。",
  "speaker-selection": "网页将可以切换音频输出设备。",
};

/** 静态裁决：敏感权限一律询问，硬件接口拒绝，其余按 privacy 白名单 */
export function classifyPermission(permission, staticAllowed) {
  if (ASKABLE_PERMISSIONS.has(permission)) return "ask";
  if (HARD_DENY_PERMISSIONS.has(permission)) return "deny";
  return staticAllowed ? "allow" : "deny";
}

/** 从 URL / origin 里取主机名；取不到返回空串（不记忆、每次都问） */
export function hostOf(url) {
  try {
    const u = new URL(String(url || ""));
    return u.hostname ? u.hostname.toLowerCase() : "";
  } catch {
    return "";
  }
}

/** 给 UI 看的中文名称；media 会按 mediaTypes 细化成摄像头 / 麦克风 / 两者 */
export function labelFor(permission, details) {
  if (permission === "media") {
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
    const audio = types.includes("audio");
    const video = types.includes("video");
    if (audio && !video) return "麦克风";
    if (video && !audio) return "摄像头";
    return "摄像头和麦克风";
  }
  return PERMISSION_LABELS[permission] || permission;
}

export function detailFor(permission) {
  return (
    PERMISSION_DETAILS[permission] ||
    `网页将可以使用「${PERMISSION_LABELS[permission] || permission}」权限。`
  );
}

/**
 * 站点决策存储：<userData>/site-permissions.json
 * 结构：{ version: 1, sites: { "<host>": { "<permission>": "allow" | "deny" } } }
 */
export function createSitePermissionStore(dir) {
  const file = join(dir, STORE_FILE);
  const data = { version: 1, sites: {} };

  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    if (existsSync(file)) {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      const sites = raw && typeof raw === "object" ? raw.sites : null;
      if (sites && typeof sites === "object") {
        for (const [host, map] of Object.entries(sites)) {
          if (!host || !map || typeof map !== "object") continue;
          const clean = {};
          for (const [permission, decision] of Object.entries(map)) {
            if (decision === "allow" || decision === "deny") clean[permission] = decision;
          }
          if (Object.keys(clean).length) data.sites[host] = clean;
        }
      }
    }
  } catch (err) {
    console.warn(`[permissions] 读取站点权限失败，按空表处理：${err?.message ?? err}`);
  }

  function save() {
    try {
      writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
      return true;
    } catch (err) {
      console.warn(`[permissions] 写入站点权限失败：${err?.message ?? err}`);
      return false;
    }
  }

  return {
    file,
    get(host, permission) {
      const h = String(host || "").toLowerCase();
      return (data.sites[h] && data.sites[h][permission]) || null;
    },
    set(host, permission, decision) {
      const h = String(host || "").toLowerCase();
      if (!h || (decision !== "allow" && decision !== "deny")) return false;
      data.sites[h] = data.sites[h] || {};
      data.sites[h][permission] = decision;
      return save();
    },
    remove(host, permission) {
      const h = String(host || "").toLowerCase();
      const map = data.sites[h];
      if (!map || !map[permission]) return false;
      delete map[permission];
      if (!Object.keys(map).length) delete data.sites[h];
      return save();
    },
    clearAll() {
      data.sites = {};
      return save();
    },
    list() {
      const rows = [];
      for (const [host, map] of Object.entries(data.sites)) {
        for (const [permission, decision] of Object.entries(map)) {
          rows.push({ host, permission, label: labelFor(permission), decision });
        }
      }
      rows.sort((a, b) => a.host.localeCompare(b.host) || a.permission.localeCompare(b.permission));
      return rows;
    },
  };
}

/**
 * 询问闸门：静态裁决 → 站点记忆 → 弹提示（同一站点同一权限只弹一次）。
 *
 * @param {object} opts
 * @param {ReturnType<createSitePermissionStore>} opts.store
 * @param {(permission: string) => "allow"|"deny"|"ask"} opts.classify 静态策略
 * @param {(req: object) => void} opts.ask 把提示送到 UI
 * @param {(permission: string) => void} [opts.note] 拒绝统计
 * @param {(wc: any) => boolean} [opts.isEphemeral] 无痕会话不落盘
 * @param {(id: number) => void} [opts.cancel] 提示被超时/异常作废时通知 UI 收起
 * @param {number} [opts.timeoutMs] 不响应视为拒绝
 */
export function createPermissionGate({
  store,
  classify,
  ask,
  note = () => {},
  isEphemeral = () => false,
  cancel = () => {},
  timeoutMs = 30000,
}) {
  const pending = new Map(); // id -> item
  const pendingByKey = new Map(); // host|permission -> item（合并重复请求）
  /**
   * 刚被拒绝、但用户没勾「记住」的站点：短时间内不再重复弹。
   * Chromium 在页面还有未完成的请求（例如 getCurrentPosition 仍在等）时，
   * 每次拒绝都会立刻重发权限请求；没有这层抑制会变成关不掉的无限弹窗。
   */
  const recentlyDenied = new Map(); // host|permission -> 冷却截止时间戳
  const DENY_COOLDOWN_MS = 60_000;
  let seq = 0;

  function settle(id, allow, remember, reason = "ui") {
    const item = pending.get(id);
    if (!item) return false;
    pending.delete(id);
    clearTimeout(item.timer);
    if (reason !== "ui") {
      try {
        cancel(id);
      } catch (_) {
        /* UI 可能已销毁 */
      }
    }
    const key = `${item.host}|${item.permission}`;
    if (pendingByKey.get(key) === item) pendingByKey.delete(key);
    // 「记住」只对可持久化会话生效；无痕窗口里的选择只在本次会话有效
    if (remember && item.host && !item.ephemeral) {
      store.set(item.host, item.permission, allow ? "allow" : "deny");
      recentlyDenied.delete(key);
    } else if (!allow) {
      // 没记住的拒绝（含超时无人应答）：冷却期内同一站点同权限不再弹
      recentlyDenied.set(key, Date.now() + DENY_COOLDOWN_MS);
      if (recentlyDenied.size > 200) {
        const now = Date.now();
        for (const [k, until] of recentlyDenied) if (until <= now) recentlyDenied.delete(k);
      }
    }
    if (!allow) {
      try {
        note(item.permission);
      } catch (_) {
        /* 统计失败不影响裁决 */
      }
    }
    item.resolve(allow);
    return true;
  }

  function authorize({ permission, url, details, wc, ephemeral = null }) {
    let verdict = "deny";
    try {
      verdict = classify(permission);
    } catch (_) {
      verdict = "deny";
    }
    if (verdict === "allow") return Promise.resolve(true);
    if (verdict === "deny") {
      try {
        note(permission);
      } catch (_) {
        /* ignore */
      }
      return Promise.resolve(false);
    }

    const host = hostOf(url) || hostOf(wc?.getURL?.());
    // 应用自身起始页由 loadFile 加载，没有 host，也就没有可记忆的站点身份。
    // 用户主动点麦克风按钮本身就是明确授权，这里直接放行；不再走弹窗链路
    // （无 host 时提示无法落库，且上下文查找不稳定，会造成立即拒绝）。
    // 有 host 的网页请求照旧逐站弹窗询问，安全边界不变。
    if (!host && (permission === "media" || permission === "microphone" || permission === "camera")) {
      return Promise.resolve(true);
    }
    const remembered = host ? store.get(host, permission) : null;
    if (remembered === "allow") return Promise.resolve(true);
    if (remembered === "deny") {
      try {
        note(permission);
      } catch (_) {
        /* ignore */
      }
      return Promise.resolve(false);
    }

    const key = `${host}|${permission}`;
    const quietUntil = recentlyDenied.get(key);
    if (quietUntil && quietUntil > Date.now()) {
      try {
        note(permission);
      } catch (_) {
        /* ignore */
      }
      return Promise.resolve(false);
    }
    if (quietUntil) recentlyDenied.delete(key);
    if (pendingByKey.has(key)) return pendingByKey.get(key).promise;

    let resolve = () => {};
    const promise = new Promise((r) => {
      resolve = r;
    });
    const id = ++seq;
    const item = {
      id,
      host,
      permission,
      wc,
      promise,
      resolve,
      timer: null,
      ephemeral: ephemeral === null ? !!isEphemeral(wc) : !!ephemeral,
    };
    item.timer = setTimeout(() => settle(id, false, false, "timeout"), timeoutMs);
    if (item.timer.unref) item.timer.unref();
    pending.set(id, item);
    pendingByKey.set(key, item);

    try {
      ask({
        id,
        host,
        permission,
        wc,
        label: labelFor(permission, details),
        detail: detailFor(permission),
      });
    } catch (err) {
      console.warn(`[permissions] 提示发送失败，按拒绝处理：${err?.message ?? err}`);
      settle(id, false, false, "ask-error");
    }
    return promise;
  }

  return {
    authorize,
    /** setPermissionRequestHandler 的同步入口 */
    handle({ wc, permission, callback, details }) {
      authorize({
        permission,
        url: details?.requestingUrl,
        details,
        wc,
      }).then((ok) => {
        try {
          callback(ok);
        } catch (_) {
          /* 页面可能已销毁 */
        }
      });
    },
    /**
     * setPermissionCheckHandler 必须同步。
     *
     * 只回答「已确定的结论」：明确 allow / deny 直接给出；ask 类权限即使没记忆
     * 也要放行到 setPermissionRequestHandler，由运行时询问层弹窗裁决。
     * 早期版本把「没记忆」判成 false，导致 file:// 这类拿不到 host 的页面
     * （应用自身的起始页就是 loadFile）在检查阶段就被拒，getUserMedia 直接
     * NotAllowedError，用户永远看不到授权弹窗。
     */
    check({ wc, permission, origin }) {
      let verdict = "deny";
      try {
        verdict = classify(permission);
      } catch (_) {
        verdict = "deny";
      }
      if (verdict === "allow") return true;
      if (verdict === "deny") return false;
      const host = hostOf(origin) || hostOf(wc?.getURL?.());
      // 明确拒绝过就保持拒绝；未记忆（含 file:// 无 host）交给请求层的弹窗处理
      return host ? store.get(host, permission) !== "deny" : true;
    },
    /** UI 回传：decision 为 "allow" / "deny" */
    resolve(id, decision, remember) {
      return settle(Number(id), decision === "allow", !!remember);
    },
    pendingCount: () => pending.size,
  };
}
