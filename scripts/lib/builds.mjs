/**
 * 构建产物读取（安装中心与离线打包共用一份，避免两处各算一套版本）
 *
 * Windows：以 release/latest.json 为准，文件缺失时回退目录内最新 exe
 * Android：android-dist/ 下按 mtime 取最新 APK，版本号从文件名解析
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const RELEASE_DIR = path.join(ROOT, 'release');
export const ANDROID_DIR = path.join(ROOT, 'android-dist');
export const PAGE_FILE = path.join(ROOT, 'install', 'index.html');
export const DIST_DIR = path.join(ROOT, 'dist');

export function humanSize(bytes) {
  const n = Number(bytes) || 0;
  return n ? (n / 1048576).toFixed(1) + ' MB' : '—';
}

/** sha256 缓存：以「路径 + 大小 + mtime」为键，重建安装包后自动失效 */
const hashCache = new Map();
export async function sha256Of(file) {
  const st = await fsp.stat(file);
  const key = file + ':' + st.size + ':' + st.mtimeMs;
  const hit = hashCache.get(key);
  if (hit) return hit;
  const digest = await new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
  hashCache.set(key, digest);
  return digest;
}

export async function readWindowsBuild() {
  let meta = null;
  try {
    meta = JSON.parse(await fsp.readFile(path.join(RELEASE_DIR, 'latest.json'), 'utf8'));
  } catch (_) {
    meta = null;
  }
  const candidates = [];
  if (meta && (meta.file || meta.installer)) candidates.push(meta.file || meta.installer);
  let file = '';
  for (const name of candidates) {
    const abs = path.resolve(RELEASE_DIR, String(name));
    // 只允许 release 目录内的文件，防止 latest.json 被篡改后指向任意路径
    if (!abs.startsWith(RELEASE_DIR + path.sep)) continue;
    try {
      const st = await fsp.stat(abs);
      if (st.isFile()) {
        file = abs;
        break;
      }
    } catch (_) {}
  }
  if (!file) {
    try {
      const list = (await fsp.readdir(RELEASE_DIR))
        .filter((n) => /\.exe$/i.test(n) && /nsis|setup|MiniBrowser/i.test(n))
        .map((n) => path.join(RELEASE_DIR, n));
      const stats = await Promise.all(
        list.map(async (p) => ({ p, mtime: (await fsp.stat(p)).mtimeMs })),
      );
      stats.sort((a, b) => b.mtime - a.mtime);
      if (stats[0]) file = stats[0].p;
    } catch (_) {}
  }
  if (!file) return { ok: false, error: 'release/ 下没有安装包' };
  const st = await fsp.stat(file);
  const sha = meta && meta.sha256 ? String(meta.sha256) : await sha256Of(file);
  const version = String((meta && meta.version) || '').trim();
  const buildSeq = Number((meta && meta.buildSeq) || 0);
  return {
    ok: true,
    version,
    buildSeq,
    file: path.basename(file),
    size: st.size,
    sha256: sha,
    builtAt: (meta && meta.builtAt) || new Date(st.mtimeMs).toISOString(),
    channel: (meta && meta.channel) || 'stable',
    url: '/download/windows',
    meta: 'Windows 10 / 11 · x64' + (buildSeq ? ' · build #' + buildSeq : ''),
  };
}

export async function readAndroidBuild() {
  let best = null;
  try {
    const names = (await fsp.readdir(ANDROID_DIR)).filter((n) => /\.apk$/i.test(n));
    for (const name of names) {
      const abs = path.join(ANDROID_DIR, name);
      const st = await fsp.stat(abs);
      if (!st.isFile()) continue;
      if (!best || st.mtimeMs > best.st.mtimeMs) best = { abs, name, st };
    }
  } catch (_) {
    best = null;
  }
  if (!best) return { ok: false, error: 'android-dist/ 下没有 APK' };
  const m = best.name.match(/v(\d+\.\d+\.\d+(?:-[a-z0-9-]+)?)/i);
  return {
    ok: true,
    version: m ? m[1] : '',
    file: best.name,
    size: best.st.size,
    sha256: await sha256Of(best.abs),
    builtAt: new Date(best.st.mtimeMs).toISOString(),
    url: '/download/android',
    meta: 'Android 6.0+ · 包名 app.minibrowser.stage0 · 开发签名',
    warn: '开发签名（debug），仅用于本机功能验证，不要在不可信网络分发。',
  };
}

/** 离线合集：dist/ 下最新的 MiniBrowser-*-install-bundle.zip（由 npm run bundle:install 生成） */
export async function readBundle() {
  let best = null;
  try {
    const names = (await fsp.readdir(DIST_DIR)).filter((n) =>
      /^MiniBrowser-.*-install-bundle\.zip$/i.test(n),
    );
    for (const name of names) {
      const abs = path.join(DIST_DIR, name);
      const st = await fsp.stat(abs);
      if (!st.isFile()) continue;
      if (!best || st.mtimeMs > best.st.mtimeMs) best = { abs, name, st };
    }
  } catch (_) {
    best = null;
  }
  if (!best) return { ok: false, error: '尚未生成离线合集' };
  return {
    ok: true,
    file: best.name,
    size: best.st.size,
    builtAt: new Date(best.st.mtimeMs).toISOString(),
    url: '/download/bundle',
    meta: '页面 + Windows 安装包 + Android APK · 解压双击 index.html',
  };
}
