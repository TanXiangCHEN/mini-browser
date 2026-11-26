#!/usr/bin/env node
/**
 * 播放期字节缓存 · 纯函数 + 磁盘行为 + 静态接线自检（npm run cache:check）
 *
 * 验证目标：签名 query 换掉后仍命中同一片缓存；缓存的是解密前原始字节；
 * 命中后仍要走解密与内容防线；中途失败时已落盘分片可续传。真实浏览器里
 * 「三条签名全 403 仍落盘」由 grabber:e2e 的 P4 用例覆盖。
 *
 * 不访问外网，只在本机临时目录读写。
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  segmentCacheKey,
  buildCachePlan,
  cacheBodyAllowed,
  createPlaybackCache,
  MAX_SEGMENT_CACHE_BYTES,
  DEFAULT_CACHE_TTL_MS,
} from '../electron/grabber/playback-cache.mjs';

import { readMainSource } from './main-source.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const mainSrc = readMainSource(ROOT);
const cacheSrc = readFileSync(join(ROOT, 'electron/grabber/playback-cache.mjs'), 'utf8');
const preloadSrc = readFileSync(join(ROOT, 'electron/grabber/content-preload.cjs'), 'utf8');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');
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
const work = mkdtempSync(join(tmpdir(), 'omnibox-cache-check-'));

// --- 一、纯函数：缓存身份与断点续传计划 -------------------------------------
check(
  '缓存键忽略签名 query：换 token 仍是同一片',
  () =>
    eq(segmentCacheKey(OLD(1)), segmentCacheKey(NEW(1)), '同路径键') &&
    eq(segmentCacheKey(OLD(1)).length, 32, '键长'),
);

check('不同分片序号 / 不同 host 绝不串到同一缓存', () => {
  const a = segmentCacheKey(OLD(1));
  eq(a === segmentCacheKey(OLD(2)), false, '不同序号');
  eq(a === segmentCacheKey('https://other.cdn.com/v/seg-1.ts?token=old'), false, '不同 host');
  return true;
});

check('host 大小写与 pathname 冗余斜杠归一化', () =>
  eq(
    segmentCacheKey('https://CDN.Example.COM//v/seg-1.ts/?x=1'),
    segmentCacheKey('https://cdn.example.com/v/seg-1.ts'),
    '归一化',
  ),
);

check(
  '非 http(s) / 非法地址返回空键，调用方据此跳过缓存',
  () =>
    eq(segmentCacheKey('blob:https://x/abc'), '', 'blob') &&
    eq(segmentCacheKey('not a url'), '', '非法串') &&
    eq(segmentCacheKey(''), '', '空串'),
);

check('buildCachePlan 全命中时标记 complete', () => {
  const k = segmentCacheKey(OLD(1));
  const p = buildCachePlan(
    [OLD(1), NEW(1), OLD(2)],
    (x) => x === k || x === segmentCacheKey(OLD(2)),
  );
  return (
    eq(p.total, 3, '总数') && eq(p.complete, true, 'complete') && eq(p.missing.length, 0, '缺失数')
  );
});

check('buildCachePlan 部分命中：cached / missing 是可用序号', () => {
  const k1 = segmentCacheKey(OLD(1));
  const p = buildCachePlan([OLD(1), OLD(2), OLD(3)], (x) => x === k1);
  return (
    eq(p.total, 3, '总数') &&
    eq(p.cached.join(','), '0', '命中序号') &&
    eq(p.missing.join(','), '1,2', '缺失序号') &&
    eq(p.complete, false, 'complete')
  );
});

check('空清单不会误判成「可完全离线拼装」', () =>
  eq(buildCachePlan([], () => true).complete, false, '空清单'),
);

check('非视频响应体不得进缓存，unknown（AES 密文）放行', () => {
  for (const kind of ['playlist', 'html', 'json', 'image', 'empty']) {
    eq(cacheBodyAllowed(kind), false, kind);
  }
  for (const kind of ['unknown', 'ts', 'fmp4', 'webm']) {
    eq(cacheBodyAllowed(kind), true, kind);
  }
  return true;
});

check(
  '默认保留期确实跨天，单片上限合理',
  () =>
    eq(DEFAULT_CACHE_TTL_MS >= 24 * 3600 * 1000, true, 'TTL 跨天') &&
    eq(MAX_SEGMENT_CACHE_BYTES >= 1024 ** 2, true, '单片上限'),
);

// --- 二、磁盘缓存行为 --------------------------------------------------------
const disk = join(work, 'disk');
const cache = createPlaybackCache(disk, { maxBytes: 8 * 1024 ** 2, ttlMs: 60 * 1000 });
const k1 = segmentCacheKey(OLD(1));
const k2 = segmentCacheKey(OLD(2));
const k3 = segmentCacheKey(OLD(3));
const B1 = Buffer.from('SEG-1-BYTES\n');

check('put/get 逐字节一致，不做任何转码', () => {
  eq(cache.put(k1, B1, { host: 'cdn.example.com' }), true, '写入');
  const got = cache.get(k1);
  return (
    !!got &&
    eq(got.toString('utf8'), B1.toString('utf8'), '字节') &&
    eq(got.length, B1.length, '长度')
  );
});

check('has / plan 用忽略签名的新 token 也能查到旧观察写入的片', () => {
  eq(cache.has(segmentCacheKey(NEW(1))), true, '新 token 命中');
  const p = cache.plan([NEW(1), OLD(2), OLD(3)]);
  return eq(p.cached.join(','), '0', '命中序号') && eq(p.missing.join(','), '1,2', '缺失序号');
});

check('命中计数与未命中计数分别累计', () => {
  const before = cache.stats();
  const p = cache.plan([NEW(1), OLD(2)]); // plan 用 has，不应影响 hits
  cache.get(segmentCacheKey(OLD(9))); // 未命中
  const after = cache.stats();
  return (
    eq(after.hits, before.hits, 'plan 不改 hits') &&
    eq(after.misses, before.misses + 1, '未命中 +1') &&
    eq(p.total, 2, 'plan 总数')
  );
});

check('同 key 覆盖写会更新 size 与总字节，不重复累加', () => {
  const before = cache.stats().bytes;
  const bigger = Buffer.from('SEG-1-LONGER-BYTES\n');
  eq(cache.put(k1, bigger), true, '覆盖写');
  const after = cache.stats();
  return (
    eq(after.bytes, before - B1.length + bigger.length, '总字节') &&
    eq(cache.get(k1).length, bigger.length, '新长度') &&
    eq(after.entries, 1, '条目数')
  );
});

check('空 / 超限 / 非法 key 一律拒绝写入', () => {
  eq(cache.put(k1, Buffer.alloc(0)), false, '空字节');
  eq(cache.put(k1, Buffer.alloc(MAX_SEGMENT_CACHE_BYTES + 1)), false, '超限');
  eq(cache.put('../escape', B1), false, '非法 key');
  return eq(cache.stats().entries, 1, '条目未被污染');
});

check('缓存文件被截断时自愈删除，绝不返回半截分片', () => {
  const file = join(disk, 'seg', k1.slice(0, 2), `${k1}.bin`);
  writeFileSync(file, Buffer.from('X'));
  eq(cache.get(k1), null, '损坏返回 null');
  eq(cache.has(k1), false, '索引已清除');
  eq(existsSync(file), false, '坏文件已删');
  return true;
});

check('flush 后新实例能从 index.json 恢复条目与字节', () => {
  cache.put(k2, Buffer.from('SEG-2-BYTES\n'));
  cache.put(k3, Buffer.from('SEG-3-BYTES\n'));
  cache.flush();
  const reloaded = createPlaybackCache(disk, { maxBytes: 8 * 1024 ** 2, ttlMs: 60 * 1000 });
  const s = reloaded.stats();
  return (
    eq(s.entries, 2, '恢复条目数') &&
    eq(reloaded.get(k2).toString('utf8'), 'SEG-2-BYTES\n', '恢复字节') &&
    eq(reloaded.get(k3).length, Buffer.from('SEG-3-BYTES\n').length, '恢复长度')
  );
});

check('TTL 过期按时间清理，不影响未过期条目', () => {
  const c = createPlaybackCache(join(work, 'ttl'), { ttlMs: 60 * 1000 });
  c.put(k1, B1);
  c.put(k2, B1);
  c.prune(Date.now() + 61 * 1000);
  eq(c.stats().entries, 0, '全部过期');
  c.put(k3, B1);
  eq(c.stats().entries, 1, '仍可写入');
  return true;
});

check('总大小超限时从最旧开始淘汰，不撑爆磁盘', () => {
  // createPlaybackCache 的 maxBytes 下限是 1 MiB，用真实量级的字节触发淘汰
  const c = createPlaybackCache(join(work, 'lru'), {
    maxBytes: 1024 ** 2,
    ttlMs: 60 * 1000,
  });
  const chunk = 400 * 1024;
  c.put(k1, Buffer.alloc(chunk, 1));
  c.put(k2, Buffer.alloc(chunk, 2));
  c.put(k3, Buffer.alloc(chunk, 3));
  const s = c.stats();
  return (
    eq(s.entries <= 2, true, `条目数 ${s.entries}`) &&
    eq(s.bytes <= 1024 ** 2, true, `字节数 ${s.bytes}`) &&
    eq(c.get(k3).length, chunk, '最新一片仍在')
  );
});

check('索引损坏时按空缓存重建，不抛异常', () => {
  const bad = join(work, 'bad');
  const c = createPlaybackCache(bad, {});
  c.put(k1, B1);
  c.flush();
  writeFileSync(join(bad, 'index.json'), '{not-json');
  const again = createPlaybackCache(bad, {});
  return eq(again.stats().entries, 0, '按空缓存重建') && eq(again.get(k1), null, '旧条目不可见');
});

check('clear 清空文件与索引，dispose 之后不再接受写入', () => {
  const c = createPlaybackCache(join(work, 'clear'), {});
  c.put(k1, B1);
  c.clear();
  eq(c.stats().entries, 0, '已清空');
  eq(c.get(k1), null, '读不到');
  c.dispose();
  return eq(c.put(k2, B1), false, 'dispose 后拒绝写入');
});

// --- 三、静态接线：主进程 / 界面 / 验证编排 ---------------------------------
check(
  '主进程导入播放缓存模块并创建单例',
  () =>
    has(mainSrc, 'from "./grabber/playback-cache.mjs"') &&
    has(mainSrc, 'function getPlaybackCache()') &&
    has(mainSrc, 'OMNIBOX_CACHE_DIR'),
);

check(
  'onCompleted 独立挂播放镜像监听，不覆盖 onBeforeRequest 的 adblock',
  () =>
    has(mainSrc, 'ses.webRequest.onCompleted({ urls: ["<all_urls>"] }') &&
    has(mainSrc, 'queuePlaybackMirror(details)') &&
    eq(
      mainSrc.indexOf('ses.webRequest.onBeforeRequest') <
        mainSrc.indexOf('ses.webRequest.onCompleted'),
      true,
      '监听器未挪位',
    ),
);

check(
  '镜像队列跳过主进程请求（防自激）且只镜像 2xx',
  () =>
    has(mainSrc, 'if (isMainProcessRequest(details?.webContentsId)) return;') &&
    has(mainSrc, 'if (status < 200 || status >= 300) return;') &&
    has(mainSrc, 'const MIRROR_CONCURRENCY = 2;') &&
    has(mainSrc, 'PLAYBACK_MIRROR_TIMEOUT_MS'),
);

check(
  '镜像只写原始网络字节，错误页 / 清单不进缓存',
  () =>
    has(mainSrc, 'cacheBodyAllowed(classifyMediaBuffer(buffer))') &&
    has(mainSrc, 'cache.put(key, buffer, { host: hostOf(u) })') &&
    has(cacheSrc, 'NON_CACHEABLE_BODY'),
);

check('forEachSegment 命中缓存即跳过网络，但仍走解密与内容防线', () => {
  const hitIdx = mainSrc.indexOf('const hit = ckey ? cache.get(ckey) : null;');
  if (hitIdx < 0) throw new Error('缺少缓存命中分支');
  const decIdx = mainSrc.indexOf('if (decrypt) {', hitIdx);
  const safeIdx = mainSrc.indexOf('if (!isSafeMediaBuffer(buf))', hitIdx);
  const putIdx = mainSrc.indexOf('cache.put(ckey, buf', hitIdx);
  return (
    eq(decIdx > hitIdx, true, '命中后仍解密') &&
    eq(safeIdx > decIdx, true, '解密后仍有内容防线') &&
    eq(putIdx > hitIdx && putIdx < decIdx, true, '缓存写在解密之前（原始字节）')
  );
});

check(
  '分片下载成功后回写缓存，供断点续传复用',
  () =>
    has(mainSrc, 'cache.put(ckey, buf, { host: hostOf(urls[i]) })') &&
    has(mainSrc, 'if (cacheStats) cacheStats.hits += 1;'),
);

check(
  '小片数 / 长视频 / 音频轨三条路径都透传缓存',
  () =>
    hasRe(
      mainSrc,
      /decrypt,\s*aesLabel:\s*aesLabel\(\),\s*cache,\s*cacheStats,/,
      '分片组派发透传 aesLabel 与 cache',
    ) &&
    eq(
      (mainSrc.match(/signal,\s*decrypt,\s*cache,\s*cacheStats,/g) || []).length,
      2,
      '两条内存路径',
    ) &&
    eq(
      (
        mainSrc.match(
          /signal,\s*maxBytes:\s*STREAM_MAX_TOTAL_BYTES,\s*decrypt,\s*cache,\s*cacheStats,/g,
        ) || []
      ).length,
      2,
      '长视频视频轨与音频轨',
    ),
);

check(
  '长视频完成提示带上缓存复用数，return 行保持既有结构',
  () =>
    has(mainSrc, 'note += cacheLabel(cacheStats);') &&
    has(
      mainSrc,
      'return { filePath: outPath, ext, note: note + (aesLabel || ""), size, host, sourceUrl };',
    ),
);

check(
  '候选列表回传每组已缓存片数与本机缓存统计',
  () =>
    hasRe(
      mainSrc,
      /cached:\s*cachePlan\.cached\.length,\s*cacheTotal:\s*cachePlan\.total,\s*cacheComplete:\s*cachePlan\.complete,/,
      '候选组回传 cached/cacheTotal/cacheComplete',
    ) && has(mainSrc, 'cache: getPlaybackCache().stats(),'),
);

check(
  '面板拿到的是命中数量，不是 buildCachePlan 的索引数组',
  () =>
    has(mainSrc, 'cachePlan.cached.length') &&
    has(cacheSrc, 'cached.push(i)') &&
    has(preloadSrc, '${g.cached}/${g.cacheTotal || g.count} 片'),
);

check(
  '候选面板显示「已缓存 N 片」，失败提示建议完整播放一遍',
  () =>
    has(preloadSrc, '已缓存 ${g.cached}') &&
    has(preloadSrc, '播放时会自动缓存分片字节') &&
    has(appSrc, '可把视频完整播放一遍'),
);

check(
  'E2E 具备签名全过期仍落盘与断点续传用例',
  () =>
    has(e2eSrc, 'OMNIBOX_GRABBER_E2E_CACHE') &&
    has(e2eSrc, 'OMNIBOX_CACHE_DIR') &&
    hasRe(e2eSrc, /path\.startsWith\(\s*['"]\/cache\/['"]\s*\)/, '/cache/ 路由分支') &&
    has(mainSrc, 'P4 签名全部过期仍可保存') &&
    has(mainSrc, 'P4 断点续传') &&
    has(mainSrc, 'cache.stats().hits - hitsBefore < 2'),
);

check(
  '镜像成功单独计数，E2E 硬断言 onCompleted 真实触发过',
  () =>
    has(mainSrc, 'let mirrorSuccesses = 0;') &&
    has(mainSrc, 'if (ok) mirrorSuccesses += 1;') &&
    has(mainSrc, 'P4 onCompleted 监听') &&
    has(mainSrc, '页面加载期间 onCompleted 未触发任何播放期镜像'),
);

check(
  'package.json 暴露 cache:check 并纳入 verify:all',
  () =>
    has(pkgSrc, '"cache:check": "node scripts/check-playback-cache.mjs"') &&
    hasRe(verifySrc, /['"]cache:check['"]/, 'verify-all 纳入 cache:check'),
);

rmSync(work, { recursive: true, force: true });
console.log('');
console.log(
  `[cache] 结论：${failures.length ? 'FAIL' : 'PASS'}（${pass} 项通过${failures.length ? ` / ${failures.length} 项失败` : ''}）`,
);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
