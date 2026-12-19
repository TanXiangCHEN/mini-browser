/** Atomic multi-file patch staging, commit, journal and rollback. */
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { preparePatch } from "./parser.mjs";
import { createPatchJournal } from "./journal.mjs";

const RUN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const TURN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const PREVIEW_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const MAX_ACTIVE_PREVIEWS = 8;

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function hashBuffer(value) {
  return createHash("sha256").update(value).digest("hex");
}

function readRegularFile(file, fs) {
  try {
    const stat = fs.lstatSync ? fs.lstatSync(file) : fs.statSync(file);
    if (!stat.isFile() || stat.isSymbolicLink?.()) return null;
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

function projectChanged(files) {
  return files.map((file) => ({
    path: file.path,
    operation: file.operation,
    added: file.added,
    deleted: file.deleted,
    beforeHash: file.beforeHash,
    afterHash: file.afterHash,
  }));
}

export function createPatchTransactionStore({
  root,
  backupRoot,
  journalRoot,
  pathPolicy,
  fs = nodeFs,
  turnFiles = null,
  createId = () => "p" + randomBytes(8).toString("hex"),
  log = () => {},
} = {}) {
  if (!root || !backupRoot || !journalRoot || !pathPolicy) {
    throw new Error("patch transaction 缺少必要参数");
  }
  const realRoot = pathPolicy.root();
  const journal = createPatchJournal({ journalRoot, fs, log });
  const previews = new Map();
  let sequence = 0;
  fs.mkdirSync(backupRoot, { recursive: true });
  fs.mkdirSync(journalRoot, { recursive: true });

  function backupFor(runId, relativePath, previewId) {
    const base = join(backupRoot, runId, ...relativePath.split("/")) + ".bak";
    if (!fs.existsSync(base)) return base;
    const name = relativePath.split("/").pop();
    return join(dirname(base), name + "." + previewId + ".bak");
  }

  function tempFor(target, previewId, index, kind) {
    return target + ".mb" + kind + "-" + previewId + "-" + index;
  }

  function removeBestEffort(file) {
    try {
      if (file && fs.existsSync(file) && fs.statSync(file).isFile()) fs.unlinkSync(file);
    } catch {
      /* best effort */
    }
  }

  function cleanPreview(previewId) {
    const id = String(previewId || "");
    return previews.delete(id);
  }

  function checkConflicts(entry) {
    for (const file of entry.files) {
      const classified = pathPolicy.classify(file.path, "write");
      if (!classified.ok || classified.scope !== "inside") {
        return fail(classified.code || "PROTECTED_PATH", classified.error || "路径不再允许写入", {
          path: file.path,
        });
      }
      const exists = fs.existsSync(classified.path);
      if (file.operation === "add") {
        if (exists) return fail("FILE_CHANGED", "新增目标在预览后被创建", { path: file.path });
        continue;
      }
      const buffer = readRegularFile(classified.path, fs);
      if (!buffer)
        return fail("FILE_CHANGED", "目标在预览后消失或不再是普通文件", { path: file.path });
      if (hashBuffer(buffer) !== file.beforeHash) {
        return fail("FILE_CHANGED", "目标在预览后已被修改", { path: file.path });
      }
    }
    return { ok: true };
  }

  function prepare({ patch, runId, turnId } = {}) {
    const run = String(runId || "");
    const turn = String(turnId || "");
    if (!RUN_ID_RE.test(run)) return fail("BAD_RUN_ID", "runId 不合法");
    if (!TURN_ID_RE.test(turn)) return fail("BAD_TURN_ID", "turnId 不合法");
    if (previews.size >= MAX_ACTIVE_PREVIEWS)
      return fail("PREVIEW_LIMIT", "待审批补丁数量已达上限");
    const prepared = preparePatch({ patch, pathPolicy, fs });
    if (!prepared.ok) return prepared;
    let id = String(createId() || "");
    if (!PREVIEW_ID_RE.test(id) || previews.has(id)) {
      id =
        "p" +
        Date.now().toString(36) +
        "-" +
        (++sequence).toString(36) +
        "-" +
        randomBytes(4).toString("hex");
    }
    const files = prepared.files.map((file, index) => ({
      ...file,
      index,
      backup:
        file.operation === "add" ? backupFor(run, file.path, id) : backupFor(run, file.path, id),
      temp: tempFor(file.target, id, index, file.operation === "delete" ? "delete" : "patch"),
      added: prepared.preview.files[index]?.added || 0,
      deleted: prepared.preview.files[index]?.deleted || 0,
    }));
    previews.set(id, {
      id,
      runId: run,
      turnId: turn,
      files,
      preview: prepared.preview,
      createdAt: Date.now(),
    });
    return { ok: true, id, previewId: id, preview: prepared.preview };
  }

  function journalValue(entry, state, extra = {}) {
    return {
      version: 1,
      previewId: entry.id,
      runId: entry.runId,
      turnId: entry.turnId,
      state,
      files: entry.files.map((file) => ({
        path: file.path,
        target: file.target,
        operation: file.operation,
        backup: file.backup,
        temp: file.temp,
        beforeHash: file.beforeHash,
        afterHash: file.afterHash,
      })),
      createdAt: entry.createdAt,
      updatedAt: Date.now(),
      ...extra,
    };
  }

  function persistJournal(entry, state, extra = {}) {
    return journal.write(journalValue(entry, state, extra));
  }

  function restoreFromBackup(file, force) {
    const classified = pathPolicy.classify(file.path, "write");
    if (!classified.ok || classified.scope !== "inside") {
      return { ok: true, action: "skipped", path: file.path, code: "PATH_CHANGED" };
    }
    const target = classified.path;
    const current = fs.existsSync(target) ? readRegularFile(target, fs) : null;
    if (!force) {
      if (file.operation === "add") {
        if (current && hashBuffer(current) !== file.afterHash) {
          return { ok: true, action: "skipped", path: file.path, code: "FILE_CHANGED" };
        }
      } else if (file.operation === "delete") {
        if (current) return { ok: true, action: "skipped", path: file.path, code: "FILE_CHANGED" };
      } else if (!current || hashBuffer(current) !== file.afterHash) {
        return { ok: true, action: "skipped", path: file.path, code: "FILE_CHANGED" };
      }
    }
    try {
      if (file.operation === "add") {
        if (current) fs.unlinkSync(target);
        return { ok: true, action: current ? "removed" : "skipped", path: file.path };
      }
      if (!fs.existsSync(file.backup) || !fs.statSync(file.backup).isFile()) {
        return { ok: false, action: "error", path: file.path, code: "BACKUP_MISSING" };
      }
      fs.mkdirSync(dirname(target), { recursive: true });
      const before = fs.readFileSync(file.backup);
      const restoreTemp = target + ".mb-restore-" + entryToken(file);
      fs.writeFileSync(restoreTemp, before);
      fs.renameSync(restoreTemp, target);
      return { ok: true, action: "restored", path: file.path };
    } catch (error) {
      return {
        ok: false,
        action: "error",
        path: file.path,
        code: "RESTORE_FAILED",
        error: String(error?.message || error).slice(0, 160),
      };
    }
  }

  function entryToken(file) {
    return String(file.previewId || randomBytes(4).toString("hex")).replace(/[^A-Za-z0-9_-]/g, "");
  }

  function rollbackEntry(entry, { force = true } = {}) {
    const restored = [];
    const removed = [];
    const skipped = [];
    const errors = [];
    for (const file of [...entry.files].reverse()) {
      const result = restoreFromBackup({ ...file, previewId: entry.id }, force);
      if (!result.ok) {
        errors.push({ path: file.path, code: result.code, error: result.error });
      } else if (result.action === "restored") restored.push(file.path);
      else if (result.action === "removed") removed.push(file.path);
      else skipped.push({ path: file.path, code: result.code || "UNCHANGED" });
      removeBestEffort(file.temp);
      if (
        entry.turnId &&
        turnFiles &&
        (result.action === "restored" || result.action === "removed")
      ) {
        turnFiles.forget?.(entry.turnId, file.target);
      }
    }
    return { restored, removed, skipped, errors };
  }

  function recordTurnFiles(entry) {
    if (!turnFiles) return { ok: true, recorded: [] };
    turnFiles.registerWorkspaceRoot?.(realRoot);
    turnFiles.registerBackupRoot?.(backupRoot);
    const recorded = [];
    for (const file of entry.files) {
      const result = turnFiles.record(entry.turnId, {
        kind: "patch",
        target: file.target,
        backup: file.backup,
        existed: file.operation !== "add",
        operation: file.operation,
      });
      if (result?.ok || result?.code === "DUPLICATE") {
        recorded.push(file.target);
        continue;
      }
      for (const target of recorded) turnFiles.forget?.(entry.turnId, target);
      return fail("TURN_LEDGER_FAILED", "文件回滚台账写入失败", { cause: result?.code });
    }
    return { ok: true, recorded };
  }

  function commit({ previewId, runId } = {}) {
    const id = String(previewId || "");
    const run = String(runId || "");
    const entry = previews.get(id);
    if (!entry) return fail("UNKNOWN_PREVIEW", "补丁预览不存在或已使用");
    if (entry.runId !== run) return fail("RUN_MISMATCH", "补丁预览不属于当前运行");
    previews.delete(id);
    const conflict = checkConflicts(entry);
    if (!conflict.ok) return conflict;

    try {
      for (const file of entry.files) {
        fs.mkdirSync(dirname(file.target), { recursive: true });
        if (file.operation !== "add") {
          fs.mkdirSync(dirname(file.backup), { recursive: true });
          fs.writeFileSync(file.backup, file.before, "utf8");
        }
        if (file.operation !== "delete") fs.writeFileSync(file.temp, file.after, "utf8");
      }
    } catch (error) {
      for (const file of entry.files) removeBestEffort(file.temp);
      return fail("STAGE_FAILED", "补丁暂存失败", {
        error: String(error?.message || error).slice(0, 160),
      });
    }

    const started = persistJournal(entry, "applying", { changedCount: 0 });
    if (!started.ok) {
      for (const file of entry.files) removeBestEffort(file.temp);
      return fail(started.code || "JOURNAL_WRITE_FAILED", "补丁 journal 写入失败");
    }

    let changed = 0;
    try {
      for (const file of entry.files) {
        if (file.operation === "delete") fs.renameSync(file.target, file.temp);
        else fs.renameSync(file.temp, file.target);
        changed += 1;
        const updated = persistJournal(entry, "applying", { changedCount: changed });
        if (!updated.ok) throw new Error("journal update failed");
      }
      const ledger = recordTurnFiles(entry);
      if (!ledger.ok) throw new Error(ledger.error || "turn ledger failed");
      const applied = persistJournal(entry, "applied", { changedCount: changed });
      if (!applied.ok) throw new Error("journal apply marker failed");
    } catch (error) {
      const rolled = rollbackEntry(entry, { force: true });
      persistJournal(entry, "rolled-back", {
        changedCount: changed,
        rollback: rolled,
      });
      return fail("WRITE_FAILED", "补丁应用失败，已回滚", {
        error: String(error?.message || error).slice(0, 160),
        rollback: rolled,
      });
    }

    for (const file of entry.files) removeBestEffort(file.temp);
    return {
      ok: true,
      previewId: id,
      runId: run,
      turnId: entry.turnId,
      changed,
      files: projectChanged(entry.files),
    };
  }

  function rollbackRun({ runId } = {}) {
    const run = String(runId || "");
    if (!RUN_ID_RE.test(run)) return fail("BAD_RUN_ID", "runId 不合法");
    const entries = journal.list(run);
    const restored = [];
    const removed = [];
    const skipped = [];
    const errors = [];
    let rolled = 0;
    for (const entry of [...entries].reverse()) {
      if (!["applied", "applying"].includes(entry.state)) continue;
      const result = rollbackEntry(entry, { force: false });
      restored.push(...result.restored);
      removed.push(...result.removed);
      skipped.push(...result.skipped);
      errors.push(...result.errors);
      rolled += 1;
      const state = result.errors.length
        ? "rollback-error"
        : result.skipped.length
          ? "rollback-partial"
          : "rolled-back";
      journal.write({
        ...entry,
        state,
        rollback: result,
        updatedAt: Date.now(),
      });
    }
    return {
      ok: errors.length === 0,
      runId: run,
      transactions: rolled,
      restored,
      removed,
      skipped,
      errors,
    };
  }

  return {
    prepare,
    commit,
    rollbackRun,
    discard: cleanPreview,
    count: () => previews.size,
    journal: () => journal.root(),
  };
}
