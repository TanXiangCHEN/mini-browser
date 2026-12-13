/**
 * A-03 交付物区（纯逻辑，零 electron 依赖）
 *
 * 任务产物不再只是 artifact 路径字符串：
 *   - 受限路径映射：外部只拿到 artifactId，真实文件落在 userData 下的独立目录；
 *     外部传入的 path/artifact 字段一律只当「来源标签」记录，绝不用于实际读写。
 *   - 预览：按 id 读回内容，限长截断；导出：带文件名与 MIME 的载荷，落盘由调用方走系统对话框。
 *   - 版本来源：每次 attach 记版本与来源（谁/哪一步/依据锚点），不伪造。
 *   - 验收状态：pending / accepted / rejected，只有人（调用方持确认）能验收。
 *   - 删除走严格确认闸：confirmId 必须等于 artifactId。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { renderRichHtml as previewHtml } from "./rich-preview.mjs";

const DIR = "rt-artifacts";
const INDEX = "index.json";
const MAX_CONTENT = 512 * 1024;
const MAX_PREVIEW = 8000;
const KINDS = Object.freeze(["report", "csv", "json", "text", "note"]);
const STATUSES = Object.freeze(["pending", "accepted", "rejected"]);
const ID = () => "af-" + Date.now().toString(36) + "-" + randomBytes(4).toString("hex");

function clean(value, limit) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, limit);
}

/** 相对文件名消毒：只保留安全字符；不接受任何路径分隔符与盘符 */
export function safeFileName(value, fallback = "artifact") {
  const raw = clean(value, 120);
  if (!raw) return fallback;
  const base = raw
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/^\.+$/, "")
    .trim();
  return base ? base.slice(0, 120) : fallback;
}

/** 判定外部传入的 artifact 引用是否试图越权（查原始分段，不让 join 消解 ..） */
export function isUnsafeArtifactRef(ref) {
  const raw = String(ref ?? "");
  if (!raw) return false;
  if (/[\r\n\0]/.test(raw)) return true;
  if (/^(?:[a-z]:[\\/]|\\\\|\/\/|\/)/i.test(raw)) return true; // 盘符 / UNC / 协议相对 / Unix 绝对
  if (raw.includes("\\")) return true;
  return raw.split("/").some((seg) => seg === ".." || seg === ".");
}

