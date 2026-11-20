#!/usr/bin/env node
/**
 * 探针：隔离「B 站媒体轨下载失败 net::ERR_BLOCKED_BY_CLIENT」的真因。
 *
 * 上一轮探针已经排除了一种可能：
 *   - 主进程 ses.fetch 的 details.webContentsId = undefined
 *   - 现有守卫 `wcId == null || wcId < 0` 直接放行（guardOld=true）
 *   - 用用户实际规则离线匹配 8 条样本，BLOCK_HITS = 0
 * 结论：不是去广告规则拦的。那 ERR_BLOCKED_BY_CLIENT 只能来自别处。
 *
 * 本探针用同一个 media URL 在 4 种「网络上下文」里重放，逐个对比：
 *   A. persist:probe-iso-a  无 webRequest 监听
 *   B. persist:probe-iso-b  有 webRequest 监听（但永不 cancel）
 *   C. net.fetch（默认会话）
 *   D. Node https（完全绕开 Chromium）
 * 另外打印 resolveProxy / 环境代理变量 / 手动重定向的 Location，
 * 用来判断是不是代理、重定向或 Chromium 层拦截。
 *
 * 只读：不写文件、不改用户配置、只读取媒体前 300KB 就断开。
 */
import { app, session, net } from 'electron';
import https from 'node:https';
import {
  extractBiliRef,
  fetchWbiKeys,
  buildBiliManifest,
  pickQuality,
} from '../electron/grabber/bilibili.mjs';

app.disableHardwareAcceleration();

const BV = process.env.PROBE_BV || 'BV1GJ411x7h7';
const MAX_BYTES = 300 * 1024;

function mkHttp(ses, ua) {
  return {
    async json(url, headers = {}) {
      const res = await ses.fetch(url, {
        headers: { 'User-Agent': ua, Accept: 'application/json', ...headers },
        redirect: 'follow',
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  };
}

/** Node 原生 https（不经过 Chromium），最多读 MAX_BYTES */
function nodeGet(url, headers, depth = 0) {
  return new Promise((resolve) => {
    let req;
    try {
      req = https.get(url, { headers }, (res) => {
        const code = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && depth < 4) {
          res.resume();
          resolve(nodeGet(new URL(res.headers.location, url).toString(), headers, depth + 1));
          return;
        }
        let n = 0;
        res.on('data', (c) => {
          n += c.length;
          if (n > MAX_BYTES) {
            res.destroy();
            resolve({ status: code, bytes: n, truncated: true });
          }
        });
        res.on('end', () => resolve({ status: code, bytes: n }));
      });
    } catch (err) {
      resolve({ error: String((err && err.message) || err) });
      return;
    }
    req.on('error', (e) => resolve({ error: (e && (e.code || e.message)) || 'error' }));
    req.setTimeout(30000, () => {
      req.destroy();
      resolve({ error: 'timeout' });
    });
  });
}

async function tryFetch(label, fn) {
  const t0 = Date.now();
  try {
    const res = await fn();
    console.log(
      label,
      'OK',
      JSON.stringify({ status: res && res.status, bytes: res && res.bytes, ms: Date.now() - t0 }),
    );
  } catch (err) {
    console.log(
      label,
      'ERR',
      JSON.stringify({
        msg: String((err && err.message) || err),
        code: err && err.code,
        cause: err && err.cause && String(err.cause.message || err.cause),
        ms: Date.now() - t0,
      }),
    );
  }
}

app
  .whenReady()
  .then(async () => {
    const ua =
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
      `(KHTML, like Gecko) Chrome/${process.versions.chrome || '156.0.0.0'} Safari/537.36`;

    const sesA = session.fromPartition('persist:probe-iso-a');
    sesA.setUserAgent(ua);

    const pageUrl = `https://www.bilibili.com/video/${BV}`;
    const ref = extractBiliRef(pageUrl);
    const httpA = mkHttp(sesA, ua);

    let manifest = null;
    try {
      const wbi = await fetchWbiKeys(httpA);
      manifest = await buildBiliManifest(httpA, wbi, ref);
      console.log(
        'MANIFEST',
        JSON.stringify({
          type: manifest.type,
          video: manifest.video && manifest.video.length,
          audio: manifest.audio && manifest.audio.length,
          duration: manifest.duration,
          title: String(manifest.title || '').slice(0, 40),
        }),
      );
    } catch (err) {
      console.log('MANIFEST_ERR', String((err && err.message) || err));
      app.quit();
      return;
    }

    const v = pickQuality(manifest.video, 0);
    const url = String(v.baseUrl || '');
    const u = new URL(url);
    console.log(
      'MEDIA',
      JSON.stringify({
        id: v.id,
        desc: v.desc,
        protocol: u.protocol,
        host: u.host,
        pathLen: u.pathname.length,
        queryLen: u.search.length,
        totalLen: url.length,
        head: url.slice(0, 130),
      }),
    );
    console.log('MEDIA_URL_FULL_LEN', url.length);

    console.log(
      'RESOLVE_PROXY_MEDIA',
      await sesA.resolveProxy(url).catch((e) => 'ERR:' + String(e)),
    );
    console.log(
      'RESOLVE_PROXY_API',
      await sesA.resolveProxy('https://api.bilibili.com/').catch((e) => 'ERR:' + String(e)),
    );
    console.log(
      'ENV_PROXY',
      JSON.stringify({
        HTTP_PROXY: process.env.HTTP_PROXY || '',
        HTTPS_PROXY: process.env.HTTPS_PROXY || '',
        ALL_PROXY: process.env.ALL_PROXY || '',
        NO_PROXY: process.env.NO_PROXY || '',
      }),
    );

    const headers = {
      'User-Agent': ua,
      Accept: '*/*',
      Referer: pageUrl,
      Origin: 'https://www.bilibili.com',
    };

    // D. Node https（先跑，作为「网络本身是否通」的基线）
    console.log('D_node_https', JSON.stringify(await nodeGet(url, headers)));

    // A. Chromium，无 webRequest 监听
    await tryFetch('A_no_listener', async () => {
      const res = await sesA.fetch(url, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(60000),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, bytes: buf.length };
    });

    // C. net.fetch（默认会话）
    await tryFetch('C_net_fetch', async () => {
      const res = await net.fetch(url, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(60000),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, bytes: buf.length };
    });

    // B. Chromium，有 webRequest 监听（永不 cancel）
    const sesB = session.fromPartition('persist:probe-iso-b');
    sesB.setUserAgent(ua);
    const seen = [];
    sesB.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      seen.push({
        url: String(details.url).slice(0, 130),
        wcId: details.webContentsId,
        type: details.resourceType,
        method: details.method,
        id: details.id,
      });
      callback({ cancel: false });
    });
    await tryFetch('B_with_listener', async () => {
      const res = await sesB.fetch(url, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(60000),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, bytes: buf.length };
    });
    console.log('B_REQUESTS_SEEN', seen.length);
    for (const s of seen) console.log('B_REQ', JSON.stringify(s));

    // E. 手动重定向：看真实 Location（判断是否 302 到别的 host / http 降级）
    await tryFetch('E_manual_redirect', async () => {
      const res = await sesB.fetch(url, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(60000),
      });
      console.log(
        'E_STATUS',
        res.status,
        'E_LOCATION',
        String(res.headers.get('location') || '').slice(0, 200),
      );
      try {
        res.body?.cancel?.();
      } catch {
        /* 忽略 */
      }
      return { status: res.status, bytes: 0 };
    });

    app.quit();
  })
  .catch((err) => {
    console.log('FATAL', (err && err.stack) || String(err));
    app.quit();
  });
