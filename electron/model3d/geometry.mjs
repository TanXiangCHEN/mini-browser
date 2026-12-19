/**
 * model3d · 参数化基础网格：屏幕面板（带厚度的平板 / 相框）
 *
 * 不做 AI 重建：只把一张截图按宽高比贴到有厚度的六面体上。
 * 输出纯数值数组（positions / normals / uvs / indices），零依赖、零 electron。
 * UV 采用 glTF 约定 [0,1]；渲染层着色器按需翻转 V。
 */

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number(n) || 0));

/**
 * @param {object} opts
 * @param {number} [opts.imageWidth] 截图像素宽（决定面板宽高比）
 * @param {number} [opts.imageHeight] 截图像素高
 * @param {number} [opts.thickness] 厚度（相对高度），0.02–0.6
 * @param {number} [opts.border] 边框比例，0–0.2（正面 UV 内缩，边缘像素填满边框）
 */
export function buildPanel({
  imageWidth = 1280,
  imageHeight = 720,
  thickness = 0.12,
  border = 0.03,
} = {}) {
  const iw = Math.max(1, Math.round(Number(imageWidth) || 1280));
  const ih = Math.max(1, Math.round(Number(imageHeight) || 720));
  const t = clamp(thickness, 0.02, 0.6);
  const b = clamp(border, 0, 0.2);

  const width = clamp(iw / ih, 0.1, 12);
  const height = 1;
  const hw = width / 2;
  const hh = height / 2;
  const ht = t / 2;

  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  // 边缘半像素 UV：侧面/边框取图像边缘像素，避免采样到无关区域
  const eu = Math.min(0.25, 0.5 / iw);
  const ev = Math.min(0.25, 0.5 / ih);
  const edgeUV = [
    [eu, ev],
    [1 - eu, ev],
    [1 - eu, 1 - ev],
    [eu, 1 - ev],
  ];

  function addFace(corners, normal, uv) {
    const base = positions.length / 3;
    for (const p of corners) positions.push(p[0], p[1], p[2]);
    for (let i = 0; i < 4; i++) normals.push(normal[0], normal[1], normal[2]);
    for (const q of uv) uvs.push(q[0], q[1]);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  const inner = [
    [b, b],
    [1 - b, b],
    [1 - b, 1 - b],
    [b, 1 - b],
  ];

  // 正面 +Z：截图贴在这一面，UV 内缩形成边框
  addFace(
    [
      [-hw, -hh, ht],
      [hw, -hh, ht],
      [hw, hh, ht],
      [-hw, hh, ht],
    ],
    [0, 0, 1],
    inner,
  );
  // 背面 -Z
  addFace(
    [
      [hw, -hh, -ht],
      [-hw, -hh, -ht],
      [-hw, hh, -ht],
      [hw, hh, -ht],
    ],
    [0, 0, -1],
    edgeUV,
  );
  // 右侧 +X
  addFace(
    [
      [hw, -hh, ht],
      [hw, -hh, -ht],
      [hw, hh, -ht],
      [hw, hh, ht],
    ],
    [1, 0, 0],
    edgeUV,
  );
  // 左侧 -X
  addFace(
    [
      [-hw, -hh, -ht],
      [-hw, -hh, ht],
      [-hw, hh, ht],
      [-hw, hh, -ht],
    ],
    [-1, 0, 0],
    edgeUV,
  );
  // 顶部 +Y
  addFace(
    [
      [-hw, hh, ht],
      [hw, hh, ht],
      [hw, hh, -ht],
      [-hw, hh, -ht],
    ],
    [0, 1, 0],
    edgeUV,
  );
  // 底部 -Y
  addFace(
    [
      [-hw, -hh, -ht],
      [hw, -hh, -ht],
      [hw, -hh, ht],
      [-hw, -hh, ht],
    ],
    [0, -1, 0],
    edgeUV,
  );

  return {
    kind: "panel",
    width,
    height,
    thickness: t,
    border: b,
    imageWidth: iw,
    imageHeight: ih,
    positions,
    normals,
    uvs,
    indices,
    // 材质分组：正面 6 个索引贴截图；其余五面走纯色侧边材质
    groups: [
      { material: 0, start: 0, count: 6 },
      { material: 1, start: 6, count: indices.length - 6 },
    ],
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}

/** 供自检断言：所有索引在范围内、UV 落在 [0,1]、法线为单位长度。 */
export function validateGeometry(g) {
  const errors = [];
  if (!g || !Array.isArray(g.positions)) return ["缺少 positions"];
  const vertexCount = g.positions.length / 3;
  if (g.normals.length !== g.positions.length) errors.push("法线数量与顶点不一致");
  if (g.uvs.length !== vertexCount * 2) errors.push("UV 数量与顶点不一致");
  if (vertexCount < 4 || vertexCount > 65535) errors.push("顶点数越界");
  for (let i = 0; i < g.indices.length; i++) {
    const v = g.indices[i];
    if (!Number.isInteger(v) || v < 0 || v >= vertexCount) {
      errors.push("索引越界 at " + i);
      break;
    }
  }
  if (g.indices.length % 3 !== 0) errors.push("索引数不是 3 的倍数");
  for (let i = 0; i < g.uvs.length; i++) {
    if (!Number.isFinite(g.uvs[i]) || g.uvs[i] < 0 || g.uvs[i] > 1) {
      errors.push("UV 越界 at " + i);
      break;
    }
  }
  for (let i = 0; i < g.normals.length; i += 3) {
    const len = Math.hypot(g.normals[i], g.normals[i + 1], g.normals[i + 2]);
    if (Math.abs(len - 1) > 1e-3) {
      errors.push("法线非单位长度 at " + i / 3);
      break;
    }
  }
  if (g.positions.some((n) => !Number.isFinite(n))) errors.push("顶点含非有限数");
  errors.push(...validateWinding(g));
  return errors;
}

// ---- P1：几何体扩展（立方体 / 圆角卡牌 / 对开书页） ----

/** 允许出现在参数面板里的几何体白名单；非法值一律回落 panel。 */
export const GEOMETRY_KINDS = Object.freeze(["panel", "cube", "card", "book"]);

/**
 * P1 法线朝向自检：每个三角形的面法线须与它的三个顶点法线同向。
 * 面法线由顶点位置叉积得出，与显式法线比对，防止三角绕序写反导致背面被剔除。
 */
export function validateWinding(g) {
  const errors = [];
  if (!g || !Array.isArray(g.positions) || !Array.isArray(g.normals) || !Array.isArray(g.indices))
    return ["缺少几何数据"];
  const vc = g.positions.length / 3;
  for (let t = 0; t + 2 < g.indices.length; t += 3) {
    const i0 = g.indices[t];
    const i1 = g.indices[t + 1];
    const i2 = g.indices[t + 2];
    if (i0 >= vc || i1 >= vc || i2 >= vc) continue;
    const a = [g.positions[i0 * 3], g.positions[i0 * 3 + 1], g.positions[i0 * 3 + 2]];
    const b = [g.positions[i1 * 3], g.positions[i1 * 3 + 1], g.positions[i1 * 3 + 2]];
    const c = [g.positions[i2 * 3], g.positions[i2 * 3 + 1], g.positions[i2 * 3 + 2]];
    const fn = faceNormalOf(a, b, c);
    if (!fn || (fn[0] === 0 && fn[1] === 0 && fn[2] === 0)) continue;
    for (const vi of [i0, i1, i2]) {
      const dot = fn[0] * g.normals[vi * 3] + fn[1] * g.normals[vi * 3 + 1] + fn[2] * g.normals[vi * 3 + 2];
      if (dot < 0.2) {
        errors.push("法线朝向不一致：三角形 " + t / 3 + " 顶点 " + vi + "（dot=" + dot.toFixed(3) + "）");
        return errors;
      }
    }
  }
  return errors;
}

function emptyMesh() {
  return { positions: [], normals: [], uvs: [], indices: [] };
}

function finish(mesh, meta) {
  return {
    ...meta,
    positions: mesh.positions,
    normals: mesh.normals,
    uvs: mesh.uvs,
    indices: mesh.indices,
    vertexCount: mesh.positions.length / 3,
    triangleCount: mesh.indices.length / 3,
  };
}

function addFaceTo(mesh, corners, normal, uv) {
  const base = mesh.positions.length / 3;
  for (const p of corners) mesh.positions.push(p[0], p[1], p[2]);
  for (let i = 0; i < 4; i++) mesh.normals.push(normal[0], normal[1], normal[2]);
  for (const q of uv) mesh.uvs.push(q[0], q[1]);
  mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/** 六面体：六个面贴同一张截图（border 内缩可选）。深度默认等于边长，即正方体。 */
export function buildCube({ size = 1, depth, border = 0 } = {}) {
  const s = clamp(size, 0.05, 12);
  const d = clamp(depth ?? s, 0.02, 12);
  const b = clamp(border, 0, 0.2);
  const hw = s / 2;
  const hh = s / 2;
  const ht = d / 2;
  const full = [
    [b, b],
    [1 - b, b],
    [1 - b, 1 - b],
    [b, 1 - b],
  ];
  const mesh = emptyMesh();
  addFaceTo(mesh, [[-hw, -hh, ht], [hw, -hh, ht], [hw, hh, ht], [-hw, hh, ht]], [0, 0, 1], full);
  addFaceTo(mesh, [[hw, -hh, -ht], [-hw, -hh, -ht], [-hw, hh, -ht], [hw, hh, -ht]], [0, 0, -1], full);
  addFaceTo(mesh, [[hw, -hh, ht], [hw, -hh, -ht], [hw, hh, -ht], [hw, hh, ht]], [1, 0, 0], full);
  addFaceTo(mesh, [[-hw, -hh, -ht], [-hw, -hh, ht], [-hw, hh, ht], [-hw, hh, -ht]], [-1, 0, 0], full);
  addFaceTo(mesh, [[-hw, hh, ht], [hw, hh, ht], [hw, hh, -ht], [-hw, hh, -ht]], [0, 1, 0], full);
  addFaceTo(mesh, [[-hw, -hh, -ht], [hw, -hh, -ht], [hw, -hh, ht], [-hw, -hh, ht]], [0, -1, 0], full);
  return finish(mesh, {
    kind: "cube",
    size: s,
    depth: d,
    width: s,
    height: s,
    thickness: d,
    border: b,
    // 立方体六面都贴截图，无需侧边材质分组
    groups: [{ material: 0, start: 0, count: mesh.indices.length }],
  });
}

/** 逆时针圆角矩形轮廓（从右上角起），供 fan 与 ring 共用。 */
function roundedContour(hw, hh, r, segments) {
  const seg = Math.max(2, Math.min(12, Math.round(segments || 4)));
  const pts = [];
  const corners = [
    [hw - r, hh - r, 0],
    [-hw + r, hh - r, Math.PI / 2],
    [-hw + r, -hh + r, Math.PI],
    [hw - r, -hh + r, (3 * Math.PI) / 2],
  ];
  for (const [cx, cy, start] of corners) {
    for (let i = 0; i <= seg; i++) {
      const a = start + (i / seg) * (Math.PI / 2);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return pts;
}

function faceNormalOf(a, b, c) {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

function addQuadVerts(mesh, ps, uv, nrm) {
  const base = mesh.positions.length / 3;
  for (let k = 0; k < 4; k++) {
    mesh.positions.push(ps[k][0], ps[k][1], ps[k][2]);
    mesh.normals.push(nrm[0], nrm[1], nrm[2]);
    mesh.uvs.push(uv[k][0], uv[k][1]);
  }
  mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function addFan(mesh, contour, z, normal, uvFn, reverse) {
  const base = mesh.positions.length / 3;
  mesh.positions.push(0, 0, z);
  mesh.normals.push(normal[0], normal[1], normal[2]);
  mesh.uvs.push(0.5, 0.5);
  for (const p of contour) {
    mesh.positions.push(p[0], p[1], z);
    mesh.normals.push(normal[0], normal[1], normal[2]);
    const uv = uvFn(p);
    mesh.uvs.push(uv[0], uv[1]);
  }
  const n = contour.length;
  for (let i = 0; i < n; i++) {
    const a = base + 1 + i;
    const b = base + 1 + ((i + 1) % n);
    if (reverse) mesh.indices.push(base, b, a);
    else mesh.indices.push(base, a, b);
  }
}

/** 环带：a 层在上（z 较大）、b 层在下；逆时针轮廓下法线自然朝外。 */
function addRing(mesh, ptsA, zA, ptsB, zB, uvFn) {
  const n = Math.min(ptsA.length, ptsB.length);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a0 = [ptsA[i][0], ptsA[i][1], zA];
    const b0 = [ptsB[i][0], ptsB[i][1], zB];
    const b1 = [ptsB[j][0], ptsB[j][1], zB];
    const a1 = [ptsA[j][0], ptsA[j][1], zA];
    const nrm = faceNormalOf(a0, b0, b1);
    addQuadVerts(
      mesh,
      [a0, b0, b1, a1],
      [uvFn(ptsA[i]), uvFn(ptsB[i]), uvFn(ptsB[j]), uvFn(ptsA[j])],
      nrm,
    );
  }
}

/** 圆角倒角卡牌：正面整图 + 四周倒角 + 侧边 + 背面，一张截图贴满正面。 */
export function buildCard({
  imageWidth = 700,
  imageHeight = 1000,
  thickness = 0.1,
  border = 0.03,
  corner = 0.12,
  bevel = 0.25,
  segments = 4,
} = {}) {
  const iw = Math.max(1, Math.round(Number(imageWidth) || 700));
  const ih = Math.max(1, Math.round(Number(imageHeight) || 1000));
  const width = clamp(iw / ih, 0.1, 12);
  const height = 1;
  const hw = width / 2;
  const hh = height / 2;
  const t = clamp(thickness, 0.02, 0.6);
  const ht = t / 2;
  const b = clamp(border, 0, 0.2);
  const bevelH = clamp(bevel, 0.05, 0.8) * ht;
  const r = clamp(corner, 0.01, 0.45) * Math.min(width, height);
  const inset = Math.min(bevelH, r * 0.6);
  const outer = roundedContour(hw, hh, r, segments);
  const inner = roundedContour(hw - inset, hh - inset, Math.max(0.002, r - inset), segments);
  const edgeUv = () => [0.002, 0.002];
  const faceUv = (p) => [
    b + (1 - 2 * b) * ((p[0] + hw) / (2 * hw)),
    b + (1 - 2 * b) * ((p[1] + hh) / (2 * hh)),
  ];
  const mesh = emptyMesh();
  addFan(mesh, inner, ht, [0, 0, 1], faceUv, false);
  const frontCount = mesh.indices.length;
  addRing(mesh, inner, ht, outer, ht - bevelH, edgeUv);
  addRing(mesh, outer, ht - bevelH, outer, -ht + bevelH, edgeUv);
  addRing(mesh, outer, -ht + bevelH, inner, -ht, edgeUv);
  addFan(mesh, inner, -ht, [0, 0, -1], edgeUv, true);
  return finish(mesh, {
    kind: "card",
    width,
    height,
    thickness: t,
    border: b,
    imageWidth: iw,
    imageHeight: ih,
    corner: r,
    bevel: bevelH,
    segments: Math.max(2, Math.min(12, Math.round(segments || 4))),
    groups: [
      { material: 0, start: 0, count: frontCount },
      { material: 1, start: frontCount, count: mesh.indices.length - frontCount },
    ],
  });
}

function rotateYPoint(x, y, z, angle, offsetX = 0) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const px = x + offsetX;
  return [px * c + z * s, y, -px * s + z * c];
}

function rotateYNormal(n, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [n[0] * c + n[2] * s, n[1], -n[0] * s + n[2] * c];
}

function transformPage(page, offsetX, angle, uShift) {
  const mesh = emptyMesh();
  for (let i = 0; i < page.positions.length; i += 3) {
    const p = rotateYPoint(page.positions[i], page.positions[i + 1], page.positions[i + 2], angle, offsetX);
    const n = rotateYNormal([page.normals[i], page.normals[i + 1], page.normals[i + 2]], angle);
    mesh.positions.push(p[0], p[1], p[2]);
    mesh.normals.push(n[0], n[1], n[2]);
  }
  for (let i = 0; i < page.uvs.length; i += 2) mesh.uvs.push(uShift + page.uvs[i] * 0.5, page.uvs[i + 1]);
  mesh.indices.push(...page.indices);
  return finish(mesh, { kind: "book-page" });
}

function mergePages(parts, meta) {
  const mesh = emptyMesh();
  let offset = 0;
  for (const p of parts) {
    for (const v of p.positions) mesh.positions.push(v);
    for (const v of p.normals) mesh.normals.push(v);
    for (const v of p.uvs) mesh.uvs.push(v);
    for (const i of p.indices) mesh.indices.push(i + offset);
    offset += p.vertexCount;
  }
  return finish(mesh, meta);
}

/** 对开书页：左右两页绕中缝折起，一张截图按左右半幅分给两页。 */
export function buildBook({ imageWidth = 1280, imageHeight = 720, thickness = 0.06, openAngle = 0.4 } = {}) {
  const iw = Math.max(1, Math.round(Number(imageWidth) || 1280));
  const ih = Math.max(1, Math.round(Number(imageHeight) || 720));
  const totalW = clamp(iw / ih, 0.2, 12);
  const pageW = totalW / 2;
  const t = clamp(thickness, 0.02, 0.6);
  const angle = clamp(openAngle, 0.05, 1.2);
  const left = buildPanel({ imageWidth: pageW, imageHeight: 1, thickness: t, border: 0 });
  const right = buildPanel({ imageWidth: pageW, imageHeight: 1, thickness: t, border: 0 });
  return mergePages(
    [transformPage(left, -pageW / 2, angle, 0), transformPage(right, pageW / 2, -angle, 0.5)],
    {
      kind: "book",
      width: totalW,
      height: 1,
      thickness: t,
      imageWidth: iw,
      imageHeight: ih,
      openAngle: angle,
    },
  );
}

/** 统一分派：非法 kind 静默回落 panel（fail-soft，不让预览白屏）。 */
export function buildGeometry(kind = "panel", opts = {}) {
  const k = String(kind || "panel");
  if (k === "cube") return buildCube(opts);
  if (k === "card") return buildCard(opts);
  if (k === "book") return buildBook(opts);
  return buildPanel(opts);
}
