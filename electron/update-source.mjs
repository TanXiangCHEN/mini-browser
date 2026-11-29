/**
 * 版本漂移标记（source-version.json）的路径与形状约定，纯 Node 模块。
 *
 * 背景：自检更新原本只比较「已烘焙的 NSIS buildSeq」与本机通道 latest.json。
 * 源码继续提交、或打了商店 AppX 打样包时，latest.json 仍停在旧 NSIS 构建，
 * 自检于是误报「已是最新」。商店包不能由 NSIS 静默安装，所以不能拿它冒充
 * 可更新包；这里单独发布一个**不可安装的版本标记**，让自检如实说明
 * 「源码/商店已迭代到 #N，但本通道没有对应安装包」。
 *
 * 约定：标记文件与 latest.json 同目录，远程源则按 URL 相对解析。
 */
import { dirname, isAbsolute, join, resolve } from "node:path";

export const SOURCE_FILE = "source-version.json";

/** 从更新源地址推出版本标记的位置；本地清单优先用真实磁盘路径 */
export function sourceMarkerLocation(sourceUrl, manifestPath = "") {
  if (manifestPath) {
    return { kind: "local", value: join(dirname(manifestPath), SOURCE_FILE) };
  }
  if (typeof sourceUrl !== "string" || !sourceUrl) return null;
  if (/^https?:\/\//i.test(sourceUrl)) {
    try {
      return { kind: "http", value: new URL(SOURCE_FILE, sourceUrl).toString() };
    } catch {
      return null;
    }
  }
  if (sourceUrl.startsWith("file://")) {
    let p = sourceUrl.slice("file://".length).replace(/\//g, "\\");
    if (p.startsWith("\\")) p = p.slice(1);
    p = isAbsolute(p) ? p : resolve(p);
    return { kind: "local", value: join(dirname(p), SOURCE_FILE) };
  }
  return null;
}

/** 标记只认白名单字段，防止清单夹带无关内容影响 UI */
export function normalizeSourceMarker(raw) {
  if (!raw || typeof raw !== "object") return null;
  const buildSeq = Number(raw.buildSeq);
  if (!Number.isInteger(buildSeq) || buildSeq <= 0) return null;
  return {
    buildSeq,
    version: typeof raw.version === "string" ? raw.version : "",
    kind: typeof raw.kind === "string" ? raw.kind : "source",
    installable: raw.installable === true,
    builtAt: typeof raw.builtAt === "string" ? raw.builtAt : "",
    note: typeof raw.note === "string" ? raw.note : "",
  };
}