export function createArtifactZone(opts = {}) {
  const dir = () =>
    (typeof opts.userDataDir === "function" ? opts.userDataDir() : opts.userDataDir) ||
    process.cwd();
  const root = () => join(dir(), DIR);
  const fs = opts.fs || {
    existsSync,
    mkdirSync,
    readFileSync,
    writeFileSync,
    rmSync,
    readdirSync,
    statSync,
  };
  const now = opts.now || (() => Date.now());
  const onLog = opts.onLog || (() => {});
  const indexPath = () => join(root(), INDEX);
  let index = Object.create(null);

  /** 通用 meta 存取（供 A-04 轨迹等相邻模块复用同一存档目录） */
  function getJson(key, fallback = null) {
    try {
      const p = join(root(), safeFileName("meta-" + key, "meta") + ".json");
      return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : fallback;
    } catch {
      return fallback;
    }
  }
  function setJson(key, value) {
    ensure();
    fs.writeFileSync(
      join(root(), safeFileName("meta-" + key, "meta") + ".json"),
      JSON.stringify(value, null, 2) + "\n",
      {
        encoding: "utf8",
      },
    );
  }

  function ensure() {
    if (!fs.existsSync(root())) fs.mkdirSync(root(), { recursive: true });
  }

  function load() {
    ensure();
    try {
      if (fs.existsSync(indexPath())) {
        const data = JSON.parse(fs.readFileSync(indexPath(), "utf8"));
        if (data && typeof data === "object" && !Array.isArray(data)) index = data;
      }
    } catch (e) {
      onLog("交付物索引读取失败：" + e?.message);
    }
  }

  function save() {
    ensure();
    fs.writeFileSync(indexPath(), JSON.stringify(index, null, 2) + "\n", { encoding: "utf8" });
  }

  function fileOf(id) {
    return join(root(), safeFileName(id, "artifact") + ".json");
  }

  function readEntry(id) {
    const key = clean(id, 80);
    const meta = index[key];
    if (!meta) return null;
    const path = fileOf(key);
    if (!fs.existsSync(path)) return null;
    try {
      return { ...JSON.parse(fs.readFileSync(path, "utf8")), id: key };
    } catch (e) {
      onLog("交付物读取失败：" + e?.message);
      return null;
    }
  }

  function writeEntry(entry) {
    ensure();
    fs.writeFileSync(fileOf(entry.id), JSON.stringify(entry, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    index[entry.id] = {
      id: entry.id,
      title: entry.title,
      kind: entry.kind,
      status: entry.status,
      taskId: entry.taskId,
      groupId: entry.groupId,
      version: entry.versions.length,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    };
    save();
  }

  function normalizeContent(raw) {
    if (raw === undefined || raw === null) return "";
    const text = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
    if (Buffer.byteLength(text) > MAX_CONTENT)
      throw new Error("交付物内容超过 " + MAX_CONTENT + " 字节上限");
    return text;
  }

  function add(input = {}) {
    const title = clean(input.title, 120) || "未命名交付物";
    const kind = KINDS.includes(input.kind) ? input.kind : "report";
    if (input.artifactRef && isUnsafeArtifactRef(input.artifactRef))
      throw new Error("交付物来源路径不合法：" + input.artifactRef);
    const id = ID();
    const at = now();
    const entry = {
      id,
      title,
      kind,
      status: "pending",
      taskId: clean(input.taskId, 80),
      groupId: clean(input.groupId, 80),
      // sourceLabel 仅记录归因文字，不参与任何文件读写
      sourceLabel: clean(input.sourceLabel ?? input.artifactRef, 200),
      createdAt: at,
      updatedAt: at,
      versions: [],
    };
    entry.versions.push({
      version: 1,
      at,
      by: clean(input.by, 40) || "未署名",
      source: clean(input.source, 200),
      content: normalizeContent(input.content),
    });
    writeEntry(entry);
    return { ok: true, artifactId: id, status: entry.status, version: 1 };
  }

  function attach(id, input = {}) {
    const entry = readEntry(id);
    if (!entry) return { ok: false, error: "交付物不存在：" + clean(id, 80) };
    if (entry.status === "accepted") return { ok: false, error: "已验收的交付物不可追加版本" };
    const version = entry.versions.length + 1;
    entry.versions.push({
      version,
      at: now(),
      by: clean(input.by, 40) || "未署名",
      source: clean(input.source, 200),
      content: normalizeContent(input.content),
    });
    entry.updatedAt = now();
    writeEntry(entry);
    return { ok: true, artifactId: entry.id, version };
  }

  function get(id) {
    const entry = readEntry(id);
    if (!entry) return null;
    const { versions, ...meta } = entry;
    return {
      ...meta,
      versionCount: versions.length,
      latest: versions.slice(-1)[0] ? { ...versions.slice(-1)[0], content: undefined } : null,
    };
  }

  /** C6：版本列表只回元信息，避免把全文一次塞进 IPC。 */
  function versions(id) {
    const entry = readEntry(id);
    if (!entry) return { ok: false, error: "交付物不存在" };
    return {
      ok: true,
      artifactId: entry.id,
      title: entry.title,
      kind: entry.kind,
      status: entry.status,
      versions: entry.versions.map((v) => ({
        version: v.version,
        at: v.at,
        by: v.by,
        source: v.source,
        length: String(v.content || "").length,
      })),
    };
  }

  /** C6：按需读取指定版本全文；回滚由调用方用 attach 追加新版本，不覆盖历史。 */
  function versionContent(id, version) {
    const entry = readEntry(id);
    if (!entry) return { ok: false, error: "交付物不存在" };
    const found = entry.versions.find((v) => v.version === Number(version));
    if (!found) return { ok: false, error: "版本不存在" };
    return {
      ok: true,
      artifactId: entry.id,
      version: found.version,
      by: found.by,
      at: found.at,
      source: found.source,
      content: String(found.content || ""),
    };
  }

  function list(opts = {}) {
    const groupId = clean(opts.groupId, 80);
    const taskId = clean(opts.taskId, 80);
    return Object.values(index)
      .filter((m) => !groupId || m.groupId === groupId)
      .filter((m) => !taskId || m.taskId === taskId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((m) => ({ ...m }));
  }

  function preview(id, limit = MAX_PREVIEW) {
    const entry = readEntry(id);
    if (!entry) return { ok: false, error: "交付物不存在" };
    const full = String(entry.versions.slice(-1)[0]?.content || "");
    const cap = Math.max(200, Math.min(MAX_PREVIEW, Number(limit) || MAX_PREVIEW));
    const content = full.slice(0, cap);
    // 富预览：主进程渲染一次安全 HTML 给结果区阅读视图；
    // 保留原 content/truncated 给旧调用方（workbench 预览等），新字段 full/fullLength/html 供富视图。
    let html = "";
    let htmlTruncated = false;
    try {
      const rendered = previewHtml(full, { maxChars: full.length });
      html = rendered.html;
      htmlTruncated = rendered.truncated;
    } catch {
      html = "";
    }
    return {
      ok: true,
      artifactId: entry.id,
      title: entry.title,
      kind: entry.kind,
      status: entry.status,
      version: entry.versions.length,
      truncated: full.length > cap,
      content,
      full,
      fullLength: full.length,
      html,
      htmlTruncated,
    };
  }

  function exportPayload(id) {
    const entry = readEntry(id);
    if (!entry) return { ok: false, error: "交付物不存在" };
    const ext = entry.kind === "csv" ? "csv" : entry.kind === "json" ? "json" : "md";
    return {
      ok: true,
      artifactId: entry.id,
      fileName: safeFileName(entry.title) + "." + ext,
      mime: ext === "csv" ? "text/csv" : ext === "json" ? "application/json" : "text/markdown",
      content: entry.versions.slice(-1)[0]?.content || "",
    };
  }

  function review(id, action, input = {}) {
    const entry = readEntry(id);
    if (!entry) return { ok: false, error: "交付物不存在" };
    const next = action === "accept" ? "accepted" : action === "reject" ? "rejected" : "";
    if (!STATUSES.includes(next)) return { ok: false, error: "未知验收动作：" + action };
    if (entry.status === next) return { ok: true, artifactId: id, status: next, duplicate: true };
    entry.status = next;
    entry.updatedAt = now();
    entry.review = {
      by: clean(input.by, 40) || "未署名",
      note: clean(input.note, 500),
      at: now(),
    };
    writeEntry(entry);
    return { ok: true, artifactId: entry.id, status: next };
  }

  function remove(id, confirmId) {
    const key = clean(id, 80);
    if (!index[key]) return { ok: false, error: "交付物不存在" };
    if (confirmId !== key) return { ok: false, error: "CONFIRM_REQUIRED", pending: true };
    delete index[key];
    save();
    const path = fileOf(key);
    if (fs.existsSync(path)) fs.rmSync(path, { force: true });
    return { ok: true, artifactId: key };
  }

  load();

  return {
    add,
    attach,
    get,
    versions,
    versionContent,
    list,
    preview,
    exportPayload,
    review,
    remove,
    isUnsafeArtifactRef,
    getJson,
    setJson,
    root: () => root(),
    close: () => {},
  };
}
