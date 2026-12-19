/** Approval-gated registry descriptor for workspace_apply_patch. */
import { P2_PATCH_TOOL_DEFS } from "../../aichat/p2-tool-definitions.mjs";

function fail(code, error) {
  return { ok: false, code, error };
}

function project(result) {
  if (result?.ok !== true) {
    return {
      ok: false,
      code: String(result?.code || "PATCH_FAILED").slice(0, 80),
      error: String(result?.error || result?.message || "补丁应用失败").slice(0, 240),
    };
  }
  return {
    ok: true,
    previewId: String(result.previewId || "").slice(0, 120),
    changed: Number(result.changed) || 0,
    files: Array.isArray(result.files)
      ? result.files.slice(0, 8).map((file) => ({
          path: String(file.path || "").slice(0, 240),
          operation: ["add", "update", "delete"].includes(file.operation)
            ? file.operation
            : "update",
          added: Number(file.added) || 0,
          deleted: Number(file.deleted) || 0,
        }))
      : [],
  };
}

export function createPatchToolDescriptors({ transaction, gateRunners } = {}) {
  if (!transaction) throw new Error("patch descriptors 需要 transaction");
  if (!(gateRunners instanceof Map)) throw new Error("patch descriptors 需要 gateRunners Map");
  const pendingByRun = new Map();
  const modelDefinition = P2_PATCH_TOOL_DEFS[0];

  function cleanup(runId, gateId) {
    const current = pendingByRun.get(runId);
    if (current?.gateId === gateId) pendingByRun.delete(runId);
    gateRunners.delete(gateId);
    return { ok: true };
  }

  return [
    {
      definition: {
        name: modelDefinition.function.name,
        description: modelDefinition.function.description,
        parameters: modelDefinition.function.parameters,
        effects: ["fs.write"],
        risk: "destructive",
      },
      modelDefinition,
      approvalMode: "await",
      approvalTask: (args, context = {}) => {
        const runId = String(context.runId || "");
        const turnId = String(context.turnId || "");
        if (pendingByRun.has(runId)) return fail("PATCH_ALREADY_PENDING", "当前运行已有待审批补丁");
        const prepared = transaction.prepare({
          patch: String(args?.patch || ""),
          runId,
          turnId,
        });
        if (!prepared.ok) return prepared;
        const gateId = "patch:" + prepared.id;
        const preview = prepared.preview;
        const task = {
          app: "workspace-patch",
          cmd: "patch",
          cmdText: preview.files
            .map((file) => file.operation + ":" + file.path)
            .join("\n")
            .slice(0, 1000),
          label: "应用补丁（" + preview.totalFiles + " 个文件）",
          mutating: true,
          source: "local",
          capability: "write-user",
          level: "write-user",
          reason: "模型提交多文件补丁，必须由用户确认后再写入工作区",
          origin: "work:" + runId,
          runId,
          turnId,
          argv: preview.files.map((file) => file.operation + ":" + file.path).slice(0, 8),
          workGateId: gateId,
          preview: {
            totalFiles: preview.totalFiles,
            totalAdded: preview.totalAdded,
            totalDeleted: preview.totalDeleted,
            files: preview.files.map((file) => ({
              path: file.path,
              operation: file.operation,
              added: file.added,
              deleted: file.deleted,
            })),
          },
          cleanup: () => {
            transaction.discard(prepared.id);
            return cleanup(runId, gateId);
          },
        };
        const runner = {
          runId,
          turnId,
          previewId: prepared.id,
          result: null,
          run: () => {
            runner.result = transaction.commit({ previewId: prepared.id, runId });
            return runner.result;
          },
        };
        gateRunners.set(gateId, runner);
        pendingByRun.set(runId, { gateId, previewId: prepared.id, runner });
        return task;
      },
      handler: async (_args, context = {}) => {
        const runId = String(context.runId || "");
        const pending = pendingByRun.get(runId);
        if (!pending) return fail("PATCH_PREVIEW_MISSING", "找不到已批准补丁");
        pendingByRun.delete(runId);
        gateRunners.delete(pending.gateId);
        if (!pending.runner.result) return fail("PATCH_NOT_COMMITTED", "补丁审批通过但事务未执行");
        return pending.runner.result;
      },
      project,
      policyHint: () => ({ writePaths: ["workspace_apply_patch"] }),
    },
  ];
}
