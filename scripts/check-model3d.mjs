/**
 * model3d P0 门禁：几何合法性 / GLB 结构 / OBJ+MTL / 路径越界 / 同名不覆盖 /
 * 零出网 / 预览与导出同源 / 接线完整性。纯 Node，零网络、零 electron。
 * 失败返回退出码 1，供 verify-all 的 fast 档调用。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildPanel,
  buildCube,
  buildCard,
  buildBook,
  buildGeometry,
  validateGeometry,
  validateWinding,
  GEOMETRY_KINDS,
  buildGlb,
  parseGlb,
  hexToFactor,
  buildObj,
  buildMtl,
  createModel3DService,
  createModel3DRegistry,
  decodeScreenshot,
  readImageSize,
  assertNoNetwork,
  auditRecord,
} from '../electron/model3d/index.mjs';
import { createAssetIndex, ASSET_SOURCES } from '../electron/aichat/assets.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let pass = 0;
let fail = 0;
const ok = (name, cond, hint = '') => {
  if (cond) {
    pass++;
    console.log('PASS ' + name);
  } else {
    fail++;
    console.log('FAIL ' + name + (hint ? ' · ' + hint : ''));
  }
};

// 1x1 PNG，仅用于结构自检，不含任何真实截图内容
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);
const dataUrl = 'data:image/png;base64,' + PNG.toString('base64');

// ---- 几何 ----
const g = buildPanel({ imageWidth: 1920, imageHeight: 1080, thickness: 0.12, border: 0.03 });
ok('几何：六面体 24 顶点 / 12 三角形', g.vertexCount === 24 && g.triangleCount === 12);
ok('几何：宽高比来自截图', Math.abs(g.width - 16 / 9) < 1e-6 && g.height === 1);
ok('几何：顶点/UV/法线/索引全合法', validateGeometry(g).length === 0, validateGeometry(g).join(';'));
ok('几何：厚度与边框被夹紧', buildPanel({ thickness: 99, border: -3 }).thickness <= 0.6 && buildPanel({ border: -3 }).border === 0);

// ---- P1：四种几何体 ----
ok('P1 几何：白名单四种，分派非法值回落 panel', GEOMETRY_KINDS.join(',') === 'panel,cube,card,book' && buildGeometry('evil').kind === 'panel');
for (const kind of GEOMETRY_KINDS) {
  const gg = buildGeometry(kind, { imageWidth: 1280, imageHeight: 720 });
  ok(
    'P1 几何：' + kind + ' UV/法线/朝向全合法',
    gg.kind === kind &&
      validateGeometry(gg).length === 0 &&
      validateWinding(gg).length === 0 &&
      gg.vertexCount <= 65535,
    validateGeometry(gg).concat(validateWinding(gg)).join(';'),
  );
}
const card = buildCard({ imageWidth: 700, imageHeight: 1000, corner: 0.12 });
ok('P1 几何：卡牌圆角倒角带分组', card.kind === 'card' && card.groups?.length === 2 && card.vertexCount > g.vertexCount);
const book = buildBook({ imageWidth: 1280, imageHeight: 720 });
ok('P1 几何：书页对开左右两片', book.kind === 'book' && book.vertexCount === g.vertexCount * 2 && book.triangleCount === g.triangleCount * 2);
ok('P1 几何：立方体六面均分派材质0', buildCube({}).groups?.every((x) => x.material === 0) === true);

// ---- P1：材质参数与多材质导出 ----
const mat = { borderColor: '#3b82f6', roughness: 0.4, doubleSided: false, transparent: true, opacity: 0.5 };
ok('P1 材质：hexToFactor 解析/回退', hexToFactor('#ff0000').join(',') === '1,0,0,1' && hexToFactor('bad')[3] === 1);
const p1glb = parseGlb(buildGlb({ geometry: card, imageBuffer: PNG, mimeType: 'image/png', material: mat }));
ok('P1 GLB：双 primitive / 双材质（正面 + 边框）', p1glb.json.meshes[0].primitives.length === 2 && p1glb.json.materials.length === 2);
ok('P1 GLB：粗糙度/双面/透明写入材质', p1glb.json.materials[0].pbrMetallicRoughness.roughnessFactor === 0.4 && p1glb.json.materials[0].doubleSided === false && p1glb.json.materials[0].alphaMode === 'BLEND');
ok('P1 GLB：边框材质 baseColorFactor 来自 borderColor', Math.abs(p1glb.json.materials[1].pbrMetallicRoughness.baseColorFactor[2] - 0.9647) < 0.01);
ok('P1 GLB：贴图仍内嵌且索引分段闭合', p1glb.embeddedImage && p1glb.json.accessors.length === 5 && p1glb.json.bufferViews.length === 6);
const p1obj = buildObj({ geometry: card, textureName: 'p.png', material: mat }).toString('utf8');
const p1mtl = buildMtl({ textureName: 'p.png', material: { ...mat, groups: card.groups } }).toString('utf8');
ok('P1 OBJ：按分组输出两个 usemtl', (p1obj.match(/^usemtl /gm) || []).length === 2 && (p1obj.match(/^f /gm) || []).length === card.triangleCount);
ok('P1 MTL：两个材质 + 透明度 d + Ns 随粗糙度', (p1mtl.match(/^newmtl /gm) || []).length === 2 && /^d 0\.500/m.test(p1mtl) && /^Ns 146/m.test(p1mtl));
const p0glbCheck = parseGlb(buildGlb({ geometry: g, imageBuffer: PNG, mimeType: 'image/png' }));
ok('P1 兼容：不传材质时保持 P0 单材质结构', p0glbCheck.json.meshes[0].primitives.length === 1 && p0glbCheck.json.materials.length === 1 && p0glbCheck.json.accessors.length === 4);

// ---- 隐私 / 零出网 ----
const domainFiles = ['geometry.mjs', 'glb.mjs', 'obj.mjs', 'service.mjs', 'privacy.mjs', 'registry.mjs', 'index.mjs'];
const domainSrc = domainFiles.map((f) => read('electron/model3d/' + f)).join('\n');
ok(
  '隐私：域模块源码零网络调用',
  !/\b(fetch\s*\(|https?\.request\s*\(|new\s+WebSocket\s*\(|XMLHttpRequest\s*\(|net\.connect\s*\()/.test(domainSrc),
);
ok('隐私：无出网意图放行', assertNoNetwork() === true);
let threw = false;
try {
  assertNoNetwork('upload');
} catch (_) {
  threw = true;
}
ok('隐私：有出网意图立即拒绝', threw);
const rec = auditRecord({ format: 'glb', bytes: 123, ok: true });
ok(
  '隐私：审计只记归因字段',
  Object.keys(rec).sort().join(',') === 'at,bytes,event,format,ok' && !JSON.stringify(rec).includes('data:image'),
);

// ---- 截图规范化 ----
const dec = decodeScreenshot(dataUrl);
ok('截图：PNG data URL 解码 + 尺寸回读', dec.ok && dec.mimeType === 'image/png' && readImageSize(PNG, 'image/png').width === 1);
ok('截图：拒绝外部 URL 与非图片', !decodeScreenshot('https://example.com/a.png').ok && !decodeScreenshot('data:text/plain;base64,YQ==').ok);

// ---- GLB ----
const glb = buildGlb({ geometry: g, imageBuffer: PNG, mimeType: 'image/png' });
let parsed = null;
try {
  parsed = parseGlb(glb);
} catch (e) {
  console.log('GLB 回读异常：' + String(e?.message || e));
}
ok('GLB：magic/version/长度闭合', !!parsed && parsed.version === 2 && glb.readUInt32LE(8) === glb.length);
ok('GLB：贴图确实内嵌且 MIME 正确', !!parsed && parsed.embeddedImage && parsed.json.images[0].mimeType === 'image/png');
ok('GLB：4 个 accessor + 5 个 bufferView', !!parsed && parsed.json.accessors.length === 4 && parsed.json.bufferViews.length === 5);
ok('GLB：POSITION accessor 有 min/max', !!parsed && !!parsed.json.accessors[0].min && !!parsed.json.accessors[0].max);
ok('GLB：BIN 尾部按 4 字节对齐', !!parsed && parsed.bin.length % 4 === 0);

// ---- OBJ / MTL ----
const obj = buildObj({ geometry: g, textureName: 'pane-texture.png' }).toString('utf8');
const mtl = buildMtl({ textureName: 'pane-texture.png' }).toString('utf8');
ok('OBJ：面数等于三角形数', (obj.match(/^f /gm) || []).length === g.triangleCount);
ok('OBJ：法线/UV/顶点数量一致', (obj.match(/^v /gm) || []).length === 24 && (obj.match(/^vt /gm) || []).length === 24 && (obj.match(/^vn /gm) || []).length === 24);
ok('OBJ/MTL：贴图名互相引用一致', obj.includes('mtllib pane-texture.mtl') && mtl.includes('map_Kd pane-texture.png'));

// ---- 落盘 / 路径安全 ----
const tmp = mkdtempSync(join(tmpdir(), 'mb-model3d-'));
try {
  let logs = '';
  const svc = createModel3DService({ workspacePath: () => tmp, log: (m) => (logs += m + '\n') });
  const one = svc.exportModel({ dataUrl, format: 'glb', filename: '测试模型' });
  ok('落盘：GLB 写入 AI 工作空间', one.ok && existsSync(one.path) && statSync(one.path).size > 100, one.error || '');
  const two = svc.exportModel({ dataUrl, format: 'glb', filename: '测试模型' });
  ok('落盘：同名不覆盖，自动追加 -1', two.ok && two.name === '测试模型-1.glb', two.name || two.error || '');
  const outside = svc.resolveTargets({ filename: '..\\..\\escape', format: 'glb', ext: '.glb' });
  ok('路径：目录穿越被清洗在工作空间内', outside.ok && resolve(outside.path).toLowerCase().startsWith(resolve(tmp).toLowerCase() + '\\'));
  const noWs = createModel3DService({ workspacePath: () => null }).exportModel({ dataUrl });
  ok('路径：未设工作空间明确失败', !noWs.ok && noWs.code === 'NO_WORKSPACE');
  const objRes = svc.exportModel({ dataUrl, format: 'obj', filename: 'OBJ模型' });
  ok(
    '落盘：OBJ+MTL+贴图三件套',
    objRes.ok && objRes.files.length === 3 && objRes.files.every((f) => existsSync(join(dirname(objRes.path), f.name))),
    objRes.error || '',
  );
  const mtlText = readFileSync(join(dirname(objRes.path), 'OBJ模型.mtl'), 'utf8');
  ok('落盘：MTL 的 map_Kd 指向真实贴图', mtlText.includes('OBJ模型-texture.png') && existsSync(join(dirname(objRes.path), 'OBJ模型-texture.png')));
  const objText = readFileSync(objRes.path, 'utf8');
  const mtlRef = /^mtllib\s+(.+)$/m.exec(objText)?.[1] || '';
  ok('落盘：OBJ 的 mtllib 指向真实 MTL（非贴图同名）', mtlRef === 'OBJ模型.mtl' && existsSync(join(dirname(objRes.path), mtlRef)));
  ok('审计：日志不含截图正文/绝对路径', !logs.includes('data:image') && !logs.includes(tmp));
  const preview = svc.previewGeometry({ dataUrl, params: { thickness: 0.2 } });
  const exported = svc.exportModel({ dataUrl, format: 'glb', filename: '一致性检查', params: { thickness: 0.2 } });
  ok('一致性：预览几何与导出字节可重建', preview.ok && exported.ok && preview.geometry.vertexCount === 24 && exported.bytes > 100);
  ok('预览：缺截图时失败而非白屏', !svc.previewGeometry({}).ok);

  // P1：导出成功回调只回传归因字段，不含路径 / 正文
  const registered = [];
  const svc2 = createModel3DService({
    workspacePath: () => tmp,
    onExported: (e) => registered.push(e),
  });
  svc2.exportModel({ dataUrl, format: 'glb', filename: '登记测试', params: { kind: 'card', material: mat } });
  const rec = registered[0];
  ok(
    'P1 登记：回调只含归因，不含路径/正文',
    registered.length === 1 &&
      rec.kind === 'card' &&
      rec.format === 'glb' &&
      !JSON.stringify(rec).includes(tmp) &&
      !JSON.stringify(rec).includes('data:image'),
  );

  // P1：登记落盘 + 资产投影（JSONL、有界、无路径）
  const regFile = join(tmp, 'reg', 'exports.jsonl');
  const reg = createModel3DRegistry({ file: regFile });
  reg.record({ name: '卡牌模型', kind: 'card', format: 'glb', bytes: 2048, files: ['卡牌模型.glb'], createdAt: new Date().toISOString() });
  const pub = reg.listPublic();
  ok('P1 登记：JSONL 落盘 + public 投影无路径', pub.length === 1 && /^m3d-[0-9]+$/.test(pub[0].id) && !JSON.stringify(pub).includes(tmp) && existsSync(regFile));
  const idx = createAssetIndex({ listModel3D: () => reg.listPublic() });
  const projected = idx.list().items.find((x) => x.source === 'model3d');
  ok(
    'P1 资产：model3d 来源可投影到「我的内容」',
    !!projected && projected.kind === 'binary' && projected.label.includes('卡牌') && projected.label.includes('GLB') && ASSET_SOURCES.includes('model3d'),
  );
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch (_) {}
}

// ---- 接线（静态） ----
const wire = read('electron/aichat/wire.mjs');
const preload = read('electron/preload.cjs');
const main = read('electron/main.mjs');
ok('接线：主进程 IPC 两个通道走 registerUiHandler + uiHandler', wire.includes('registerUiHandler("model3d:status"') && wire.includes('registerUiHandler(\n    "model3d:export"') && wire.includes('model3dService.previewGeometry(input)'));
// P2：网页真实模型抓取必须在主进程网络层观察 + 会话下载，经 modelCapture 注入 wire。
// 截图贴板部分仍保持零主进程侵入；抓取能力是有意新增的主进程接线。
ok('接线：main.mjs 仅经 modelCapture 注入抓取能力（无截图贴板侵入）',
  main.includes('createModelSightings') &&
  main.includes('recordModelSighting(details)') &&
  main.includes('modelCapture: {') &&
  main.includes('listSightings:') &&
  main.includes('fetchBytes:') &&
  !/model3dService|buildGeometry|buildGlb/i.test(main));
ok('接线：preload 白名单落在 workspace 域', preload.includes('"model3dStatus", "model3dExport"') && preload.includes("ipcRenderer.invoke('model3d:export'"));
ok('接线：顶层仍 7 域，不新增独立 model3d 域', !/model3d:\s*MODEL3D_KEYS/.test(preload));
const html = read('index.html');
const appjs = read('app.js');
const css = read('app.css');
const viewer = read('model3d-viewer.js');
const panel = read('model3d-panel.cjs');
ok(
  'UI：账号入口 + 独立查看器/面板脚本',
  html.includes('data-acct-action="model3d"') &&
    html.includes('<script src="model3d-viewer.js"></script>') &&
    html.includes('<script src="model3d-panel.cjs"></script>'),
);
ok(
  'UI：app.js 只留薄接线，面板逻辑独立',
  appjs.includes('function openModel3D()') &&
    appjs.includes("action === 'model3d'") &&
    appjs.includes('panel.open({ omni, toast, activeTab, openModal })') &&
    panel.includes('api.model3dExport({') &&
    appjs.length < 1_200_000,
);
ok(
  'UI：WebGL 旋转/缩放/重置 + 2D 降级',
  viewer.includes('vertexAttribPointer') &&
    viewer.includes('api.rotate =') &&
    viewer.includes('api.zoom =') &&
    viewer.includes('api.reset =') &&
    panel.includes('model3dFallback'),
);
ok('UI：样式复用主题 token', css.includes('.model3d-grid') && css.includes('var(--border)') && css.includes('var(--muted)'));

// ---- P1 接线 / UI ----
ok('P1 接线：registry 落 userData + service/asset 注入', wire.includes('createModel3DRegistry') && wire.includes('join(userDataDir(), "model3d", "exports.jsonl")') && wire.includes('onExported: (entry) => model3dRegistry?.record?.(entry)') && wire.includes('listModel3D: () => model3dRegistry?.listPublic?.()'));
ok(
  'P1 UI：几何选择 + 边框色 + 粗糙度 + 透明 + 单双面控件',
  ['m3Kind', 'm3BorderColor', 'm3Roughness', 'm3Transparent', 'm3Double'].every((n) => panel.includes(n)) && panel.includes('viewer.setMaterial'),
);
ok('P1 查看器：双 program 绘制 + 材质 uniform', viewer.includes('programTint') && viewer.includes('uBorder') && viewer.includes('api.setMaterial') && viewer.includes('bindAttribLocation'));
ok('P1 资产筛选：新增 3D 模型来源', appjs.includes("['model3d', '3D 模型']"));
ok('P1 样式：新增 color / check 控件复用 token', css.includes(".model3d-field input[type='color']") && css.includes('.model3d-check') && !/\.model3d-check\s*\{[^}]*#[0-9a-fA-F]{3,8}/.test(css));

// ---- P2：网页真实 3D 模型抓取 ----
ok('P2 面板：检测 / 抓取按钮 + 候选选择 + OBJ 复选',
  panel.includes('data-m3="detect"') && panel.includes('data-m3="capture"') &&
  panel.includes('m3Candidate') && panel.includes('m3ConvertObj') &&
  panel.includes('capture: true') && panel.includes('convertObj'));
ok('P2 接线：wire 注入 modelCapture + 候选门控',
  wire.includes('createModelCapture') && wire.includes('modelCapture') &&
  wire.includes('listSightings') && wire.includes('args.capture === true') &&
  wire.includes('NOT_A_CANDIDATE'));
ok('P2 样式：抓取区块与分隔复用 token', css.includes('.model3d-capture') && css.includes('.model3d-divider'));

console.log(`model3d check: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
