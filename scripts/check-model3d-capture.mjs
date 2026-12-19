/**
 * model3d P2 门禁：网页真实 3D 模型抓取与转换。
 * 纯 Node，零网络（下载用 mock），验证：候选观察去重/白名单/过期、
 * meshopt GLB 解码、OBJ+MTL+贴图落盘、路径安全、下载失败不落盘。
 * 失败返回退出码 1。
 */
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as nodeFs from 'node:fs';
import * as nodePath from 'node:path';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import {
  createModelCapture,
  decodeGlb,
  writeObjFromGlb,
  createModelSightings,
} from '../electron/model3d/index.mjs';

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}

// ---------- 1. sightings 纯逻辑 ----------
{
  let t = 1000000;
  const s = createModelSightings({ now: () => t });
  const base = { statusCode: 200, responseHeaders: { 'content-length': ['1000'] } };
  s.observe({ ...base, webContentsId: 7, url: 'https://cdn.x.com/a.glb' });
  s.observe({ ...base, webContentsId: 7, url: 'https://cdn.x.com/a.glb' }); // 去重
  s.observe({ ...base, webContentsId: 7, url: 'https://cdn.x.com/b.gltf' });
  s.observe({ ...base, webContentsId: 7, url: 'file:///etc/passwd' }); // 非 http 拒绝
  s.observe({ ...base, webContentsId: 7, url: 'https://cdn.x.com/v.mp4' }); // 非模型拒绝
  s.observe({ ...base, webContentsId: 0, url: 'https://cdn.x.com/c.glb' }); // 主进程请求拒绝
  s.observe({ statusCode: 404, webContentsId: 7, url: 'https://cdn.x.com/d.glb' }); // 非 2xx 拒绝
  const list = s.listFor(7);
  ok('sightings：仅记录 http(s) 的 GLB/glTF', list.length === 2);
  ok('sightings：同 URL 去重', list.filter((c) => c.url.endsWith('a.glb')).length === 1);
  ok('sightings：按 wcId 隔离', s.listFor(0).length === 0 && s.listFor(99).length === 0);
  ok('sightings：候选带 host/kind/bytes', list.every((c) => c.host && c.kind && c.bytes === 1000));
  ok('sightings：拒绝非候选 URL', !s.listFor(7).some((c) => c.url.includes('passwd')));
  t += 31 * 60 * 1000;
  ok('sightings：签名过期后候选清空', s.listFor(7).length === 0);
}

// ---------- 2. 构造 meshopt GLB ----------
// 两个三角形，POSITION 用 meshopt ATTRIBUTES 编码，索引用 TRIANGLES 编码
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const positions = new Float32Array([
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
]);
const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
const encPos = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(positions.buffer), 4, 12, 'ATTRIBUTES');
const encIdx = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(indices.buffer), 6, 4, 'TRIANGLES');

const json = {
  asset: { version: '2.0' },
  extensionsUsed: ['EXT_meshopt_compression'],
  buffers: [{ byteLength: encPos.length + encIdx.length }],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: 48, byteStride: 12, target: 34962,
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: encPos.length, byteStride: 12, mode: 'ATTRIBUTES', count: 4 } } },
    { buffer: 0, byteOffset: 48, byteLength: 24, byteStride: 4, target: 34963,
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: encPos.length, byteLength: encIdx.length, byteStride: 4, mode: 'TRIANGLES', count: 6 } } },
  ],
  accessors: [
    { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
    { bufferView: 1, componentType: 5125, count: 6, type: 'SCALAR' },
  ],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  nodes: [{ mesh: 0 }],
  scenes: [{ nodes: [0] }],
};
const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
const jsonPad = Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20);
const binBuf = Buffer.concat([Buffer.from(encPos), Buffer.from(encIdx)]);
const binPad = Buffer.alloc((4 - (binBuf.length % 4)) % 4, 0);
const total = 12 + 8 + jsonBuf.length + jsonPad.length + 8 + binBuf.length + binPad.length;
const glb = Buffer.alloc(total);
glb.writeUInt32LE(0x46546c67, 0); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(total, 8); // 'glTF'
glb.writeUInt32LE(jsonBuf.length + jsonPad.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); // 'JSON'
jsonBuf.copy(glb, 20); jsonPad.copy(glb, 20 + jsonBuf.length);
const binChunkOff = 20 + jsonBuf.length + jsonPad.length;
glb.writeUInt32LE(binBuf.length + binPad.length, binChunkOff); glb.writeUInt32LE(0x004e4942, binChunkOff + 4); // 'BIN\0' little-endian
binBuf.copy(glb, binChunkOff + 8); binPad.copy(glb, binChunkOff + 8 + binBuf.length);

