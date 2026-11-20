#!/usr/bin/env node
/**
 * 诊断：本机 ffmpeg 的「拼接 / 音视频合并」路径是否真的能产出可解析的 mp4。
 * 只读写系统临时目录里自建的少量文件，跑完自行清理。
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ffmpegConcatArgs, ffmpegMuxArgs, concatListText } from '../electron/grabber/stream.mjs';

// 与主进程 findFfmpeg 同款：扫 PATH 目录，避开中文 Windows 上 `where` 的 GBK 乱码
const where = (exe) => {
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const raw of String(process.env.PATH || '').split(sep)) {
    const dir = raw.replace(/^"|"$/g, '').trim();
    if (dir && existsSync(join(dir, exe))) return join(dir, exe);
  }
  return '';
};
const ffmpeg = where('ffmpeg.exe') || where('ffmpeg');
console.log(`[ffmpeg-diag] ffmpeg=${ffmpeg || '(未找到)'}`);
if (!ffmpeg) process.exit(1);

const dir = join(tmpdir(), `omnibox-ffmpeg-diag-${Date.now()}`);
mkdirSync(dir, { recursive: true });
const p = (n) => join(dir, n);
const run = (label, args) => {
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (r.status !== 0) throw new Error(`${label} 失败：${String(r.stderr || '').slice(-500)}`);
  console.log(`[ffmpeg-diag] ok  ${label}`);
};
// 本机只装了 ffmpeg.exe（无 ffprobe），用 ffmpeg 自身的流信息判定可解析
const probe = (file) => {
  const meta = spawnSync(ffmpeg, ['-hide_banner', '-i', file], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const s = String(meta.stderr || '');
  if (/Invalid data found|Invalid argument/.test(s)) {
    throw new Error(`${file} 解析失败：${s.slice(-300)}`);
  }
  const out = [];
  if (/Stream #\d+:\d+.*Video:/.test(s)) out.push('video');
  if (/Stream #\d+:\d+.*Audio:/.test(s)) out.push('audio');
  if (!out.length) throw new Error(`${file} 没有可识别的流：${s.slice(-300)}`);
  return out;
};

try {
  // 1s 视频 + 1s 音频（mpeg4 / aac 都在 essentials 构建里，避免依赖 libx264）
  run('生成测试素材', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=1:size=160x120:rate=10',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-c:v',
    'mpeg4',
    '-c:a',
    'aac',
    '-shortest',
    p('src.mp4'),
  ]);
  run('分离视频轨', ['-y', '-i', p('src.mp4'), '-an', '-c', 'copy', p('v.mp4')]);
  run('分离音频轨', ['-y', '-i', p('src.mp4'), '-vn', '-c', 'copy', p('a.m4a')]);

  // stream.mjs 的命令构造 → 音视频合并
  run('合并音视频（ffmpegMuxArgs）', ffmpegMuxArgs(p('v.mp4'), p('a.m4a'), p('muxed.mp4')));
  const streams = probe(p('muxed.mp4'));
  console.log(`[ffmpeg-diag] muxed.mp4 流：${JSON.stringify(streams)}`);
  if (!streams.includes('video') || !streams.includes('audio'))
    throw new Error('合并后缺少视频或音频轨');

  // 产品真实路径：分片字节拼接 → ffmpeg -c copy 转封装（不是 concat demuxer）
  run('生成 TS 分片', ['-y', '-i', p('src.mp4'), '-c', 'copy', '-f', 'mpegts', p('seg1.ts')]);
  const seg = readFileSync(p('seg1.ts'));
  const raw = p('raw.ts');
  writeFileSync(raw, Buffer.concat([seg, seg]));
  run('字节拼接后转封装（产品路径）', [
    '-y',
    '-i',
    raw,
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    p('joined.ts'),
  ]);
  const joined = probe(p('joined.ts'));
  console.log(
    `[ffmpeg-diag] joined.ts 流：${JSON.stringify(joined)} · ${readFileSync(p('joined.ts')).length} B`,
  );

  // concat demuxer 命令构造也要能跑（stream.mjs 导出的另一条路径）
  const list = p('list.txt');
  writeFileSync(list, concatListText([p('seg1.ts')]), 'utf8');
  run('concat demuxer（ffmpegConcatArgs）', ffmpegConcatArgs(list, p('concat.ts')));
  if (!probe(p('concat.ts')).length) throw new Error('concat 结果无法解析');

  console.log('[ffmpeg-diag] 结论：PASS（本机 ffmpeg 拼接 / 音视频合并可用）');
} catch (err) {
  console.error(`[ffmpeg-diag] 结论：FAIL · ${err.message}`);
  process.exitCode = 1;
} finally {
  for (const f of readdirSync(dir)) {
    try {
      unlinkSync(join(dir, f));
    } catch {
      /* 忽略 */
    }
  }
  try {
    rmdirSync(dir);
  } catch {
    /* 忽略 */
  }
}
