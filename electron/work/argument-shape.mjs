/**
 * 工作模式 V2 · 严格参数整形
 *
 * 只实现工具 schema 需要的 JSON Schema 子集。未知字段默认拒绝，不做类型强转，
 * 不应用 default，不把任意大对象直接送进策略层或执行器。
 */

export const SHAPE_LIMITS = Object.freeze({
  depth: 6,
  objectKeys: 64,
  arrayItems: 200,
  stringChars: 64_000,
});

const SCHEMA_KEYS = new Set([
  "type",
  "description",
  "title",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "default",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "minLength",
  "maxLength",
  "pattern",
]);
const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

function fail(code, error, path = "") {
  return { ok: false, code, error, path };
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function primitive(value) {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

function validateBounds(schema) {
  for (const key of ["minimum", "maximum", "minItems", "maxItems", "minLength", "maxLength"]) {
    if (schema[key] === undefined) continue;
    if (!Number.isFinite(schema[key])) return false;
    if (["minItems", "maxItems", "minLength", "maxLength"].includes(key) && schema[key] < 0) {
      return false;
    }
  }
  if (
    Number.isFinite(schema.minimum) &&
    Number.isFinite(schema.maximum) &&
    schema.minimum > schema.maximum
  ) {
    return false;
  }
  if (
    Number.isFinite(schema.minItems) &&
    Number.isFinite(schema.maxItems) &&
    schema.minItems > schema.maxItems
  ) {
    return false;
  }
  if (
    Number.isFinite(schema.minLength) &&
    Number.isFinite(schema.maxLength) &&
    schema.minLength > schema.maxLength
  ) {
    return false;
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string") return false;
    try {
      new RegExp(schema.pattern);
    } catch {
      return false;
    }
  }
  return true;
}

function validateNode(schema, depth) {
  if (depth > SHAPE_LIMITS.depth) return fail("BAD_SCHEMA", "schema 嵌套过深");
  if (!isPlainObject(schema)) return fail("BAD_SCHEMA", "schema 节点必须是对象");
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYS.has(key)) return fail("BAD_SCHEMA", "不支持的 schema 关键字：" + key);
  }

  const type = schema.type;
  if (type !== undefined && !TYPES.has(type)) {
    return fail("BAD_SCHEMA", "不支持的 schema 类型：" + String(type));
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || !schema.enum.length || !schema.enum.every(primitive)) {
      return fail("BAD_SCHEMA", "enum 必须是非空原始值数组");
    }
  }
  if (!validateBounds(schema)) return fail("BAD_SCHEMA", "schema 边界或 pattern 不合法");

  if (type === "object") {
    if (!isPlainObject(schema.properties)) {
      return fail("BAD_SCHEMA", "object schema 缺少 properties");
    }
    if (schema.additionalProperties !== false) {
      return fail("BAD_SCHEMA", "object schema 必须设置 additionalProperties=false");
    }
    if (Object.keys(schema.properties).length > SHAPE_LIMITS.objectKeys) {
      return fail("BAD_SCHEMA", "object schema 字段过多");
    }
    const required = schema.required === undefined ? [] : schema.required;
    if (!Array.isArray(required) || !required.every((item) => typeof item === "string")) {
      return fail("BAD_SCHEMA", "required 必须是字符串数组");
    }
    if (required.some((key) => !Object.prototype.hasOwnProperty.call(schema.properties, key))) {
      return fail("BAD_SCHEMA", "required 引用了未声明字段");
    }
    for (const child of Object.values(schema.properties)) {
      const checked = validateNode(child, depth + 1);
      if (!checked.ok) return checked;
    }
  } else if (type === "array") {
    if (!isPlainObject(schema.items)) {
      return fail("BAD_SCHEMA", "array schema 缺少 items");
    }
    const checked = validateNode(schema.items, depth + 1);
    if (!checked.ok) return checked;
  } else if (
    schema.properties !== undefined ||
    schema.required !== undefined ||
    schema.additionalProperties !== undefined ||
    schema.items !== undefined
  ) {
    return fail("BAD_SCHEMA", "schema 关键字与类型不匹配");
  }
  return { ok: true };
}

export function validateShapeSchema(schema) {
  if (!isPlainObject(schema) || schema.type !== "object") {
    return fail("BAD_SCHEMA", "顶层 schema 必须是 object");
  }
  return validateNode(schema, 0);
}

function enumMatch(value, values) {
  return values.some((item) => Object.is(item, value));
}

