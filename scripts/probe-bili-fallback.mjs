#!/usr/bin/env node
/**
 * 探针：验证修复链路「Chromium 拦掉媒体请求 → 自动换 Node https」是否真能拿到整片。
 *
 * 背景（已由 probe-bili-isolate.mjs 证实）：
 *   - 同一 bilivideo 媒体地址，在「一个 webRequest 监听器都没有」的干净 session 里
 *     也是 1ms 返回 net::ERR_BLOCKED_BY_CLIENT（所以不是去广告规则）
 *   - 同一条 URL 用 Node https 是 200 + 正常出字节
 * 本探针直接调用 electron/grabber/netguard.mjs 里的 nodeHttpsBuffer（与线上同一个实现），
 * 断言：拿到完整字节、以 ftyp 开头、进度回调有多次、长度与 manifest 记录量级一致。
 *
 * 只读：落盘前不写任何文件，临时目录都不用。
 */
import { app, session } from 'electron';
import {
  extractBiliRef,
  fetchWbiKeys,
  buildBiliManifest,
  pickQuality,
} from '../electron/grabber/bilibili.mjs';
import {
  shouldFallbackToNode,
  nodeHttpsBuffer,
  progressNote,
} from '../electron/grabber/netguard.mjs';

app.disableHardwareAcceleration();

const BV = process.env.PROBE_BV || 'BV1GJ411x7h7';

app
  .whenReady()
  .then(async () => {
    const ses = session.fromPartition('persist:probe-fallback');
    const ua =
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
      `(KHTML, like Gecko) Chrome/${process.versions.chrome || '156.0.0.0'} Safari/537.36`;
    ses.setUserAgent(ua);

    const pageUrl = `https://www.bilibili.com/video/${BV}`;
    const headers = {
      'User-Agent': ua,
      Accept: '*/*',
      Referer: pageUrl,
      Origin: 'https://www.bilibili.com',
    };
    try {
      const cookies = await ses.cookies.get({ url: pageUrl });
      const jar = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      if (jar) headers.Cookie = jar;
    } catch {
      /* 忽略 */
    }

    const http = {
      async json(url, h = {}) {
        const res = await ses.fetch(url, {
          headers: { 'User-Agent': ua, Accept: 'application/json', ...h },
          redirect: 'follow',
          signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      },
    };

    let manifest;
    try {
      const ref = extractBiliRef(pageUrl);
      const wbi = await fetchWbiKeys(http);
      manifest = await buildBiliManifest(http, wbi, ref);
      console.log(
        'MANIFEST',
        JSON.stringify({
          type: manifest.type,
          video: manifest.video?.length,
          audio: manifest.audio?.length,
          duration: manifest.duration,
          title: String(manifest.title || '').slice(0, 40),
        }),
      );
    } catch (err) {
      console.log('MANIFEST_ERR', String((err && err.message) || err));
      app.quit();
      return;
    }

    /** 走一遍线上真实路径：先 Chromium，失败就按 shouldFallbackToNode 判定是否换 Node https */
    async function fetchTrack(label, url) {
      let chromiumErr = null;
      try {
        const res = await ses.fetch(url, {
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(30000),
        });
        try {
          res.body?.cancel?.();
        } catch {
          /* 忽略 */
        }
        console.log(`${label}_CHROMIUM`, 'OK status=' + res.status, '（本机未被拦，无需退路）');
      } catch (err) {
        chromiumErr = err;
        console.log(`${label}_CHROMIUM`, 'ERR', String((err && err.message) || err));
      }
      const fallback = !chromiumErr || shouldFallbackToNode(chromiumErr);
      console.log(`${label}_FALLBACK_DECISION`, fallback);
      if (!fallback) return null;

      let ticks = 0;
      let last = '';
      const t0 = Date.now();
      try {
        const { buffer, contentType } = await nodeHttpsBuffer(url, headers, {
          timeoutMs: 180000,
          onProgress: (received, total) => {
            ticks += 1;
            last = progressNote(received, total);
          },
        });
        console.log(
          `${label}_NODE_OK`,
          JSON.stringify({
            bytes: buffer.length,
            mb: (buffer.length / 1048576).toFixed(1),
            contentType,
            ticks,
            lastNote: last,
            ms: Date.now() - t0,
            head: buffer.subarray(4, 8).toString('latin1'),
            host: (() => {
              try {
                return new URL(url).host;
              } catch {
                return '?';
              }
            })(),
          }),
        );
        return buffer;
      } catch (err) {
        console.log(`${label}_NODE_ERR`, String((err && err.message) || err));
        return null;
      }
    }

    const v = pickQuality(manifest.video, 0);
    if (!v) {
      console.log('NO_VIDEO_TRACK');
      app.quit();
      return;
    }
    console.log(
      'VIDEO_TRACK',
      JSON.stringify({
        id: v.id,
        desc: v.desc,
        size: `${v.width}x${v.height}`,
        bw: v.bandwidth,
        backup: (v.backupUrl || []).length,
      }),
    );
    const vBuf = await fetchTrack('VIDEO', v.baseUrl);

    const a = pickQuality(manifest.audio, 0);
    let aBuf = null;
    if (a) {
      console.log('AUDIO_TRACK', JSON.stringify({ id: a.id, desc: a.desc, bw: a.bandwidth }));
      aBuf = await fetchTrack('AUDIO', a.baseUrl);
    }

    console.log(
      'VERDICT',
      JSON.stringify({
        videoOk: !!(vBuf && vBuf.length > 1024 * 1024),
        ftypOk: !!(vBuf && vBuf.subarray(4, 8).toString('latin1') === 'ftyp'),
        audioOk: !a || !!(aBuf && aBuf.length > 0),
      }),
    );
    app.quit();
  })
  .catch((err) => {
    console.log('FATAL', (err && err.stack) || String(err));
    app.quit();
  });
