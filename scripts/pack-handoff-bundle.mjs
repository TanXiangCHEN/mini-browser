#!/usr/bin/env node
// 零依赖打包：把「scripts/ + docs/ + 根目录 MiniBrowser-*.md + 索引文档」打成标准 ZIP。
// 用途：交接 / 评审时一次性交付原始文件。使用 Node 内置 zlib + 手写 ZIP（支持 UTF-8 文件名、def late）。
// 用法：node scripts/pack-handoff-bundle.mjs [输出路径]
//   默认输出：output/MiniBrowser-交接原始文件包-<YYYYMMDD>.zip

import { createRequire } from 'node:module';
import { readdirSync, statSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { join, relative, dirname, basename, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function collect(dir, out, base = ROOT) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collect(p, out, base);
    else if (st.isFile()) out.push(p);
  }
}

// ---- 组装文件清单：[{abs, zipPath}] ----
const files = [];
const add = (abs, zipPath) => files.push({ abs, zipPath: zipPath.split(sep).join('/') });

// 1) scripts/ 全部（含本脚本自己）
for (const f of (() => { const a = []; collect(join(ROOT, 'scripts'), a); return a.sort(); })()) {
  add(f, `scripts/${relative(join(ROOT, 'scripts'), f)}`);
}
// 2) docs/ 全部
for (const f of (() => { const a = []; collect(join(ROOT, 'docs'), a); return a.sort(); })()) {
  add(f, `docs/${relative(join(ROOT, 'docs'), f)}`);
}
// 3) 根目录 MiniBrowser-*.md（版本报告 + 规划 + 实施/交接等）
for (const name of readdirSync(ROOT).filter(n => /^MiniBrowser-.*\.md$/i.test(n)).sort()) {
  const p = join(ROOT, name);
  if (statSync(p).isFile()) add(p, `reports/${name}`);
}
// 4) 索引文档本身（若存在）
const idxCandidates = readdirSync(join(ROOT, 'output')).filter(n => /^MiniBrowser-脚本与文档索引.*\.md$/.test(n)).sort();
if (idxCandidates.length) {
  const p = join(ROOT, 'output', idxCandidates[idxCandidates.length - 1]);
  add(p, `INDEX/${basename(p)}`);
}

// ---- ZIP 写入（store + deflate 混合，文件小统一用 deflate） ----
const enc = new TextEncoder();
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
const dosTime = (d) => ((d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2))) & 0xFFFF;
const dosDate = (d) => (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;

const localParts = [];
const centralParts = [];
let offset = 0;
for (const { abs, zipPath } of files) {
  const raw = readFileSync(abs);
  const nameBuf = enc.encode(zipPath);
  const comp = deflateRawSync(raw, { level: 6 });
  const crc = crc32(raw);
  const st = statSync(abs);
  const time = dosTime(st.mtime), date = dosDate(st.mtime);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);       // version needed
  local.writeUInt16LE(0x0800, 6);   // UTF-8 flag
  local.writeUInt16LE(8, 8);        // deflate
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(date, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(comp.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  localParts.push(local, Buffer.from(nameBuf), comp);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);     // version made by
  central.writeUInt16LE(20, 6);     // version needed
  central.writeUInt16LE(0x0800, 8); // UTF-8
  central.writeUInt16LE(8, 10);
  central.writeUInt16LE(time, 12);
  central.writeUInt16LE(date, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(comp.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(0, 30);     // extra
  central.writeUInt16LE(0, 32);     // comment
  central.writeUInt16LE(0, 34);     // disk start
  central.writeUInt16LE(0, 36);     // internal attrs
  central.writeUInt32LE((st.mode & 0o777) << 16, 38); // unix external attrs (best-effort)
  central.writeUInt32LE(offset, 42);
  centralParts.push(central, Buffer.from(nameBuf));

  offset += local.length + nameBuf.length + comp.length;
}

const localBuf = Buffer.concat(localParts);
const centralBuf = Buffer.concat(centralParts);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(files.length, 8);
eocd.writeUInt16LE(files.length, 10);
eocd.writeUInt32LE(centralBuf.length, 12);
eocd.writeUInt32LE(localBuf.length, 16);
eocd.writeUInt16LE(0, 20);

const now = new Date();
const stamp = `${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}`;
const defaultOut = join(ROOT, 'output', `MiniBrowser-交接原始文件包-${stamp}.zip`);
const outPath = resolve(ROOT, process.argv[2] || defaultOut);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, Buffer.concat([localBuf, centralBuf, eocd]));

const totalRaw = files.reduce((s, f) => s + statSync(f.abs).size, 0);
console.log(`ZIP: ${outPath}`);
console.log(`文件数: ${files.length}`);
console.log(`原始大小: ${(totalRaw/1024/1024).toFixed(2)} MB`);
console.log(`包大小: ${(statSync(outPath).size/1024/1024).toFixed(2)} MB`);
console.log(`分组: scripts=${files.filter(f=>f.zipPath.startsWith('scripts/')).length} docs=${files.filter(f=>f.zipPath.startsWith('docs/')).length} reports=${files.filter(f=>f.zipPath.startsWith('reports/')).length} index=${files.filter(f=>f.zipPath.startsWith('INDEX/')).length}`);
