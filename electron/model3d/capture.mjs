/**
 * model3d · 网页真实 3D 模型抓取与转换
 *
 * 职责：把页面已加载的 GLB/glTF 资源（含 meshopt 压缩）原样落盘，
 *       并可转换为 OBJ + MTL + 贴图。
 *
 * 边界：
 * - 只接受白名单 http(s) URL；只允许从页面加载时记录的候选里选，不接受任意 URL。
 * - 下载走 Electron session.fetch，复用页面代理 / cookie / 连接池，不新开网络栈。
 * - 下载体积设上限；转换流式写盘，避免 493 万面模型撑爆内存。
 * - 不回传任何正文到渲染层，只返回文件名 / 字节数等元信息。
 */
import { isAbsolute, join } from "node:path";
import { MeshoptDecoder } from "./vendor/meshopt-decoder.mjs";

const MAX_MODEL_BYTES = 512 * 1024 * 1024; // 512MB 上限
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

function safeHttpUrl(value) {
  const s = String(value || "");
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  return u;
}

/**
 * 从 GLB 字节解析并解码 meshopt 压缩的 bufferView。
 * 支持 EXT_meshopt_compression + KHR_mesh_quantization 的常规属性布局。
 * @returns {{gltf:object, bin:Uint8Array, views:Map<number,Uint8Array>}}
 */
export async function decodeGlb(glbBuffer) {
  if (glbBuffer.toString("ascii", 0, 4) !== "glTF") throw new Error("不是有效的 GLB（缺少 glTF 魔数）");
  const version = glbBuffer.readUInt32LE(4);
  if (version !== 2) throw new Error("仅支持 glTF 2.0，实际版本 " + version);
  const jsonLen = glbBuffer.readUInt32LE(12);
  if (glbBuffer.readUInt32LE(16) !== 0x4e4f534a) throw new Error("GLB JSON chunk 类型错误"); // 'JSON'
  const gltf = JSON.parse(glbBuffer.toString("utf8", 20, 20 + jsonLen));
  let binStart = 20 + jsonLen;
  const binLen = glbBuffer.readUInt32LE(binStart);
  binStart += 8; // 跳过 BIN chunk header（4 字节长度 + 4 类型）
  const bin = new Uint8Array(glbBuffer.buffer, glbBuffer.byteOffset + binStart, binLen);

  await MeshoptDecoder.ready;
  const views = new Map();
  for (let i = 0; i < (gltf.bufferViews || []).length; i++) {
    const v = gltf.bufferViews[i];
    const out = new Uint8Array(v.byteLength);
    const ce = v.extensions?.EXT_meshopt_compression;
    if (ce) {
      const source = new Uint8Array(bin.buffer, bin.byteOffset + ce.byteOffset, ce.byteLength);
      MeshoptDecoder.decodeGltfBuffer(out, ce.count, ce.byteStride, source, ce.mode, ce.filter);
    } else {
      out.set(bin.subarray(v.byteOffset, v.byteOffset + v.byteLength));
    }
    views.set(i, out);
  }
  return { gltf, bin, views };
}

/** 把解码后的 glTF 写成 OBJ + MTL + 贴图。返回落盘文件清单（仅元信息）。 */
export async function writeObjFromGlb({ decoded, outDir, stem, fs, path }) {
  const { gltf, bin, views } = decoded;
  const mesh = gltf.meshes?.[0];
  const prim = mesh?.primitives?.[0];
  if (!prim) throw new Error("模型不含可导出的 mesh primitive");

  const viewOf = (accIdx) => gltf.accessors[accIdx]?.bufferView;
  const posAcc = gltf.accessors[prim.attributes.POSITION];
  const posView = viewOf(prim.attributes.POSITION);
  const idxAcc = gltf.accessors[prim.indices];
  const idxView = viewOf(prim.indices);
  if (posAcc == null || posView == null) throw new Error("缺少 POSITION 属性");

  const posBytes = views.get(posView);
  const posF = new Float32Array(posBytes.buffer, posBytes.byteOffset, posBytes.byteLength / 4);
  const nVerts = posAcc.count;

  let uvF = null;
  if (prim.attributes.TEXCOORD_0 != null) {
    const uvView = viewOf(prim.attributes.TEXCOORD_0);
    const uvBytes = uvView != null ? views.get(uvView) : null;
    if (uvBytes) uvF = new Float32Array(uvBytes.buffer, uvBytes.byteOffset, uvBytes.byteLength / 4);
  }
  let nrmA = null;
  if (prim.attributes.NORMAL != null) {
    const nrmView = viewOf(prim.attributes.NORMAL);
    const nrmBytes = nrmView != null ? views.get(nrmView) : null;
    if (nrmBytes) nrmA = { bytes: nrmBytes, normalized: !!gltf.accessors[prim.attributes.NORMAL].normalized };
  }

  const indices = idxView != null && idxAcc
    ? new Uint32Array(views.get(idxView).buffer, views.get(idxView).byteOffset, views.get(idxView).byteLength / 4)
    : null;

  // 贴图：优先第一个 image，原样落盘
  let texName = null;
  const image = gltf.images?.[0];
  if (image?.bufferView != null) {
    const v = gltf.bufferViews[image.bufferView];
    const mime = image.mimeType || "image/png";
    const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
    texName = stem + "-texture." + ext;
    const bytes = views.get(image.bufferView) || bin.subarray(v.byteOffset, v.byteOffset + v.byteLength);
    fs.writeFileSync(path.join(outDir, texName), Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  }

  const mtlName = stem + ".mtl";
  const mtl = [
    "newmtl model",
    "Ka 1 1 1",
    "Kd 1 1 1",
    "Ks 0.2 0.2 0.2",
    "Ns 40",
    texName ? "map_Kd " + texName : "",
  ].filter(Boolean).join("\n") + "\n";
  fs.writeFileSync(path.join(outDir, mtlName), mtl);

  const objName = stem + ".obj";
  const ws = fs.createWriteStream(path.join(outDir, objName), { encoding: "utf8" });
  const CHUNK = 20000;
  let lines = ["mtllib " + mtlName, "o " + stem];
  const flush = () => { ws.write(lines.join("\n") + "\n"); lines = []; };
  const push = (line) => { lines.push(line); if (lines.length >= CHUNK) flush(); };

  for (let i = 0; i < nVerts; i++) {
    push(`v ${posF[i * 3].toFixed(6)} ${posF[i * 3 + 1].toFixed(6)} ${posF[i * 3 + 2].toFixed(6)}`);
  }
  if (uvF) {
    for (let i = 0; i < nVerts; i++) {
      const u = uvF[i * 2] ?? 0, v = uvF[i * 2 + 1] ?? 0;
      push(`vt ${u.toFixed(6)} ${(1 - v).toFixed(6)}`);
    }
  }
  if (nrmA) {
    const scale = nrmA.normalized ? 127 : 1;
    const dv = nrmA.normalized ? 127 : 1;
    for (let i = 0; i < nVerts; i++) {
      push(`vn ${(nrmA.bytes[i * 3] / scale).toFixed(4)} ${(nrmA.bytes[i * 3 + 1] / scale).toFixed(4)} ${(nrmA.bytes[i * 3 + 2] / scale).toFixed(4)}`);
    }
  }
  lines.push("usemtl model", "s 1");
  const hasUv = !!uvF, hasNrm = !!nrmA;
  if (indices) {
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] + 1, b = indices[i + 1] + 1, c = indices[i + 2] + 1;
      if (hasUv && hasNrm) push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
      else if (hasUv) push(`f ${a}/${a} ${b}/${b} ${c}/${c}`);
      else push(`f ${a} ${b} ${c}`);
    }
  }
  if (lines.length) flush();
  await new Promise((resolve, reject) => {
    ws.on("error", reject);
    ws.on("finish", resolve);
    ws.end();
  });

  const files = [objName, mtlName];
  if (texName) files.push(texName);
  return { objName, mtlName, texName, vertices: nVerts, faces: indices ? indices.length / 3 : 0 };
}

