#!/usr/bin/env node
/**
 * 端到端：验证「HTTPS 页面内 fetch .m4s → webRequest 重定向到本地中继 → 页面读到字节」。
 * 这是 B 站 DASH 播放修复的核心机制验证（localhost 混合内容豁免 + CORS）。
 * 由 electron.exe 直接运行；不依赖外网、不写用户数据。
 */
import { app, BrowserWindow, session } from 'electron';
import http from 'node:http';

app.disableHardwareAcceleration();
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '156'} Safari/537.36`;
const PAYLOAD = 'RELAY_E2E_OK';

app
  .whenReady()
  .then(async () => {
    let result = { ok: false, error: '未执行' };
    let hits = [];
    try {
      const server = http.createServer((req, res) => {
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Length': String(PAYLOAD.length),
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Range,Accept-Ranges,Content-Length',
          'Cache-Control': 'no-store',
          'X-Media-Relay': '1',
        });
        res.end(PAYLOAD);
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;
      const relayBase = `http://127.0.0.1:${port}/relay`;

      const ses = session.fromPartition('persist:relay-e2e');
      ses.setUserAgent(UA);
      const fakeM4s = 'https://cn-bj-fx-01-99.bilivideo.com/probe/test-1-30032.m4s?sig=fake';
      ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
        if (String(d.url).startsWith(fakeM4s)) {
          hits.push({ url: d.url.slice(0, 60), type: d.resourceType });
          cb({ redirectURL: relayBase });
          return;
        }
        cb({ cancel: false });
      });

      const win = new BrowserWindow({
        show: false,
        webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true },
      });
      await win.loadURL('https://www.bilibili.com/', { userAgent: UA }).catch(() => {});
      result = await win.webContents
        .executeJavaScript(
          `
      (async () => {
        try {
          const r = await fetch(${JSON.stringify(fakeM4s)}, { method: "GET", cache: "no-store" });
          const b = await r.arrayBuffer();
          return { ok: true, status: r.status, bytes: b.byteLength,
                   text: new TextDecoder().decode(b.slice(0, ${PAYLOAD.length})),
                   relay: r.headers.get("x-media-relay") };
        } catch (e) { return { ok: false, error: String(e) }; }
      })()
    `,
          true,
        )
        .catch((e) => ({ ok: false, error: 'exec:' + e.message }));
      server.close();
    } catch (e) {
      result = { ok: false, error: (e && e.stack) || String(e) };
    }

    const pass = result.ok && result.status === 200 && result.text === PAYLOAD && hits.length === 1;
    console.log('[relay:e2e] RESULT', JSON.stringify(result));
    console.log('[relay:e2e] HITS', JSON.stringify(hits));
    console.log(`[relay:e2e] ${pass ? 'PASS' : 'FAIL'}`);
    app.exit(pass ? 0 : 1);
  })
  .catch((e) => {
    console.log('[relay:e2e] FATAL', e.stack || String(e));
    app.exit(1);
  });
