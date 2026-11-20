#!/usr/bin/env node
/**
 * 自检：本地媒体中继（B 站 DASH .m4s 播放修复）。
 *  - 纯函数：host 白名单 / 扩展名 / 重定向判定 / URL 构造与解析 / token；
 *  - 集成：启动真实 loopback relay，注入假 httpsGet 回传字节，验证 GET / Range / HEAD /
 *    token 拒绝 / SSRF 拒绝 / Host 白名单 / 广播字节一致。
 * 不依赖外网、不写用户数据。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import {
  isAllowedMediaHost,
  isRelayableUrl,
  shouldRelayRequest,
  buildRelayUrl,
  parseRelayRequest,
  createMediaRelay,
} from '../electron/grabber/media-relay.mjs';

let pass = 0,
  fail = 0;
const ok = (name) => {
  pass++;
  console.log(`  [PASS] ${name}`);
};
function check(name, fn) {
  try {
    fn();
    ok(name);
  } catch (e) {
    fail++;
    console.log(`  [FAIL] ${name} :: ${e.message}`);
  }
}
async function acheck(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (e) {
    fail++;
    console.log(`  [FAIL] ${name} :: ${e.message}`);
  }
}

console.log('[media-relay] 纯函数');
check('白名单 host：cn-bj-fx-01-01.bilivideo.com', () =>
  assert.equal(isAllowedMediaHost('cn-bj-fx-01-01.bilivideo.com'), true),
);
check('白名单 host：裸域 bilivideo.com', () =>
  assert.equal(isAllowedMediaHost('bilivideo.com'), true),
);
check('白名单 host：.cn', () => assert.equal(isAllowedMediaHost('upos-sz.bilivideo.cn'), true));
check('拒绝伪装域 evil.bilivideo.com.attacker.com', () =>
  assert.equal(isAllowedMediaHost('bilivideo.com.attacker.com'), false),
);
check('拒绝相似域 notbilivideo.com', () =>
  assert.equal(isAllowedMediaHost('notbilivideo.com'), false),
);
check('拒绝带空格/斜杠的 host', () => assert.equal(isAllowedMediaHost('bilivideo.com/x'), false));
check('relayable：https + 白名单 + .m4s', () =>
  assert.equal(isRelayableUrl('https://cn-bj-fx-01-01.bilivideo.com/a/1-30032.m4s?e=sig'), true),
);
check('relayable：.mp4', () =>
  assert.equal(isRelayableUrl('https://x.bilivideo.com/a/v-1-192.mp4?t=1'), true),
);
check('拒绝 http 目标', () =>
  assert.equal(isRelayableUrl('http://x.bilivideo.com/a/1.m4s'), false),
);
check('拒绝非白名单 host', () => assert.equal(isRelayableUrl('https://evil.com/a/1.m4s'), false));
check('拒绝非媒体路径', () =>
  assert.equal(isRelayableUrl('https://x.bilivideo.com/api/log?name=a.mp4'), false),
);
check('shouldRelayRequest：GET m4s = true', () =>
  assert.equal(shouldRelayRequest({ url: 'https://x.bilivideo.com/a/1.m4s', method: 'GET' }), true),
);
check('shouldRelayRequest：POST = false', () =>
  assert.equal(
    shouldRelayRequest({ url: 'https://x.bilivideo.com/a/1.m4s', method: 'POST' }),
    false,
  ),
);
check('shouldRelayRequest：空 details = false', () =>
  assert.equal(shouldRelayRequest(null), false),
);
check('buildRelayUrl 带 token 与原始目标', () => {
  const u = new URL(
    buildRelayUrl('http://127.0.0.1:12345', 'https://x.bilivideo.com/a/1.m4s?e=s', 'TOK'),
  );
  assert.equal(u.pathname, '/relay');
  assert.equal(u.searchParams.get('t'), 'TOK');
  assert.equal(u.searchParams.get('u'), 'https://x.bilivideo.com/a/1.m4s?e=s');
});
check('parseRelayRequest 往返一致', () => {
  const raw = buildRelayUrl('http://127.0.0.1:9', 'https://x.bilivideo.com/a/1.m4s?e=s', 'TOK');
  const p = parseRelayRequest(raw);
  assert.equal(p.token, 'TOK');
  assert.equal(p.target, 'https://x.bilivideo.com/a/1.m4s?e=s');
});

console.log('[media-relay] 集成（真实 loopback + 假上游）');
const PAYLOAD = Buffer.from('M4S-BYTE-PAYLOAD-0123456789');
/** 假 https.get：cb 收到一个带 statusCode/headers 的可读流，req 带 destroy/setTimeout */
function makeFakeGet(payload, { statusCode = 200, headers = {}, onOpts } = {}) {
  return (url, opts, cb) => {
    if (onOpts) onOpts(opts);
    const up = new Readable({ read() {} });
    up.statusCode = statusCode;
    up.headers = headers;
    setImmediate(() => {
      cb(up);
      up.push(payload);
      up.push(null);
    });
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.destroy = () => {};
    return req;
  };
}
const fakeHttpsGet = makeFakeGet(PAYLOAD, {
  headers: {
    'content-type': 'video/iso.segment',
    'content-length': String(PAYLOAD.length),
    'accept-ranges': 'bytes',
  },
});

