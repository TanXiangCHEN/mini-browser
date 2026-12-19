/**
 * model3d · 导出登记（P1，供阶段1资产中心回溯）
 *
 * 纪律（与 file-artifacts.mjs 同款）：
 *   - 零 electron 依赖、fs 注入，Node 可直接自检；
 *   - 只存归因字段（name / kind / format / bytes / files / createdAt），
 *     绝不写入截图正文、贴图内容或工作空间绝对路径；
 *   - JSONL 追加 + 有界（默认 200 条），写失败 fail-soft（不影响导出主流程）；
 *   - listPublic() 只回投影，不回任何路径。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const MAX_RECORDS = 200;
const MAX_NAME = 200;

function cleanName(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, "_")
    .slice(0, MAX_NAME) || "未命名模型";
}

/**
 * @param {object} deps
 * @param {string} deps.file 登记文件路径（主进程注入，位于 userData 下）
 * @param {() => Date} [deps.now]
 * @param {(m: string) => void} [deps.log]
 */
export function createModel3DRegistry({ file, now = () => new Date(), log = () => {} } = {}) {
  if (typeof file !== "string" || !file) throw new Error("model3d/registry: 缺少文件路径");

  function load() {
    try {
      if (!existsSync(file)) return [];
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      const out = [];
      for (const line of lines) {
        try {
          const row = JSON.parse(line);
          if (row && typeof row === "object") out.push(row);
        } catch (_) {
          /* 跳过损坏行，不让单条脏数据拖垮整个索引 */
        }
      }
      return out.slice(-MAX_RECORDS);
    } catch (e) {
      log("model3d 登记读取失败：" + String(e?.message || e));
      return [];
    }
  }

  let records = load();

  function save() {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const body = records.map((r) => JSON.stringify(r)).join("\n") + "\n";
      writeFileSync(file, body, { mode: 0o600 });
      return true;
    } catch (e) {
      log("model3d 登记写入失败：" + String(e?.message || e));
      return false;
    }
  }

  /** 导出成功后由 service 的 onExported 调用；输入已是归因白名单字段。 */
  function record(entry = {}) {
    const stamp = now();
    const id = "m3d-" + String(entry.createdAt || stamp.toISOString()).replace(/[^0-9]/g, "").slice(-17);
    records.push({
      id,
      name: cleanName(entry.name),
      kind: /^[a-z]+$/.test(String(entry.kind || "")) ? entry.kind : "panel",
      format: String(entry.format || "glb") === "obj" ? "obj" : "glb",
      bytes: Math.max(0, Number(entry.bytes) || 0),
      files: Array.isArray(entry.files)
        ? entry.files.slice(0, 8).map((f) => cleanName(f).slice(0, 160))
        : [],
      createdAt: typeof stamp.toISOString === "function" ? stamp.toISOString() : String(entry.createdAt || ""),
    });
    if (records.length > MAX_RECORDS) records = records.slice(-MAX_RECORDS);
    save();
    return id;
  }

  /** 阶段1 资产索引投影：只回 id / 名称 / 类型 / 格式 / 字节 / 时间，无路径。 */
  function listPublic() {
    return records.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      format: r.format,
      bytes: r.bytes,
      files: Array.isArray(r.files) ? r.files.length : 0,
      createdAt: r.createdAt,
    }));
  }

  return { record, listPublic, size: () => records.length, file };
}
