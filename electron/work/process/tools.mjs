/** Registry descriptors for guarded process and verification tools. */
import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { P2_PROCESS_TOOL_DEFS } from "../../aichat/p2-tool-definitions.mjs";
import { recordVerification, selectVerificationPlan } from "../verification.mjs";
import { effectiveNetworkMode } from "../contracts.mjs";

const GUARDED_LABEL = "受控执行（尚未启用系统级沙箱）";
const PENDING_SANDBOX_LABEL = "受控执行（隔离宿主待握手；失败不回退）";
const ISOLATED_LABEL = "隔离执行（AppContainer + Job Object）";
const MAX_PACKAGE_BYTES = 1024 * 1024;

function fail(code, error) {
  return { ok: false, code, error };
}

function modelDefinition(name) {
  return P2_PROCESS_TOOL_DEFS.find((item) => item.function.name === name);
}

function clip(value, max) {
  const text = String(value ?? "");
  return text.length > max ? text.slice(0, max) + "…" : text;
}

function projectProcess(result = {}) {
  return {
    ok: result.ok === true,
    id: String(result.id || "").slice(0, 120),
    status: String(result.status || "failed").slice(0, 40),
    ...(result.isolation ? { isolation: String(result.isolation).slice(0, 40) } : {}),
    ...(Number.isInteger(result.exitCode) ? { exitCode: result.exitCode } : {}),
    previews: {
      stdout: clip(result.previews?.stdout, 4_000),
      stderr: clip(result.previews?.stderr, 4_000),
    },
    stdout: {
      ...(result.stdout?.outputId
        ? { outputId: String(result.stdout.outputId).slice(0, 120) }
        : {}),
      bytes: Math.max(0, Number(result.stdout?.bytes) || 0),
      truncated: result.stdout?.truncated === true,
    },
    stderr: {
      ...(result.stderr?.outputId
        ? { outputId: String(result.stderr.outputId).slice(0, 120) }
        : {}),
      bytes: Math.max(0, Number(result.stderr?.bytes) || 0),
      truncated: result.stderr?.truncated === true,
    },
    ...(result.code ? { code: String(result.code).slice(0, 80) } : {}),
    ...(result.error ? { error: clip(result.error, 240) } : {}),
    durationMs: Math.max(0, Number(result.durationMs) || 0),
  };
}

function projectVerification(result = {}) {
  return {
    ok: result.ok === true,
    id: String(result.id || "").slice(0, 120),
    status: String(result.status || "failed").slice(0, 40),
    source: String(result.source || "none").slice(0, 20),
    commands: Array.isArray(result.commands)
      ? result.commands.slice(0, 8).map((item) => ({
          label: clip(item.label, 160),
          ...(Number.isInteger(item.exitCode) ? { exitCode: item.exitCode } : {}),
          ...(item.outputId ? { outputId: String(item.outputId).slice(0, 120) } : {}),
          durationMs: Math.max(0, Number(item.durationMs) || 0),
          ...(item.code ? { code: String(item.code).slice(0, 80) } : {}),
          ...(item.previews
            ? {
                previews: {
                  stdout: clip(item.previews.stdout, 4_000),
                  stderr: clip(item.previews.stderr, 4_000),
                },
              }
            : {}),
        }))
      : [],
    ...(result.code ? { code: String(result.code).slice(0, 80) } : {}),
    ...(result.error ? { error: clip(result.error, 240) } : {}),
    durationMs: Math.max(0, Number(result.durationMs) || 0),
  };
}

function projectOutput(result = {}) {
  return {
    ok: result.ok === true,
    id: String(result.id || "").slice(0, 120),
    stream: result.stream === "stderr" ? "stderr" : "stdout",
    offset: Math.max(0, Number(result.offset) || 0),
    nextOffset: Math.max(0, Number(result.nextOffset) || 0),
    text: clip(result.text, 16_000),
    hasMore: result.hasMore === true,
    totalBytes: Math.max(0, Number(result.totalBytes) || 0),
    ...(result.code ? { code: String(result.code).slice(0, 80) } : {}),
    ...(result.error ? { error: clip(result.error, 240) } : {}),
  };
}

