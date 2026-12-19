/**
 * model3d 域门面：一张入口清单，供 wire 接线与自检共用。
 * 零 electron 依赖；导出全部可单测的纯函数/工厂。
 */
export {
  buildPanel,
  buildCube,
  buildCard,
  buildBook,
  buildGeometry,
  validateGeometry,
  validateWinding,
  GEOMETRY_KINDS,
} from "./geometry.mjs";
export { buildGlb, parseGlb, hexToFactor } from "./glb.mjs";
export { buildObj, buildMtl } from "./obj.mjs";
export {
  createModel3DService,
  decodeScreenshot,
  readImageSize,
  safeModelName,
  MAX_IMAGE_BYTES,
} from "./service.mjs";
export { assertNoNetwork, auditRecord, NETWORK_SURFACES } from "./privacy.mjs";
export { createModel3DRegistry } from "./registry.mjs";
export { createModelCapture, decodeGlb, writeObjFromGlb } from "./capture.mjs";
export { createModelSightings } from "./sightings.mjs";
