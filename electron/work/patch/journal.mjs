/** Durable per-transaction journal used by patch rollback. */
import * as nodeFs from "node:fs";
import { dirname, join } from "node:path";

const RUN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const PREVIEW_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

function cleanId(value, pattern) {
  const id = String(value || "");
  return pattern.test(id) ? id : "";
}

function writeAtomic(file, data, fs) {
  const temp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2);
  fs.mkdirSync(dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {
      /* best effort */
    }
    throw error;
  }
}

export function createPatchJournal({
  journalRoot,
  fs = nodeFs,
  now = Date.now,
  log = () => {},
} = {}) {
  if (!journalRoot) throw new Error("patch journal 需要 journalRoot");
  const root = String(journalRoot);
  fs.mkdirSync(root, { recursive: true });

  function fileFor(runId, previewId) {
    const run = cleanId(runId, RUN_ID_RE);
    const preview = cleanId(previewId, PREVIEW_ID_RE);
    if (!run || !preview) return "";
    return join(root, run, preview + ".json");
  }

  function write(value = {}) {
    const file = fileFor(value.runId, value.previewId);
    if (!file) return { ok: false, code: "BAD_JOURNAL_ID" };
    const next = {
      ...value,
      version: 1,
      updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : now(),
    };
    try {
      writeAtomic(file, next, fs);
      return { ok: true, value: next, file };
    } catch (error) {
      log("patch journal 写入失败：" + String(error?.message || error));
      return { ok: false, code: "JOURNAL_WRITE_FAILED" };
    }
  }

  function read(runId, previewId) {
    const file = fileFor(runId, previewId);
    if (!file) return null;
    try {
      if (!fs.existsSync(file)) return null;
      const value = JSON.parse(fs.readFileSync(file, "utf8"));
      return value?.version === 1 && value.runId === runId && value.previewId === previewId
        ? value
        : null;
    } catch {
      return null;
    }
  }

  function list(runId) {
    const run = cleanId(runId, RUN_ID_RE);
    if (!run) return [];
    const dir = join(root, run);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    return names
      .filter((name) => name.endsWith(".json"))
      .map((name) => read(run, name.slice(0, -5)))
      .filter(Boolean)
      .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
  }

  return { write, read, list, fileFor, root: () => root };
}
