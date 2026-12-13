#!/usr/bin/env node
/**
 * Mini Browser · 纯桌面离线包
 *
 * 与 build-install-bundle.mjs 的区别：只放 Windows 桌面版安装包 + 简短 README，
 * 不含 Android APK、不含离线中心页，和桌面已安装版严格一一对应。
 *
 *   dist/desktop-bundle/          解开后的样子
 *   dist/MiniBrowser-<版本>-desktop.zip
 *
 * 用法：npm run bundle:desktop
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIST_DIR, RELEASE_DIR, humanSize, readWindowsBuild } from './lib/builds.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'dist', 'desktop-bundle');

/* ---------- 1. 取最新 Windows 构建（latest.json，与桌面安装版同一来源） ---------- */
const win = await readWindowsBuild();
if (!win.ok) throw new Error('没有可用的 Windows 安装包：' + win.error);
const srcExe = path.join(RELEASE_DIR, win.file);
if (!fs.existsSync(srcExe)) throw new Error('缺少安装包：' + srcExe);

/* ---------- 2. 生成目录与纯桌面 README ---------- */
await fsp.mkdir(OUT_DIR, { recursive: true });
const readme = [
  'Mini Browser · Windows 桌面版',
  '',
  '版本    ' + win.version + (win.buildSeq ? ' · build #' + win.buildSeq : ''),
  '构建于  ' + String(win.builtAt || '').slice(0, 10),
  '文件    ' + win.file,
  '',
  '一致性',
  '  本包取自本机构建产物的 latest.json，与桌面本地已安装版为同一版本 / 同一构建。',
  '  压缩包内仅含 Windows 安装包与本说明，无 Android APK、无网页版内容。',
  '',
  '安装',
  '  1. 双击 ' + win.file + '，按向导安装（装进当前用户目录，不需要管理员权限）',
  '  2. 覆盖安装会保留书签 / 历史 / 设置',
  '',
  '校验',
  '  PowerShell  Get-FileHash -Algorithm SHA256 ' + win.file,
  '  SHA256      ' + win.sha256,
  '',
  '  安装包来自本机构建产物，不经过任何第三方。',
  '',
].join('\r\n');
await fsp.writeFile(path.join(OUT_DIR, 'README.txt'), '\ufeff' + readme, 'utf8');
await fsp.copyFile(srcExe, path.join(OUT_DIR, win.file));

/* ---------- 3. 打包（STORE：exe 本身已压缩，再 deflate 只多花时间） ---------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();
function crc32Update(crc, buf) {
  let c = crc ^ -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}
function dosTime(d) {
  return {
    time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31),
    date:
      (((d.getFullYear() - 1980) & 127) << 9) |
      (((d.getMonth() + 1) & 15) << 5) |
      (d.getDate() & 31),
  };
}
function localHeader(nameBuf, size, crc, stamp) {
  const b = Buffer.alloc(30);
  b.writeUInt32LE(0x04034b50, 0);
  b.writeUInt16LE(20, 4);
  b.writeUInt16LE(0x0800, 6); // 文件名 UTF-8
  b.writeUInt16LE(0, 8); // store
  b.writeUInt16LE(stamp.time, 10);
  b.writeUInt16LE(stamp.date, 12);
  b.writeUInt32LE(crc, 14);
  b.writeUInt32LE(size, 18);
  b.writeUInt32LE(size, 22);
  b.writeUInt16LE(nameBuf.length, 26);
  b.writeUInt16LE(0, 28);
  return Buffer.concat([b, nameBuf]);
}
function centralHeader(nameBuf, size, crc, stamp, offset) {
  const b = Buffer.alloc(46);
  b.writeUInt32LE(0x02014b50, 0);
  b.writeUInt16LE(20, 4);
  b.writeUInt16LE(20, 6);
  b.writeUInt16LE(0x0800, 8);
  b.writeUInt16LE(0, 10);
  b.writeUInt16LE(stamp.time, 12);
  b.writeUInt16LE(stamp.date, 14);
  b.writeUInt32LE(crc, 16);
  b.writeUInt32LE(size, 20);
  b.writeUInt32LE(size, 24);
  b.writeUInt16LE(nameBuf.length, 28);
  b.writeUInt16LE(0, 30);
  b.writeUInt16LE(0, 32);
  b.writeUInt16LE(0, 34);
  b.writeUInt16LE(0, 36);
  b.writeUInt32LE(0, 38);
  b.writeUInt32LE(offset, 42);
  return Buffer.concat([b, nameBuf]);
}

const version = win.version || '0.0.0';
const entries = [
  { name: 'README.txt', file: path.join(OUT_DIR, 'README.txt') },
  { name: win.file, file: path.join(OUT_DIR, win.file) },
];
const zipPath = path.join(DIST_DIR, 'MiniBrowser-' + version + '-desktop.zip');
const fh = await fsp.open(zipPath, 'w');
let offset = 0;
const central = [];
for (const entry of entries) {
  const st = await fsp.stat(entry.file);
  const nameBuf = Buffer.from(entry.name, 'utf8');
  const stamp = dosTime(st.mtime);
  let crc = 0;
  let size = 0;
  for await (const chunk of fs.createReadStream(entry.file)) {
    crc = crc32Update(crc, chunk);
    size += chunk.length;
  }
  const head = localHeader(nameBuf, size, crc, stamp);
  await fh.write(head);
  for await (const chunk of fs.createReadStream(entry.file)) await fh.write(chunk);
  central.push(centralHeader(nameBuf, size, crc, stamp, offset));
  offset += head.length + size;
  console.log('  + ' + entry.name + '  ' + humanSize(size));
}

const cdStart = offset;
let cdSize = 0;
for (const buf of central) {
  await fh.write(buf);
  cdSize += buf.length;
}
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(entries.length, 8);
eocd.writeUInt16LE(entries.length, 10);
eocd.writeUInt32LE(cdSize, 12);
eocd.writeUInt32LE(cdStart, 16);
await fh.write(eocd);
await fh.close();

const zipSize = (await fsp.stat(zipPath)).size;
console.log('');
console.log('纯桌面离线包已生成');
console.log('  目录  ' + path.relative(ROOT, OUT_DIR));
console.log('  压缩  ' + path.relative(ROOT, zipPath) + '  (' + humanSize(zipSize) + ')');
console.log('  版本  Windows v' + win.version + ' · build #' + win.buildSeq);
