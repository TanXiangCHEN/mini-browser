/**
 * 向量 int8 量化（P0-3）。
 *
 * 原理：per-vector 对称量化——
 *   scale = maxAbs / 127,  q_i = clamp(round(v_i / scale), -128, 127)
 * 余弦在量化域中不变（scale 在分子分母同时出现，直接约掉）：
 *   cos(v1, v2) = cos(q1, q2) = (q1·q2) / (||q1|| × ||q2||)
 * 因此 int8 向量不需要保存 scale，内存与磁盘都是 dim 字节
 * （512 维 bge-small-zh：float32 2048B → int8 512B，4 倍缩小）。
 *
 * 误差量级：512 维 L2 归一化向量的 maxAbs ≈ 0.15–0.35，量化步长 ≈ 0.002，
 * 余弦噪声 ≈ ±0.002，远小于 MIN_VEC_SCORE（0.70–0.85）与门控余量(0.12)；
 * Libro/LSC'24 实测高维嵌入量化后检索质量损失不显著。
 *
 * blob 格式：`[0x51, 0x38, dim uint16 LE, int8 data × dim]`——
 * "Q8" 魔数 + 维度自校验。旧 float32 blob（dim×4 字节）在读取时
 * 惰性量化为新格式口径；迁移路径原样透传旧 blob，重写时才转成新格式。
 */

/** "Q8" 魔数：float32 LE 数据恰好以 51 38 开头且第 3-4 字节等于
 *  length-4 的概率对真实向量可忽略（需尾数低字节精确命中），
 *  且维度自校验失败时余弦按维度不匹配返回 0，不会产生错误命中 */
const Q8_MAGIC_0 = 0x51;
const Q8_MAGIC_1 = 0x38;

export function isQ8Blob(blob: Buffer): boolean {
  return (
    blob.length >= 4 &&
    blob[0] === Q8_MAGIC_0 &&
    blob[1] === Q8_MAGIC_1 &&
    blob.readUInt16LE(2) === blob.length - 4
  );
}

/** per-vector 对称量化：q_i = clamp(round(v_i × 127 / maxAbs), -128, 127) */
export function quantizeVec(vec: readonly number[]): Int8Array {
  const out = new Int8Array(vec.length);
  let maxAbs = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = vec[i];
    if (Number.isFinite(v)) {
      const a = v < 0 ? -v : v;
      if (a > maxAbs) maxAbs = a;
    }
  }
  const scale = maxAbs > 0 ? maxAbs / 127 : 1;
  for (let i = 0; i < vec.length; i += 1) {
    const v = vec[i];
    let q = Number.isFinite(v) ? Math.round(v / scale) : 0;
    if (q > 127) q = 127;
    else if (q < -128) q = -128;
    out[i] = q;
  }
  return out;
}

/** int8 点积（整数运算） */
export function int8Dot(a: Int8Array, b: Int8Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < n; i += 1) dot += a[i] * b[i];
  return dot;
}

/** int8 域余弦：scale 已约掉，维度不匹配或零向量返回 0（与 float32 口径一致） */
export function int8Cosine(a: Int8Array, b: Int8Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  const dot = int8Dot(a, b);
  if (dot === 0) return 0;
  const na = Math.sqrt(int8Dot(a, a));
  const nb = Math.sqrt(int8Dot(b, b));
  if (na === 0 || nb === 0) return 0;
  return dot / (na * nb);
}

/**
 * float32 查询 × int8 落盘向量的混合余弦。
 *
 * 查询侧保持 float32 全精度，量化噪声只落在文档侧（约为双侧量化的一半）；
 * per-vector scale 在余弦中约掉：
 *   cos(q, v̂) = cos(q, q_doc) = dot(q, q_doc) / (||q|| × ||q_doc||)
 */
export function cosineQ8(a: readonly number[], b: Int8Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let naSq = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    naSq += a[i] * a[i];
  }
  if (naSq === 0) return 0;
  const nb = Math.sqrt(int8Dot(b, b));
  if (nb === 0) return 0;
  return dot / (Math.sqrt(naSq) * nb);
}

/**
 * 同上，但文档侧范数由调用方预计算。
 *
 * 逐块挂向量之后，一次查询要跟几万个向量算余弦；`cosineQ8` 每次都会把
 * 文档侧范数重算一遍（dim 次乘加），等于白扔掉近一半算力。
 * 范数只跟向量本身有关，读盘时算一次即可。
 */
export function cosineQ8WithNorm(
  a: readonly number[],
  aNorm: number,
  b: Int8Array,
  bNorm: number,
): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  if (aNorm === 0 || bNorm === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return dot / (aNorm * bNorm);
}

/** 向量的 int8 范数（读盘 / 写入时算一次，检索时复用） */
export function vecNorm8(v: Int8Array): number {
  return Math.sqrt(int8Dot(v, v));
}

/** 编码为 Q8 blob：4 字节头（魔数 + dim）+ dim 字节 int8 */
export function encodeVecQ8(vec: readonly number[]): Buffer {
  const q = quantizeVec(vec);
  const buf = Buffer.alloc(4 + q.length);
  buf[0] = Q8_MAGIC_0;
  buf[1] = Q8_MAGIC_1;
  buf.writeUInt16LE(q.length, 2);
  for (let i = 0; i < q.length; i += 1) buf.writeInt8(q[i], 4 + i);
  return buf;
}

/** 解码 blob：Q8 新格式直接读；旧 float32 格式读出后量化（惰性迁移） */
export function decodeVecQ8(blob: Buffer): Int8Array {
  if (isQ8Blob(blob)) {
    const dim = blob.readUInt16LE(2);
    const out = new Int8Array(dim);
    for (let i = 0; i < dim; i += 1) out[i] = blob.readInt8(4 + i);
    return out;
  }
  const n = Math.floor(blob.length / 4);
  const floats = new Array<number>(n);
  for (let i = 0; i < n; i += 1) floats[i] = blob.readFloatLE(i * 4);
  return quantizeVec(floats);
}
