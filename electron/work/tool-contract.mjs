/**
 * 工作模式 V2 · 静态工具契约
 *
 * P0 只描述工具，不执行工具。这里锁定三类边界：
 * 1. 模型只能看到 name / description / parameters；
 * 2. 审批、开关、沙箱、令牌等控制字段不能出现在工具参数里；
 * 3. 未开启的桌面、网络和系统能力不会出现在模型工具表。
 */

export const WORK_EFFECTS = Object.freeze({
  FS_READ: "fs.read",
  FS_WRITE: "fs.write",
  PROCESS: "process",
  NETWORK: "network",
  BROWSER_READ: "browser.read",
  BROWSER_WRITE: "browser.write",
  DESKTOP_READ: "desktop.read",
  DESKTOP_WRITE: "desktop.write",
  EXTERNAL_READ: "external.read",
  EXTERNAL_WRITE: "external.write",
  TASK_READ: "task.read",
  SYSTEM: "system",
});

export const WORK_TOOL_RISKS = Object.freeze({
  READ: "read",
  WRITE: "write",
  DESTRUCTIVE: "destructive",
});

const EFFECT_SET = new Set(Object.values(WORK_EFFECTS));
const RISK_SET = new Set(Object.values(WORK_TOOL_RISKS));
const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const TOOL_FIELDS = new Set(["name", "description", "parameters", "effects", "risk"]);
const CONTROL_FIELDS = new Set([
  "approve",
  "approved",
  "confirm",
  "enabled",
  "resume",
  "halt",
  "token",
  "scope",
  "permission",
  "sandbox",
]);

function reject(code, error) {
  return { ok: false, code, error };
}

function hasControlField(schema, allowEnabled = false) {
  if (!schema || typeof schema !== "object") return false;
  if (Array.isArray(schema)) return schema.some(hasControlField);
  const props = schema.properties;
  if (props && typeof props === "object" && !Array.isArray(props)) {
    for (const [key, child] of Object.entries(props)) {
      const lowered = key.toLowerCase();
      if ((!allowEnabled || lowered !== "enabled") && CONTROL_FIELDS.has(lowered)) return true;
      if (hasControlField(child, allowEnabled)) return true;
    }
  }
  if (hasControlField(schema.items)) return true;
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(schema[key]) && schema[key].some(hasControlField)) return true;
  }
  return false;
}

export function validateToolDefinition(def) {
  if (!def || typeof def !== "object" || Array.isArray(def)) {
    return reject("BAD_TOOL", "工具定义必须是对象");
  }
  for (const key of Object.keys(def)) {
    if (!TOOL_FIELDS.has(key)) return reject("UNKNOWN_TOOL_FIELD", "工具定义含未知字段：" + key);
  }
  if (typeof def.name !== "string" || !NAME_RE.test(def.name)) {
    return reject("BAD_TOOL_NAME", "工具名只能使用小写字母、数字和下划线");
  }
  if (
    typeof def.description !== "string" ||
    !def.description.trim() ||
    def.description.length > 500
  ) {
    return reject("BAD_DESCRIPTION", "工具描述为空或过长");
  }
  if (!def.parameters || typeof def.parameters !== "object" || Array.isArray(def.parameters)) {
    return reject("BAD_PARAMETERS", "工具参数必须是 JSON Schema 对象");
  }
  if (def.parameters.type !== "object" || def.parameters.additionalProperties !== false) {
    return reject("BAD_PARAMETERS", "顶层参数必须禁止未知字段");
  }
  if (hasControlField(def.parameters, def.name === "automation_pause")) {
    return reject("CONTROL_FIELD_EXPOSED", "工具参数不得暴露审批或模式控制字段");
  }
  if (
    !Array.isArray(def.effects) ||
    !def.effects.length ||
    new Set(def.effects).size !== def.effects.length
  ) {
    return reject("BAD_EFFECTS", "工具 effect 必须是非空且不重复的数组");
  }
  for (const effect of def.effects) {
    if (!EFFECT_SET.has(effect)) return reject("BAD_EFFECT", "未知工具 effect：" + effect);
  }
  if (!RISK_SET.has(def.risk)) return reject("BAD_RISK", "未知工具风险：" + def.risk);
  return {
    ok: true,
    value: Object.freeze({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      effects: Object.freeze(def.effects.slice()),
      risk: def.risk,
    }),
  };
}

export function toOpenAiTool(def) {
  return {
    type: "function",
    function: {
      name: def.name,
      description: def.description,
      parameters: def.parameters,
    },
  };
}

function visibilityReason(def, config = {}) {
  const effects = new Set(Array.isArray(def.effects) ? def.effects : []);
  const sandbox = String(config.sandbox || "workspace-write");
  const network = String(config.network || "off");
  const desktop = String(config.desktop || "off");

  if ([...effects].some((effect) => effect.startsWith("desktop.")) && desktop === "off") {
    return "DESKTOP_DISABLED";
  }
  if (effects.has(WORK_EFFECTS.SYSTEM) && sandbox !== "full-access") {
    return "FULL_ACCESS_REQUIRED";
  }
  if (effects.has(WORK_EFFECTS.NETWORK) && network === "off") {
    return "NETWORK_DISABLED";
  }
  if (effects.has(WORK_EFFECTS.PROCESS) && sandbox === "read-only") {
    return "READ_ONLY_PROCESS";
  }
  if (
    sandbox === "read-only" &&
    [...effects].some((effect) => ["fs.write", "browser.write", "external.write"].includes(effect))
  ) {
    return "READ_ONLY_WRITE";
  }
  return "";
}

export function toolVisible(def, config) {
  return visibilityReason(def, config) === "";
}

export function validateToolCatalog(defs, config = {}) {
  if (!Array.isArray(defs)) return reject("BAD_CATALOG", "工具表必须是数组");
  const exposed = [];
  const hidden = [];
  const seen = new Set();
  for (const def of defs) {
    const checked = validateToolDefinition(def);
    if (!checked.ok) return checked;
    if (seen.has(checked.value.name)) {
      return reject("DUPLICATE_TOOL", "工具名重复：" + checked.value.name);
    }
    seen.add(checked.value.name);
    const reason = visibilityReason(checked.value, config);
    if (reason) hidden.push({ name: checked.value.name, reason });
    else exposed.push(checked.value);
  }
  return { ok: true, exposed, hidden };
}
