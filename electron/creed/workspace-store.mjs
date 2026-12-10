/**
 * 第一层硬闸 · 工作空间服务（C2）
 *
 * 把「正式目录只留唯一可用件、坏稿立刻挪走且不删除」从提示词变成代码事实：
 *   - 目录固定拆成 可用/ 与 旧稿-不要用/，路径由主进程注入，渲染层不能指定；
 *   - 命名固定为 <主题>-可用<扩展名>，同主题最多一份可用件；
 *   - 覆盖或隔离都用 rename，不做 unlink —— 旧稿永远可找回；
 *   - 任何异常 fail-closed，返回 {ok:false}，不把半成品写进正式目录。
 *
 * 零 Electron / 网络依赖：所有文件操作由 fs 注入，默认 node:fs。
 * 不接触密钥、端点、正文以外的任何数据；写出的内容由调用方决定且长度受限。
 */
import {
  mkdirSync as nodeMkdirSync,
  writeFileSync as nodeWriteFileSync,
  renameSync as nodeRenameSync,
  existsSync as nodeExistsSync,
  readdirSync as nodeReaddirSync,
} from "node:fs";
import { join } from "node:path";

export const USABLE_DIR = "可用";
export const QUARANTINE_DIR = "旧稿-不要用";

const MAX_TOPIC = 80;
const MAX_NAME = 120;
const MAX_CONTENT = 4 * 1024 * 1024;
const ALLOWED_EXT = Object.freeze([".md", ".txt", ".json", ".html"]);

/** 主题白名单收敛：去路径分隔符与 Windows 非法字符，空值回退，长度受控。 */
export function safeTopic(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/[\\/:*?"<>|\r\n\t]/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_TOPIC);
  return cleaned || "未命名";
}

/** 规范命名：<主题>-可用<扩展名>。扩展名不在白名单时回退 .md。 */
export function usableName(topic, ext = ".md") {
  const raw = String(ext ?? "").toLowerCase();
  const suffix = ALLOWED_EXT.includes(raw) ? raw : ".md";
  return (safeTopic(topic) + "-可用" + suffix).slice(0, MAX_NAME);
}

/** 只接受简单文件名，拒绝任何路径穿越；不合法返回空串。 */
function safeFileName(raw) {
  const name = String(raw ?? "").trim();
  if (!name || name.includes("/") || name.includes("\\") || name === ".." || name.includes(".."))
    return "";
  return name.replace(/[<>:"|?*\r\n\t]/g, "-").slice(0, MAX_NAME);
}

function stamp(clock, seq) {
  const t = Number(clock()) || Date.now();
  const iso = new Date(t).toISOString().replace(/[:.]/g, "-");
  return iso + "-" + String(seq).padStart(2, "0");
}

/**
 * @param {object} deps
 * @param {string} deps.dir  报告/产物根目录，必须由主进程注入
 * @param {object} [deps.fs] 注入的 fs（mkdirSync/writeFileSync/renameSync/existsSync/readdirSync）
 * @param {Function} [deps.now] 注入的时钟
 */
export function createWorkspaceStore({ dir, fs = null, now = null } = {}) {
  if (!dir) throw new Error("creed/workspace-store: 缺少 dir");
  const fsm = fs || {
    mkdirSync: nodeMkdirSync,
    writeFileSync: nodeWriteFileSync,
    renameSync: nodeRenameSync,
    existsSync: nodeExistsSync,
    readdirSync: nodeReaddirSync,
  };
  const clock = typeof now === "function" ? now : () => Date.now();
  const usableDir = join(dir, USABLE_DIR);
  const quarantineDir = join(dir, QUARANTINE_DIR);

  function ensure() {
    fsm.mkdirSync(usableDir, { recursive: true });
    fsm.mkdirSync(quarantineDir, { recursive: true });
  }

  function list(folder) {
    try {
      return fsm.readdirSync(folder).filter((x) => typeof x === "string");
    } catch {
      return [];
    }
  }

  function listUsable() {
    return list(usableDir);
  }

  function listQuarantine() {
    return list(quarantineDir);
  }

  function topicFiles(topic) {
    const prefix = safeTopic(topic) + "-可用";
    return listUsable().filter((name) => name.startsWith(prefix));
  }

  /** 同主题唯一性检查：多于一份就是违规，交给终检标 pending，绝不自动删除。 */
  function assertSingle(topic) {
    const files = topicFiles(topic);
    return {
      ok: files.length <= 1,
      count: files.length,
      files,
      code: files.length > 1 ? "MULTIPLE_USABLE" : null,
    };
  }

  function moveOut(names) {
    ensure();
    const moved = [];
    let seq = 0;
    for (const name of names) {
      const safe = safeFileName(name);
      if (!safe) continue;
      const from = join(usableDir, safe);
      let exists = false;
      try {
        exists = !!fsm.existsSync(from);
      } catch {
        exists = false;
      }
      if (!exists) continue;
      const target = join(quarantineDir, safe + "-" + stamp(clock, seq++));
      try {
        fsm.renameSync(from, target);
        moved.push({ from, to: target });
      } catch {
        // 单件隔离失败不阻断其余；调用方看到 moved 少于预期即可判 pending
      }
    }
    return moved;
  }

  /**
   * 写入唯一可用件：先把同主题旧件全部 rename 到隔离目录，再写新件。
   * 任一步失败返回 ok:false，已有可用件不会被删除。
   */
  function commit({ topic, content, ext = ".md" } = {}) {
    try {
      ensure();
      const name = usableName(topic, ext);
      const prefix = safeTopic(topic) + "-可用";
      const stale = topicFiles(topic).filter((x) => x !== name);
      const replaced = listUsable().includes(name) ? [name] : [];
      const quarantined = moveOut([...stale, ...replaced]);
      const target = join(usableDir, name);
      fsm.writeFileSync(target, String(content ?? "").slice(0, MAX_CONTENT), "utf8");
      return {
        ok: true,
        topic: safeTopic(topic),
        name,
        path: target,
        quarantined,
        // 有旧件没成功挪走时，正式目录可能仍有多份，交给终检拦住。
        clean: quarantined.length === stale.length + replaced.length,
      };
    } catch (e) {
      return {
        ok: false,
        code: "WORKSPACE_WRITE_FAILED",
        error: String(e?.message || e).slice(0, 200),
      };
    }
  }

  /** 把不可用成果挪进隔离目录（幂等）；不传 name 时隔离该主题全部可用件。 */
  function quarantine({ topic, name } = {}) {
    try {
      const names = name ? [name] : topicFiles(topic);
      const moved = moveOut(names);
      return { ok: true, topic: safeTopic(topic), quarantined: moved };
    } catch (e) {
      return {
        ok: false,
        code: "WORKSPACE_QUARANTINE_FAILED",
        error: String(e?.message || e).slice(0, 200),
      };
    }
  }

  return {
    dir,
    usableDir,
    quarantineDir,
    ensure,
    listUsable,
    listQuarantine,
    assertSingle,
    commit,
    quarantine,
  };
}
