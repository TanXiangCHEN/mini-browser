#!/usr/bin/env node
/**
 * 签名地址重放 · 纯函数 + 静态接线 + 本地 token 轮换自检（npm run fresh:check）
 *
 * 验证目标：播放时记下的带签名 URL 过期后，点击整片拷贝时能用「页面后来真实
 * 发起过的最新地址」重放，而不是拿旧地址一路 403。真实落盘由 grabber:e2e 的
 * P3 用例覆盖（旧 token 403 / 新 token 200 / 内容逐字节一致）。
 *
 * 不访问外网，只用 127.0.0.1 的临时 HTTP 服务。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sourceKey,
  refreshSignedUrl,
  refreshUrlList,
  findFreshPlaylist,
  refreshLabel,
  REFRESH_MAX_AGE_MS,
} from '../electron/grabber/freshness.mjs';

import { readMainSource } from './main-source.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const mainSrc = readMainSource(ROOT);
const preloadSrc = readFileSync(join(ROOT, 'electron/grabber/content-preload.cjs'), 'utf8');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');
const freshSrc = readFileSync(join(ROOT, 'electron/grabber/freshness.mjs'), 'utf8');
const e2eSrc = readFileSync(join(ROOT, 'scripts/verify-grabber.mjs'), 'utf8');
const pkgSrc = readFileSync(join(ROOT, 'package.json'), 'utf8');
const verifySrc = readFileSync(join(ROOT, 'scripts/verify-all.mjs'), 'utf8');

let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    if (fn() === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${err?.message ?? err}`);
  }
}
function has(src, needle) {
  if (!src.includes(needle)) throw new Error(`缺少标记：${needle}`);
  return true;
}
// 静态接线断言用语义正则：兼容引号风格与 Prettier 的换行/缩进重排。
function hasRe(src, re, label) {
  if (!re.test(src)) throw new Error(`缺少语义标记：${label}`);
  return true;
}
const eq = (a, b, what) => {
  if (a !== b) throw new Error(`${what}：期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
  return true;
};

const HOST = 'https://cdn.example.com';
const OLD = (i) => `${HOST}/v/seg-${i}.ts?token=old&exp=1`;
const NEW = (i) => `${HOST}/v/seg-${i}.ts?token=new&exp=2`;
const sight = (url, ts, wcId = 7) => ({ url, ts, wcId, host: 'cdn.example.com' });

// --- 一、纯函数 --------------------------------------------------------------
check(
  'sourceKey 只取 host + pathname，签名 query 不参与',
  () =>
    eq(sourceKey(OLD(1)), sourceKey(NEW(1)), '同路径键') &&
    eq(sourceKey(`${HOST}/v/seg-2.ts?x=1`), 'cdn.example.com/v/seg-2.ts', '路径键'),
);

check('同 host + 同 path 的最新观察整条替换旧签名地址', () => {
  const r = refreshSignedUrl(OLD(1), [sight(OLD(1), 1000), sight(NEW(1), 2000)], { now: 3000 });
  return (
    eq(r.url, NEW(1), '重放地址') &&
    eq(r.refreshed, true, 'refreshed') &&
    eq(r.mode, 'exact', 'mode')
  );
});

check('不同 host / 不同 path 的观察绝不串到别的资源上', () => {
  const a = refreshSignedUrl(OLD(1), [sight('https://other.cdn.com/v/seg-1.ts?token=new', 2000)], {
    now: 3000,
  });
  const b = refreshSignedUrl(OLD(1), [sight(`${HOST}/v/chunk-9.ts?token=new`, 2000)], {
    now: 3000,
  });
  return (
    eq(a.refreshed, false, '跨 host') &&
    eq(a.url, OLD(1), '跨 host 原地址') &&
    eq(b.refreshed, false, '跨组') &&
    eq(b.url, OLD(1), '跨组原地址')
  );
});

check('同一模板（数字序号归一化）可复用最新合法 query', () => {
  const r = refreshSignedUrl(OLD(4), [sight(NEW(2), 2000)], { now: 3000 });
  return (
    eq(r.refreshed, true, 'refreshed') &&
    eq(r.mode, 'template', 'mode') &&
    eq(r.url, `${HOST}/v/seg-4.ts?token=new&exp=2`, '复用 query 后的地址')
  );
});

check('同批同 ts 的观察不得把旧 / 403 参数搬到本片（P4 回归）', () => {
  const ts = 5000;
  const live3 = `${HOST}/v/seg-3.ts?token=live3`;
  const r = refreshSignedUrl(
    live3,
    [sight(`${HOST}/v/seg-1.ts?token=expired`, ts), sight(`${HOST}/v/seg-2.ts?token=expired`, ts)],
    { now: 6000, sinceTs: ts },
  );
  return eq(r.refreshed, false, '不应重放') && eq(r.url, live3, '保持有效地址');
});

check('后来真实出现的新参数仍可同轨复用', () => {
  const r = refreshSignedUrl(
    `${HOST}/v/seg-3.ts?token=live3`,
    [
      sight(`${HOST}/v/seg-1.ts?token=expired`, 5000),
      sight(`${HOST}/v/seg-2.ts?token=fresh`, 7000),
    ],
    { now: 8000, sinceTs: 5000 },
  );
  return (
    eq(r.refreshed, true, '重放') &&
    eq(r.mode, 'template', 'mode') &&
    eq(r.url, `${HOST}/v/seg-3.ts?token=fresh`, '新参数')
  );
});

check('比原地址还旧的观察不能反过来覆盖新地址', () => {
  const r = refreshSignedUrl(OLD(1), [sight(`${HOST}/v/seg-1.ts?token=ancient`, 500)], {
    now: 3000,
    sinceTs: 1000,
  });
  return eq(r.refreshed, false, 'refreshed') && eq(r.url, OLD(1), '原地址');
});

check('超过新鲜度窗口的观察不参与重放', () => {
  const r = refreshSignedUrl(OLD(1), [sight(NEW(1), 1000)], { now: 1000 + REFRESH_MAX_AGE_MS + 1 });
  return eq(r.refreshed, false, 'refreshed');
});

check('只接受同一页面视图（wcId）的观察', () => {
  const r = refreshSignedUrl(OLD(1), [sight(NEW(1), 2000, 99)], { now: 3000, wcId: 7 });
  return eq(r.refreshed, false, 'refreshed');
});

check('整组重放保持顺序并给出替换计数', () => {
  const list = [OLD(1), OLD(2), OLD(3)];
  const seen = [
    ...list.map((url, i) => sight(url, 1000 + i)),
    ...[1, 2, 3].map((i) => sight(NEW(i), 2000 + i)),
  ];
  const r = refreshUrlList(list, seen, { now: 3000, wcId: 7 });
  return (
    eq(r.refreshed, 3, '计数') &&
    eq(JSON.stringify(r.urls), JSON.stringify([NEW(1), NEW(2), NEW(3)]), '顺序与结果')
  );
});

check('非 http(s) / 空地址不会被改写', () => {
  const a = refreshSignedUrl('blob:https://x/abc', [sight(NEW(1), 2000)], { now: 3000 });
  const b = refreshSignedUrl('', [sight(NEW(1), 2000)], { now: 3000 });
  return eq(a.refreshed, false, 'blob') && eq(b.refreshed, false, '空串');
});

check('清单过期时优先找同路径新清单，其次同 host', () => {
  const url = `${HOST}/hls/index.m3u8?token=old`;
  const samePath = `${HOST}/hls/index.m3u8?token=new`;
  const sameHost = `${HOST}/hls/backup.m3u8?token=new`;
  const a = findFreshPlaylist(url, [sight(samePath, 2000)], { now: 3000 });
  const b = findFreshPlaylist(url, [sight(sameHost, 2000)], { now: 3000 });
  const c = findFreshPlaylist(url, [sight(`${HOST}/v/seg-1.ts?token=new`, 2000)], { now: 3000 });
  return eq(a, samePath, '同路径') && eq(b, sameHost, '同 host') && eq(c, '', '非清单不算');
});

check(
  '完成提示用中文说明重放条数',
  () =>
    eq(refreshLabel(3), ' · 已重放 3 条最新地址', '标签') && eq(refreshLabel(0), '', '零条不显示'),
);

check(
  '模块只复用观察过的地址，不构造新 host / 路径',
  () =>
    has(freshSrc, 's.key === key') &&
    has(freshSrc, 'segmentGroupKey') &&
    has(freshSrc, '只匹配已经观察到的地址'),
);

// --- 二、静态接线 ------------------------------------------------------------
check(
  '主进程导入重放模块并接入实时 Referer',
  () =>
    has(mainSrc, './grabber/freshness.mjs') &&
    has(mainSrc, 'function livePageUrl(ctx = {})') &&
    has(mainSrc, 'const livePage = livePageUrl(ctx)') &&
    // 现按通道分流：Chromium 走 refererForChromium 重算，Node 通道直接用实时页面 URL。
    has(mainSrc, 'refererForChromium(livePage, url)') &&
    has(mainSrc, 'headers.Referer = chromiumReferer') &&
    has(mainSrc, 'nodeHeaders.Referer = livePage'),
);

check(
  '候选分组记录最早观察时间与来源 key',
  () =>
    has(mainSrc, 'const observedTs = observed.length ? Math.min(...observed) : 0') &&
    hasRe(
      mainSrc,
      /urls:\s*g\.urls,\s*kind:\s*g\.kind,\s*ts:\s*now,\s*key:\s*g\.key,\s*wcId,\s*observedTs/,
      '候选组对象含 urls/kind/ts/key/wcId/observedTs',
    ) &&
    has(mainSrc, 'observedTs: tsByUrl.get(s.url) || 0'),
);

check(
  '点击时视频轨与音频轨都重放并去重',
  () =>
    has(mainSrc, 'refreshGroup(group)') &&
    has(mainSrc, 'refreshGroup(audioGroup)') &&
    hasRe(
      mainSrc,
      /g\.urls\s*=\s*r\.urls\.filter\(\(u\)\s*=>\s*\{\s*if \(seen\.has\(u\)\) return false;\s*seen\.add\(u\);\s*return true;\s*\}\);/,
      '重放结果按 seen 去重后写回 g.urls',
    ),
);

check(
  '清单 403/404 时用最新同源清单重试一次并给出明确提示',
  () =>
    has(mainSrc, 'const fetchPlaylistText = async (u) =>') &&
    has(mainSrc, '![401, 403, 404, 410].includes(status)') &&
    has(mainSrc, 'findFreshPlaylist(u, mediaSightings') &&
    has(mainSrc, '清单地址已过期（HTTP'),
);

check(
  '完成提示携带重放条数（两条路径共用 aesLabel）',
  () =>
    has(mainSrc, 'refreshLabel(refreshedCount)') &&
    has(mainSrc, 'note: note + aesLabel()') &&
    has(mainSrc, 'note: note + (aesLabel || "")'),
);

check(
  '点击时重取候选、按 key 修正 id，并提供一键刷新',
  () =>
    hasRe(
      preloadSrc,
      /const fresh = await ipcRenderer\.invoke\(\s*['"]grabber:stream-candidates['"]\s*\)/,
      '点击时 invoke 重新读取 stream-candidates',
    ) &&
    has(preloadSrc, 'byKey(extra.groupKey)') &&
    has(preloadSrc, 'groupKey: g.key') &&
    has(preloadSrc, 'observedTs: c.observedTs || 0') &&
    has(preloadSrc, '↻ 刷新候选（重新读取最新地址）') &&
    has(preloadSrc, '点击时会自动用最新地址重放'),
);

check(
  '失败面板对 403/404/429 给出重放后的下一步',
  () =>
    has(appSrc, '[401, 403, 404, 410, 429].includes(Number(dg.status))') &&
    has(appSrc, '点击时会自动重放最新地址'),
);

check(
  '真实浏览器 E2E 覆盖旧 token 403 / 新 token 200',
  () =>
    has(e2eSrc, 'OMNIBOX_GRABBER_E2E_ROTATE') &&
    hasRe(e2eSrc, /path\.startsWith\(\s*['"]\/rotate\/['"]\s*\)/, '/rotate/ 路由分支') &&
    hasRe(e2eSrc, /token\s*!==\s*['"]new['"]/, '仅新 token 放行') &&
    has(mainSrc, 'P3 签名地址重放'),
);

check(
  'package.json 暴露 fresh:check 并纳入 verify:all',
  () =>
    has(pkgSrc, '"fresh:check"') &&
    hasRe(verifySrc, /\{\s*name:\s*['"]fresh:check['"]/, 'verify-all 纳入 fresh:check'),
);

// --- 三、本地 HTTP token 轮换 ------------------------------------------------
async function runTokenFixture() {
  const server = createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (!u.pathname.startsWith('/rotate/')) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (u.searchParams.get('token') !== 'new') {
      res.writeHead(403);
      res.end('expired-token');
      return;
    }
    const n = /seg-(\d+)\.ts$/.exec(u.pathname)?.[1] || '0';
    const body = Buffer.from(`ROTATE-SEG-${n}\n`);
    res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': body.length });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/rotate`;
  const oldUrls = [1, 2, 3].map((i) => `${base}/seg-${i}.ts?token=old`);
  const newUrls = [1, 2, 3].map((i) => `${base}/seg-${i}.ts?token=new`);
  try {
    if ((await fetch(oldUrls[0])).status !== 403) return false;
    const seen = [
      ...oldUrls.map((url, i) => sight(url, 1000 + i)),
      ...newUrls.map((url, i) => sight(url, 5000 + i)),
    ];
    const r = refreshUrlList(oldUrls, seen, { now: 6000, sinceTs: 1000, wcId: 7 });
    if (r.refreshed !== 3) return false;
    const bodies = [];
    for (const url of r.urls) {
      const res = await fetch(url);
      if (!res.ok) return false;
      bodies.push(await res.text());
    }
    return bodies.join('') === 'ROTATE-SEG-1\nROTATE-SEG-2\nROTATE-SEG-3\n';
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const httpOk = await runTokenFixture();
check('本地 HTTP fixture：旧 token 403 → 重放后新 token 200 且字节一致', () => httpOk);

console.log('');
if (failures.length) {
  console.log(`[fresh] 结论：FAIL（${failures.length} 项）`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`[fresh] 结论：PASS（${pass} 项）`);
