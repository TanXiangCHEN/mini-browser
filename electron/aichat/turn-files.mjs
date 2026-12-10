/**
 * S10b · 轮次文件台账（对话回退时恢复文件副作用）
 *
 * 只记两类**受控**产物，不追踪外部程序在任意路径的写盘：
 *   - patch：apply_patch 确认后写入的 workspace 文件，用写入前的 .bak 覆盖恢复；
 *   - sandbox：CLI 命令在 userData/cli-sandbox 下创建的临时目录，整目录 rename 进隔离区。
 *
 * 安全不变量：
 *   - turnId 白名单；所有路径必须在注入的三个根之内，越界一律拒收；
 *   - 台账只存路径与备份文件名，不存文件内容；
 *   - 恢复按写入倒序执行；无论成功失败都清掉该轮台账，避免重复回退把旧内容盖回新文件；
 *   - 沙箱目录只 rename、不删除（与工作空间「旧稿-不要用」同纪律）；
 *   - 有界：轮次数与单轮条目数封顶，超出从最旧的轮次淘汰。
 *
 * 纯模块：文件 IO 全部由 fs 注入，可在 Node 下直接自检。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

export const MAX_TURNS = 200;
export const MAX_ITEMS_PER_TURN = 30;
const TURN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

const DEFAULT_FS = {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
};

function inside(base, target) {
  const root = String(base || "");
  const t = String(target || "");
  if (!root || !t || !isAbsolute(root) || !isAbsolute(t)) return false;
  const rel = relative(root, t);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

/**
 * @param deps.file             台账 JSON 路径（userData/aichat/turn-files.json）
 * @param deps.workspaceRoot    apply_patch 允许写入的根
 * @param deps.backupRoot       apply_patch 的 .bak 备份根
 * @param deps.sandboxRoot      CLI 沙箱根
 * @param deps.quarantineDir    沙箱目录回退后的隔离区
 */
export function createTurnFileStore({
  file,
  workspaceRoot,
  backupRoot,
  sandboxRoot,
  quarantineDir,
  fs = DEFAULT_FS,
  log = () => {},
  now = () => Date.now(),
} = {}) {
  if (!file || !workspaceRoot || !backupRoot || !sandboxRoot || !quarantineDir)
    throw new Error("turn-files 缺少必要的目录参数");
  const logger = typeof log === "function" ? log : () => {};

  function empty() {
    return { version: 1, turns: {} };
  }

  function load() {
    try {
      const raw = JSON.parse(String(fs.readFileSync(file, "utf8")));
      if (!raw || raw.version !== 1 || !raw.turns || typeof raw.turns !== "object") return empty();
      const turns = {};
      for (const [id, list] of Object.entries(raw.turns)) {
        if (!TURN_ID_RE.test(id) || !Array.isArray(list)) continue;
        turns[id] = list
          .filter((x) => x && (x.kind === "patch" || x.kind === "sandbox"))
          .slice(-MAX_ITEMS_PER_TURN)
          .map((x) =>
            x.kind === "patch"
              ? { kind: "patch", target: String(x.target || ""), backup: String(x.backup || "") }
              : { kind: "sandbox", path: String(x.path || "") },
          );
      }
      return { version: 1, turns };
    } catch {
      return empty();
    }
  }

  let data = load();

  function save() {
    try {
      fs.mkdirSync(dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data), "utf8");
    } catch (e) {
      logger("[turn-files] 台账写入失败：" + (e?.message || e));
    }
  }

  function cleanId(value) {
    const s = String(value || "");
    return TURN_ID_RE.test(s) ? s : "";
  }

  function prune() {
    const ids = Object.keys(data.turns);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_TURNS))) delete data.turns[id];
  }

  /** 记一条受控文件变更；同轮同路径去重，超额拒收。 */
  function record(turnId, change) {
    const id = cleanId(turnId);
    if (!id) return { ok: false, code: "BAD_TURN" };
    const kind = String(change?.kind || "");
    let item;
    if (kind === "patch") {
      const target = String(change.target || "");
      const backup = String(change.backup || "");
      if (!inside(workspaceRoot, target) || !inside(backupRoot, backup))
        return { ok: false, code: "ESCAPE_REJECTED" };
      item = { kind, target, backup };
    } else if (kind === "sandbox") {
      const path = String(change.path || "");
      if (!inside(sandboxRoot, path)) return { ok: false, code: "ESCAPE_REJECTED" };
      item = { kind, path };
    } else {
      return { ok: false, code: "BAD_KIND" };
    }
    const key = item.target || item.path;
    const list = data.turns[id] || (data.turns[id] = []);
    if (list.some((x) => (x.target || x.path) === key)) return { ok: false, code: "DUPLICATE" };
    if (list.length >= MAX_ITEMS_PER_TURN) return { ok: false, code: "LIMIT" };
    list.push(item);
    prune();
    save();
    return { ok: true, count: list.length };
  }

  function list(turnId) {
    const id = cleanId(turnId);
    return (data.turns[id] || []).map((x) => ({ ...x }));
  }

  /** 按倒序恢复该轮文件；无论结果如何都清空台账条目，杜绝重复回退。 */
  function rollback(turnId) {
    const id = cleanId(turnId);
    const items = data.turns[id] || [];
    const result = { ok: true, turnId: id, restored: [], skipped: [], errors: [] };
    for (const item of [...items].reverse()) {
      const path = item.target || item.path || "";
      try {
        if (item.kind === "patch") {
          if (!inside(workspaceRoot, item.target) || !inside(backupRoot, item.backup)) {
            result.skipped.push(path);
            continue;
          }
          if (!fs.existsSync(item.backup) || !fs.statSync(item.backup).isFile()) {
            result.skipped.push(path);
            continue;
          }
          const before = String(fs.readFileSync(item.backup, "utf8"));
          fs.writeFileSync(item.target, before, "utf8");
          result.restored.push(item.target);
        } else {
          if (!inside(sandboxRoot, item.path) || !fs.existsSync(item.path)) {
            result.skipped.push(path);
            continue;
          }
          fs.mkdirSync(quarantineDir, { recursive: true });
          const base = basename(item.path);
          const stamp = String(now());
          let dest = join(quarantineDir, id + "-" + base);
          if (fs.existsSync(dest)) dest = join(quarantineDir, id + "-" + stamp + "-" + base);
          fs.renameSync(item.path, dest); // 只隔离，不删除
          result.restored.push(dest);
        }
      } catch (e) {
        result.errors.push({ path, error: String(e?.message || e).slice(0, 160) });
      }
    }
    delete data.turns[id];
    save();
    result.ok = result.errors.length === 0 && items.length > 0;
    return result;
  }

  function drop(turnId) {
    const id = cleanId(turnId);
    if (!id || !data.turns[id]) return { ok: false };
    delete data.turns[id];
    save();
    return { ok: true };
  }

  return {
    record,
    list,
    rollback,
    drop,
    count: () => Object.keys(data.turns).length,
  };
}
