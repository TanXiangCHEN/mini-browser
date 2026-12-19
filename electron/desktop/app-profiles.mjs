/** Per-application semantic desktop profiles. */

const SENSITIVE_NAME_RE = /password|passwd|pin\b|密码|口令|凭据|credential|secret|token/i;
const DANGEROUS_NAME_RE = /delete|remove|format|uninstall|shutdown|删除|格式化|卸载|关机/i;
const HANDOFF_TITLE_RE =
  /user account control|secure desktop|uac|用户帐户控制|安全桌面|密码|password/i;

export const APP_PROFILES = Object.freeze({
  notepad: Object.freeze({
    appId: "notepad",
    label: "记事本",
    className: "Notepad",
    executables: Object.freeze(["notepad.exe"]),
    controlTypes: Object.freeze(["Window", "Document", "Edit", "Button", "MenuItem", "MenuBar"]),
    readOnlyTypes: Object.freeze(["Window", "Document", "Edit", "Button", "MenuItem", "MenuBar"]),
    valueSafeTypes: Object.freeze(["Document", "Edit"]),
    shortcuts: Object.freeze(["CTRL+A", "CTRL+C", "CTRL+V", "CTRL+Z", "CTRL+Y", "CTRL+S"]),
    verification: "value-readback-or-snapshot",
  }),
  explorer: Object.freeze({
    appId: "explorer",
    label: "资源管理器",
    className: "CabinetWClass",
    executables: Object.freeze(["explorer.exe"]),
    controlTypes: Object.freeze([
      "Window",
      "Pane",
      "List",
      "ListItem",
      "Tree",
      "TreeItem",
      "Edit",
      "Button",
      "MenuItem",
      "MenuBar",
    ]),
    readOnlyTypes: Object.freeze([
      "Window",
      "Pane",
      "List",
      "ListItem",
      "Tree",
      "TreeItem",
      "Edit",
      "Button",
    ]),
    valueSafeTypes: Object.freeze(["Edit"]),
    shortcuts: Object.freeze(["CTRL+A", "CTRL+C", "CTRL+V", "ALT+UP", "ENTER"]),
    verification: "snapshot-change-or-value-readback",
  }),
});

export function createAppProfileRegistry(profiles = APP_PROFILES) {
  const list = Object.values(profiles);
  const byId = new Map(list.map((profile) => [profile.appId, profile]));
  const byClass = new Map(list.map((profile) => [profile.className, profile]));
  return {
    list: () => list.slice(),
    get: (appId) => byId.get(String(appId || "")) || null,
    forClass: (className) => byClass.get(String(className || "")) || null,
    isSensitiveNode(node = {}) {
      return (
        node.isPassword === true ||
        /password/i.test(String(node.type || "")) ||
        SENSITIVE_NAME_RE.test(String(node.name || "")) ||
        SENSITIVE_NAME_RE.test(String(node.automationId || ""))
      );
    },
    isDangerousNode(node = {}) {
      return DANGEROUS_NAME_RE.test(String(node.name || ""));
    },
    requiresHandoffWindow(node = {}) {
      return (
        HANDOFF_TITLE_RE.test(String(node.name || "")) ||
        HANDOFF_TITLE_RE.test(String(node.title || ""))
      );
    },
  };
}

const VK = Object.freeze({
  CTRL: 0x11,
  SHIFT: 0x10,
  ALT: 0x12,
  ESC: 0x1b,
  ENTER: 0x0d,
  TAB: 0x09,
  SPACE: 0x20,
  UP: 0x26,
  DOWN: 0x28,
  LEFT: 0x25,
  RIGHT: 0x27,
  HOME: 0x24,
  END: 0x23,
  PAGEUP: 0x21,
  PAGEDOWN: 0x22,
});

export function normalizeShortcut(value) {
  const parts = (Array.isArray(value) ? value : String(value || "").split("+"))
    .map((part) =>
      String(part || "")
        .trim()
        .toUpperCase(),
    )
    .filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  const key = parts.at(-1);
  const mods = parts.slice(0, -1);
  if (!mods.every((part) => part === "CTRL" || part === "SHIFT" || part === "ALT")) return null;
  let vk = VK[key];
  if (vk === undefined && /^[A-Z0-9]$/.test(key)) vk = key.charCodeAt(0);
  if (vk === undefined) return null;
  return { label: [...mods, key].join("+"), vk, mods: mods.map((part) => part.toLowerCase()) };
}
