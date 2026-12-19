/**
 * model3d · OBJ + MTL 文本导出（GLB 的轻量回退格式）
 *
 * Blender / Unity / 3D 查看器普遍支持；贴图单独落为 PNG，MTL 用 map_Kd 引用。
 * 纯字符串拼接，零依赖，便于自检逐行比对。
 * P1：可选 material 参数，支持边框色（Kd）、粗糙度（Ns）、透明（d）。
 */

/** OBJ 的 V 轴与 glTF 相反：写出时翻转 V，保持与 WebGL 预览一致。 */
export function buildObj({
  geometry: g,
  textureName = "panel-texture.png",
  mtlName = null,
  name = "web-panel",
  material = null,
} = {}) {
  if (!g || !Array.isArray(g.positions) || !Array.isArray(g.uvs)) throw new Error("buildObj: 几何数据缺失");
  // mtllib 必须指向实际落盘的 MTL 文件名。service 传 mtlName 精确对齐；
  // 不传时沿用旧推导（textureName→同名 .mtl），保持 P0 直调兼容。
  const mtllib = mtlName
    ? String(mtlName).replace(/[\\/\r\n]/g, "_")
    : String(textureName).replace(/\.png?$/i, "") + ".mtl";
  const lines = ["# MiniBrowser local model3d", "mtllib " + mtllib, "o " + String(name).slice(0, 64)];
  for (let i = 0; i < g.positions.length; i += 3)
    lines.push(`v ${g.positions[i].toFixed(6)} ${g.positions[i + 1].toFixed(6)} ${g.positions[i + 2].toFixed(6)}`);
  for (let i = 0; i < g.uvs.length; i += 2)
    lines.push(`vt ${g.uvs[i].toFixed(6)} ${(1 - g.uvs[i + 1]).toFixed(6)}`);
  for (let i = 0; i < g.normals.length; i += 3)
    lines.push(`vn ${g.normals[i].toFixed(6)} ${g.normals[i + 1].toFixed(6)} ${g.normals[i + 2].toFixed(6)}`);

  const m = material && typeof material === "object" ? material : null;
  const useGroups = !!m && Array.isArray(g.groups) && g.groups.length > 1;
  const groups = useGroups
    ? g.groups
    : [{ material: 0, start: 0, count: g.indices.length }];
  for (const grp of groups) {
    lines.push("usemtl " + (grp.material === 1 ? "mb_border" : "mb_screenshot"));
    lines.push("s off");
    for (let i = grp.start; i < grp.start + grp.count; i += 3) {
      const a = g.indices[i] + 1;
      const b = g.indices[i + 1] + 1;
      const c = g.indices[i + 2] + 1;
      lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
    }
  }
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

/** #RRGGBB → 0..1 三元组，非法回退中性白。 */
function hexToRgb(value) {
  const mm = /^#?([0-9a-f]{6})$/i.exec(String(value || "").trim());
  if (!mm) return [1, 1, 1];
  const n = parseInt(mm[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function buildMtl({ textureName = "panel-texture.png", material = null } = {}) {
  const safe = String(textureName).replace(/[\\/\r\n]/g, "_") || "panel-texture.png";
  const m = material && typeof material === "object" ? material : null;
  const roughness = m ? Math.max(0, Math.min(1, Number(m.roughness ?? 0.9) || 0)) : 0.9;
  const doubleSided = !m || m.doubleSided !== false;
  const transparent = !!m && m.transparent === true;
  const opacity = transparent ? Math.max(0, Math.min(1, Number(m.opacity ?? 0.6) || 0)) : 1;
  // glTF 粗糙度 → Phong 高光指数：越光滑 Ns 越大
  const ns = Math.max(1, Math.round((1 - roughness) * 240 + 2));
  const [br, bg, bb] = hexToRgb(m?.borderColor);
  const lines = [
    "# MiniBrowser local model3d",
    "newmtl mb_screenshot",
    "Ka 1.000 1.000 1.000",
    "Kd 1.000 1.000 1.000",
    "Ks 0.150 0.150 0.150",
    "Ns " + ns,
    "illum 2",
    "map_Kd " + safe,
  ];
  if (transparent) lines.push("d " + opacity.toFixed(3));
  if (!doubleSided) lines.push("# single-sided (doubleSided=false)");
  // 带分组时追加侧边纯色材质
  if (m && Array.isArray(material.groups) && material.groups.some((g) => g.material === 1)) {
    lines.push(
      "newmtl mb_border",
      "Ka 1.000 1.000 1.000",
      `Kd ${br.toFixed(3)} ${bg.toFixed(3)} ${bb.toFixed(3)}`,
      "Ks 0.100 0.100 0.100",
      "Ns " + ns,
      "illum 2",
    );
    if (transparent) lines.push("d " + opacity.toFixed(3));
  }
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}
