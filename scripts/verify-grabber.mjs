#!/usr/bin/env node
/**
 * 资源拷贝工具 · 端到端验证（npm run grabber:e2e）
 *
 * 用本机 fixture 服务提供「缩略图 / srcset 大图 / data-original 原图」、video(controls)、
 * 自定义播放器覆盖层、blob 流媒体、HLS 清单与 DASH 分片组，再让 headless Electron 验证：
 * 内容脚本注入 → 可拖性 / 自有 pointer 拾取 → 地址解析 → 下载或整片合并 → 落盘字节比对。
 * 「元素是否真能拖动」由命中判定 + draggable 属性断言独立保证（旧版只派发合成
 * DragEvent 会绕过这一层）。CDP 原生拖放在本机 Electron 窗口里不稳定，仅用作诊断。
 *
 * 不访问外网、不改动用户下载目录（产物落在项目 .tmp/grabber-e2e/<时间戳>/）。
 */
import { createServer } from 'node:http';
import { createCipheriv } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGINAL_PNG = 'ORIGINAL-PNG';
const ORIGINAL_VIDEO = 'ORIGINAL-VIDEO';
const ORIGINAL_VIDEO_2 = 'ORIGINAL-VIDEO-2';
/** HLS 三分片与 DASH 分片组的期望拼接结果：e2e 逐字节比对 */
const HLS_MERGED = 'HLS-SEG-1\nHLS-SEG-2\nHLS-SEG-3\n';
const GROUP_MERGED = 'DASH-SEG-0\nDASH-SEG-1\nDASH-SEG-2\n';
/** 签名地址重放：旧 token 全部 403，只有页面后来重新请求的新 token 能取到字节 */
const ROTATE_MERGED = 'ROTATE-SEG-1\nROTATE-SEG-2\nROTATE-SEG-3\n';
/** 播放期缓存 P4：签名全部过期后仍应靠本机缓存落盘，逐字节一致 */
const CACHE_MERGED = 'CACHE-SEG-1\nCACHE-SEG-2\nCACHE-SEG-3\n';
/**
 * 伪装成 .jpg 的 MPEG-TS 分片（2026-11-22 · rerege.tattoo 商品视频）：
 * 清单里全是 i0.jpg…i2.jpg，Content-Type 也写 image/jpeg，
 * 但字节是标准 TS（188 字节包、0x47 同步字节）。
 * 这里用最小 TS 结构复现：b[0]=0x47 且 b[188]=0x47 就能让 classifyMediaBuffer 判 ts。
 */
const TS_DISGUISED_LEN = 376;
const tsDisguised = (tag) => {
  const b = Buffer.alloc(TS_DISGUISED_LEN);
  b[0] = 0x47;
  b[188] = 0x47;
  b.write(tag, 4, 'latin1');
  return b;
};
const DISGUISED_MERGED = Buffer.concat([
  tsDisguised('DISG-SEG-1\n'),
  tsDisguised('DISG-SEG-2\n'),
]);
const HLS_DISGUISED = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:2',
  '#EXTINF:2,',
  'g0.jpg',
  '#EXTINF:2,',
  'g1.jpg',
  '#EXT-X-ENDLIST',
].join('\n');
const HLS_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:2',
  '#EXTINF:2,',
  'seg1.ts',
  '#EXTINF:2,',
  'seg2.ts',
  '#EXTINF:2,',
  'seg3.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');
const HLS_ENCRYPTED = [
  '#EXTM3U',
  '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://license"',
  '#EXTINF:2,',
  'enc1.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');
/** 标准 AES-128 HLS：密钥随清单下发，工具用播放页会话取回后解密，落盘应为明文 */
const AES_KEY = Buffer.from('0123456789abcdef', 'utf8');
const AES_IV = Buffer.from('00000000000000000000000000000007', 'hex');
const AES_PLAINS = ['AES-SEG-1\n', 'AES-SEG-2\n', 'AES-SEG-3\n'];
const AES_CIPHERS = AES_PLAINS.map((s) => {
  const c = createCipheriv('aes-128-cbc', AES_KEY, AES_IV);
  c.setAutoPadding(true);
  return Buffer.concat([c.update(Buffer.from(s, 'utf8')), c.final()]);
});
const AES_MERGED = AES_PLAINS.join('');
const HLS_AES = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-MEDIA-SEQUENCE:7',
  '#EXT-X-KEY:METHOD=AES-128,URI="aes.key",IV=0x00000000000000000000000000000007',
  '#EXTINF:2,',
  'aes1.ts',
  '#EXTINF:2,',
  'aes2.ts',
  '#EXTINF:2,',
  'aes3.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');
