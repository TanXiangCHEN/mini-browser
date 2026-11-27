#!/usr/bin/env node
/**
 * Mini Browser · 离线安装包合集
 *
 * 把安装中心页面和两个安装包打成一个可直接分发的文件：
 *   dist/install-bundle/          解开后的样子（index.html 双击即用）
 *   dist/MiniBrowser-<版本>-install-bundle.zip
 *
 * 离线页面与线上页同一份源码，差别只在：清单写在 <script id="manifestData"> 里，
 * 下载链接指向同目录的 exe / apk，局域网段整块隐藏。
 *
 * 用法：npm run bundle:install
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANDROID_DIR,
  PAGE_FILE,
  RELEASE_DIR,
  humanSize,
  readAndroidBuild,
  readWindowsBuild,
} from './lib/builds.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'dist', 'install-bundle');
const DIST_DIR = path.join(ROOT, 'dist');

/* ---------- 1. 取最新构建 ---------- */
const [win, and] = await Promise.all([readWindowsBuild(), readAndroidBuild()]);
if (!win.ok) throw new Error('没有可用的 Windows 安装包：' + win.error);
if (!and.ok) throw new Error('没有可用的 Android 安装包：' + and.error);

const version = win.version || '0.0.0';
const files = [
  { name: win.file, src: path.join(RELEASE_DIR, win.file) },
  { name: and.file, src: path.join(ANDROID_DIR, and.file) },
];
for (const f of files) {
  if (!fs.existsSync(f.src)) throw new Error('缺少文件：' + f.src);
}

/* ---------- 2. 生成离线页面 ---------- */
await fsp.mkdir(OUT_DIR, { recursive: true });

const html = await fsp.readFile(PAGE_FILE, 'utf8');
const anchor = '<div class="toast" id="toast" role="status" aria-live="polite"></div>';
if (!html.includes(anchor)) throw new Error('离线页面注入失败：找不到 toast 锚点');

const payload = {
  generatedAt: new Date().toISOString(),
  offline: true,
  platforms: {
    windows: { ...win, url: './' + encodeURI(win.file) },
    android: { ...and, url: './' + encodeURI(and.file) },
  },
  lan: [],
};
// <script> 里不能出现裸的 "</script"，统一把 < 转义掉
const json = JSON.stringify(payload).replace(/</g, '\\u003c');
const offlineHtml = html.replace(
  anchor,
  anchor + '\n\n    <script id="manifestData" type="application/json">' + json + '</script>',
);
await fsp.writeFile(path.join(OUT_DIR, 'index.html'), offlineHtml, 'utf8');

const readme = [
  'Mini Browser · 安装包合集',
  '',
  '版本    ' + version + (win.buildSeq ? ' · build #' + win.buildSeq : ''),
  '构建于  ' + String(win.builtAt || '').slice(0, 10),
  '',
  '目录内容',
  '  index.html  安装中心（离线版，双击打开，不需要服务）',
  '  ' + win.file,
  '  ' + and.file,
  '',
  'Windows 安装',
  '  1. 双击 ' + win.file + '，按向导安装（装进当前用户目录，不需要管理员权限）',
  '  2. 也可以先双击 index.html，在页面里点「下载」行',
  '  3. 覆盖安装会保留书签 / 历史 / 设置',
  '',
  'Android 安装',
  '  1. 把 ' + and.file + ' 传到手机（数据线 / 微信 / 云盘均可）',
  '  2. 在手机上点开，允许「安装未知来源应用」后安装',
  '  3. 覆盖安装会保留 App 数据',
  '',
  '校验',
  '  Windows  Get-FileHash -Algorithm SHA256 ' + win.file,
  '  Android  sha256sum ' + and.file,
  '',
  '  Windows  ' + win.sha256,
  '  Android  ' + and.sha256,
  '',
  '说明',
  '  安装包全部来自本机构建产物，不经过任何第三方；页面本身不联网。',
  '  Android 版为开发签名，仅用于本机功能验证，不要在不可信网络分发。',
  '',
].join('\r\n');
await fsp.writeFile(path.join(OUT_DIR, 'README.txt'), '\ufeff' + readme, 'utf8');

for (const f of files) {
  await fsp.copyFile(f.src, path.join(OUT_DIR, f.name));
}

/* ---------- 3. 打包（store 模式：安装包本身已压缩，再 deflate 只多花时间） ---------- */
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

const entries = [
  { name: 'index.html', file: path.join(OUT_DIR, 'index.html') },
  { name: 'README.txt', file: path.join(OUT_DIR, 'README.txt') },
  ...files.map((f) => ({ name: f.name, file: path.join(OUT_DIR, f.name) })),
];

const zipPath = path.join(DIST_DIR, 'MiniBrowser-' + version + '-install-bundle.zip');
const fh = await fsp.open(zipPath, 'w');
let offset = 0;
const central = [];
for (const entry of entries) {
  const st = await fsp.stat(entry.file);
  const nameBuf = Buffer.from(entry.name, 'utf8');
  const stamp = dosTime(st.mtime);
  // CRC 必须先算完才能写本地头，所以每个文件读两遍（本地磁盘，代价远小于 deflate）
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
console.log('离线安装包已生成');
console.log('  目录  ' + path.relative(ROOT, OUT_DIR));
console.log('  压缩  ' + path.relative(ROOT, zipPath) + '  (' + humanSize(zipSize) + ')');
console.log('  版本  Windows v' + win.version + ' · Android v' + and.version);
