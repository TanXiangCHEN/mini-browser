/**
 * CLI-Anything · 本机沙箱目录治理（P1 安全加固）
 *
 * 解决两件事：
 *   1. 转换类命令的输出不再写系统临时目录，统一落到 userData/cli-sandbox/<来源>/<时间>-<id>；
 *   2. 带保留期清理，避免长期运行后残留文件堆积。
 *
 * 安全边界：清理只作用于 root 下的两级目录；名字做白名单校验，并二次确认
 * 解析后的绝对路径仍在 root 之内，不接受来自模型或外部工具的目录名。
 *
 * 纯模块：fs / 时间由参数注入，可被 Node 直接自检，不 import electron。
 */
import { mkdirSync, readdirSync, statSync, rmSync, existsSync } from "node:fs";
import { resolve, join, sep } from "node:path";

const SAFE_SEGMENT = /^[a-z0-9_-]{1,64}$/i;
const DEFAULT_KEEP_MS = 24 * 60 * 60 * 1000;

function cleanSegment(raw, fallback) {
  const s = String(raw ?? "")
    .replace(/[^a-z0-9_-]/gi, "_")
    .slice(0, 32);
  return s || fallback;
}

/**
 * @param {object} deps
 * @param {string} deps.root 沙箱根目录（userData/cli-sandbox）
 * @param {number} [deps.keepMs] 保留期，默认 24 小时
 * @param {Function} [deps.log]
 */
export function createSandbox({
  root,
  keepMs = DEFAULT_KEEP_MS,
  log,
  now = () => Date.now(),
  fs = { mkdirSync, readdirSync, statSync, rmSync, existsSync },
} = {}) {
  if (!root) throw new Error("sandbox 需要 root");
  const logger = typeof log === "function" ? log : () => {};
  const base = resolve(root);
  const inside = (p) => {
    const r = resolve(p);
    return r === base || r.startsWith(base + sep);
  };

  function make(source = "local", id = "cmd") {
    const kind = cleanSegment(source, "local");
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
    const name = stamp + "-" + cleanSegment(id, "cmd");
    const dir = join(base, kind, name);
    if (!inside(dir)) throw new Error("沙箱路径越界");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function list() {
    const out = [];
    try {
      if (!fs.existsSync(base)) return out;
      for (const kind of fs.readdirSync(base)) {
        if (!SAFE_SEGMENT.test(kind)) continue;
        const kindDir = join(base, kind);
        for (const name of fs.readdirSync(kindDir)) {
          if (!SAFE_SEGMENT.test(name)) continue;
          const dir = join(kindDir, name);
          if (!inside(dir)) continue;
          try {
            const st = fs.statSync(dir);
            if (!st.isDirectory()) continue;
            out.push({ source: kind, name, path: dir, mtimeMs: st.mtimeMs });
          } catch {
            /* 目录被外部清理时跳过 */
          }
        }
      }
    } catch (e) {
      logger("[cli-sandbox] 列举失败：" + String(e?.message || e));
    }
    return out;
  }

  /** 清理过期目录；maxAgeMs 可显式覆盖保留期，自检可传 0 全清。 */
  function cleanup(maxAgeMs = keepMs) {
    const cutoff = now() - Math.max(0, Number(maxAgeMs) || 0);
    let removed = 0;
    let failed = 0;
    for (const entry of list()) {
      if (entry.mtimeMs >= cutoff) continue;
      if (!inside(entry.path)) continue;
      try {
        fs.rmSync(entry.path, { recursive: true, force: true });
        removed += 1;
      } catch (e) {
        failed += 1;
        logger("[cli-sandbox] 清理失败：" + String(e?.message || e));
      }
    }
    return { ok: true, removed, failed };
  }

  function state() {
    return { root: base, keepMs, dirs: list().length };
  }

  return { root: base, make, list, cleanup, state };
}
