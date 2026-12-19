#!/usr/bin/env node
/**
 * 宣传站 0.1.195 真机补拍（驱动方）
 * 用法：node scripts/shot-site-v195.mjs [镜头id,镜头id...]
 * 口径：Electron 加载 0.1.195 渲染层 + 样例 IPC 数据，capturePage 取真实合成帧；
 *       原始 PNG → .screenshots/site-v195/；JPEG(q82) → site/assets/shots/v195/。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'shot-site-v195-child.mjs');
const RAW = join(ROOT, '.screenshots', 'site-v195');
const JPG = join(ROOT, 'site', 'assets', 'shots', 'v195');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[v195-shot] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  if (!existsSync(join(ROOT, 'index.html'))) {
    console.error('[v195-shot] 找不到 index.html');
    process.exit(1);
  }
  mkdirSync(RAW, { recursive: true });
  mkdirSync(JPG, { recursive: true });
  const ud = join(tmpdir(), 'v195-shot-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = {
    ...process.env,
    V195_ROOT: ROOT,
    V195_RAW: RAW,
    V195_JPG: JPG,
    V195_ONLY: (process.argv[2] || '').trim(),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[v195-shot] 加载 0.1.195 渲染层：' + ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', '--user-data-dir=' + ud, CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 180000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  if (r.status !== 0) {
    console.error('[v195-shot] 子进程退出码 ' + r.status);
    process.exit(r.status || 1);
  }
}
main();
