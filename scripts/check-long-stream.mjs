#!/usr/bin/env node
/**
 * 长视频整片拷贝 · 静态接线自检（npm run long:check）
 *
 * 背景：1098 个分片的视频被 `分片过多（1098 个），请用外部工具下载` 拒绝。
 * 旧实现把全部分片 Buffer 存数组再 concat，放开上限会撑爆主进程内存，
 * 所以正确解法不是调大数字，而是改成磁盘分段流式拼接：每片落盘即释放，
 * 最后顺序 append / ffmpeg 合并，输出直接写进保存目录的最终文件名。
 *
 * 真实下载与落盘字节由 `grabber:e2e` 覆盖：它把阈值降到 2，
 * 让 3 片 fixture 也走大分片路径，逐字节比对结果。
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const mainSrc = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');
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

console.log('[long] 长视频磁盘分段拷贝自检');

// --- 一、阈值：1098 片不再被拒绝，也不会走内存拼接 --------------------------------
check('不再有 `> 800 直接拒绝`', () => !mainSrc.includes('if (urls.length > 800) throw'));
check('内存拼接阈值 800 可由环境变量覆盖（供 E2E）', () => {
  has(
    mainSrc,
    'const STREAM_INLINE_MAX_SEGMENTS = Number(process.env.OMNIBOX_STREAM_INLINE_MAX) > 0',
  );
  has(mainSrc, ': 800;');
  return true;
});
check(
  '硬上限 6000 片 + 4 GiB 磁盘保护',
  () =>
    has(mainSrc, 'const STREAM_MAX_SEGMENTS = 6000;') &&
    has(mainSrc, 'const STREAM_MAX_TOTAL_BYTES = 4 * 1024 ** 3;'),
);
check('1098 片会走磁盘分段路径而不是被拒', () => {
  const inline = 800;
  const hard = 6000;
  return 1098 > inline && 1098 < hard;
});
check(
  '超过硬上限才明确拒绝，错误信息带上上限值',
  () =>
    has(mainSrc, 'if (urls.length > STREAM_MAX_SEGMENTS)') &&
    has(mainSrc, '个，上限 ${STREAM_MAX_SEGMENTS}'),
);
check(
  '音视频两条轨合计片数决定是否走大路径',
  () =>
    has(mainSrc, 'const audioUrls = audioGroup ? orderSegments(audioGroup.urls) : []') &&
    has(mainSrc, 'opts.onSegmentCount?.(urls.length + audioUrls.length)') &&
    has(mainSrc, 'urls.length + audioUrls.length > STREAM_INLINE_MAX_SEGMENTS'),
);

// --- 二、内存与落盘：每片即写即释放，输出直接是最终文件 ----------------------------
check(
  '通用 forEachSegment 承载并发 / 重试 / 内容防线',
  () =>
    has(mainSrc, 'async function forEachSegment(urls, ctx, onBuffer, onStep, opts = {})') &&
    has(mainSrc, 'if (!isSafeMediaBuffer(buf))') &&
    has(mainSrc, 'totalBytes + segBytes > maxBytes'),
);
check(
  '小片数仍走原内存 concat 路径',
  () =>
    has(mainSrc, 'async function downloadSegments(urls, ctx, onStep, opts = {})') &&
    has(mainSrc, 'await forEachSegment(urls, ctx, (i, buf) => { out[i] = buf; }, onStep, opts);'),
);
check(
  '大路径每片单独写盘，不把全部分片留在内存',
  () =>
    has(mainSrc, 'async function assembleLargeStream({') &&
    has(mainSrc, 'writeFileSync(p, buf);') &&
    has(mainSrc, 'videoPaths[i] = p;'),
);
check(
  '输出直接写进保存目录最终文件名，无需跨卷复制',
  () =>
    has(mainSrc, 'const outPath = uniquePath(join(workDir, nameFor(ext)))') &&
    has(
      mainSrc,
      'return { filePath: outPath, ext, note: note + (aesLabel || ""), size, host, sourceUrl }',
    ),
);
check('无 ffmpeg 时逐片 append 降级（TS / fMP4 可播放）', () =>
  has(mainSrc, 'for (const p of videoPaths) appendFileSync(outPath, readFileSync(p))'),
);
check(
  '有 ffmpeg 时用 concat demuxer，音视频分离再 mux',
  () =>
    has(mainSrc, 'ffmpegConcatArgs(vList, vOut)') &&
    has(mainSrc, 'ffmpegMuxArgs(vOut, aOut, outPath)'),
);
check(
  '音频轨同样走磁盘分段',
  () =>
    has(mainSrc, 'const audioPaths = new Array(an)') &&
    has(mainSrc, 'await forEachSegment(audioUrls, ctx'),
);
check(
  '大文件只读头部做安全校验，不整块读进内存',
  () =>
    has(mainSrc, 'function readHead(path, n = 4096)') &&
    has(mainSrc, 'isSafeMediaBuffer(readHead(outPath))') &&
    has(mainSrc, 'isSafeMediaBuffer(readHead(result.filePath))'),
);
check('失败时清理临时分片目录与残缺输出', () => {
  const calls = (mainSrc.match(/cleanupDir\(\)/g) || []).length;
  const drops = (mainSrc.match(/dropOutput\(\)/g) || []).length;
  return calls >= 2 && drops >= 2;
});
check(
  'startStreamGrab 支持 filePath 结果分支',
  () =>
    has(mainSrc, 'if (result.filePath) {') &&
    has(mainSrc, 'filename = basename(outPath)') &&
    has(mainSrc, 'size = Number(result.size) || statSync(outPath).size'),
);

// --- 三、可取消 / 超时 / 进度 ---------------------------------------------------
check(
  '长视频按片数放宽总超时，短任务仍 4 分钟',
  () =>
    has(mainSrc, 'const armTimer = (ms) =>') &&
    has(mainSrc, 'onSegmentCount: (n) => armTimer(') &&
    has(mainSrc, 'Math.min(30 * 60 * 1000, n * 1500)'),
);
check(
  '1098 片对应的总超时确实大于 4 分钟',
  () => Math.min(30 * 60 * 1000, 1098 * 1500) > 4 * 60 * 1000,
);
check(
  '取消信号贯通大路径的下载与 ffmpeg',
  () =>
    has(mainSrc, 'signal, maxBytes: STREAM_MAX_TOTAL_BYTES') &&
    has(mainSrc, 'ffmpegConcatArgs(vList, vOut), 300000, signal'),
);
check(
  '进度显示已下载 MB / 估算总量与「长视频」说明',
  () => has(mainSrc, '长视频共 ${n} 个分片') && has(mainSrc, 'progressNote(bytes, total)'),
);
check(
  'DRM / 非标准加密仍在解析阶段明确拒绝',
  () =>
    has(mainSrc, 'SAMPLE-AES / DRM 加密，需要许可证与 CDM，本工具不解密') &&
    has(mainSrc, 'parsed.drm'),
);

// --- 四、真实 E2E 覆盖大分片路径 ------------------------------------------------
check(
  'E2E 把阈值降到 2，让 3 片 fixture 走磁盘分段路径',
  () =>
    has(e2eSrc, 'OMNIBOX_STREAM_INLINE_MAX: "2"') && has(e2eSrc, 'OMNIBOX_GRABBER_NO_FFMPEG: "1"'),
);
check(
  'E2E 仍逐字节比对 HLS / DASH 拼接结果',
  () =>
    has(e2eSrc, 'const HLS_MERGED') &&
    has(e2eSrc, 'const GROUP_MERGED') &&
    has(e2eSrc, 'OMNIBOX_GRABBER_E2E_HLS'),
);

// --- 五、停滞看门狗：长视频首字节前卡死 / 中途断流，不会永远停在 0 B ----------------
check(
  '停滞看门狗常量存在且窗口合理（默认 120s，可经环境变量缩短）',
  () =>
    /const STREAM_STALL_MS = Number\(process\.env\.OMNIBOX_STREAM_STALL_MS\)/.test(mainSrc) &&
    has(mainSrc, '120 * 1000'),
);
check(
  '每个整片任务挂停滞定时器，收到字节即重置',
  () =>
    has(mainSrc, 'const resetStall = () => {') &&
    has(mainSrc, 'task.stallTimer = setTimeout') &&
    has(mainSrc, 'resetStall();'),
);
check(
  '收到字节时把停滞看门狗回调透传到下载循环',
  () =>
    has(mainSrc, 'onBytes: resetStall') ||
    has(mainSrc, 'onBytesOuter?.(bytes)') ||
    has(mainSrc, 'if (typeof onBytes === "function") onBytes(b)'),
);
check(
  '停滞中止给出明确提示（不是傻等总预算超时）',
  () =>
    has(mainSrc, 'task.reason = "stalled"') &&
    has(mainSrc, '下载停滞：服务器长时间没有返回任何数据'),
);
check(
  '停滞看门狗的挂起 fixture 与 E2E 触发',
  () =>
    has(e2eSrc, 'if (path === "/hls/hang.m3u8") return;') &&
    has(e2eSrc, 'OMNIBOX_STREAM_STALL_MS: "6000"') &&
    has(mainSrc, 'P2d 停滞看门狗'),
);

console.log('');
if (failures.length) {
  console.error(`[long] 结论：FAIL（${failures.length} 项）：${failures.join(' / ')}`);
  process.exit(1);
}
console.log(`[long] 结论：PASS（${pass} 项）`);