/** 图片序列清单：解析出来的条目全是 .jpg，不能当视频分片下载拼接 */
const HLS_IMAGES = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:1',
  '#EXTINF:1,',
  'frame001.jpg',
  '#EXTINF:1,',
  'frame002.jpg',
  '#EXT-X-ENDLIST',
  '',
].join('\n');
/** 真实可解码的 1×1 PNG：Chromium 只有拿到有效图片资源才会启动原生拖放 */
const THUMB_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

/** 四类用例：原图、原生 video(controls)、自定义播放器覆盖层、blob 流媒体 */
const FIXTURE = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>Grabber E2E</title>
<style>
  html,body{margin:0;background:#fff}
  .item{position:absolute;left:16px;width:220px;height:88px}
  img,video{display:block;width:100%;height:100%;object-fit:cover;background:#ddd}
  #pic{top:12px}
  #vid{top:112px}
  #player{position:absolute;left:16px;top:212px;width:220px;height:88px}
  #player video{position:absolute;inset:0;width:100%;height:100%}
  #cover{position:absolute;inset:0;background:rgba(0,0,0,.02)}
  #vidBlob{position:absolute;left:16px;top:312px;width:220px;height:88px}
  #blank{position:absolute;left:280px;top:12px;width:220px;height:88px;background:#f2f4f7}
</style></head>
<body>
<div id="blank">warm-up area</div>
<img id="pic" class="item" src="thumb.png" srcset="thumb.png 300w, big.png 1200w"
     data-original="orig.png" alt="fixture">
<video id="vid" class="item" src="clip.mp4" controls></video>
<div id="player"><video id="vidCovered" src="clip2.mp4"></video><div id="cover"></div></div>
<video id="vidBlob"></video>
<script>
  var b = new Blob([new Uint8Array([1,2,3])], {type:'video/mp4'});
  document.getElementById('vidBlob').src = URL.createObjectURL(b);
</script>
</body></html>`;

const PAGES = {
  '/fixture.html': ['text/html; charset=utf-8', FIXTURE],
  '/thumb.png': ['image/png', THUMB_PNG],
  '/big.png': ['image/png', 'BIG-PNG'],
  '/orig.png': ['image/png', ORIGINAL_PNG],
  '/clip.mp4': ['video/mp4', ORIGINAL_VIDEO],
  '/clip2.mp4': ['video/mp4', ORIGINAL_VIDEO_2],
  '/hls/index.m3u8': ['application/vnd.apple.mpegurl', HLS_PLAYLIST],
  '/hls/seg1.ts': ['video/mp2t', 'HLS-SEG-1\n'],
  '/hls/seg2.ts': ['video/mp2t', 'HLS-SEG-2\n'],
  '/hls/seg3.ts': ['video/mp2t', 'HLS-SEG-3\n'],
  '/hls/encrypted.m3u8': ['application/vnd.apple.mpegurl', HLS_ENCRYPTED],
  '/hls/aes.m3u8': ['application/vnd.apple.mpegurl', HLS_AES],
  '/hls/aes.key': ['application/octet-stream', AES_KEY],
  '/hls/aes1.ts': ['video/mp2t', AES_CIPHERS[0]],
  '/hls/aes2.ts': ['video/mp2t', AES_CIPHERS[1]],
  '/hls/aes3.ts': ['video/mp2t', AES_CIPHERS[2]],
  '/hls/images.m3u8': ['application/vnd.apple.mpegurl', HLS_IMAGES],
  '/hls/frame001.jpg': ['image/jpeg', 'IMAGE-FRAME-1'],
  '/hls/frame002.jpg': ['image/jpeg', 'IMAGE-FRAME-2'],
  // 伪装成图片的 TS 分片：扩展名 .jpg + Content-Type image/jpeg，字节却是 TS。
  '/hls/disguised.m3u8': ['application/vnd.apple.mpegurl', HLS_DISGUISED],
  '/hls/g0.jpg': ['image/jpeg', tsDisguised('DISG-SEG-1\n')],
  '/hls/g1.jpg': ['image/jpeg', tsDisguised('DISG-SEG-2\n')],
  '/hls/enc1.ts': ['video/mp2t', 'ENCRYPTED-SEG\n'],
  '/dash/init.mp4': ['video/mp4', 'DASH-SEG-0\n'],
  '/dash/seg-1.m4s': ['video/iso.segment', 'DASH-SEG-1\n'],
  '/dash/seg-2.m4s': ['video/iso.segment', 'DASH-SEG-2\n'],
};

const server = createServer((req, res) => {
  const path = String(req.url || '').split('?')[0];
  // 停滞看门狗用例：永远不返回任何字节（也不结束响应），让整片拷贝在 STALL_MS 内主动中止
  if (path === '/hls/hang.m3u8') return; // 故意不调用 res.end，保持连接挂起
  // 签名轮换用例：只有页面「后来」重新请求的新 token 有效，旧 token 一律 403。
  // 用来验证点击时重放，而不是拿播放那一刻记下的旧地址硬下。
  if (path.startsWith('/rotate/')) {
    const token = new URL(req.url, 'http://127.0.0.1').searchParams.get('token');
    if (token !== 'new') {
      res.writeHead(403);
      res.end('expired-token');
      return;
    }
    const n = /seg-(\d+)\.ts$/.exec(path)?.[1] || '0';
    const body = Buffer.from(`ROTATE-SEG-${n}\n`);
    res.writeHead(200, {
      'Content-Type': 'video/mp2t',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    res.end(body);
    return;
  }
  // 播放期缓存 P4：token=expired 一律 403（模拟签名彻底过期），其它 token
  // 正常返回分片字节，供「播放时镜像」阶段把内容留在本机。
  if (path.startsWith('/cache/')) {
    const token = new URL(req.url, 'http://127.0.0.1').searchParams.get('token');
    if (token === 'expired') {
      res.writeHead(403);
      res.end('expired-token');
      return;
    }
    const n = /seg-(\d+)\.ts$/.exec(path)?.[1] || '0';
    const body = Buffer.from(`CACHE-SEG-${n}\n`);
    res.writeHead(200, {
      'Content-Type': 'video/mp2t',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    res.end(body);
    return;
  }
  const entry = PAGES[path];
  if (!entry) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const body = Buffer.isBuffer(entry[1]) ? entry[1] : Buffer.from(entry[1], 'utf8');
  res.writeHead(200, {
    'Content-Type': entry[0],
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Accept-Ranges': 'none',
  });
  res.end(body);
});

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  const outDir = join(ROOT, '.tmp', 'grabber-e2e', String(Date.now()));
  mkdirSync(outDir, { recursive: true });

  let electronBin;
  try {
    const mod = await import('electron');
    electronBin = mod.default ?? mod;
  } catch {
    electronBin = null;
  }
  if (!electronBin || typeof electronBin !== 'string' || !existsSync(electronBin)) {
    console.error('[grabber-e2e] 找不到 Electron 可执行文件，请先安装依赖');
    server.close();
    process.exit(1);
  }

  const env = {
    ...process.env,
    OMNIBOX_SELFTEST: '1',
    OMNIBOX_HEADLESS: '1',
    OMNIBOX_NO_ENGINE: '1',
    OMNIBOX_SELFTEST_URL: `http://127.0.0.1:${port}/fixture.html`,
    OMNIBOX_GRABBER_E2E: '1',
    OMNIBOX_GRABBER_E2E_DIR: outDir,
    OMNIBOX_GRABBER_E2E_PNG: ORIGINAL_PNG,
    OMNIBOX_GRABBER_E2E_VIDEO: ORIGINAL_VIDEO,
    OMNIBOX_GRABBER_E2E_VIDEO_2: ORIGINAL_VIDEO_2,
    OMNIBOX_GRABBER_E2E_HLS: HLS_MERGED,
    OMNIBOX_GRABBER_E2E_GROUP: GROUP_MERGED,
    OMNIBOX_GRABBER_E2E_AES: AES_MERGED,
    OMNIBOX_GRABBER_E2E_ROTATE: ROTATE_MERGED,
    OMNIBOX_GRABBER_E2E_CACHE: CACHE_MERGED,
    // 伪装成 .jpg 的 TS 分片：期望内容是二进制，用 base64 传给主进程做字节比对。
    OMNIBOX_GRABBER_E2E_DISGUISED: DISGUISED_MERGED.toString('base64'),
    // 播放期缓存用本次运行的独立目录，避免上一轮 E2E 残留造成假阳性
    OMNIBOX_CACHE_DIR: join(outDir, 'cache'),
    // 固定走纯字节拼接路径，让落盘内容可逐字节预测；ffmpeg 命令由纯函数自检覆盖
    OMNIBOX_GRABBER_NO_FFMPEG: '1',
    // 把内存拼接阈值降到 2，让 3 片 fixture 也走「长视频磁盘分段」路径，
    // 用逐字节内容比对验证大分片链路（真实场景是 1098 片）
    OMNIBOX_STREAM_INLINE_MAX: '2',
    // 停滞看门狗用例：把「无字节返回就中止」的窗口缩到 6 秒，让挂起任务快速失败
    OMNIBOX_STREAM_STALL_MS: '6000',
  };
  delete env.ELECTRON_RUN_AS_NODE;

  console.log(`[grabber-e2e] fixture: http://127.0.0.1:${port}/fixture.html`);
  console.log(`[grabber-e2e] 保存目录: ${outDir}`);
  const child = spawn(electronBin, [join(ROOT, 'electron', 'main.mjs')], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });
  child.on('error', (err) => {
    console.error('[grabber-e2e] 启动失败：', err.message);
    server.close();
    process.exit(1);
  });
  child.on('exit', (code) => {
    server.close();
    process.exit(code ?? 0);
  });
});
