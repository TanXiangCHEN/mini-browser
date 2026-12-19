/**
 * D-06 · GUI 级确认点与急停实录（驱动方）
 *
 * 默认驱动**真实 UI**（index.html + app.js + preload.cjs + 真实桌面 IPC）；
 * 传 `--mock-panel` 时退回复刻面板，用于对比或排障。
 *
 * 产物（release/d06-gui-evidence/）：
 *   d06-real-evidence.json   真实 UI 的点击与判据
 *   d06-gui-halt.mp4         逐帧截图拼成的短视频（H.264，偶数尺寸）
 *   shot-*.png               逐帧截图
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const USE_MOCK = process.argv.includes('--mock-panel');
const CHILD = join(ROOT, 'scripts', USE_MOCK ? 'd06-gui-child.mjs' : 'd06-gui-real-child.mjs');
const EVIDENCE_NAME = USE_MOCK ? 'd06-evidence.json' : 'd06-real-evidence.json';
const OUT_DIR = join(ROOT, 'release', 'd06-gui-evidence');
const KEEP = process.argv.includes('--keep');

function composeVideo(frames, outFile) {
  if (frames.length < 3) return '';
  const listFile = join(OUT_DIR, 'frames.txt');
  writeFileSync(
    listFile,
    frames.map((f) => "file '" + f.replace(/\\/g, '/') + "'\nduration 1.4").join('\n') + '\n',
    'utf8',
  );
  const vr = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listFile,
      '-vsync',
      'vfr',
      // H.264 要求宽高均为偶数；DPI 200% 下 capturePage 会得到 3095x1858 这类奇数宽，
      // 直接编码报 "width not divisible by 2"。统一缩放到固定偶数画布。
      '-vf',
      'scale=1920:1152:force_original_aspect_ratio=decrease,pad=1920:1152:(ow-iw)/2:(oh-ih)/2',
      '-pix_fmt',
      'yuv420p',
      outFile,
    ],
    { encoding: 'utf8', timeout: 120000 },
  );
  return vr.status === 0 && existsSync(outFile) ? outFile : '';
}

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[d06] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  if (!existsSync(CHILD)) {
    console.error('[d06] 缺少子进程脚本：' + CHILD);
    process.exit(1);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const ud = mkdtempSync(join(tmpdir(), 'd06-'));

  console.log(
    '[d06] 驱动：' + (USE_MOCK ? '复刻面板' : '真实 UI（index.html + preload + 真实 IPC）'),
  );
  const childEnv = { ...process.env, D06_ROOT: ROOT, D06_UD: ud };
  // electron.exe 若继承 ELECTRON_RUN_AS_NODE=1 会退化成 Node，preload 与 BrowserWindow 都不可用。
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(ELECTRON, [CHILD], {
    cwd: ROOT,
    env: childEnv,
    encoding: 'utf8',
    timeout: 90000,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  console.error(
    '[d06] 子进程 rc=' + r.status + ' signal=' + r.signal + ' error=' + (r.error?.message || '-'),
  );

  const evFile = join(ud, EVIDENCE_NAME);
  if (!existsSync(evFile)) {
    console.error('FAIL 未生成证据文件（rc=' + r.status + '）');
    process.exit(1);
  }
  const ev = JSON.parse(readFileSync(evFile, 'utf8'));
  const c = ev.checks;
  for (const [k, v] of Object.entries(c)) console.log('[d06] ' + k + ' = ' + v);
  if (typeof ev.stopTookMs === 'number') console.log('[d06] 急停耗时 ' + ev.stopTookMs + ' ms');
  if (ev.inFlightBeforeStop) console.log('[d06] 急停前在途：' + ev.inFlightBeforeStop);

  for (const s of ev.shots || []) {
    const src = join(ud, s.file);
    if (existsSync(src)) writeFileSync(join(OUT_DIR, s.file), readFileSync(src));
  }
  writeFileSync(join(OUT_DIR, EVIDENCE_NAME), JSON.stringify(ev, null, 2), 'utf8');

  const frames = (ev.shots || []).map((s) => join(OUT_DIR, s.file)).filter((f) => existsSync(f));
  const video = composeVideo(frames, join(OUT_DIR, 'd06-gui-halt.mp4'));
  if (video) console.log('[d06] 视频：' + video);
  else console.log('[d06] 视频未生成（截图已保留在 ' + OUT_DIR + '）');

  if (KEEP) console.log('[d06] 临时目录保留：' + ud);
  else {
    try {
      rmSync(ud, { recursive: true, force: true });
    } catch {
      /* Windows 句柄可能延迟释放 */
    }
  }

  const ok = Object.values(c).every((v) => v === true) && frames.length >= 3;
  console.log(ok ? 'PASS D-06 GUI 确认点与急停实录' : 'FAIL D-06 判据未全部满足');
  process.exit(ok ? 0 : 1);
}

main();
