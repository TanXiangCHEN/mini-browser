#!/usr/bin/env node
/**
 * Mini Browser · 本地安装中心（零依赖，仅用 Node 内置模块）
 *
 * 提供四样东西：
 *   GET /                    安装页（install/index.html）
 *   GET /api/manifest        本机构建清单（版本 / 大小 / sha256 / 局域网地址）
 *   GET /download/windows    release/ 下最新 Windows 安装包（支持 Range 断点续传）
 *   GET /download/android    android-dist/ 下最新 APK
 *   GET /health              连通性自检（手机排查时用）
 *
 * 用法：
 *   npm run install:web              默认 0.0.0.0:8899（手机可访问）
 *   npm run install:web -- 9000      换端口
 *   node scripts/install-server.mjs --local   只绑 127.0.0.1
 *
 * 只读服务：不接受上传、不写文件、不访问外网。安装包路径全部来自固定目录，
 * 下载路由不接受任意路径参数，避免目录穿越。
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  ANDROID_DIR,
  DIST_DIR,
  PAGE_FILE,
  RELEASE_DIR,
  humanSize,
  readAndroidBuild,
  readBundle,
  readWindowsBuild,
} from './lib/builds.mjs';

const ARGS = process.argv.slice(2);
const LOCAL_ONLY = ARGS.includes('--local');
const PORT = Number(process.env.INSTALL_PORT || ARGS.find((a) => /^\d+$/.test(a)) || 8899);
const HOST = process.env.INSTALL_HOST || (LOCAL_ONLY ? '127.0.0.1' : '0.0.0.0');
const STARTED_AT = Date.now();

/* ---------- 工具 ---------- */

/** 局域网 IPv4：跳过回环与虚拟网卡，Wi-Fi / 以太网排前面 */
function lanEndpoints() {
  const out = [];
  const seen = new Set();
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const addr of list || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (seen.has(addr.address)) continue;
      const virtual = /vmware|vmnet|virtual|vethernet|hyper-v|loopback|tailscale|wsl/i.test(name);
      const priority = /wlan|wi-fi|wifi|ethernet|^eth/i.test(name) ? 0 : 1;
      out.push({
        name,
        address: addr.address,
        url: 'http://' + addr.address + ':' + PORT + '/',
        virtual,
        priority,
      });
      seen.add(addr.address);
    }
  }
  return out
    .filter((x) => !x.virtual)
    .sort((a, b) => a.priority - b.priority)
    .map(({ name, address, url }) => ({ name, address, url }));
}

async function manifest() {
  const [win, and, bundle] = await Promise.all([
    readWindowsBuild(),
    readAndroidBuild(),
    readBundle(),
  ]);
  const lan = lanEndpoints();
  return {
    generatedAt: new Date().toISOString(),
    port: PORT,
    host: HOST,
    localUrl: 'http://127.0.0.1:' + PORT + '/',
    lan,
    bundle,
    platforms: { windows: win, android: and },
  };
}

/* ---------- 文件传输 ---------- */
const MIME = {
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.apk': 'application/vnd.android.package-archive',
  '.zip': 'application/zip',
};

function contentDisposition(name) {
  // 文件名都是 ASCII；仍保留 RFC 5987 形式，避免个别浏览器把 - _ 之外字符吃掉
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return 'attachment; filename="' + ascii + "\"; filename*=UTF-8''" + encodeURIComponent(name);
}

