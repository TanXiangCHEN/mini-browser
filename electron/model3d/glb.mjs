/**
 * model3d · 手写 glTF 2.0 Binary（GLB）导出
 *
 * 不引入第三方图形库（项目红线：不擅自加重型依赖）。
 * 一个 mesh primitive：POSITION / NORMAL / TEXCOORD_0 / indices，
 * 贴图以 bufferView 内嵌，避免外部依赖文件。
 * 参照 docgen 手写 OOXML 的做法：结构自检可由 Node 独立回读。
 */

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const FLOAT = 5126;
const USHORT = 5123;

function align4(n) {
  return (n + 3) & ~3;
}

function toBuffer(typed) {
  return Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
}

/** #RRGGBB → glTF baseColorFactor（线性 0..1 RGBA），非法值回退中性白。 */
export function hexToFactor(value, alpha = 1) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(value || "").trim());
  if (!m) return [1, 1, 1, alpha];
  const n = parseInt(m[1], 16);
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a];
}

/**
 * @param {object} opts
 * @param {object} opts.geometry 任一 build* 的输出
 * @param {Buffer} opts.imageBuffer PNG / JPEG 字节
 * @param {string} [opts.mimeType] image/png | image/jpeg
 * @param {string} [opts.name] 节点名
 * @param {object} [opts.material] P1 材质：{ borderColor, roughness, doubleSided, transparent }
 * @returns {Buffer} 完整 GLB
 */
export function buildGlb({
  geometry: g,
  imageBuffer,
  mimeType = "image/png",
  name = "web-panel",
  material = null,
} = {}) {
  if (!g || !Array.isArray(g.positions) || !Array.isArray(g.indices))
    throw new Error("buildGlb: 几何数据缺失");
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0)
    throw new Error("buildGlb: 贴图为空");
  const mime = mimeType === "image/jpeg" ? "image/jpeg" : "image/png";
  const vertexCount = g.positions.length / 3;
  if (vertexCount > 65535) throw new Error("buildGlb: 顶点数超过 UNSIGNED_SHORT 上限");

  const positionBuf = toBuffer(Float32Array.from(g.positions));
  const normalBuf = toBuffer(Float32Array.from(g.normals));
  const uvBuf = toBuffer(Float32Array.from(g.uvs));
  // P1：有材质参数且几何带分组时按组拆索引，实现「正面贴图 + 侧边纯色」双材质。
  // 无 material 时保持 P0 单组结构（4 accessor / 5 bufferView），不破坏既有断言。
  const useGroups = !!material && Array.isArray(g.groups) && g.groups.length > 1;
  const groups = useGroups ? g.groups : [{ material: 0, start: 0, count: g.indices.length }];
  const indexBuffers = groups.map((grp) =>
    toBuffer(Uint16Array.from(g.indices.slice(grp.start, grp.start + grp.count))),
  );
  const imageBuf = Buffer.from(imageBuffer);

  const parts = [positionBuf, normalBuf, uvBuf, ...indexBuffers, imageBuf];
  const offsets = [];
  let cursor = 0;
  for (const part of parts) {
    offsets.push(cursor);
    cursor = align4(cursor + part.length);
  }
  const binLength = cursor;
  const bin = Buffer.alloc(binLength, 0);
  parts.forEach((part, i) => part.copy(bin, offsets[i]));

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = g.positions[i + k];
      min[k] = Math.min(min[k], v);
      max[k] = Math.max(max[k], v);
    }
  }

  const mat = material && typeof material === "object" ? material : {};
  const roughness = Math.max(0, Math.min(1, Number(mat.roughness ?? 0.9) || 0));
  const doubleSided = mat.doubleSided !== false;
  const transparent = mat.transparent === true;
  const alpha = transparent ? Math.max(0, Math.min(1, Number(mat.opacity ?? 0.6) || 0)) : 1;
  const alphaMode = transparent ? "BLEND" : "OPAQUE";
  const sideFactor = hexToFactor(mat.borderColor, alpha);

  const materials = [
    {
      name: "screenshot",
      doubleSided,
      alphaMode,
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        baseColorFactor: [1, 1, 1, alpha],
        metallicFactor: 0,
        roughnessFactor: roughness,
      },
    },
  ];
  // 索引 accessors / bufferViews：每组一段
  const indexAccessors = indexBuffers.map((buf, i) => ({
    bufferView: 3 + i,
    componentType: USHORT,
    count: buf.length / 2,
    type: "SCALAR",
  }));
  const indexViews = indexBuffers.map((buf, i) => ({
    buffer: 0,
    byteOffset: offsets[3 + i],
    byteLength: buf.length,
    target: 34963,
  }));
  const primitives = groups.map((grp, i) => {
    let matIndex = 0;
    if (useGroups && grp.material === 1) {
      matIndex = materials.length;
      materials.push({
        name: "border",
        doubleSided,
        alphaMode,
        pbrMetallicRoughness: {
          baseColorFactor: sideFactor,
          metallicFactor: 0,
          roughnessFactor: roughness,
        },
      });
    }
    return {
      attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
      indices: 3 + i,
      material: matIndex,
      mode: 4,
    };
  });
  const imageViewIndex = 3 + indexBuffers.length;

  const gltf = {
    asset: { version: "2.0", generator: "MiniBrowser local model3d" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: String(name).slice(0, 64) }],
    meshes: [{ name: String(g.kind || "web-model").slice(0, 64), primitives }],
    materials,
    textures: [{ sampler: 0, source: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
    images: [{ bufferView: imageViewIndex, mimeType: mime }],
    accessors: [
      {
        bufferView: 0,
        componentType: FLOAT,
        count: vertexCount,
        type: "VEC3",
        min,
        max,
      },
      { bufferView: 1, componentType: FLOAT, count: vertexCount, type: "VEC3" },
      { bufferView: 2, componentType: FLOAT, count: vertexCount, type: "VEC2" },
      ...indexAccessors,
    ],
    bufferViews: [
      { buffer: 0, byteOffset: offsets[0], byteLength: positionBuf.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[1], byteLength: normalBuf.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[2], byteLength: uvBuf.length, target: 34962 },
      ...indexViews,
      { buffer: 0, byteOffset: offsets[imageViewIndex], byteLength: imageBuf.length },
    ],
    buffers: [{ byteLength: binLength }],
  };

  const jsonBuf = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPadded = Buffer.alloc(align4(jsonBuf.length), 0x20);
  jsonBuf.copy(jsonPadded);

  const total = 12 + 8 + jsonPadded.length + 8 + bin.length;
  const out = Buffer.alloc(total, 0);
  let at = 0;
  out.writeUInt32LE(GLB_MAGIC, at);
  at += 4;
  out.writeUInt32LE(2, at);
  at += 4;
  out.writeUInt32LE(total, at);
  at += 4;
  out.writeUInt32LE(jsonPadded.length, at);
  out.writeUInt32LE(JSON_CHUNK, at + 4);
  jsonPadded.copy(out, at + 8);
  at += 8 + jsonPadded.length;
  out.writeUInt32LE(bin.length, at);
  out.writeUInt32LE(BIN_CHUNK, at + 4);
  bin.copy(out, at + 8);
  return out;
}

