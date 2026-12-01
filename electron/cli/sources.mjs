/**
 * CLI-Anything · 统一工具来源层（P1）
 *
 * 把「browser 语义命令 / 本机软件清单 / 插件命令包 / 外部 MCP 工具」统一成
 * 一份可枚举的命令来源。executor 只认这里提供的三个接口：
 *   has(id)     该来源 id 是否可用（含别名）
 *   list()      给 cli_help 的紧凑 app 数组
 *   resolve(id) { app, kind } —— app 形如 { id, label, commands }
 *
 * P1 只包装既有 registry，不新增任何命令；P2 插件、P3 MCP 通过构造参数注入。
 * 纯模块：不 import electron，可被 Node 直接导入自检。
 */
import { appById as registryAppById } from "./registry.mjs";

export const SOURCE_KINDS = Object.freeze({
  BROWSER: "browser",
  LOCAL: "local",
  PLUGIN: "plugin",
  MCP: "mcp",
  BUNDLED: "bundled",
  // S5-4：学术能力归入独立 kind，默认只读并为外部来源；统一回滚总闸可一键关闭。
  // 注意 scholar 动作经 agent 桥执行（不是 CLI runner），此处仅用于来源枚举与安全分级。
  SCHOLAR: "scholar",
});

/**
 * @param {object} deps
 * @param {object} [deps.registry] createRegistry 的实例（has/list/appById）
 * @param {object} [deps.plugins]  插件来源（has/list/appById），P2 注入
 * @param {object} [deps.mcp]      MCP 外部工具来源，P3 注入
 * @param {object} [deps.bundled]  内置插件来源，随应用发布、与 browser/local 同属可信本地态
 * @param {object} [deps.security] P5 安全总闸（isAllowed(kind)），不传时外部来源照常可见
 */
export function createSources({
  registry = null,
  plugins = null,
  mcp = null,
  bundled = null,
  security = null,
} = {}) {
  // P5：回滚总闸按 kind 过滤外部来源；未传 security 时不改变任何既有行为。
  // 必须在【每次调用】时判断，因为回滚/恢复是运行时切换，构造期快照会失效。
  const allowed =
    security && typeof security.isAllowed === "function"
      ? (kind) => security.isAllowed(kind)
      : () => true;
  const pairs = [
    [plugins, SOURCE_KINDS.PLUGIN],
    [mcp, SOURCE_KINDS.MCP],
  ].filter(([s]) => s);
  const activeExtras = () => pairs.filter(([, kind]) => allowed(kind));

  function has(id) {
    const key = String(id || "").toLowerCase();
    if (key === "browser") return true;
    if (registry && registry.has(key)) return true;
    // bundled 与 browser/local 同属可信本地态：不受 P5 外部来源回滚影响。
    if (bundled && typeof bundled.has === "function" && bundled.has(key)) return true;
    return activeExtras().some(([s]) => typeof s.has === "function" && s.has(key));
  }

  function list() {
    const out = [];
    if (registry && typeof registry.list === "function") out.push(...registry.list());
    if (bundled && typeof bundled.list === "function") out.push(...bundled.list());
    for (const [s] of activeExtras()) if (typeof s.list === "function") out.push(...s.list());
    return out;
  }

  /** 解析来源：插件/MCP 优先（其 id 不与内置冲突），再回落本机清单 */
  function resolve(id) {
    const key = String(id || "").toLowerCase();
    if (!key) return null;
    if (key === "browser") return { app: registryAppById("browser"), kind: SOURCE_KINDS.BROWSER };
    if (bundled && typeof bundled.appById === "function") {
      const app = bundled.appById(key);
      if (app) return { app, kind: SOURCE_KINDS.BUNDLED };
    }
    for (const [source, kind] of activeExtras()) {
      if (typeof source.appById !== "function") continue;
      const app = source.appById(key);
      if (app) return { app, kind };
    }
    if (registry && typeof registry.appById === "function") {
      const app = registry.appById(key);
      if (app) return { app, kind: SOURCE_KINDS.LOCAL };
    }
    const app = registryAppById(key);
    return app ? { app, kind: SOURCE_KINDS.LOCAL } : null;
  }

  function snapshot() {
    return {
      installed:
        registry && typeof registry.installedIds === "function"
          ? registry.installedIds()
          : ["browser"],
      bundled: bundled && typeof bundled.snapshot === "function" ? bundled.snapshot() : null,
      sources: activeExtras()
        .map(([s]) => (s.snapshot ? s.snapshot() : null))
        .filter(Boolean),
    };
  }

  return { has, list, resolve, snapshot, kinds: SOURCE_KINDS };
}
