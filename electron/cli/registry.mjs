/**
 * CLI-Anything · 本机软件清单（P2）
 *
 * 只有清单内、且在本机探测到的软件才会暴露给工作模式；不自动安装任何软件。
 * 探测走注入的 probe（生产由 wire 用 execFile / where 实现，自检传假实现），
 * 结果带 TTL 缓存，避免每轮工具循环都去 spawn 一遍 --version。
 *
 * 纯模块：不 import electron，可被 Node 直接导入自检。
 */

/** 内置 browser 永远可用；其余都是「探测到才暴露」的可选 app。 */
export const SOFTWARE = Object.freeze([
  {
    id: "browser",
    label: "浏览器",
    builtin: true,
    commands: null, // 浏览器命令走已有的 runAction 语义层，不在这里展开
  },
  {
    id: "notepad",
    label: "记事本",
    probe: { kind: "where", target: "notepad.exe" },
    commands: {
      version: { mutating: false, label: "查看记事本是否可用" },
      open: { mutating: true, label: "用记事本打开本机文件", refArg: true },
    },
  },
  {
    id: "libreoffice",
    label: "LibreOffice",
    probe: { kind: "version", cmd: "soffice", args: ["--version"] },
    aliases: ["soffice"],
    commands: {
      version: { mutating: false, label: "查看 LibreOffice 版本" },
      convert: { mutating: true, label: "转换本机文档格式", refArg: true, flags: ["--to"] },
    },
  },
  {
    id: "blender",
    label: "Blender",
    probe: { kind: "version", cmd: "blender", args: ["--version"] },
    optional: true,
    commands: {
      version: { mutating: false, label: "查看 Blender 版本" },
    },
  },
  {
    id: "gimp",
    label: "GIMP",
    probe: { kind: "version", cmd: "gimp", args: ["--version"] },
    optional: true,
    commands: {
      version: { mutating: false, label: "查看 GIMP 版本" },
    },
  },
  {
    // P3 受控只读命令：PowerShell 只承载固定只读脚本，不开放任意命令。
    // 三条全部 mutating:false（只读直跑，不进确认闸）；无写/安装/系统级命令。
    id: "shell",
    label: "本机只读信息",
    probe: { kind: "where", target: "powershell.exe" },
    commands: {
      version: { mutating: false, label: "查看 PowerShell 版本（只读）" },
      info: { mutating: false, label: "查看系统信息（只读）" },
      list: { mutating: false, label: "列出所选目录下的文件名（只读）", refArg: true },
    },
  },
]);

const BY_ID = new Map(SOFTWARE.map((s) => [s.id, s]));
for (const s of SOFTWARE) {
  for (const a of s.aliases || []) BY_ID.set(a, s);
}

export function appById(id) {
  return BY_ID.get(String(id || "").toLowerCase()) || null;
}

/** 给模型看的紧凑 app 签名：只列 id + 命令名，体积可控 */
export function appSignatures(apps) {
  return apps
    .map((a) => ({ id: a.id, cmds: Object.keys(a.commands || {}).join(" ") }))
    .filter((x) => x.cmds);
}

/**
 * @param {object} deps
 * @param {Function} deps.probe  async ({kind,cmd,args,target}) => boolean
 * @param {number}   deps.ttlMs  缓存有效期，默认 10 分钟
 * @param {Function} deps.now
 */
export function createRegistry({ probe, ttlMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  if (typeof probe !== "function") throw new Error("registry 需要 probe 探测函数");
  let cache = null; // { at, installed: Set<id> }
  let probing = null;

  function installedIds() {
    const set = new Set(["browser"]); // 内置永远在
    if (cache) for (const id of cache.installed) set.add(id);
    return [...set];
  }

  function list() {
    const ids = installedIds();
    const out = [];
    for (const id of ids) {
      const app = BY_ID.get(id);
      if (app && app.commands) out.push(app);
    }
    return out;
  }

  function has(id) {
    const app = appById(id); // 解析别名（soffice → libreoffice）
    return !!app && installedIds().includes(app.id);
  }

  /** 后台探测；并发调用合并为一次，失败只保留已确认的内置项 */
  async function refresh(force = false) {
    if (!force && cache && now() - cache.at < ttlMs) return list();
    if (probing) return probing;
    probing = (async () => {
      const found = new Set();
      const candidates = SOFTWARE.filter((s) => !s.builtin && s.probe);
      const results = await Promise.all(
        candidates.map(async (s) => {
          try {
            return (await probe(s.probe)) ? s.id : null;
          } catch {
            return null;
          }
        }),
      );
      for (const id of results) if (id) found.add(id);
      cache = { at: now(), installed: found };
      probing = null;
      return list();
    })();
    return probing;
  }

  function snapshot() {
    return {
      installed: installedIds(),
      probedAt: cache ? cache.at : null,
      stale: !cache || now() - cache.at >= ttlMs,
    };
  }

  return { list, has, refresh, snapshot, signatures: () => appSignatures(list()) };
}
