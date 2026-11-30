/**
 * CLI-Anything · 插件命令包（P2）
 *
 * 插件是 userData/plugins/<id>/manifest.json 描述的「命令预设包」：
 *   - 不定义 exe、不执行脚本；每条命令 target 必须指向 runner 固定模板白名单；
 *   - args 是常量预设，只做 shell 元字符与长度校验；@ 引用仍走本地文件白名单；
 *   - 写操作照旧进同一个确认闸，外部不能自确认。
 *
 * 因此插件只暴露「更顺手的命令别名 + 固定参数」，不扩大执行面。
 * 纯模块：fs / 目录由参数注入，可被 Node 直接导入自检。
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import {
  CAPABILITIES,
  capabilityLabel,
  declaredCapability,
  rankCapability,
} from "./capabilities.mjs";

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const CMD_RE = /^[a-z][a-z0-9-]{0,31}$/;
const SHELL_RE = /[;`|<>$\r\n\\]/;
const MAX_COMMANDS = 20;
const MAX_ARGS = 8;
const MAX_ARG_LEN = 80;

export function validateManifest(raw, allowedTargets) {
  const err = (msg) => {
    throw new Error("插件清单无效：" + msg);
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) err("根节点必须是对象");
  const id = String(raw.id || "");
  if (!ID_RE.test(id)) err("id 需为 2–32 位小写字母/数字/短横线");
  const name = String(raw.name || "").trim();
  if (!name || name.length > 60) err("name 需为 1–60 字符");
  const version = String(raw.version || "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) err("version 需为 x.y.z");
  const commands = raw.commands;
  if (!commands || typeof commands !== "object" || Array.isArray(commands))
    err("commands 必须是对象");
  const keys = Object.keys(commands);
  if (!keys.length || keys.length > MAX_COMMANDS) err("commands 数量需在 1–" + MAX_COMMANDS);
  const allowed =
    allowedTargets && typeof allowedTargets.has === "function"
      ? allowedTargets
      : new Set(Object.keys(allowedTargets || {}));
  // P2 能力矩阵：runner 模板本身带 capability，清单声明低于实际时强制升级。
  // 传 Set 的旧调用没有能力信息，按 read 处理，行为不变。
  const templates =
    allowedTargets && typeof allowedTargets.has === "function" ? {} : allowedTargets || {};
  const out = {};
  for (const key of keys) {
    if (!CMD_RE.test(key)) err("命令名无效：" + key);
    const c = commands[key];
    if (!c || typeof c !== "object") err("命令定义无效：" + key);
    const target = String(c.target || "");
    if (!allowed.has(target)) err("命令 " + key + " 的 target 不在白名单：" + target);
    const args = Array.isArray(c.args) ? c.args : [];
    if (args.length > MAX_ARGS) err("命令 " + key + " 参数过多");
    const cleanArgs = args.map((a) => {
      const s = String(a ?? "");
      if (!s || s.length > MAX_ARG_LEN || SHELL_RE.test(s)) err("命令 " + key + " 含非法参数");
      return s;
    });
    const capability = String(templates[target]?.capability || CAPABILITIES.READ);
    const declared = declaredCapability(!!c.mutating);
    const escalated = rankCapability(capability) > rankCapability(declared);
    out[key] = {
      label: String(c.label || key).slice(0, 80),
      mutating: !!c.mutating || escalated,
      target,
      args: cleanArgs,
      refArg: !!c.refArg,
      capability,
      declaredCapability: declared,
      escalated,
      escalationReason: escalated
        ? "清单声明「" +
          capabilityLabel(declared) +
          "」，实际能力「" +
          capabilityLabel(capability) +
          "」，已按实际能力升级"
        : "",
    };
  }
  return {
    id,
    name,
    version,
    description: String(raw.description || "").slice(0, 160),
    commands: out,
  };
}

/**
 * @param {object} deps
 * @param {string} deps.dir          插件根目录（userData/plugins）
 * @param {object} deps.allowedTargets runner 固定模板 key 集合
 * @param {Function} [deps.log]
 */
export function createPlugins({
  dir,
  allowedTargets,
  log,
  fs = { readFileSync, readdirSync, existsSync },
} = {}) {
  if (!dir) throw new Error("plugins 需要 dir");
  const logger = typeof log === "function" ? log : () => {};
  const loaded = new Map(); // id -> manifest
  const disabled = new Set();
  const invalid = [];

  function refresh() {
    loaded.clear();
    invalid.length = 0;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return { installed: [], invalid: [] };
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = join(dir, entry.name, "manifest.json");
      try {
        if (!fs.existsSync(file)) throw new Error("缺少 manifest.json");
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        const manifest = validateManifest(raw, allowedTargets);
        if (manifest.id !== entry.name) throw new Error("id 与目录名不一致");
        loaded.set(manifest.id, manifest);
      } catch (e) {
        const msg = String(e?.message || e).slice(0, 200);
        invalid.push({ dir: entry.name, error: msg });
        logger("[cli-plugins] 跳过无效插件 " + entry.name + "：" + msg);
      }
    }
    return snapshot();
  }

  function appById(id) {
    const key = String(id || "").toLowerCase();
    if (!loaded.has(key) || disabled.has(key)) return null;
    const m = loaded.get(key);
    const commands = {};
    for (const [name, c] of Object.entries(m.commands)) {
      commands[name] = {
        label: c.label,
        mutating: c.mutating,
        refArg: c.refArg,
        target: c.target,
        presetArgs: c.args,
        capability: c.capability,
        declaredCapability: c.declaredCapability,
        escalated: c.escalated,
        escalationReason: c.escalationReason,
      };
    }
    return { id: key, label: m.name, version: m.version, plugin: true, commands };
  }

  function has(id) {
    return !!appById(String(id || "").toLowerCase());
  }

  function list() {
    return [...loaded.keys()]
      .filter((id) => !disabled.has(id))
      .map(appById)
      .filter(Boolean);
  }

  function snapshot() {
    return {
      installed: [...loaded.keys()].map((id) => ({
        id,
        name: loaded.get(id).name,
        version: loaded.get(id).version,
        enabled: !disabled.has(id),
        commands: Object.keys(loaded.get(id).commands),
      })),
      invalid: [...invalid],
      disabled: [...disabled],
    };
  }

  function setEnabled(id, enabled) {
    const key = String(id || "").toLowerCase();
    if (!loaded.has(key)) return { ok: false, code: "UNKNOWN_PLUGIN", msg: "没有这个插件" };
    if (enabled) disabled.delete(key);
    else disabled.add(key);
    return { ok: true, plugin: appById(key) };
  }

  return { refresh, has, list, appById, snapshot, setEnabled };
}
