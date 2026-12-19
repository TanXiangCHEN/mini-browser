/** Trusted verification selection and bounded run-state projection. */

export const MAX_VERIFICATION_COMMANDS = 8;
export const MAX_VERIFICATION_FIELD_CHARS = 4_096;

const VERIFICATION_STATUSES = new Set([
  "not-run",
  "running",
  "passed",
  "failed",
  "skipped",
  "no-verification",
]);
const VERIFICATION_SOURCES = new Set(["run", "agents", "package", "none"]);
const PACKAGE_SCRIPT_ORDER = ["typecheck", "test", "lint"];

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function cleanText(value, max = MAX_VERIFICATION_FIELD_CHARS) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

function commandLabel(command, args, explicit) {
  const label = cleanText(explicit || "", 160);
  if (label) return label;
  return [command, ...args].join(" ").slice(0, 160);
}

function normalizeCommand(raw) {
  let command = "";
  let args = [];
  if (Array.isArray(raw)) {
    [command, ...args] = raw;
  } else if (raw && typeof raw === "object") {
    command = raw.command;
    args = raw.args === undefined ? [] : raw.args;
  } else {
    return fail("BAD_VERIFICATION_COMMAND", "验证命令必须使用 argv 对象或数组");
  }
  const executable = cleanText(command, 512);
  if (!executable || /\s|[\u0000-\u001f\u007f]/.test(executable)) {
    return fail("BAD_VERIFICATION_COMMAND", "验证命令必须是单个可执行文件名");
  }
  if (!Array.isArray(args) || args.length > 64) {
    return fail("BAD_VERIFICATION_COMMAND", "验证参数必须是有界数组");
  }
  const normalizedArgs = [];
  for (const value of args) {
    const arg = String(value ?? "");
    if (arg.length > MAX_VERIFICATION_FIELD_CHARS || /[\u0000-\u001f\u007f]/.test(arg)) {
      return fail("BAD_VERIFICATION_COMMAND", "验证参数包含控制字符或超过长度上限");
    }
    normalizedArgs.push(arg);
  }
  return {
    ok: true,
    command: {
      command: executable,
      args: normalizedArgs,
      label: commandLabel(executable, normalizedArgs, raw?.label),
    },
  };
}

function normalizeCommands(values) {
  if (!Array.isArray(values) || !values.length) {
    return fail("NO_VERIFICATION", "没有可执行的验证命令");
  }
  if (values.length > MAX_VERIFICATION_COMMANDS) {
    return fail("TOO_MANY_VERIFICATION_COMMANDS", "验证命令数量超过上限");
  }
  const commands = [];
  for (const value of values) {
    const normalized = normalizeCommand(value);
    if (!normalized.ok) return normalized;
    commands.push(normalized.command);
  }
  return { ok: true, commands };
}

function agentsTextOf({ agentsText = "", agents = [] } = {}) {
  if (typeof agentsText === "string" && agentsText) return agentsText;
  if (!Array.isArray(agents)) return "";
  return agents
    .map((block) => String(block?.text || ""))
    .filter(Boolean)
    .join("\n\n");
}

export function extractAgentsVerification(input = {}) {
  const text = agentsTextOf(input);
  const notices = [];
  const pattern = /<!--\s*omnibox-verification\s*([\s\S]*?)-->/gi;
  for (const match of text.matchAll(pattern)) {
    const raw = String(match[1] || "").trim();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      notices.push({ code: "AGENTS_METADATA_INVALID", message: "AGENTS 验证元数据不是合法 JSON" });
      continue;
    }
    if (!Array.isArray(parsed)) {
      notices.push({ code: "AGENTS_METADATA_INVALID", message: "AGENTS 验证元数据必须是数组" });
      continue;
    }
    const normalized = normalizeCommands(parsed);
    if (!normalized.ok) {
      notices.push({ code: "AGENTS_METADATA_INVALID", message: normalized.error });
      continue;
    }
    return { ok: true, commands: normalized.commands, notices };
  }
  return { ok: false, commands: [], notices };
}

function packageVerification(packageJson = {}) {
  const scripts =
    packageJson?.scripts && typeof packageJson.scripts === "object" ? packageJson.scripts : {};
  const commands = PACKAGE_SCRIPT_ORDER.filter(
    (name) => typeof scripts[name] === "string" && scripts[name].trim(),
  ).map((name) => ({
    command: "npm",
    args: ["run", name],
    label: "npm run " + name,
  }));
  return commands.length ? { ok: true, commands } : fail("NO_VERIFICATION", "没有找到可信验证命令");
}

export function selectVerificationPlan({
  explicit = undefined,
  agentsText = "",
  agents = [],
  packageJson = {},
} = {}) {
  const notices = [];
  if (explicit !== undefined) {
    const normalized = normalizeCommands(explicit);
    if (normalized.ok) return { ok: true, source: "run", commands: normalized.commands, notices };
    if (normalized.code !== "NO_VERIFICATION") return normalized;
  }

  const fromAgents = extractAgentsVerification({ agentsText, agents });
  notices.push(...fromAgents.notices);
  if (fromAgents.ok) return { ok: true, source: "agents", commands: fromAgents.commands, notices };

  const fromPackage = packageVerification(packageJson);
  if (fromPackage.ok)
    return { ok: true, source: "package", commands: fromPackage.commands, notices };
  return {
    ...fail("NO_VERIFICATION", "没有找到可信验证命令"),
    source: "none",
    commands: [],
    notices,
  };
}

export function sanitizeVerificationRecord(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fail("BAD_VERIFICATION", "验证状态必须是对象");
  }
  const status = String(value.status || "");
  const source = String(value.source || "none");
  if (!VERIFICATION_STATUSES.has(status)) return fail("BAD_VERIFICATION", "验证状态不合法");
  if (!VERIFICATION_SOURCES.has(source)) return fail("BAD_VERIFICATION", "验证来源不合法");
  if (!Array.isArray(value.commands)) return fail("BAD_VERIFICATION", "验证命令结果必须是数组");
  const commands = value.commands.slice(0, MAX_VERIFICATION_COMMANDS).map((item) => {
    const exitCode = Number(item?.exitCode);
    const durationMs = Number(item?.durationMs);
    return {
      label: cleanText(item?.label, 160),
      ...(Number.isInteger(exitCode) ? { exitCode } : {}),
      ...(item?.outputId ? { outputId: cleanText(item.outputId, 80) } : {}),
      ...(Number.isFinite(durationMs) && durationMs >= 0
        ? { durationMs: Math.floor(durationMs) }
        : {}),
    };
  });
  return {
    ok: true,
    verification: {
      status,
      source,
      commands,
      ...(Number.isFinite(value.startedAt)
        ? { startedAt: Math.max(0, Math.floor(value.startedAt)) }
        : {}),
      ...(Number.isFinite(value.finishedAt)
        ? { finishedAt: Math.max(0, Math.floor(value.finishedAt)) }
        : {}),
    },
  };
}

export function recordVerification({ runStore, runId, verification } = {}) {
  if (!runStore || typeof runStore.update !== "function") {
    return fail("RUN_STORE_UNAVAILABLE", "运行状态存储不可用");
  }
  const checked = sanitizeVerificationRecord(verification);
  if (!checked.ok) return checked;
  const updated = runStore.update(runId, { verification: checked.verification });
  if (updated?.ok === false) return updated;
  return { ok: true, verification: checked.verification, run: updated?.run };
}
