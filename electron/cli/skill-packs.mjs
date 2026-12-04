/**
 * CLI-Anything · 阶段6 本机技能包清单（只做开关，不定义命令）
 *
 * 安全不变量：
 *   - 文件里只允许 version + enabled 两个字段；enabled 必须命中代码常量 SKILL_PACKS。
 *   - 文件不能提供 target / preset / mutating / argv；执行声明只来自 skills.mjs 的代码常量。
 *   - 坏文件 fail-closed 为空清单，并把错误如实回显给 UI，不猜测、不半信半疑地执行。
 *   - 所有写入先过同一份校验；落盘失败回滚内存态，避免「界面显示已启用但实际没生效」。
 *
 * 纯模块：文件 IO 由参数注入，可被 Node 直接自检。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  SKILL_PACKS,
  SKILL_MANIFEST_VERSION,
  emptySkillManifest,
  validateSkillManifest,
} from "./skills.mjs";

export { validateSkillManifest, SKILL_MANIFEST_VERSION };

/**
 * @param {object} deps
 * @param {string} deps.file 清单路径（userData/skills/skill-packs.json）
 * @param {Function} [deps.log]
 */
export function createSkillPacks({
  file,
  log,
  fs = { readFileSync, writeFileSync, existsSync, mkdirSync },
} = {}) {
  if (!file) throw new Error("skill-packs 需要 file");
  const logger = typeof log === "function" ? log : () => {};
  let manifest = emptySkillManifest();
  let loadError = null;

  function load() {
    loadError = null;
    try {
      if (!fs.existsSync(file)) {
        manifest = emptySkillManifest();
        return { ok: true, manifest: snapshot(), error: null };
      }
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const v = validateSkillManifest(raw);
      if (!v.ok) {
        manifest = emptySkillManifest();
        loadError = v.msg;
        logger("[skill-packs] 清单无效，按空清单处理：" + v.msg);
        return { ok: false, manifest: snapshot(), error: v.msg };
      }
      manifest = v.manifest;
      return { ok: true, manifest: snapshot(), error: null };
    } catch (e) {
      manifest = emptySkillManifest();
      loadError = String(e?.message || e).slice(0, 200);
      return { ok: false, manifest: snapshot(), error: loadError };
    }
  }

  function persist() {
    try {
      const dir = dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(manifest, null, 2), "utf8");
      loadError = null;
      return { ok: true };
    } catch (e) {
      const msg = String(e?.message || e).slice(0, 200);
      loadError = msg;
      return { ok: false, code: "WRITE_FAILED", msg };
    }
  }

  /** 先校验再替换；失败保留旧清单，不产生「半启用」状态 */
  function replace(next) {
    const v = validateSkillManifest(next);
    if (!v.ok) return { ok: false, code: v.code, msg: v.msg };
    const before = manifest;
    manifest = v.manifest;
    const w = persist();
    if (!w.ok) {
      manifest = before;
      return w;
    }
    return { ok: true, manifest: snapshot() };
  }

  function list() {
    return [...manifest.enabled];
  }

  function setEnabled(id, enabled) {
    const key = String(id || "").toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(SKILL_PACKS, key))
      return { ok: false, code: "UNKNOWN_SKILL_PACK", msg: "未知技能包：" + key };
    const next = new Set(manifest.enabled);
    if (enabled) next.add(key);
    else next.delete(key);
    return replace({ version: SKILL_MANIFEST_VERSION, enabled: [...next] });
  }

  function exportData() {
    return {
      ok: true,
      payload: {
        version: SKILL_MANIFEST_VERSION,
        enabled: [...manifest.enabled],
        exportedAt: new Date().toISOString(),
      },
    };
  }

  function importData(payload) {
    // 导出文件的 exportedAt 只是元信息，不参与校验；只取白名单字段。
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      return { ok: false, code: "BAD_MANIFEST", msg: "技能包清单根节点必须是对象" };
    const fields = Object.keys(payload).filter(
      (k) => k !== "version" && k !== "enabled" && k !== "exportedAt",
    );
    if (fields.length)
      return {
        ok: false,
        code: "BAD_MANIFEST_FIELD",
        msg: "技能包清单含非法字段：" + fields.join(","),
      };
    return replace({ version: payload.version, enabled: payload.enabled });
  }

  function snapshot() {
    return {
      version: manifest.version,
      enabled: [...manifest.enabled],
      error: loadError,
      max: Object.keys(SKILL_PACKS).length,
    };
  }

  void load();
  return { load, list, setEnabled, exportData, importData, snapshot, persist };
}
