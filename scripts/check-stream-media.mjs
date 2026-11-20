#!/usr/bin/env node
/**
 * 整片拷贝「非视频字节不得落盘」· 纯函数 + 静态接线自检（npm run stream:check）
 *
 * 背景：某影视站一次整片拷贝产出了 269 KB 的「视频质量不好.mp4」，
 * Windows 媒体播放器报 0xC00D36C4。实际文件是 11 份 m3u8 清单被字节拼接，
 * 清单里是 3498 个 .jpg 条目且含 AES-128 KEY。链路：
 *   isMediaFile 把 m3u8 当媒体 → 清单被聚成「分片组」→ 直接下载清单文本拼接
 *   → detectSegmentKind 默认当 fMP4 → ffmpeg 失败降级保留拼接结果 → 写成 .mp4。
 *
 * 本脚本锁住四层防线：候选分类、下载内容校验、清单条目过滤、写盘前总闸，
 * 以及 E2E 里的两条真实回归用例。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as s from '../electron/grabber/stream.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const mainSrc = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');
const streamSrc = readFileSync(join(ROOT, 'electron/grabber/stream.mjs'), 'utf8');
const selftestSrc = readFileSync(join(ROOT, 'electron/grabber/selftest.mjs'), 'utf8');
const e2eSrc = readFileSync(join(ROOT, 'scripts/verify-grabber.mjs'), 'utf8');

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

console.log('[stream] 清单 / 非视频字节防线自检');

// --- 一、分类层：清单只能进候选列表，绝不能进分片组 -----------------------------
const playlists = Array.from({ length: 11 }, (_, i) => `https://cdn.test/hls/q${i}/index.m3u8`);
const playlistWithQuery = 'https://cdn.test/hls/index.m3u8?token=abc';

check(
  '清单仍能被嗅探为媒体地址（候选列表要展示它）',
  () => s.isMediaFile(playlistWithQuery) === true,
);
check(
  'm3u8 / mpd 不再是分片 URL',
  () =>
    s.isSegmentUrl(playlistWithQuery) === false &&
    s.isSegmentUrl('https://cdn.test/dash/manifest.mpd') === false,
);
check(
  '真实 TS / fMP4 分片仍被识别',
  () =>
    s.isSegmentUrl('https://cdn.test/hls/seg1.ts') === true &&
    s.isSegmentUrl('https://cdn.test/dash/seg-12.m4s') === true &&
    s.isSegmentUrl('https://cdn.test/dash/init.mp4') === true,
);
check('11 份清单聚不出任何分片组', () => s.groupSegmentUrls(playlists).length === 0);
check('真实分片组仍能正常聚合与排序', () => {
  const groups = s.groupSegmentUrls([
    'https://cdn.test/dash/init.mp4',
    'https://cdn.test/dash/seg-2.m4s',
    'https://cdn.test/dash/seg-1.m4s',
    'https://cdn.test/dash/seg-10.m4s',
  ]);
  // init.mp4 会单独留一个 1 条的组（候选层按 urls.length >= 2 过滤掉它）
  return (
    groups.length >= 1 &&
    groups[0].urls.length === 4 &&
    groups[0].urls[0].endsWith('init.mp4') &&
    groups[0].urls[3].endsWith('seg-10.m4s') &&
    groups.filter((g) => g.urls.length >= 2).length === 1
  );
});
check(
  '图片 / 字幕 / 清单条目在下载前被剔除',
  () =>
    s.isMediaSegmentUrl('https://cdn.test/hls/frame00305.jpg') === false &&
    s.isMediaSegmentUrl('https://cdn.test/hls/sub.vtt') === false &&
    s.isMediaSegmentUrl(playlistWithQuery) === false &&
    s.isMediaSegmentUrl('https://cdn.test/hls/seg1.ts') === true &&
    s.isMediaSegmentUrl('https://cdn.test/dash/seg-12.m4s') === true,
);

// --- 二、内容层：按文件头识别清单 / 网页 / 图片 --------------------------------
const tsBuf = Buffer.alloc(376);
tsBuf[0] = 0x47;
tsBuf[188] = 0x47;
const fmp4Buf = Buffer.concat([Buffer.from('000000186674797069736f6d', 'hex'), Buffer.alloc(40)]);
const webmBuf = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00]);
const fakeMp4 = Buffer.from(
  Array.from(
    { length: 11 },
    () => '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:2,\nf001.jpg\n#EXT-X-ENDLIST\n',
  ).join(''),
);

check(
  '文件头分类：清单 / 网页 / JSON / 图片',
  () =>
    s.classifyMediaBuffer(fakeMp4) === 'playlist' &&
    s.classifyMediaBuffer(Buffer.from('<!doctype html><html>403</html>')) === 'html' &&
    s.classifyMediaBuffer(Buffer.from('{"error":"forbidden"}')) === 'json' &&
    s.classifyMediaBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])) === 'image',
);
check(
  '文件头分类：TS / fMP4 / WebM / 未知',
  () =>
    s.classifyMediaBuffer(tsBuf) === 'ts' &&
    s.classifyMediaBuffer(fmp4Buf) === 'fmp4' &&
    s.classifyMediaBuffer(webmBuf) === 'webm' &&
    s.classifyMediaBuffer(Buffer.from('HLS-SEG-1\n')) === 'unknown',
);
check(
  '非媒体字节一律拒绝写盘，未知封装不误伤',
  () =>
    s.isSafeMediaBuffer(fakeMp4) === false &&
    s.isSafeMediaBuffer(Buffer.from('<!doctype html>')) === false &&
    s.isSafeMediaBuffer(Buffer.alloc(0)) === false &&
    s.isSafeMediaBuffer(tsBuf) === true &&
    s.isSafeMediaBuffer(fmp4Buf) === true &&
    s.isSafeMediaBuffer(Buffer.from('HLS-SEG-1\n')) === true,
);
check(
  '错误提示能说清是哪类非视频数据',
  () => s.mediaBodyLabel('playlist').includes('清单') && s.mediaBodyLabel('html').includes('网页'),
);

// --- 三、接线层：四道闸门都必须在主进程里 -------------------------------------
check('主进程导入了新的分类 / 内容校验函数', () => {
  // 只校验导入块里的函数名，不绑死整行文本：以后再往 import 里加函数不该误伤这条断言
  const block = String(
    mainSrc.match(/import \{[\s\S]*?\} from "\.\/grabber\/stream\.mjs";/)?.[0] || '',
  );
  for (const fn of [
    'isMediaSegmentUrl',
    'hasUsableMediaSegment',
    'classifyMediaBuffer',
    'isSafeMediaBuffer',
    'mediaBodyLabel',
  ])
    has(block, fn);
  return true;
});
check(
  'downloadSegments 逐片校验响应体',
  () =>
    has(mainSrc, 'const bodyKind = classifyMediaBuffer(buf)') &&
    has(mainSrc, 'if (!isSafeMediaBuffer(buf))'),
);
check(
  '非媒体响应不重试同一个 URL，且直接抛出明确错误',
  () =>
    has(mainSrc, 'err.nonRetryable = true') &&
    has(mainSrc, 'if (err?.nonRetryable) break;') &&
    has(mainSrc, 'if (lastErr.nonRetryable) throw lastErr;'),
);
check('候选列表不把清单组分片组展示给用户', () =>
  has(mainSrc, '.filter((g) => !g.urls.some((u) => isPlaylistUrl(u)))'),
);
check('分片组与清单解析都过滤非视频条目', () => {
  has(mainSrc, 'const onlyMediaSegments = (list, what) =>');
  const calls = (mainSrc.match(/onlyMediaSegments\(/g) || []).length;
  if (calls < 3) throw new Error(`onlyMediaSegments 调用不足：${calls}`);
  return true;
});
check(
  '拼接结果、ffmpeg 降级、最终返回各有内容校验',
  () =>
    has(mainSrc, 'if (!isSafeMediaBuffer(videoRaw))') &&
    has(mainSrc, 'if (!isSafeMediaBuffer(videoRaw)) throw err;') &&
    has(mainSrc, 'if (!isSafeMediaBuffer(outBuf))'),
);
check('写盘前最后一道闸：不安全的字节绝不保存成视频文件', () => {
  has(mainSrc, 'if (!isSafeMediaBuffer(result.buffer))');
  const guardPos = mainSrc.indexOf('if (!isSafeMediaBuffer(result.buffer))');
  const writePos = mainSrc.indexOf('writeFileSync(outPath, result.buffer)');
  return guardPos > 0 && writePos > guardPos;
});

// --- 四、回归层：真实 Electron E2E 与纯函数自检都覆盖本次故障 ------------------
check(
  'fixture 提供图片序列清单',
  () => has(e2eSrc, '"/hls/images.m3u8"') && has(e2eSrc, 'frame001.jpg'),
);
check(
  'E2E 覆盖「清单伪装的分片组」不落盘',
  () =>
    has(mainSrc, '"e2e-fake-playlists"') &&
    has(mainSrc, 'assertRejectedNoFile') &&
    has(mainSrc, '/该分片组只有/'),
);
check(
  'E2E 覆盖「图片序列清单」不落盘',
  () => has(mainSrc, '/该HLS 清单只有/') && has(mainSrc, '"图片序列清单"'),
);
check(
  '失败用例不依赖 UI 持久化记录（上轮残留会误判）',
  () =>
    has(mainSrc, 'const expectAssembleError = async') &&
    !mainSrc.includes('JSON.stringify(state.grabberItems[0]'),
);
check('纯函数自检含清单 / 图片序列用例', () => has(selftestSrc, '清单 / 图片序列不能混进分片组'));

// --- 五、诊断：若用户那次的坏文件还在，确认它确实会被新逻辑拦下 ----------------
check('真实故障样本（若仍存在）会被判定为清单且拒绝写盘', () => {
  const bad = 'D:/hhhhhhi/视频质量不好.mp4';
  if (!existsSync(bad)) return true; // 用户已清理则跳过，不依赖个人文件
  const head = readFileSync(bad).subarray(0, 4096);
  return s.classifyMediaBuffer(head) === 'playlist' && s.isSafeMediaBuffer(head) === false;
});

console.log('');
if (failures.length) {
  console.error(`[stream] 结论：FAIL（${failures.length} 项）：${failures.join(' / ')}`);
  process.exit(1);
}
console.log(`[stream] 结论：PASS（${pass} 项）`);