await acheck('relay 启动并返回端口/token/urlFor', async () => {
  const relay = await createMediaRelay({ httpsGet: fakeHttpsGet, logger: () => {} });
  assert.ok(relay.port > 0);
  assert.ok(relay.token.length >= 16);
  assert.match(relay.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  await relay.close();
});

await acheck('GET 经 relay 拿回逐字节一致的媒体数据 + CORS 头', async () => {
  const relay = await createMediaRelay({ httpsGet: fakeHttpsGet, logger: () => {} });
  const target = 'https://x.bilivideo.com/a/1-30032.m4s?e=sig';
  const url = relay.urlFor(target);
  const res = await new Promise((resolve, reject) => {
    http
      .get(url, (r) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () =>
          resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }),
        );
      })
      .on('error', reject);
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, PAYLOAD);
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(res.headers['x-media-relay'], '1');
  await relay.close();
});

await acheck('Range 请求头透传给上游', async () => {
  let seenRange = '';
  const fake = makeFakeGet(PAYLOAD.slice(0, 10), {
    statusCode: 206,
    headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-9/100' },
    onOpts: (opts) => {
      seenRange = opts.headers.Range || '';
    },
  });
  const relay = await createMediaRelay({ httpsGet: fake, logger: () => {} });
  const url = relay.urlFor('https://x.bilivideo.com/a/1.m4s');
  await new Promise((resolve, reject) => {
    http
      .get(url, { headers: { Range: 'bytes=0-9' } }, (r) => {
        r.resume();
        r.on('end', resolve);
      })
      .on('error', reject);
  });
  assert.equal(seenRange, 'bytes=0-9');
  await relay.close();
});

await acheck('HEAD 请求不回 body', async () => {
  const relay = await createMediaRelay({ httpsGet: fakeHttpsGet, logger: () => {} });
  const url = relay.urlFor('https://x.bilivideo.com/a/1.m4s');
  const res = await new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'HEAD' }, (r) => {
      r.resume();
      r.on('end', () => resolve(r));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(res.statusCode, 200);
  await relay.close();
});

await acheck('错误 token 被拒（401）', async () => {
  const relay = await createMediaRelay({ httpsGet: fakeHttpsGet, logger: () => {} });
  const u = new URL(relay.urlFor('https://x.bilivideo.com/a/1.m4s'));
  u.searchParams.set('t', 'WRONG');
  const status = await new Promise((resolve, reject) => {
    http
      .get(u.toString(), (r) => {
        r.resume();
        r.on('end', () => resolve(r.statusCode));
      })
      .on('error', reject);
  });
  assert.equal(status, 401);
  await relay.close();
});

await acheck('非白名单目标被拒（400，防 SSRF）', async () => {
  const relay = await createMediaRelay({ httpsGet: fakeHttpsGet, logger: () => {} });
  const url = buildRelayUrl(relay.baseUrl, 'https://evil.internal/a/1.m4s', relay.token);
  const status = await new Promise((resolve, reject) => {
    http
      .get(url, (r) => {
        r.resume();
        r.on('end', () => resolve(r.statusCode));
      })
      .on('error', reject);
  });
  assert.equal(status, 400);
  await relay.close();
});

await acheck('非法 Host 头被拒（403，防 DNS rebinding）', async () => {
  const relay = await createMediaRelay({ httpsGet: fakeHttpsGet, logger: () => {} });
  const url = relay.urlFor('https://x.bilivideo.com/a/1.m4s');
  const status = await new Promise((resolve, reject) => {
    http
      .get(url, { headers: { Host: 'evil.example.com' } }, (r) => {
        r.resume();
        r.on('end', () => resolve(r.statusCode));
      })
      .on('error', reject);
  });
  assert.equal(status, 403);
  await relay.close();
});

console.log(`\n[media-relay] ${pass} PASS · ${fail} FAIL`);
process.exit(fail ? 1 : 0);