/** 回读校验：供自检与外部工具核对 GLB 结构、贴图确实内嵌。 */
export function parseGlb(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) throw new Error("parseGlb: 文件过短");
  if (buffer.readUInt32LE(0) !== GLB_MAGIC) throw new Error("parseGlb: magic 不符");
  const version = buffer.readUInt32LE(4);
  const total = buffer.readUInt32LE(8);
  if (version !== 2 || total !== buffer.length) throw new Error("parseGlb: 版本或长度不符");
  const chunks = [];
  let at = 12;
  while (at + 8 <= buffer.length) {
    const len = buffer.readUInt32LE(at);
    const type = buffer.readUInt32LE(at + 4);
    chunks.push({ type, data: buffer.subarray(at + 8, at + 8 + len) });
    at += 8 + len;
  }
  if (at !== buffer.length) throw new Error("parseGlb: chunk 长度不闭合");
  const jsonChunk = chunks.find((c) => c.type === JSON_CHUNK);
  const binChunk = chunks.find((c) => c.type === BIN_CHUNK);
  if (!jsonChunk || !binChunk) throw new Error("parseGlb: 缺 JSON 或 BIN chunk");
  const json = JSON.parse(jsonChunk.data.toString("utf8").trim());
  const image = json.images?.[0];
  const view = json.bufferViews?.[image?.bufferView];
  const embedded = !!(
    view &&
    view.byteOffset + view.byteLength <= binChunk.data.length &&
    /^image\/(png|jpeg)$/.test(image.mimeType || "")
  );
  return { version, json, chunks, bin: binChunk.data, embeddedImage: embedded };
}
