/**
 * 内置 AI 对话 · 本地提示词技能「用户级开关」
 *
 * 与 cli/skill-packs.mjs 同构但**不同文件、不同 id 域**：
 *   - skill-packs.json 只接受代码常量 SKILL_PACKS 的 id；
 *   - 本文件管本地提示词技能 id（userData/skills/local/<id>/SKILL.md），
 *     绝不写进 skill-packs.json，也不会被 createSkillBindings 当作可执行技能。
 *
 * 安全不变量：
 *   1. 清单只允许 {version:1, disabled:[id...]}；坏文件 fail-closed 为「全部禁用」，
 *      并把错误如实回显给 UI，不猜测、不半启用。
 *   2. id 必须过 SKILL_ID_RE 白名单；重复去除、数量上限 24。
 *   3. 本模块只影响 localSkillsPrompt 的文本注入，不触碰工具表、不触碰确认闸。
 *   4. 纯模块：文件 IO 由参数注入，可被 Node 直接自检。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SKILL_ID_RE } from "./local-skill-store.mjs";

export const LOCAL_SKILL_STATE_VERSION = 1;
export const MAX_DISABLED_SKILLS = 24;

export function emptyLocalSkillState() {
  return { version: LOCAL_SKILL_STATE_VERSION, disabled: [] };
}

/** 校验清单：只接受 version + disabled，id 白名单、去重、限长。 */
export function validateLocalSkillState(raw) {
  const bad = (code, msg) => ({ ok: false, code, msg });
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return bad("BAD_STATE", "本地技能开关清单根节点必须是对象");
  const extra = Object.keys(raw).filter((k) => k !== "version" && k !== "disabled");
  if (extra.length) return bad("BAD_STATE_FIELD", "清单含非法字段：" + extra.join(","));
  if (raw.version !== LOCAL_SKILL_STATE_VERSION)
    return bad("BAD_STATE_VERSION", "清单版本不支持");
  if (!Array.isArray(raw.disabled)) return bad("BAD_DISABLED", "disabled 必须是数组");
  const seen = new Set();
  const disabled = [];
  for (const item of raw.disabled.slice(0, MAX_DISABLED_SKILLS)) {
    const id = String(item || "").toLowerCase();
    if (!SKILL_ID_RE.test(id)) return bad("BAD_SKILL_ID", "非法技能 id：" + id);
    if (seen.has(id)) return bad("DUPLICATE_SKILL_ID", "技能 id 重复：" + id);
    seen.add(id);
    disabled.push(id);
  }
  return { ok: true, state: { version: LOCAL_SKILL_STATE_VERSION, disabled } };
}

/**
 * @param {object} deps
 * @param {string} deps.file 清单路径（userData/skills/local-state.json）
 * @param {object} [deps.fs]
 * @param {Function} [deps.log]
 */
export function createLocalSkillState({ file, fs = { existsSync, mkdirSync, readFileSync, writeFileSync }, log } = {}) {
  if (!file) throw new Error("local-skill-state 需要 file");
  const logger = typeof log === "function" ? log : () => {};
  let state = emptyLocalSkillState();
  let loadError = null;

  function load() {
    loadError = null;
    try {
      if (!fs.existsSync(file)) {
        state = emptyLocalSkillState();
        return { ok: true, state: snapshot(), error: null };
      }
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const v = validateLocalSkillState(raw);
      if (!v.ok) {
        // fail-closed：坏清单 = 全部禁用，不让脏数据静默进入提示词。
        state = { version: LOCAL_SKILL_STATE_VERSION, disabled: ["*"] };
        loadError = v.msg;
        logger("[local-skill-state] 清单无效，按全部禁用处理：" + v.msg);
        return { ok: false, state: snapshot(), error: v.msg };
      }
      state = v.state;
      return { ok: true, state: snapshot(), error: null };
    } catch (e) {
      state = { version: LOCAL_SKILL_STATE_VERSION, disabled: ["*"] };
      loadError = String(e?.message || e).slice(0, 200);
      return { ok: false, state: snapshot(), error: loadError };
    }
  }

  function persist() {
    try {
      const dir = dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(state, null, 2), "utf8");
      loadError = null;
      return { ok: true };
    } catch (e) {
      const msg = String(e?.message || e).slice(0, 200);
      loadError = msg;
      return { ok: false, code: "WRITE_FAILED", msg };
    }
  }

  function replace(next) {
    const v = validateLocalSkillState(next);
    if (!v.ok) return { ok: false, code: v.code, msg: v.msg };
    const before = state;
    state = v.state;
    const w = persist();
    if (!w.ok) {
      state = before;
      return w;
    }
    return { ok: true, state: snapshot() };
  }

  function setEnabled(id, enabled) {
    const key = String(id || "").toLowerCase();
    if (!SKILL_ID_RE.test(key)) return { ok: false, code: "BAD_SKILL_ID", msg: "非法技能 id" };
    const set = new Set(state.disabled.filter((x) => x !== "*"));
    if (enabled) set.delete(key);
    else set.add(key);
    return replace({ version: LOCAL_SKILL_STATE_VERSION, disabled: [...set] });
  }

  function isEnabled(id) {
    if (state.disabled.includes("*")) return false; // fail-closed
    return !state.disabled.includes(String(id || "").toLowerCase());
  }

  function snapshot() {
    return {
      version: state.version,
      disabled: [...state.disabled],
      error: loadError,
      max: MAX_DISABLED_SKILLS,
    };
  }

  function exportData() {
    return {
      ok: true,
      payload: { version: state.version, disabled: [...state.disabled], exportedAt: new Date().toISOString() },
    };
  }

  function importData(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      return { ok: false, code: "BAD_STATE", msg: "清单根节点必须是对象" };
    const fields = Object.keys(payload).filter(
      (k) => k !== "version" && k !== "disabled" && k !== "exportedAt",
    );
    if (fields.length)
      return { ok: false, code: "BAD_STATE_FIELD", msg: "清单含非法字段：" + fields.join(",") };
    return replace({ version: payload.version, disabled: payload.disabled });
  }

  void load();
  return { load, setEnabled, isEnabled, snapshot, exportData, importData, persist };
}
