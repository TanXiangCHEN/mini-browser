/**
 * 依赖镜像缓存（U7-② · 只读依赖镜像 / 硬链接 / 增量同步）
 *
 * 背景：隔离沙箱首次运行 npm 时，会把整个 npm 运行时目录逐文件复制进
 * dependenciesRoot，包含数千个小文件，耗时数秒；而该运行时实际上是只读的。
 *
 * 本模块把「镜像准备」收敛成纯逻辑、可注入 fs 的组件，做两件事：
 *   1. 硬链接优先：同盘时以 linkSync 建硬链接（近乎瞬时、不占额外空间），
 *      跨盘 / 不支持时回退 copyFileSync；符号链接按其指向重建。
 *   2. 增量复用：用一份版本清单（关键锚点文件的 size+mtime）判断镜像是否仍
 *      新鲜；未变化时完全跳过重建，避免每次运行重复复制。
 *
 * 不 import electron、不硬依赖具体 fs 实现（可注入），可被纯 Node 自检直接验证。
 * 宿主把 readRoots 复制进 AppContainer profile 的那一段在原生 exe 内；
 * 本模块负责让「进入 readRoots 之前的依赖镜像」不再成为秒级瓶颈。
 */
import * as nodeFs from "node:fs";
import { join } from "node:path";

export const MIRROR_VERSION = 2;
export const MANIFEST_NAME = ".mbx-mirror.json";

/** 可回退到字节复制的硬链接错误码（跨设备 / 权限 / 不支持 / 超额链接）。 */
const LINK_FALLBACK_CODES = new Set([
  "EXDEV",
  "EPERM",
  "EACCES",
  "EMLINK",
  "ENOSYS",
  "ENOTSUP",
  "EOPNOTSUPP",
  "EINVAL",
]);

function clone(value) {
  return value ? JSON.parse(JSON.stringify(value)) : value;
}

/**
 * 计算源目录的轻量指纹：只取锚点文件的 size + mtimeMs，不读文件内容。
 * 默认锚点覆盖 npm 版本升级（package.json）与入口替换（bin/npm-cli.js）。
 * @returns {{version:number, anchors:Array<{path:string,size:number,mtimeMs:number}>}|null}
 */
export function fingerprintSource({
  source,
  anchors = ["package.json", "bin/npm-cli.js"],
  fs = nodeFs,
} = {}) {
  if (!source) return null;
  const result = { version: MIRROR_VERSION, anchors: [] };
  for (const rel of anchors) {
    const file = join(source, rel);
    try {
      const st = fs.statSync(file);
      result.anchors.push({ path: rel, size: st.size, mtimeMs: Math.trunc(st.mtimeMs || 0) });
    } catch {
      // 关键锚点缺失 → 指纹不可校验，调用方应强制重建。
      return null;
    }
  }
  return result.anchors.length ? result : null;
}

function readManifest(manifestPath, fs) {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function sameFingerprint(a, b) {
  if (!a || !b || a.version !== b.version) return false;
  const aa = Array.isArray(a.anchors) ? a.anchors : [];
  const ba = Array.isArray(b.anchors) ? b.anchors : [];
  if (aa.length !== ba.length) return false;
  for (let i = 0; i < aa.length; i += 1) {
    if (aa[i].path !== ba[i].path || aa[i].size !== ba[i].size || aa[i].mtimeMs !== ba[i].mtimeMs) {
      return false;
    }
  }
  return true;
}

/**
 * 硬链接优先地把整棵目录树落到目标位置；不支持时逐文件回退字节复制。
 * 符号链接按其指向重建，避免把链接目标内容固化进镜像。
 * @returns {{files:number, linked:number, copied:number, links:number}}
 */
export function mirrorTree({ source, destination, fs = nodeFs } = {}) {
  if (!source || !destination) throw new Error("mirrorTree 需要 source 与 destination");
  const stats = { files: 0, linked: 0, copied: 0, links: 0 };
  const walk = (fromDir, toDir) => {
    fs.mkdirSync(toDir, { recursive: true });
    for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
      const from = join(fromDir, entry.name);
      const to = join(toDir, entry.name);
      if (entry.isDirectory()) {
        walk(from, to);
      } else if (entry.isSymbolicLink && entry.isSymbolicLink()) {
        try {
          fs.symlinkSync(fs.readlinkSync(from), to);
          stats.links += 1;
        } catch {
          /* 目标已存在等同完成；其余异常向上抛，由调用方清理临时目录 */
        }
      } else if (entry.isFile()) {
        stats.files += 1;
        let linked = false;
        try {
          fs.linkSync(from, to);
          linked = true;
        } catch (error) {
          if (!LINK_FALLBACK_CODES.has(String(error?.code || ""))) throw error;
        }
        if (linked) stats.linked += 1;
        else {
          fs.copyFileSync(from, to);
          stats.copied += 1;
        }
      }
    }
  };
  walk(source, destination);
  return stats;
}

