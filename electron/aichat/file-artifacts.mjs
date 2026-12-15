/**
 * AI 工作模式 · 二进制产物文件登记表（P3-A2）
 *
 * 产物库本身只存文本，不能塞 xlsx/pptx 字节；这里维护「artifactId → 本机文件」
 * 的主进程私有映射。渲染层只拿 artifactId，路径永不出主进程。
 *
 * 纪律：
 *   - JSON 落 userData/aichat/file-artifacts.json，mode 0o600；
 *   - 校验 convId 归属、绝对路径、文件仍存在；任一不满足即 NOT_FOUND；
 *   - publicMeta 只回文件名 / MIME / 字节数 / 时间，不回 path；
 *   - 纯 Node 模块，fs 可注入，便于自检。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

const MAX_RECORDS = 200;

export function createFileArtifactRegistry({
  userDataDir,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  if (!userDataDir) throw new Error("file-artifacts: 缺少 userDataDir");
  const root = () =>
    (typeof userDataDir === "function" ? userDataDir() : userDataDir);
  const file = () => join(root(), "aichat", "file-artifacts.json");

  function load() {
    try {
      const raw = existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : null;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Object.create(null);
      const out = Object.create(null);
      for (const [key, value] of Object.entries(raw).slice(-MAX_RECORDS)) {
        if (!value || typeof value !== "object") continue;
        out[String(key)] = {
          artifactId: String(key),
          convId: String(value.convId || ""),
          path: String(value.path || ""),
          name: String(value.name || "产物").slice(0, 200),
          mime: String(value.mime || "application/octet-stream").slice(0, 120),
          bytes: Math.max(0, Number(value.bytes) || 0),
          createdAt: Number(value.createdAt) || now(),
        };
      }
      return out;
    } catch (e) {
      log("产物文件登记表读取失败：" + (e?.message || e));
      return Object.create(null);
    }
  }

  let records = load();

  function save() {
    try {
      mkdirSync(dirname(file()), { recursive: true });
      writeFileSync(file(), JSON.stringify(records, null, 2) + "\n", { mode: 0o600 });
      return true;
    } catch (e) {
      log("产物文件登记表写入失败：" + (e?.message || e));
      return false;
    }
  }

  function register(input = {}) {
    const artifactId = String(input.artifactId || "");
    const convId = String(input.convId || "");
    const path = String(input.path || "");
    if (!artifactId || !convId || !isAbsolute(path) || !existsSync(path))
      return { ok: false, code: "BAD_RECORD" };
    records[artifactId] = {
      artifactId,
      convId,
      path,
      name: String(input.name || "产物").slice(0, 200),
      mime: String(input.mime || "application/octet-stream").slice(0, 120),
      bytes: Math.max(0, Number(input.bytes) || 0),
      createdAt: now(),
    };
    const keys = Object.keys(records);
    if (keys.length > MAX_RECORDS) {
      for (const key of keys.slice(0, keys.length - MAX_RECORDS)) delete records[key];
    }
    return { ok: save() };
  }

  function resolve(artifactId, convId) {
    const key = String(artifactId || "");
    const entry = records[key];
    if (!entry || entry.convId !== String(convId || "")) return { ok: false, code: "NOT_FOUND" };
    if (!isAbsolute(entry.path) || !existsSync(entry.path)) return { ok: false, code: "NOT_FOUND" };
    return { ok: true, ...entry };
  }

  function publicMeta(artifactId, convId) {
    const r = resolve(artifactId, convId);
    if (!r.ok) return r;
    return {
      ok: true,
      name: r.name,
      mime: r.mime,
      bytes: r.bytes,
      createdAt: r.createdAt,
    };
  }

  /** 阶段1 资产索引：全量只读投影。刻意不回 path，渲染层拿不到任何落盘位置。 */
  function listPublic() {
    return Object.values(records).map((r) => ({
      artifactId: r.artifactId,
      convId: r.convId,
      name: r.name,
      mime: r.mime,
      bytes: r.bytes,
      createdAt: r.createdAt,
    }));
  }

  return {
    register,
    resolve,
    publicMeta,
    listPublic,
    file,
    size: () => Object.keys(records).length,
  };
}
