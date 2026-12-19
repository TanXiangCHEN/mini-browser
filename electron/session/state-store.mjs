/**
 * 窗口 / 代理状态持久化（E-04 主进程按域拆分第二刀，2026-12-01）。
 *
 * 从 electron/main.mjs 外移，文案与容错行为保持不变。fs、userData 目录、
 * 域名归一化与 screen 均由主进程注入，模块内不 import electron，保持可单测。
 * 可变状态（proxySplitState / pendingSessionRestore / win）仍留在 main.mjs，
 * 通过 getter 传入，避免跨窗口读到旧引用。
 */
import { join } from "node:path";

export function createStateStore({ fs, userDataDir, normalizeHosts, mergeHosts, screen, getWin }) {
  const STATE_FILE = join(userDataDir, "window-state.json");
  const PROXY_FILE = join(userDataDir, "proxy.json");
  /** 使用者自行维护的分流域名（相对内置清单「追加」，不覆盖） */
  const HOSTS_FILE = join(userDataDir, "proxy-hosts.json");
  /** 自动代理开关与目标域名（只存配置，不存凭据、不内置任何代理服务） */
  const AUTO_PROXY_FILE = join(userDataDir, "proxy-auto.json");

  function readProxySetting() {
    try {
      const raw = fs.readFileSync(PROXY_FILE, "utf8");
      const obj = JSON.parse(raw);
      return typeof obj.proxyUrl === "string" ? obj.proxyUrl : "";
    } catch {
      return "";
    }
  }

  function writeProxySetting(proxyUrl) {
    try {
      fs.writeFileSync(PROXY_FILE, JSON.stringify({ proxyUrl: proxyUrl || "" }), "utf8");
    } catch {
      // 写失败不影响当前会话
    }
  }

  function readAutoProxy() {
    try {
      const obj = JSON.parse(fs.readFileSync(AUTO_PROXY_FILE, "utf8"));
      return {
        enabled: obj?.enabled === true,
        target: typeof obj?.target === "string" ? obj.target : "",
        proxyUrl: typeof obj?.proxyUrl === "string" ? obj.proxyUrl : "",
        lastGoodAt: typeof obj?.lastGoodAt === "number" ? obj.lastGoodAt : 0,
      };
    } catch {
      return { enabled: false, target: "", proxyUrl: "", lastGoodAt: 0 };
    }
  }

  function writeAutoProxy(config) {
    const value = {
      enabled: config?.enabled === true,
      target: typeof config?.target === "string" ? config.target.slice(0, 200) : "",
      proxyUrl: typeof config?.proxyUrl === "string" ? config.proxyUrl.slice(0, 300) : "",
      lastGoodAt:
        typeof config?.lastGoodAt === "number" && Number.isFinite(config.lastGoodAt)
          ? config.lastGoodAt
          : 0,
    };
    try {
      fs.writeFileSync(AUTO_PROXY_FILE, JSON.stringify(value, null, 2), "utf8");
    } catch {
      // 写失败不影响当前会话
    }
  }

  /** 读取自定义分流域名；文件缺失 / 损坏时视为空，绝不让坏配置阻断启动 */
  function readExtraHosts() {
    try {
      const obj = JSON.parse(fs.readFileSync(HOSTS_FILE, "utf8"));
      return normalizeHosts(Array.isArray(obj?.extraHosts) ? obj.extraHosts : []);
    } catch {
      return [];
    }
  }

  function writeExtraHosts(hosts) {
    try {
      fs.writeFileSync(
        HOSTS_FILE,
        JSON.stringify({ extraHosts: normalizeHosts(hosts) }, null, 2),
        "utf8",
      );
    } catch {
      // 写失败不影响当前会话
    }
  }

  /**
   * 本次会话实际生效的分流清单。
   * 来源：内置清单（或 OMNIBOX_SLOW_HOSTS 整体替换）+ 设置面板持久化 + OMNIBOX_EXTRA_HOSTS。
   * 三处都只是「域名清单」，不含任何代理服务地址。
   */
  function effectiveHosts() {
    const envExtra = (process.env.OMNIBOX_EXTRA_HOSTS || "").trim();
    return mergeHosts({
      customBase: (process.env.OMNIBOX_SLOW_HOSTS || "").trim(),
      extras: [...readExtraHosts(), ...(envExtra ? envExtra.split(/[,;\s]+/) : [])],
    });
  }

  function readWindowState() {
    try {
      const raw = fs.readFileSync(STATE_FILE, "utf8");
      const st = JSON.parse(raw);
      if (typeof st.width === "number" && typeof st.height === "number") return st;
    } catch {
      // 首次启动或文件损坏：用默认值
    }
    return null;
  }

  let saveStateTimer = null;
  function saveWindowState() {
    const win = getWin();
    if (!win || win.isDestroyed()) return;
    if (saveStateTimer) clearTimeout(saveStateTimer);
    saveStateTimer = setTimeout(() => {
      try {
        const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
        fs.writeFileSync(
          STATE_FILE,
          JSON.stringify({ ...b, maximized: win.isMaximized() }),
          "utf8",
        );
      } catch {
        // 写失败不影响使用
      }
    }, 400);
  }

  /** 校验保存的位置仍在某块显示器内，避免拔掉外接屏后窗口跑到屏幕外 */
  function clampToDisplay(bounds) {
    try {
      const displays = screen.getAllDisplays();
      const visible = displays.some((d) => {
        const a = d.workArea;
        return (
          bounds.x < a.x + a.width &&
          bounds.x + bounds.width > a.x &&
          bounds.y < a.y + a.height &&
          bounds.y + bounds.height > a.y
        );
      });
      if (visible) return bounds;
    } catch {
      // screen 不可用时忽略
    }
    return { width: bounds.width, height: bounds.height };
  }

  return {
    readProxySetting,
    writeProxySetting,
    readExtraHosts,
    writeExtraHosts,
    readAutoProxy,
    writeAutoProxy,
    effectiveHosts,
    readWindowState,
    saveWindowState,
    clampToDisplay,
  };
}
