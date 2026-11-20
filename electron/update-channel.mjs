/**
 * 本机默认更新通道的路径约定（纯 Node，无 electron / npm 依赖）。
 *
 * 存在的意义：build #5~#8 曾出现「发布侧写 %LOCALAPPDATA%、运行时按
 * app.getPath("userData")（Windows = %APPDATA%/Roaming）读」的漂移，导致已装版
 * 「检查更新」永远报「更新源文件不存在」，而只校验写入侧的 update:check 依然全绿。
 * 把路径计算集中到这里，让构建期、运行时、自检三方共用同一份定义。
 *
 * 约定（按运行时优先级）：
 *   1) %APPDATA%/<app>/updates/latest.json      —— Electron userData 侧，主通道
 *   2) %LOCALAPPDATA%/<app>/updates/latest.json —— 历史兼容通道，旧版已装 app 仍读这里
 *
 * 发布侧写两侧；运行时优先读 userData 侧、缺失时回退兼容侧，因此新旧版本都能读到。
 * 非 Windows 没有 APPDATA/LOCALAPPDATA 时返回空数组，由调用方按原有逻辑降级。
 */
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export const CHANNEL_APP = "omnibox-queryparser";
export const CHANNEL_DIR = "updates";
export const CHANNEL_FILE = "latest.json";
/** 安装包稳定存放子目录：userData/updates/installers/<file>（不依赖源码目录） */
export const INSTALLERS_DIR = "installers";

/** 发布侧：需要写入 latest.json 的目录（去重、按优先级） */
export function publishDirs(env = process.env) {
  const roots = [env.APPDATA, env.LOCALAPPDATA].filter((v) => typeof v === "string" && v);
  const out = [];
  for (const root of roots) {
    const dir = join(root, CHANNEL_APP, CHANNEL_DIR);
    if (!out.includes(dir)) out.push(dir);
  }
  return out;
}

/** 运行时侧：defaultSourceUrl 的候选文件（userData 优先，再是全局本机通道） */
export function sourceCandidates(userDataDir, env = process.env) {
  const out = [];
  if (userDataDir) out.push(join(userDataDir, CHANNEL_DIR, CHANNEL_FILE));
  for (const dir of publishDirs(env)) {
    const file = join(dir, CHANNEL_FILE);
    if (!out.includes(file)) out.push(file);
  }
  return out;
}

/** 返回第一个真实存在的候选；全部不存在时返回第一个，便于给出清晰的错误路径 */
export function pickExisting(candidates, fileExists) {
  return candidates.find((p) => p && fileExists(p)) || candidates[0] || "";
}

/**
 * 安装包稳定存放目录（每个更新通道目录下各一份 installers/）：
 *   %APPDATA%/<app>/updates/installers    —— userData 主通道
 *   %LOCALAPPDATA%/<app>/updates/installers —— 历史兼容通道
 * 发布侧把安装包复制到这里，清单用「相对文件名」引用，源码目录移动 / 清理后仍可用。
 */
export function installerDirs(env = process.env) {
  return publishDirs(env).map((dir) => join(dir, INSTALLERS_DIR));
}

/**
 * 从清单解析安装包位置，按优先级返回去重后的候选绝对路径：
 *   1) installerFile（相对清单目录，去绝对路径的核心字段）
 *   2) file（老清单里就有的产物文件名，同样相对清单目录）
 *   3) installerPath（历史绝对字段，仅作最后兜底兼容旧清单）
 * manifestPath 为本次实际读到的 latest.json 的本地路径；远程清单（file:// 之外）传空串，
 * 此时相对候选按各 installerDirs 展开，仍能定位到本机稳定副本。
 */
export function installerCandidates(latest, manifestPath = "", env = process.env) {
  const out = [];
  const add = (p) => {
    if (!p) return;
    const abs = isAbsolute(p) ? p : resolve(p);
    if (!out.includes(abs)) out.push(abs);
  };
  const name = String((latest && (latest.installerFile || latest.file)) || "").replace(
    /^[\\/]+/,
    "",
  );
  // 只接受纯文件名，杜绝清单用相对路径逃出 installers/ 目录（如 ..\evil.exe）
  const safeName = name && basename(name) === name ? name : "";
  if (safeName && manifestPath) {
    add(join(dirname(manifestPath), INSTALLERS_DIR, safeName));
  }
  for (const dir of installerDirs(env)) {
    if (safeName) add(join(dir, safeName));
  }
  // 兼容：老清单里指向源码目录的绝对 installerPath，仅作为最后兜底
  const legacy = latest && latest.installerPath;
  if (typeof legacy === "string" && isAbsolute(legacy)) add(legacy);
  return out;
}

/** 清单是否还含指向源码树的绝对 installerPath（用于自检断言「已去绝对路径」） */
export function hasSourceAbsoluteInstaller(latest) {
  const p = latest && latest.installerPath;
  return typeof p === "string" && isAbsolute(p);
}