// ---------- 3. decodeGlb + writeObjFromGlb ----------
const tmp = mkdtempSync(join(tmpdir(), 'm3cap-'));
try {
  const decoded = await decodeGlb(glb);
  ok('decodeGlb：解析 meshopt GLB', decoded.gltf.meshes.length === 1 && decoded.views.size === 2);
  const obj = await writeObjFromGlb({ decoded, outDir: tmp, stem: 'cap', fs: nodeFs, path: nodePath });
  ok('writeObjFromGlb：顶点/面数正确', obj.vertices === 4 && obj.faces === 2);
  const objText = readFileSync(join(tmp, obj.objName), 'utf8');
  ok('OBJ：含 mtllib / v / f 行', objText.includes('mtllib cap.mtl') && /^v /m.test(objText) && /^f /m.test(objText));
  ok('MTL：落盘', existsSync(join(tmp, obj.mtlName)));
  ok('OBJ：无贴图时不写 vt', !/^vt /m.test(objText));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// ---------- 4. capture 全链路（mock 下载） ----------
{
  const tmp2 = mkdtempSync(join(tmpdir(), 'm3cap2-'));
  const root = nodeFs.realpathSync(tmp2);
  const svc = createModelCapture({
    fetchBytes: async () => glb,
    workspacePath: () => root,
    resolveTarget: ({ ext, filename }) => {
      const full = join(root, (filename || 'm') + ext);
      return { ok: true, path: full, stem: (filename || 'm'), rootReal: root, format: 'glb' };
    },
    fs: nodeFs,
    path: nodePath,
  });
  try {
    const res = await svc.capture({ url: 'https://cdn.x.com/model.glb', filename: 'capmodel', convertObj: true });
    ok('capture：GLB 原样落盘且返回元信息', res.ok === true && res.files[0].name === 'capmodel.glb' && res.files[0].bytes === glb.length);
    ok('capture：OBJ 同时导出', Array.isArray(res.files) && res.files.some((f) => /capmodel.*\.obj$/.test(f.name)));
    ok('capture：OBJ 顶点/面数回传', res.obj && res.obj.vertices === 4 && res.obj.faces === 2);
    const saved = readFileSync(join(root, 'capmodel.glb'));
    ok('capture：落盘字节与源一致', saved.length === glb.length && saved.toString('ascii', 0, 4) === 'glTF');

    // 非法 URL 拒绝
    const bad = await svc.capture({ url: 'file:///etc/passwd' });
    ok('capture：拒绝非 http(s) URL', bad.ok === false && bad.code === 'BAD_URL');
    // 下载失败不落盘
    const svc2 = createModelCapture({
      fetchBytes: async () => { throw new Error('mock network down'); },
      workspacePath: () => root,
      resolveTarget: ({ ext, filename }) => ({ ok: true, path: join(root, filename + ext), stem: filename, rootReal: root, format: 'glb' }),
      fs: nodeFs, path: nodePath,
    });
    const failRes = await svc2.capture({ url: 'https://cdn.x.com/x.glb', filename: 'shouldnotexist' });
    ok('capture：下载失败返回错误且不落盘', failRes.ok === false && !existsSync(join(root, 'shouldnotexist.glb')));
  } finally {
    rmSync(tmp2, { recursive: true, force: true });
  }
}

console.log(`model3d-capture check: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
