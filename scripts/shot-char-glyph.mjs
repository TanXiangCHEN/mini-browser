#!/usr/bin/env node
/** GS2 逐字字形描边截图（驱动方）。用法：node scripts/shot-char-glyph.mjs [app-root] */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'shot-char-glyph-child.mjs');
const OUT = join(ROOT, 'release', 'search-guide-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('找不到 Electron'); process.exit(1); }
  const ud = join(tmpdir(), 'shot-char-glyph-' + Date.now());
  mkdirSync(ud, { recursive: true });
  mkdirSync(OUT, { recursive: true });
  const env = { ...process.env, GS_ROOT: APP_ROOT, GS_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], { cwd: ROOT, env, encoding: 'utf8', timeout: 120000 });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  if (r.status !== 0) process.exit(r.status || 1);
}
main();
