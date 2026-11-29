/**
 * 自动更新闭环（P0-3）运行时内核。
 *
 * 数据链：build.mjs 每次打包会
 *   1) 把 buildSeq 烘焙进 electron/version-meta.json（本模块 readAppMeta 读取，作为「当前」基准）
 *   2) 发布 release/latest.json（仓库真相源）+ 双写本机默认更新通道
 *      （%APPDATA% 即 userData 侧为主，%LOCALAPPDATA% 侧兼容旧版；
 *       路径统一由 ./update-channel.mjs 定义，避免发布/运行时漂移）
 *
 * 本模块在已装版本内：checkUpdate 拉 latest.json 比对 buildSeq；applyUpdate 复用
 * rollback 的 /S 静默升级（detached spawn + app 退出），完成就地闭环。
 *
 * 远程场景：把 latest.json 的 installerUrl 换成 http(s) 下载地址即可，本机通道仅作默认。
 */
import { app, ipcMain } from "electron";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  createReadStream,
  rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { statSync } from "node:fs";
import { sourceCandidates, pickExisting, installerCandidates } from "./update-channel.mjs";
import { sourceMarkerLocation, normalizeSourceMarker } from "./update-source.mjs";
import { isStoreBuild } from "./store-mode.mjs";

// main.mjs 直接复用同一判定，避免两处各读一次构建标记
export { isStoreBuild };

const HERE = dirname(fileURLToPath(import.meta.url)); // electron/
const APP_META_PATH = join(HERE, "version-meta.json");

/** 读取已装版本自身烘焙的构建序号与版本 */
export function readAppMeta() {
  try {
    const m = JSON.parse(readFileSync(APP_META_PATH, "utf8"));
    return {
      buildSeq: Number(m.buildSeq) || 0,
      version: m.version || "",
      builtAt: m.builtAt || "",
      channel: m.channel || "stable",
      storeBuild: m.storeBuild === true,
    };
  } catch {
    return { buildSeq: 0, version: "", builtAt: "", channel: "stable", storeBuild: false };
  }
}

function userDataDir() {
  try {
    return app.getPath("userData");
  } catch {
    return "";
  }
}

/**
 * 默认更新源：userData 侧主通道优先，缺失时回退到 %LOCALAPPDATA% 历史通道。
 * 回退让 build #5~#8 期间只写了 LOCALAPPDATA 的旧版已装 app 也能读到清单。
 */
function defaultSourceUrl() {
  const p = pickExisting(sourceCandidates(userDataDir()), existsSync);
  return "file://" + p.replace(/\\/g, "/");
}

function getSourceUrl() {
  if (isStoreBuild()) return "";
  try {
    const f = join(userDataDir(), "update.json");
    if (existsSync(f)) {
      const j = JSON.parse(readFileSync(f, "utf8"));
      if (j && typeof j.source === "string" && j.source.trim()) return j.source.trim();
    }
  } catch {
    /* 回退默认通道 */
  }
  return defaultSourceUrl();
}

function setSourceUrl(url) {
  if (isStoreBuild()) return "";
  const dir = userDataDir();
  if (!dir) throw new Error("无法获取 userData 目录");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "update.json"),
    JSON.stringify({ source: url || "" }, null, 2) + "\n",
    "utf8",
  );
  return getSourceUrl();
}

/**
 * 读取 latest.json：file:// 走 fs，http(s):// 走 fetch。
 * 返回 { latest, manifestPath }：本地清单带上真实磁盘路径，供相对 installerFile 解析；
 * 远程清单 manifestPath 为空，相对解析退化为在各 installerDirs 里找本机稳定副本。
 */