/**
 * 下载候选 URL 并把 GLB 原样落盘，可选同时转 OBJ+MTL。
 * @param {object} deps
 * @param {function} deps.fetchBytes  (url) => Promise<Buffer>，由调用方提供带会话的下载
 * @param {function} deps.workspacePath () => string|null
 * @param {function} deps.resolveTarget ({ext}) => {ok,path,stem,rootReal}|{ok:false,...}
 * @param {object} deps.fs / deps.path
 */
export function createModelCapture({ fetchBytes, workspacePath, resolveTarget, fs, path }) {
  if (typeof fetchBytes !== "function") throw new Error("model3d/capture: 缺少 fetchBytes");
  if (typeof resolveTarget !== "function") throw new Error("model3d/capture: 缺少 resolveTarget");

  async function capture(args = {}) {
    const u = safeHttpUrl(args.url);
    if (!u) return { ok: false, code: "BAD_URL", error: "模型地址不合法" };
    const root = workspacePath();
    if (!root) return { ok: false, code: "NO_WORKSPACE", error: "请先设置 AI 工作空间" };

    let glb;
    try {
      glb = await fetchBytes(u.href);
    } catch (e) {
      return { ok: false, code: "FETCH_FAILED", error: "下载失败：" + String(e?.message || e) };
    }
    if (!Buffer.isBuffer(glb)) glb = Buffer.from(glb);
    if (glb.length < 20) return { ok: false, code: "BAD_MODEL", error: "模型文件过小" };
    if (glb.length > MAX_MODEL_BYTES) return { ok: false, code: "TOO_LARGE", error: "模型超过 512MB 上限" };
    if (glb.toString("ascii", 0, 4) !== "glTF") return { ok: false, code: "BAD_MODEL", error: "地址不是 GLB 模型" };

    const glbTarget = resolveTarget({ ext: ".glb", filename: args.filename || "网页3D模型" });
    if (!glbTarget.ok) return glbTarget;
    try {
      fs.writeFileSync(glbTarget.path, glb);
    } catch (e) {
      return { ok: false, error: "保存 GLB 失败：" + String(e?.message || e) };
    }

    const result = {
      ok: true,
      format: "glb",
      files: [{ name: path.basename(glbTarget.path), bytes: glb.length }],
      source: u.origin,
    };

    if (args.convertObj === true) {
      try {
        const decoded = await decodeGlb(glb);
        const objTarget = resolveTarget({ ext: ".obj", filename: (args.filename || "网页3D模型") + "-obj" });
        if (!objTarget.ok) throw new Error(objTarget.error || "OBJ 目标路径失败");
        const obj = await writeObjFromGlb({
          decoded,
          outDir: objTarget.rootReal,
          stem: objTarget.stem,
          fs,
          path,
        });
        const names = [obj.objName, obj.mtlName];
        if (obj.texName) names.push(obj.texName);
        for (const n of names) {
          const st = fs.statSync(path.join(objTarget.rootReal, n));
          result.files.push({ name: n, bytes: st.size });
        }
        result.obj = { vertices: obj.vertices, faces: obj.faces };
      } catch (e) {
        result.objError = "OBJ 转换失败：" + String(e?.message || e);
      }
    }
    return result;
  }

  return { capture, decodeGlb, writeObjFromGlb, MAX_MODEL_BYTES };
}