function readPackageJson({ workspaceRoot, fs }) {
  try {
    const file = join(workspaceRoot, "package.json");
    if (!fs.existsSync(file) || fs.statSync(file).size > MAX_PACKAGE_BYTES) return {};
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function approvalLabel(processRegistry, suffix = "") {
  const mode = processRegistry.isolationMode?.();
  const snap = processRegistry.sandboxSnapshot?.() || {};
  const network = snap.network || "off";
  const effective = effectiveNetworkMode(network);
  const label =
    mode === "isolated"
      ? ISOLATED_LABEL
      : mode === "sandbox-pending"
        ? PENDING_SANDBOX_LABEL
        : GUARDED_LABEL;
  // U7-①：白名单未实现，审批页必须显示回落后的真实状态，不能让人误以为已放行域名白名单。
  const networkLabel =
    network === "allowlist"
      ? " · 网络关闭（白名单暂不支持，已回落）"
      : effective === "on"
        ? " · 网络开启"
        : " · 网络关闭";
  return (suffix ? label + " · " + suffix : label) + networkLabel;
}

function approvalTaskForProcess({
  prepared,
  runId,
  turnId,
  gateId,
  runner,
  cleanup,
  processRegistry,
}) {
  return {
    app: "workspace-process",
    cmd: prepared.command,
    cmdText: prepared.label,
    label: approvalLabel(processRegistry, prepared.label),
    mutating: true,
    source: "local",
    capability: "write-user",
    level: "write-user",
    reason:
      "项目命令会以当前用户权限执行，必须由用户确认；网络=" +
      (processRegistry.sandboxSnapshot?.()?.networkEffective || "off"),
    origin: "work:" + runId,
    runId,
    turnId,
    argv: [prepared.command, ...prepared.args].slice(0, 16),
    approvalWaitMs: prepared.timeoutMs + 60_000,
    workGateId: gateId,
    cleanup,
    runner,
  };
}

export function createProcessToolDescriptors({
  processRegistry,
  workspaceRoot,
  workspaceService = null,
  runStore = null,
  gateRunners,
  fs = nodeFs,
} = {}) {
  if (!processRegistry) throw new Error("process tools 需要 processRegistry");
  if (!workspaceRoot) throw new Error("process tools 需要 workspaceRoot");
  if (!(gateRunners instanceof Map)) throw new Error("process tools 需要 gateRunners Map");
  const processPending = new Map();
  const verificationPending = new Map();

  function clearPending(map, runId, gateId) {
    const current = map.get(runId);
    if (current?.gateId === gateId) map.delete(runId);
    gateRunners.delete(gateId);
  }

  function processDescriptor() {
    const definition = modelDefinition("process_run");
    return {
      definition: {
        name: definition.function.name,
        description: definition.function.description,
        parameters: definition.function.parameters,
        effects: ["process", "fs.write"],
        risk: "write",
      },
      modelDefinition: definition,
      approvalMode: "await",
      approvalTask: (args, context = {}) => {
        const runId = String(context.runId || "");
        const turnId = String(context.turnId || "");
        if (processPending.has(runId))
          return fail("PROCESS_ALREADY_PENDING", "当前运行已有待审批进程");
        const prepared = processRegistry.preview?.({
          runId,
          command: String(args.command || ""),
          args: args.args || [],
          cwd: String(args.cwd || "."),
          timeoutMs: args.timeoutMs,
        }) || {
          ok: true,
          command: String(args.command || ""),
          args: args.args || [],
          timeoutMs: 120_000,
          label: String(args.command || ""),
        };
        if (!prepared.ok) return prepared;
        const gateId = "process:" + randomBytes(8).toString("hex");
        const cleanup = () => clearPending(processPending, runId, gateId);
        const runner = {
          runId,
          result: null,
          run: async () => {
            runner.result = await processRegistry.run({
              runId,
              command: prepared.command,
              args: prepared.args,
              cwd: prepared.cwd || String(args.cwd || "."),
              timeoutMs: prepared.timeoutMs,
              signal: context.signal || null,
            });
            return runner.result;
          },
        };
        gateRunners.set(gateId, runner);
        processPending.set(runId, { gateId, runner });
        return approvalTaskForProcess({
          prepared,
          runId,
          turnId,
          gateId,
          runner,
          cleanup,
          processRegistry,
        });
      },
      handler: async (_args, context = {}) => {
        const runId = String(context.runId || "");
        const pending = processPending.get(runId);
        if (!pending) return fail("PROCESS_RUN_MISSING", "找不到已批准的进程");
        processPending.delete(runId);
        gateRunners.delete(pending.gateId);
        return pending.runner.result || fail("PROCESS_NOT_STARTED", "审批通过但进程未启动");
      },
      project: projectProcess,
      policyHint: (args) => ({ writePaths: [String(args.cwd || ".")] }),
    };
  }

  function verificationDescriptor() {
    const definition = modelDefinition("verification_run");
    return {
      definition: {
        name: definition.function.name,
        description: definition.function.description,
        parameters: definition.function.parameters,
        effects: ["process"],
        risk: "write",
      },
      modelDefinition: definition,
      approvalMode: "await",
      approvalTask: (args, context = {}) => {
        const runId = String(context.runId || "");
        const turnId = String(context.turnId || "");
        if (verificationPending.has(runId)) {
          return fail("VERIFICATION_ALREADY_PENDING", "当前运行已有待审批验证");
        }
        const packageJson = readPackageJson({ workspaceRoot, fs });
        let explicit;
        if (Array.isArray(args.commands) && args.commands.length) {
          explicit = args.commands;
        } else if (Array.isArray(args.scripts) && args.scripts.length) {
          explicit = [];
          for (const name of args.scripts.slice(0, 8)) {
            if (typeof packageJson?.scripts?.[name] !== "string") {
              return fail("UNKNOWN_VERIFICATION_SCRIPT", "package.json 中没有验证脚本：" + name);
            }
            explicit.push({
              command: "npm",
              args: ["run", String(name)],
              label: "npm run " + name,
            });
          }
        }
        const agents = workspaceService?.rulesFor?.(".")?.blocks || [];
        const plan = selectVerificationPlan({ explicit, agents, packageJson });
        if (!plan.ok) return plan;
        const gateId = "verify:" + randomBytes(8).toString("hex");
        const cleanup = () => clearPending(verificationPending, runId, gateId);
        const runner = {
          runId,
          result: null,
          run: async () => {
            const startedAt = Date.now();
            const results = [];
            let ok = true;
            for (const command of plan.commands) {
              const result = await processRegistry.run({
                runId,
                command: command.command,
                args: command.args,
                cwd: ".",
                timeoutMs: 10 * 60 * 1000,
                signal: context.signal || null,
              });
              results.push({
                label: command.label,
                ...(Number.isInteger(result.exitCode) ? { exitCode: result.exitCode } : {}),
                ...(result.stdout?.outputId ? { outputId: result.stdout.outputId } : {}),
                durationMs: Number(result.durationMs) || 0,
                ...(result.code ? { code: result.code } : {}),
                previews: result.previews,
              });
              if (!result.ok) {
                ok = false;
                break;
              }
            }
            const verification = {
              status: ok ? "passed" : "failed",
              source: plan.source,
              commands: results,
              startedAt,
              finishedAt: Date.now(),
            };
            if (runStore) recordVerification({ runStore, runId, verification });
            runner.result = {
              ok,
              id: gateId,
              status: verification.status,
              source: plan.source,
              commands: results,
              durationMs: verification.finishedAt - startedAt,
            };
            return runner.result;
          },
        };
        const preview = plan.commands.map((item) => item.label).join("\n");
        gateRunners.set(gateId, runner);
        verificationPending.set(runId, { gateId, runner });
        return {
          app: "workspace-verification",
          cmd: "verify",
          cmdText: preview.slice(0, 1000),
          label: approvalLabel(processRegistry, "验证 " + plan.commands.length + " 条命令"),
          mutating: true,
          source: "local",
          capability: "write-user",
          level: "write-user",
          reason:
            "项目验证会执行本机命令，必须由用户确认；网络=" +
            (processRegistry.sandboxSnapshot?.()?.networkEffective || "off"),
          origin: "work:" + runId,
          runId,
          turnId,
          argv: plan.commands.map((item) => [item.command, ...item.args].join(" ")).slice(0, 8),
          approvalWaitMs: 11 * 60 * 1000,
          workGateId: gateId,
          cleanup,
          runner,
        };
      },
      handler: async (_args, context = {}) => {
        const runId = String(context.runId || "");
        const pending = verificationPending.get(runId);
        if (!pending) return fail("VERIFICATION_RUN_MISSING", "找不到已批准的验证");
        verificationPending.delete(runId);
        gateRunners.delete(pending.gateId);
        return pending.runner.result || fail("VERIFICATION_NOT_RUN", "审批通过但验证未运行");
      },
      project: projectVerification,
      policyHint: () => ({}),
    };
  }

  function outputDescriptor() {
    const definition = modelDefinition("process_output");
    return {
      definition: {
        name: definition.function.name,
        description: definition.function.description,
        parameters: definition.function.parameters,
        effects: ["fs.read"],
        risk: "read",
      },
      modelDefinition: definition,
      handler: async (args, context = {}) =>
        processRegistry.readOutput({
          runId: String(context.runId || ""),
          id: String(args.id || ""),
          offset: args.offset,
          limit: args.limit,
        }),
      project: projectOutput,
      policyHint: () => ({}),
      approvalMode: "none",
    };
  }

  function stopDescriptor() {
    const definition = modelDefinition("process_stop");
    return {
      definition: {
        name: definition.function.name,
        description: definition.function.description,
        parameters: definition.function.parameters,
        effects: ["task.read"],
        risk: "read",
      },
      modelDefinition: definition,
      handler: async (args, context = {}) =>
        processRegistry.stop(String(args.id || ""), String(context.runId || ""), "模型请求停止"),
      project: projectProcess,
      policyHint: () => ({}),
      approvalMode: "none",
    };
  }

  return [processDescriptor(), verificationDescriptor(), outputDescriptor(), stopDescriptor()];
}