async function fetchLatest(sourceUrl) {
  const url = sourceUrl || defaultSourceUrl();
  if (url.startsWith("file://")) {
    let p = url.slice("file://".length).replace(/\//g, "\\");
    if (p.startsWith("\\")) p = p.slice(1);
    if (!existsSync(p)) throw new Error("更新源文件不存在：" + p);
    return { latest: JSON.parse(readFileSync(p, "utf8")), manifestPath: p };
  }
  if (/^https?:\/\//i.test(url)) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error("更新源返回 HTTP " + res.status);
      return { latest: await res.json(), manifestPath: "" };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("不支持的更新源协议：" + url);
}

/**
 * 读取与 latest.json 同目录的版本标记（source-version.json）。
 * 标记缺失 / 损坏 / 取不到都当作「无漂移」，不阻断正常更新自检。
 */
async function fetchSourceMarker(sourceUrl, manifestPath) {
  const loc = sourceMarkerLocation(sourceUrl, manifestPath);
  if (!loc) return null;
  try {
    if (loc.kind === "local") {
      if (!existsSync(loc.value)) return null;
      return normalizeSourceMarker(JSON.parse(readFileSync(loc.value, "utf8")));
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(loc.value, { signal: ctrl.signal });
      if (!res.ok) return null;
      return normalizeSourceMarker(await res.json());
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (c) => hash.update(c));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * 从 latest.json 解析安装包位置（去绝对路径）：
 *   1) installerUrl(http) —— 远程托管优先
 *   2) installerFile / file 相对「清单所在目录的 installers/」或各稳定目录
 *   3) installerPath 历史绝对字段仅作最后兜底（兼容尚未重发布的旧清单）
 * manifestPath 为空时表示远程清单，相对候选在各 installerDirs 里展开。
 */
function resolveInstaller(latest, manifestPath = "") {
  const url = latest?.installerUrl;
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    return { kind: "http", value: url, source: "installerUrl" };
  }
  const candidates = installerCandidates(latest, manifestPath);
  const found = candidates.find((p) => existsSync(p));
  if (found) return { kind: "local", value: found, source: "installerFile" };
  throw new Error(
    "latest.json 找不到可用的安装包（已按相对 installerFile 在更新目录 installers/ 下查找，" +
      "也已尝试历史 installerPath）。请先让构建机执行 npm run build 重新发布。",
  );
}

/** 检查更新：返回当前 / 最新 / 是否可更新（附带清单路径供相对解析） */
async function checkUpdate() {
  const current = readAppMeta();
  // 商店版：更新完全由 Microsoft Store 管理。提前返回，保证不读本地/远程更新源、
  // 不发起任何请求，也不把安装包地址暴露给 UI（政策 10.2.2 + AppX 只能走商店更新）。
  if (current.storeBuild) {
    return {
      current,
      source: "",
      manifestPath: "",
      latest: null,
      updateAvailable: false,
      error: null,
      managedByStore: true,
      sourceMarker: null,
      sourceDrift: null,
    };
  }
  const sourceUrl = getSourceUrl();
  let latest = null;
  let manifestPath = "";
  let error = null;
  try {
    const fetched = await fetchLatest(sourceUrl);
    latest = fetched.latest;
    manifestPath = fetched.manifestPath;
  } catch (e) {
    error = e.message;
  }
  const sourceMarker = await fetchSourceMarker(sourceUrl, manifestPath);
  // 标记比已装版本新、且 latest.json 没有给出可安装的同号或更新构建 → 版本漂移。
  // 商店打样包不能走 NSIS 静默升级，所以只提示，不把 updateAvailable 置真。
  const sourceDrift =
    sourceMarker &&
    sourceMarker.buildSeq > current.buildSeq &&
    (!latest || sourceMarker.buildSeq > Number(latest.buildSeq || 0))
      ? sourceMarker
      : null;
  const updateAvailable = !error && latest && Number(latest.buildSeq) > current.buildSeq;
  return {
    current,
    source: sourceUrl,
    manifestPath,
    latest: latest
      ? {
          buildSeq: Number(latest.buildSeq) || 0,
          version: latest.version || "",
          channel: latest.channel || "stable",
          builtAt: latest.builtAt || "",
          size: Number(latest.size) || 0,
          target: latest.target || "",
          installerFile: latest.installerFile || latest.file || "",
          installerPath: latest.installerPath || "",
          installerUrl: latest.installerUrl || "",
          sha256: latest.sha256 || "",
        }
      : null,
    updateAvailable: Boolean(updateAvailable),
    error,
    managedByStore: false,
    sourceMarker,
    sourceDrift,
  };
}

