/**
 * model3d · 统一服务层：截图规范化 + 路径安全 + 格式分派 + 落盘
 *
 * 安全边界（仿 docgen）：
 *   - 只写用户显式选择过的 AI 工作空间；realpath 越界一律拒绝；
 *   - 同名不覆盖，自动追加 -1 / -2；
 *   - 主进程之外拿不到任意路径写能力；
 *   - 审计只记 format / bytes / ok，不记截图正文、文件名以外的路径或标题；
 *   - 本地路线根本不需要出网：导出前先过 assertNoNetwork。
 *
 * 零 electron 依赖、零第三方库，Node 可直接自检。
 */
import { existsSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { buildGeometry, validateGeometry } from "./geometry.mjs";
import { buildGlb } from "./glb.mjs";
import { buildObj, buildMtl } from "./obj.mjs";
import { assertNoNetwork, auditRecord } from "./privacy.mjs";

export const MAX_IMAGE_BYTES = 24 * 1024 * 1024;

/** 只允许 PNG / JPEG data URL；拒绝任意外部 URL 与超长输入。 */
export function decodeScreenshot(dataUrl) {
  if (typeof dataUrl !== "string" || dataUrl.length > MAX_IMAGE_BYTES * 2)
    return { ok: false, error: "截图数据无效或过大" };
  const m = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) return { ok: false, error: "截图格式只支持 PNG / JPEG" };
  let buffer;
  try {
    buffer = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
  } catch {
    return { ok: false, error: "截图 base64 解码失败" };
  }
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES)
    return { ok: false, error: "截图字节数超出上限（24MB）" };
  const isPng = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (!isPng && !isJpeg) return { ok: false, error: "截图内容不是有效 PNG / JPEG" };
  return { ok: true, buffer, mimeType: isPng ? "image/png" : "image/jpeg" };
}

/** 从 PNG IHDR / JPEG SOF 读取像素尺寸；失败回退到调用方给的宽高。 */
export function readImageSize(buffer, mimeType) {
  try {
    if (mimeType === "image/png" && buffer.length >= 24)
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    if (mimeType === "image/jpeg") {
      let at = 2;
      while (at + 9 < buffer.length) {
        if (buffer[at] !== 0xff) break;
        const marker = buffer[at + 1];
        const len = buffer.readUInt16BE(at + 2);
        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb].includes(marker))
          return { height: buffer.readUInt16BE(at + 5), width: buffer.readUInt16BE(at + 7) };
        at += 2 + len;
      }
    }
  } catch {
    /* 回退到默认值 */
  }
  return { width: 1280, height: 720 };
}

export function safeModelName(value) {
  const s = String(value ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 80);
  return s || "网页截图模型";
}

function inside(root, target) {
  const r = resolve(root).toLowerCase();
  const t = resolve(target).toLowerCase();
  return t === r || t.startsWith(r + sep);
}

function forbiddenPath(target) {
  const p = resolve(target);
  const lower = p.toLowerCase();
  if (dirname(p) === p) return true;
  return ["\\windows\\", "\\program files\\", "\\program files (x86)\\", "\\system32\\", "/etc/", "/usr/", "/system/"].some((s) =>
    lower.includes(s),
  );
}

/**
 * @param {object} deps
 * @param {() => string|null} deps.workspacePath 当前 AI 工作空间根
 * @param {() => Date} [deps.now]
 * @param {(m: string) => void} [deps.log]
 * @param {(entry: object) => void} [deps.onExported] 导出成功后回传归因条目（供资产中心登记）
 */
