/**
 * 工作模式 V2 · Windows 路径策略
 *
 * 不把字符串前缀判断当安全边界：目标存在时走 realpath；目标尚不存在时，
 * 先找到最近存在的父目录做 realpath，再把缺失段拼回去。这样 Junction、
 * 符号链接和大小写差异都会在工作区边界判断前被消解。
 */
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const MAX_PARENT_WALK = 64;

function fail(code, error) {
  return { ok: false, code, error };
}

function pathApi(platform) {
  return platform === "win32" ? nodePath.win32 : nodePath.posix;
}

function comparable(value, platform) {
  return platform === "win32" ? value.toLowerCase() : value;
}

function inside(root, target, platform) {
  const p = pathApi(platform);
  const rel = p.relative(comparable(root, platform), comparable(target, platform));
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + p.sep) && !p.isAbsolute(rel));
}

function unsafeSegments(value, platform) {
  if (/[\u0000-\u001f]/.test(value)) return true;
  let stripped = String(value || "");
  if (platform === "win32") stripped = stripped.replace(/^[a-zA-Z]:[\\/]?/, "");
  const parts = stripped.split(/[\\/]+/).filter(Boolean);
  return parts.some((part) => {
    if (part === "." || part === "..") return false;
    return /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part) || RESERVED.test(part);
  });
}

function normalizeProtectedRoots(root, roots, deps, p, platform) {
  const out = [];
  for (const raw of Array.isArray(roots) ? roots : []) {
    const target = p.resolve(root, String(raw || ""));
    if (!deps.existsSync(target)) continue;
    try {
      out.push(deps.realpathSync(target));
    } catch {
      /* 不可解析的受保护根不能扩大权限，直接跳过 */
    }
  }
  return out;
}

export function createPathPolicy({
  root,
  protectedRoots = [],
  fs = nodeFs,
  platform = process.platform,
} = {}) {
  const p = pathApi(platform);
  const rawRoot = String(root || "").trim();
  if (!rawRoot || !p.isAbsolute(rawRoot)) throw new Error("path policy 需要绝对工作区");
  if (platform === "win32" && rawRoot.startsWith("\\\\")) {
    throw new Error("path policy 暂不接受 UNC 工作区");
  }
  if (!fs.existsSync(rawRoot)) throw new Error("工作区不存在");
  const realRoot = fs.realpathSync(rawRoot);
  const protectedList = normalizeProtectedRoots(realRoot, protectedRoots, fs, p, platform);

  function canonicalize(target, { mustExist = false } = {}) {
    const raw = String(target || "").trim();
    if (!raw) return fail("EMPTY_PATH", "路径为空");
    if (raw.includes("\0") || unsafeSegments(raw, platform)) {
      return fail("UNSAFE_PATH_SEGMENT", "路径含 Windows 非法段");
    }
    const resolved = p.resolve(realRoot, raw);
    const originalExists = fs.existsSync(resolved);
    if (mustExist && !originalExists) return fail("PATH_NOT_FOUND", "路径不存在");
    const missing = [];
    let cursor = resolved;
    for (let i = 0; i < MAX_PARENT_WALK && !fs.existsSync(cursor); i++) {
      const parent = p.dirname(cursor);
      if (parent === cursor) break;
      missing.unshift(p.basename(cursor));
      cursor = parent;
    }
    if (!fs.existsSync(cursor)) return fail("REALPATH_FAILED", "找不到可解析的父目录");
    let canonicalParent;
    try {
      canonicalParent = fs.realpathSync(cursor);
    } catch {
      return fail("REALPATH_FAILED", "路径无法规范化");
    }
    return {
      ok: true,
      path: p.resolve(canonicalParent, ...missing),
      existed: originalExists,
    };
  }

  function classify(target, mode = "read") {
    if (mode !== "read" && mode !== "write") {
      return fail("BAD_MODE", "路径模式必须是 read 或 write");
    }
    const canonical = canonicalize(target);
    if (!canonical.ok) return canonical;
    const canonicalTarget = canonical.path;

    for (const protectedRoot of protectedList) {
      if (inside(protectedRoot, canonicalTarget, platform)) {
        return { ok: true, path: canonicalTarget, scope: "protected" };
      }
    }

    if (!inside(realRoot, canonicalTarget, platform)) {
      return fail("PATH_OUTSIDE_WORKSPACE", "路径位于工作区之外");
    }

    if (mode === "write") {
      const rel = p.relative(realRoot, canonicalTarget);
      const first = rel.split(/[\\/]+/).filter(Boolean)[0];
      if (first === ".git") {
        return { ok: true, path: canonicalTarget, scope: "protected" };
      }
    }
    return { ok: true, path: canonicalTarget, scope: "inside" };
  }

  return {
    root: () => realRoot,
    canonicalize,
    classify,
    inside: (target) => {
      const result = canonicalize(target);
      return result.ok && inside(realRoot, result.path, platform);
    },
    snapshot: () => ({
      root: realRoot,
      protectedRoots: protectedList.slice(),
      platform,
    }),
  };
}