/**
 * 创建依赖镜像管理器。
 *
 * ensure() 语义：
 *   - 清单 + 锚点文件都在且指纹一致 → 复用（reused=true），零复制；
 *   - 否则在 target 兄弟临时目录重建，写清单后原子 rename 到位；
 *   - 指纹变化导致陈旧镜像时，先把旧镜像改名备份再安装新镜像，失败回滚；
 *   - 并发下另一进程若已写好指纹一致的新镜像 → 接受其结果，绝不沿用陈旧镜像。
 *
 * @returns {{ensure:Function, fingerprint:Function, mirrorTree:Function}}
 */
export function createDependencyMirror({
  fs = nodeFs,
  randomId = () => Math.random().toString(16).slice(2),
  log = () => {},
} = {}) {
  function fingerprint(source) {
    return fingerprintSource({ source, fs });
  }

  function ensure({ source, target, entry } = {}) {
    if (!source || !target) {
      return { ok: false, code: "BAD_MIRROR_ARGS", error: "依赖镜像缺少 source/target" };
    }
    const entryFile = entry || "bin/npm-cli.js";
    const cli = join(target, entryFile);
    const manifestPath = join(target, MANIFEST_NAME);
    const current = fingerprint(source);

    const manifest = readManifest(manifestPath, fs);
    if (current && sameFingerprint(manifest?.fingerprint, current) && fs.existsSync(cli)) {
      return { ok: true, reused: true, cli, target, fingerprint: current };
    }

    const suffix = String(randomId()).slice(0, 16);
    const temp = target + ".tmp-" + suffix;
    const backup = target + ".old-" + suffix;
    let backupActive = false;
    let installed = false;
    try {
      const stats = mirrorTree({ source, destination: temp, fs });
      fs.writeFileSync(
        join(temp, MANIFEST_NAME),
        JSON.stringify({ fingerprint: current, builtAt: Date.now() }),
        "utf8",
      );

      if (fs.existsSync(target)) {
        fs.renameSync(target, backup);
        backupActive = true;
      }
      fs.renameSync(temp, target);
      installed = true;
      if (backupActive) {
        try {
          fs.rmSync(backup, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
        backupActive = false;
      }
      return { ok: true, reused: false, cli, target, fingerprint: current, stats: clone(stats) };
    } catch (error) {
      // 并发：另一进程已写好新镜像；仅当指纹一致才接受，绝不沿用陈旧镜像。
      const raced = readManifest(manifestPath, fs);
      if (
        !installed &&
        fs.existsSync(cli) &&
        current &&
        sameFingerprint(raced?.fingerprint, current)
      ) {
        if (backupActive) {
          try {
            fs.rmSync(backup, { recursive: true, force: true });
          } catch {
            /* best effort */
          }
        }
        return { ok: true, reused: true, cli, target, fingerprint: current };
      }
      // 回滚：新镜像未安装且旧备份仍在 → 放回旧镜像，保证运行时不中断。
      if (!installed && backupActive && !fs.existsSync(target)) {
        try {
          fs.renameSync(backup, target);
        } catch {
          /* best effort：保留备份供人工恢复 */
        }
      }
      log("依赖镜像重建失败：" + String(error?.message || error));
      return {
        ok: false,
        code: "MIRROR_STAGE_FAILED",
        error: String(error?.message || error).slice(0, 200),
      };
    } finally {
      try {
        if (fs.existsSync(temp)) fs.rmSync(temp, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }

  return { ensure, fingerprint, mirrorTree };
}