function readBounded(value, depth) {
  if (depth > SHAPE_LIMITS.depth) return fail("BAD_ARGS", "参数嵌套过深", "$");
  if (typeof value === "string") {
    if (value.length > SHAPE_LIMITS.stringChars) return fail("BAD_ARGS", "字符串过长", "$");
    return { ok: true, value };
  }
  if (Array.isArray(value)) {
    if (value.length > SHAPE_LIMITS.arrayItems) return fail("BAD_ARGS", "数组过长", "$");
    const out = [];
    for (const item of value) {
      const shaped = readBounded(item, depth + 1);
      if (!shaped.ok) return shaped;
      out.push(shaped.value);
    }
    return { ok: true, value: out };
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > SHAPE_LIMITS.objectKeys) return fail("BAD_ARGS", "对象字段过多", "$");
    const out = {};
    for (const key of keys) {
      const shaped = readBounded(value[key], depth + 1);
      if (!shaped.ok) return shaped;
      out[key] = shaped.value;
    }
    return { ok: true, value: out };
  }
  return { ok: true, value };
}

function shapeNode(schema, value, path, depth) {
  if (depth > SHAPE_LIMITS.depth) return fail("BAD_ARGS", "参数嵌套过深", path);
  if (schema.enum && !enumMatch(value, schema.enum)) {
    return fail("BAD_ENUM", "参数不在允许枚举内", path);
  }

  const type = schema.type;
  if (type === undefined) return readBounded(value, depth);
  if (type === "null") {
    return value === null ? { ok: true, value: null } : fail("BAD_TYPE", "参数必须为 null", path);
  }
  if (type === "string") {
    if (typeof value !== "string") return fail("BAD_TYPE", "参数必须是字符串", path);
    const min = Number.isFinite(schema.minLength) ? schema.minLength : 0;
    const max = Number.isFinite(schema.maxLength) ? schema.maxLength : SHAPE_LIMITS.stringChars;
    if (value.length < min || value.length > Math.min(max, SHAPE_LIMITS.stringChars)) {
      return fail("BAD_BOUNDS", "字符串长度不合法", path);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      return fail("BAD_PATTERN", "字符串格式不合法", path);
    }
    return { ok: true, value };
  }
  if (type === "number" || type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return fail("BAD_TYPE", "参数必须是有限数字", path);
    }
    if (type === "integer" && !Number.isInteger(value)) {
      return fail("BAD_TYPE", "参数必须是整数", path);
    }
    if (Number.isFinite(schema.minimum) && value < schema.minimum) {
      return fail("BAD_BOUNDS", "数字小于下限", path);
    }
    if (Number.isFinite(schema.maximum) && value > schema.maximum) {
      return fail("BAD_BOUNDS", "数字大于上限", path);
    }
    return { ok: true, value };
  }
  if (type === "boolean") {
    return typeof value === "boolean"
      ? { ok: true, value }
      : fail("BAD_TYPE", "参数必须是布尔值", path);
  }
  if (type === "array") {
    if (!Array.isArray(value)) return fail("BAD_TYPE", "参数必须是数组", path);
    const min = Number.isFinite(schema.minItems) ? schema.minItems : 0;
    const max = Number.isFinite(schema.maxItems)
      ? Math.min(schema.maxItems, SHAPE_LIMITS.arrayItems)
      : SHAPE_LIMITS.arrayItems;
    if (value.length < min || value.length > max) {
      return fail("BAD_BOUNDS", "数组长度不合法", path);
    }
    const out = [];
    for (let index = 0; index < value.length; index++) {
      const shaped = shapeNode(schema.items, value[index], path + "[" + index + "]", depth + 1);
      if (!shaped.ok) return shaped;
      out.push(shaped.value);
    }
    return { ok: true, value: out };
  }
  if (type === "object") {
    if (!isPlainObject(value)) return fail("BAD_TYPE", "参数必须是对象", path);
    const keys = Object.keys(value);
    if (keys.length > SHAPE_LIMITS.objectKeys) {
      return fail("BAD_ARGS", "对象字段过多", path);
    }
    const properties = schema.properties;
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) {
        return fail("UNKNOWN_FIELD", "未知字段：" + key, path ? path + "." + key : key);
      }
    }
    const required = schema.required || [];
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
        return fail("MISSING_FIELD", "缺少字段：" + key, path ? path + "." + key : key);
      }
    }
    const out = {};
    for (const [key, childSchema] of Object.entries(properties)) {
      if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) continue;
      const shaped = shapeNode(childSchema, value[key], path ? path + "." + key : key, depth + 1);
      if (!shaped.ok) return shaped;
      out[key] = shaped.value;
    }
    return { ok: true, value: out };
  }
  return fail("BAD_SCHEMA", "不支持的类型：" + String(type), path);
}

export function shapeArguments(schema, args = {}) {
  const checked = validateShapeSchema(schema);
  if (!checked.ok) return checked;
  if (!isPlainObject(args)) return fail("BAD_TYPE", "工具参数必须是对象", "$");
  return shapeNode(schema, args, "", 0);
}
