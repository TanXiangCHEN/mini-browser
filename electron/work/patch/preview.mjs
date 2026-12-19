/** Bounded, model-safe projection for a prepared multi-file patch. */
import { createHash } from "node:crypto";

export const PATCH_PREVIEW_CHANGED_LINES = 20;
export const PATCH_PREVIEW_FIELD_CHARS = 240;

function hashText(text) {
  return createHash("sha256")
    .update(String(text ?? ""))
    .digest("hex");
}

function clip(value, max = PATCH_PREVIEW_FIELD_CHARS) {
  const text = String(value ?? "");
  return text.length > max ? text.slice(0, max) + "…" : text;
}

function hunkLines(file) {
  const out = [];
  for (const hunk of file.hunks || []) {
    for (const line of hunk.lines || []) {
      if (line.op !== "+" && line.op !== "-") continue;
      out.push({ kind: line.op, text: clip(line.text) });
    }
  }
  return out;
}

function operationLines(file) {
  if (file.operation === "add") {
    return String(file.after || "")
      .split(/\r?\n/)
      .filter((line, index, all) => !(index === all.length - 1 && line === ""))
      .map((text) => ({ kind: "+", text: clip(text) }));
  }
  if (file.operation === "delete") {
    return String(file.before || "")
      .split(/\r?\n/)
      .filter((line, index, all) => !(index === all.length - 1 && line === ""))
      .map((text) => ({ kind: "-", text: clip(text) }));
  }
  return hunkLines(file);
}

export function buildPatchPreview(files = []) {
  let totalAdded = 0;
  let totalDeleted = 0;
  let truncated = false;
  const projected = files.map((file) => {
    const lines = operationLines(file);
    const added = lines.filter((line) => line.kind === "+").length;
    const deleted = lines.filter((line) => line.kind === "-").length;
    totalAdded += added;
    totalDeleted += deleted;
    if (lines.length > PATCH_PREVIEW_CHANGED_LINES) truncated = true;
    return {
      path: file.path,
      operation: file.operation,
      added,
      deleted,
      changes: lines.slice(0, PATCH_PREVIEW_CHANGED_LINES),
      beforeHash: file.beforeHash || hashText(file.before),
      afterHash: file.afterHash || hashText(file.after),
    };
  });
  return {
    files: projected,
    totalFiles: projected.length,
    totalAdded,
    totalDeleted,
    truncated,
  };
}