/** 应用更新：sha256 校验 + 复用 rollback 的 /S 静默升级（detached spawn，随后退出当前进程） */
async function applyUpdate() {
  // 商店版永不下载、不校验外部安装包、不 spawn installer；任何调用都原样拒绝。
  if (isStoreBuild()) {
    return { ok: false, managedByStore: true, reason: "更新由 Microsoft Store 管理" };
  }
  const info = await checkUpdate();
  if (info.error) throw new Error("检查更新失败：" + info.error);
  if (!info.updateAvailable || !info.latest) throw new Error("当前已是最新，无需更新");
  const latest = info.latest;
  const inst = resolveInstaller(latest, info.manifestPath);

  let exePath = inst.value;
  if (inst.kind === "http") {
    const tmp = join(tmpdir(), `minibrowser-update-${latest.buildSeq}.exe`);
    const res = await fetch(inst.value);
    if (!res.ok) throw new Error("下载失败：HTTP " + res.status);
    writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
    exePath = tmp;
  }

  // 独立校验：不信任清单字段与相对解析结果，直接对磁盘上真实待装文件重算
  // sha256 + size 双重比对，任一不符即拒绝，避免「清单自证」或被替换的中间包。
  if (latest.sha256) {
    const digest = await sha256File(exePath);
    if (digest !== latest.sha256) {
      if (inst.kind === "http") {
        try {
          rmSync(exePath, { force: true });
        } catch {
          /* 忽略 */
        }
      }
      throw new Error("sha256 校验不通过，已拒绝升级（安装包内容与清单不符）");
    }
  }
  if (latest.size > 0) {
    let actual = 0;
    try {
      actual = statSync(exePath).size;
    } catch {
      /* 交由后续 spawn 报错 */
    }
    if (actual && actual !== latest.size) {
      throw new Error(`安装包大小校验不通过，已拒绝升级（清单 ${latest.size} / 实际 ${actual}）`);
    }
  }

  // 复用 rollback 的 /S：detached 启动安装程序，父进程退出后它继续完成就地升级
  const child = spawn(exePath, ["/S"], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  setTimeout(() => {
    try {
      app.exit(0);
    } catch {
      process.exit(0);
    }
  }, 1000);
  return { ok: true, buildSeq: latest.buildSeq, exePath };
}

/** 注册自动更新相关 IPC（由 main.mjs 在 IPC 初始化阶段调用） */
export function registerUpdateIpc({ assertTrustedSender = null } = {}) {
  /**
   * 更新链路必须来源校验：update:source-set 能把更新源指向任意 file:///https://，
   * 随后 update:apply 会按清单给出的 sha256 + size 校验并静默 /S 执行那个 exe。
   * 虽然校验是「对真实待装文件重算」（不是清单自证），但清单本身来自可被指向的源，
   * 仍属高权限操作，因此只允许 UI 自己的 index.html 调用。
   * 不带守卫时（自检环境）退化为放行，保持 check-update.mjs 可 import 本模块。
   */
  const guard = (fn, fallback) => async (event, arg) => {
    if (typeof assertTrustedSender === "function" && !assertTrustedSender(event).ok) {
      return fallback !== undefined ? fallback : { ok: false, error: "untrusted sender" };
    }
    return fn(event, arg);
  };

  ipcMain.handle(
    "app:meta",
    guard(() => readAppMeta(), null),
  );
  ipcMain.handle(
    "update:check",
    guard(() => checkUpdate()),
  );
  ipcMain.handle(
    "update:apply",
    guard(() => applyUpdate()),
  );
  ipcMain.handle(
    "update:source-get",
    guard(() => getSourceUrl(), ""),
  );
  ipcMain.handle(
    "update:source-set",
    guard((_e, { url } = {}) => {
      setSourceUrl(url || "");
      return getSourceUrl();
    }, ""),
  );
}
