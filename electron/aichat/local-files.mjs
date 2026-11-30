/**
 * 内置 AI 对话 · @ 引用本机文件 / 文件夹
 *
 * 安全边界：
 *   - 只有用户在本机对话框里明确选中的路径才会被读取，渲染层不能凭空给路径；
 *   - 每个被选中的路径都进入本模块的内存白名单（commit 时登记），读取时再校验一次；
 *   - 文本按字节上限截断、二进制（含 NUL）直接拒绝，文件夹只列一层目录项；
 *   - 所有 handler 走 uiHandler（assertTrustedSender），Web 演示页无桥接即可自然降级。
 *
 * 设计成独立模块：main.mjs 只剩一行注入 dialog，行数契约不受影响。
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";

export const MAX_TEXT_BYTES = 96 * 1024;
export const MAX_DIR_ENTRIES = 120;
export const MAX_REFS = 8;

/** 最近使用的文件夹（只存 metadata，不存内容），落盘便于重启后可继续引用 */
function createRecents({ userDataDir, log }) {
  const file = join(userDataDir(), "aichat", "local-refs.json");
  let items = [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(parsed?.items))
      items = parsed.items
        .filter((x) => x && typeof x.path === "string" && existsSync(x.path))
        .slice(0, 12);
  } catch {
    /* 首次运行没有文件 */
  }

  function save() {
    try {
      mkdirSync(join(userDataDir(), "aichat"), { recursive: true });
      writeFileSync(file, JSON.stringify({ items }, null, 2), { mode: 0o600 });
    } catch (e) {
      log("[aichat] 本地引用列表保存失败：" + (e?.message || e));
    }
  }

  function add(entry) {
    items = [entry, ...items.filter((x) => x.path !== entry.path)].slice(0, 12);
    save();
  }

  function remove(path) {
    items = items.filter((x) => x.path !== path);
    save();
  }

  return {
    list: () => items.slice(),
    add,
    remove,
  };
}

/**
 * @param {object} deps
 * @param {object} deps.registerUiHandler  已包好可信来源校验的 handler 注册器
 * @param {object} deps.dialog             Electron dialog
 * @param {Function} deps.getWin           取当前 BrowserWindow
 * @param {Function} deps.userDataDir      userData 路径 getter
 * @param {Function} deps.log              日志
 */
export function registerLocalFiles({
  registerUiHandler,
  dialog,
  getWin,
  userDataDir,
  log = () => {},
} = {}) {
  if (!registerUiHandler || !dialog || !getWin || !userDataDir)
    throw new Error("aichat/local-files: 缺少依赖");
  const recents = createRecents({ userDataDir, log });
  /** 本进程内已由用户亲手选中的路径白名单（绝对路径） */
  const picked = new Set();

  function describe(path) {
    const abs = resolve(path);
    if (!existsSync(abs)) return null;
    const st = statSync(abs);
    return {
      kind: st.isDirectory() ? "folder" : "file",
      name: basename(abs),
      path: abs,
    };
  }

  function remember(entries) {
    for (const e of entries) {
      picked.add(e.path);
      if (e.kind === "folder") recents.add(e);
    }
  }

  registerUiHandler("aichat:local-list", async () => ({
    ok: true,
    items: recents.list(),
    maxRefs: MAX_REFS,
  }));

  registerUiHandler("aichat:local-pick", async ({ kind } = {}) => {
    const isFolder = kind === "folder";
    const res = await dialog.showOpenDialog(getWin() || undefined, {
      title: isFolder ? "选择要引用的本地文件夹" : "选择要引用的本地文件",
      properties: isFolder ? ["openDirectory"] : ["openFile", "multiSelections"],
    });
    if (res.canceled || !Array.isArray(res.filePaths))
      return { ok: true, canceled: true, items: [] };
    const entries = res.filePaths.map(describe).filter(Boolean).slice(0, MAX_REFS);
    remember(entries);
    return { ok: true, canceled: false, items: entries };
  });

  registerUiHandler("aichat:local-remove", async ({ path } = {}) => {
    const abs = typeof path === "string" ? resolve(path) : "";
    recents.remove(abs);
    picked.delete(abs);
    return { ok: true, items: recents.list() };
  });

  /** 读取引用内容：文本截断，文件夹只列一层；未经过选择对话框的路径一律拒绝 */
  registerUiHandler("aichat:local-read", async ({ path } = {}) => {
    const abs = typeof path === "string" ? resolve(path) : "";
    if (!abs || !picked.has(abs))
      return { ok: false, error: "该路径不在本次引用白名单内，请重新选择" };
    const info = describe(abs);
    if (!info) return { ok: false, error: "路径已不存在" };
    if (info.kind === "folder") {
      let entries = [];
      try {
        entries = readdirSync(abs, { withFileTypes: true })
          .map((d) => (d.isDirectory() ? d.name + sep : d.name))
          .slice(0, MAX_DIR_ENTRIES);
      } catch (e) {
        return { ok: false, error: "读取目录失败：" + (e?.message || e) };
      }
      return { ok: true, ...info, entries, truncated: entries.length >= MAX_DIR_ENTRIES };
    }
    try {
      const st = statSync(abs);
      if (st.size > MAX_TEXT_BYTES)
        return { ok: false, error: "文件超过 96 KB，为保证对话可用只引用较小的文本文件" };
      const buf = readFileSync(abs);
      if (buf.includes(0)) return { ok: false, error: "看起来是二进制文件，不引用其内容" };
      return {
        ok: true,
        ...info,
        text: buf.toString("utf8"),
        truncated: st.size === MAX_TEXT_BYTES,
      };
    } catch (e) {
      return { ok: false, error: "读取文件失败：" + (e?.message || e) };
    }
  });

  /**
   * P2 本机软件命令的 @ 引用解析：只认用户亲手选过、本次会话仍在白名单里的路径。
   * token 可以是绝对路径，也可以是选中项的文件名（唯一匹配才放行），避免模型猜路径。
   */
  function resolveRef(token) {
    const t = String(token || "").trim();
    if (!t) return null;
    const abs = resolve(t);
    if (picked.has(abs)) return abs;
    const matches = [...picked].filter((p) => basename(p) === t || p === t);
    return matches.length === 1 ? matches[0] : null;
  }

  return {
    recents,
    resolveRef,
    /** 供测试注入白名单；生产路径只能来自 local-pick */
    allowForTest: (path) => picked.add(resolve(path)),
  };
}