async function sendFile(req, res, file) {
  const st = await fsp.stat(file);
  const size = st.size;
  const name = path.basename(file);
  const mime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  // 校验器：重建安装包后 size/mtime 变化，ETag 自动失效，断点续传才不会接错文件。
  // 用强校验器（不带 W/），这样浏览器才会拿它作 If-Range 的续传依据。
  const etag = '"' + size.toString(16) + '-' + Math.round(st.mtimeMs).toString(16) + '"';
  const lastModified = new Date(st.mtimeMs).toUTCString();
  const baseHeaders = {
    'Content-Type': mime,
    'Content-Disposition': contentDisposition(name),
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Last-Modified': lastModified,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  const range = req.headers.range;
  // If-Range 不匹配说明文件已换新，按 RFC 7233 忽略 Range 重发整包，避免拼出损坏文件
  const ifRange = String(req.headers['if-range'] || '').trim();
  const rangeFresh = !range || !ifRange || ifRange === etag || ifRange === lastModified;
  if (range && rangeFresh) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size });
      res.end();
      return;
    }
    let start;
    let end;
    if (m[1] === '') {
      // bytes=-N：最后 N 字节
      const last = Number(m[2]);
      start = Math.max(0, size - last);
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? size - 1 : Number(m[2]);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size });
      res.end();
      return;
    }
    end = Math.min(end, size - 1);
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    return;
  }
  res.writeHead(200, { ...baseHeaders, 'Content-Length': size });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

async function sendPage(res) {
  const html = await fsp.readFile(PAGE_FILE);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(html);
}

/* ---------- 路由 ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://' + (req.headers.host || 'localhost'));
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }

    if (pathname === '/' || pathname === '/index.html' || pathname === '/install') {
      await sendPage(res);
      return;
    }
    if (pathname === '/api/manifest') {
      sendJson(res, 200, await manifest());
      return;
    }
    if (pathname === '/health') {
      const m = await manifest();
      sendJson(res, 200, {
        ok: true,
        uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
        port: PORT,
        windows: m.platforms.windows.ok ? m.platforms.windows.version : null,
        android: m.platforms.android.ok ? m.platforms.android.version : null,
      });
      return;
    }
    if (pathname === '/download/windows') {
      const win = await readWindowsBuild();
      if (!win.ok) return sendJson(res, 404, win);
      await sendFile(req, res, path.join(RELEASE_DIR, win.file));
      return;
    }
    if (pathname === '/download/android') {
      const and = await readAndroidBuild();
      if (!and.ok) return sendJson(res, 404, and);
      await sendFile(req, res, path.join(ANDROID_DIR, and.file));
      return;
    }
    if (pathname === '/download/bundle') {
      const bundle = await readBundle();
      if (!bundle.ok) return sendJson(res, 404, bundle);
      await sendFile(req, res, path.join(DIST_DIR, bundle.file));
      return;
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    sendJson(res, 404, { error: 'Not Found', path: pathname });
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { error: (e && e.message) || 'Internal Error' });
    else res.destroy();
  }
});

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error('\n端口 ' + PORT + ' 已被占用。换一个端口：npm run install:web -- 9000\n');
    process.exit(1);
  }
  console.error('安装中心启动失败：', (e && e.message) || e);
  process.exit(1);
});

server.listen(PORT, HOST, async () => {
  const lan = lanEndpoints();
  let win = { ok: false };
  let and = { ok: false };
  try {
    win = await readWindowsBuild();
    and = await readAndroidBuild();
  } catch (_) {}
  console.log('');
  console.log('Mini Browser · 本地安装中心');
  console.log('  本机     http://127.0.0.1:' + PORT + '/');
  if (HOST === '0.0.0.0') {
    if (lan.length) {
      console.log('  局域网');
      lan.forEach((x) => console.log('           ' + x.url + '  (' + x.name + ')'));
    } else {
      console.log('  局域网   未检测到可用地址（仍可用本机地址）');
    }
  } else {
    console.log('  局域网   已关闭（--local / INSTALL_HOST=' + HOST + '）');
  }
  console.log(
    '  Windows  ' +
      (win.ok
        ? 'v' +
          (win.version || '?') +
          ' · build #' +
          (win.buildSeq || '?') +
          ' · ' +
          humanSize(win.size)
        : '未找到安装包'),
  );
  console.log(
    '  Android  ' +
      (and.ok
        ? 'v' + (and.version || '?') + ' · ' + humanSize(and.size) + ' · ' + and.file
        : '未找到 APK'),
  );
  console.log('  使用提示  服务只读；Ctrl+C 停止后手机端立即失效。');
  console.log('');
});