export function createModel3DService({
  workspacePath,
  now = () => new Date(),
  log = () => {},
  onExported = null,
} = {}) {
  if (typeof workspacePath !== "function") throw new Error("model3d/service: 缺少 workspacePath");

  function resolveTargets({ filename, format, ext }) {
    const root = workspacePath();
    if (!root || typeof root !== "string") return { ok: false, code: "NO_WORKSPACE", error: "请先在 AI 工作空间设置里选择一个文件夹" };
    let rootReal;
    try {
      rootReal = realpathSync(root);
    } catch {
      return { ok: false, code: "NO_WORKSPACE", error: "工作空间目录已失效，请重新选择" };
    }
    const stem = safeModelName(filename) + ext;
    let full = join(rootReal, stem);
    if (!inside(rootReal, full) || forbiddenPath(full)) return { ok: false, error: "目标路径超出工作空间" };
    let n = 1;
    const base = full.slice(0, full.length - ext.length);
    while (existsSync(full)) {
      full = base + "-" + n + ext;
      n += 1;
      if (n > 999) return { ok: false, error: "同名文件过多，请换一个文件名" };
    }
    return { ok: true, path: full, stem: basename(full, ext), rootReal, format };
  }

  /** 预览几何与导出几何共用同一函数，避免「预览对、导出错」 */
  function buildFromArgs(args = {}) {
    const decoded = decodeScreenshot(args.dataUrl);
    if (!decoded.ok) return decoded;
    const size = readImageSize(decoded.buffer, decoded.mimeType);
    const p = args.params && typeof args.params === "object" ? args.params : {};
    const geometry = buildGeometry(p.kind || "panel", {
      imageWidth: Number(p.imageWidth) > 0 ? p.imageWidth : size.width,
      imageHeight: Number(p.imageHeight) > 0 ? p.imageHeight : size.height,
      thickness: p.thickness,
      border: p.border,
      corner: p.corner,
      bevel: p.bevel,
      openAngle: p.openAngle,
      segments: p.segments,
    });
    const geomErrors = validateGeometry(geometry);
    if (geomErrors.length) return { ok: false, error: "几何校验失败：" + geomErrors[0] };
    const material = normalizeMaterial(p);
    return { ok: true, decoded, geometry, material };
  }

  /** P1 材质参数收敛：只取白名单字段，越界值夹紧，绝不透传任意对象给导出层。 */
  function normalizeMaterial(p) {
    const m = p.material && typeof p.material === "object" ? p.material : {};
    return {
      borderColor: /^#?[0-9a-f]{6}$/i.test(String(m.borderColor || "").trim())
        ? String(m.borderColor).trim()
        : "#8892a6",
      roughness: Math.max(0, Math.min(1, Number(m.roughness ?? 0.9) || 0)),
      opacity: Math.max(0.1, Math.min(1, Number(m.opacity ?? 0.6) || 0)),
      doubleSided: m.doubleSided !== false,
      transparent: m.transparent === true,
    };
  }

  /** 只算几何、不写盘：给 WebGL 预览用，保证与导出的模型完全一致 */
  function previewGeometry(args = {}) {
    try {
      assertNoNetwork();
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
    const built = buildFromArgs(args);
    if (!built.ok) return built;
    return { ok: true, geometry: built.geometry, material: built.material };
  }

  /**
   * @param {object} args
   * @param {string} args.dataUrl 当前网页截图（data:image/png|jpeg;base64,...）
   * @param {'glb'|'obj'} [args.format]
   * @param {string} [args.filename] 不含扩展名
   * @param {object} [args.params] { thickness, border, imageWidth, imageHeight }
   */
  function exportModel(args = {}) {
    try {
      assertNoNetwork();
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
    const format = String(args.format || "glb").toLowerCase() === "obj" ? "obj" : "glb";
    const built = buildFromArgs(args);
    if (!built.ok) return built;
    const { decoded, geometry, material } = built;
    // MTL 需要知道几何是否分组，才能写出第二个纯色材质
    const mtlMaterial = { ...material, groups: geometry.groups };

    const resolved = resolveTargets({ filename: args.filename, format, ext: format === "glb" ? ".glb" : ".obj" });
    if (!resolved.ok) return resolved;

    let files;
    if (format === "glb") {
      files = [
        {
          name: basename(resolved.path),
          buffer: buildGlb({ geometry, imageBuffer: decoded.buffer, mimeType: decoded.mimeType, material }),
        },
      ];
    } else {
      // 贴图扩展名跟随真实编码；PNG/JPEG 混用会导致部分 3D 软件拒绝载入
      const textureName = resolved.stem + "-texture" + (decoded.mimeType === "image/jpeg" ? ".jpg" : ".png");
      const mtlName = resolved.stem + ".mtl";
      files = [
        { name: basename(resolved.path), buffer: buildObj({ geometry, textureName, mtlName, material }) },
        { name: mtlName, buffer: buildMtl({ textureName, material: mtlMaterial }) },
        { name: textureName, buffer: decoded.buffer },
      ];
    }

    const written = [];
    try {
      mkdirSync(dirname(resolved.path), { recursive: true });
      // 目录创建后再确认一次，防符号链接竞态
      if (!inside(resolved.rootReal, realpathSync(dirname(resolved.path))))
        return { ok: false, error: "目标目录超出工作空间，已拒绝写入" };
      for (const f of files) {
        const target = join(dirname(resolved.path), f.name);
        if (existsSync(target)) return { ok: false, error: "目标文件已存在，已拒绝覆盖" };
        writeFileSync(target, f.buffer);
        written.push(target);
      }
    } catch (e) {
      // fail-closed：写盘中途失败，回滚本次已写文件，不留下半成品
      for (const target of written) {
        try {
          unlinkSync(target);
        } catch {
          /* 回滚失败只记录，不改变对外失败结论 */
        }
      }
      return { ok: false, error: "写入模型失败：" + String(e?.message || e).slice(0, 200) };
    }

    const stamp = now();
    const createdAt = (stamp instanceof Date ? stamp : new Date(stamp)).toISOString();
    const bytes = files.reduce((n, f) => n + f.buffer.length, 0);
    const audit = auditRecord({ format, bytes, ok: true, now });
    log("model3d " + JSON.stringify(audit));
    // 资产登记：只回传归因字段，路径与截图正文一律不交给登记层
    if (typeof onExported === "function") {
      try {
        onExported({
          name: basename(resolved.path),
          kind: String(geometry.kind || "panel"),
          format,
          bytes,
          files: files.map((f) => f.name),
          createdAt,
        });
      } catch (e) {
        log("model3d 登记失败（不影响导出）：" + String(e?.message || e));
      }
    }
    return {
      ok: true,
      format,
      path: resolved.path,
      name: basename(resolved.path),
      bytes,
      files: files.map((f) => ({ name: f.name, bytes: f.buffer.length })),
      createdAt,
      geometry: { kind: geometry.kind, width: geometry.width, height: geometry.height, thickness: geometry.thickness },
    };
  }

  function status() {
    const root = workspacePath();
    let workspaceReady = false;
    try {
      workspaceReady = !!root && !!realpathSync(root);
    } catch {
      workspaceReady = false;
    }
    return {
      ok: true,
      workspaceReady,
      formats: ["glb", "obj"],
      online: false,
      note: "本地贴图到基础几何体，非 AI 图生 3D；全程零联网",
    };
  }

  return { exportModel, previewGeometry, status, decodeScreenshot, readImageSize, resolveTargets };
}
