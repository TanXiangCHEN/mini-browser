#!/usr/bin/env node
/**
 * 多轮导航采样：一次 headless 实例里连续 reload 固定页面 N 次，产出 N 条样本。
 *
 * 用法：
 *   npm run perf:sample -- --label baseline --n 20 --url https://example.com
 *   npm run perf:sample -- --label after     --n 20 --url https://example.com
 *   npm run perf:baseline -- --labels baseline,after
 *
 * 设计：会话与样本目录都隔离，不写用户真实历史；同一 URL、同一轮数、同一场景
 * 才有可比性。判定权交给 perf-baseline 的 2σ 噪声带，本脚本不宣称任何收益。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

function defaultDir() {
  if (process.env.OMNIBOX_PERF_DIR) return process.env.OMNIBOX_PERF_DIR;
  if (process.platform === 'win32') {
    return join(
      process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
      'omnibox-queryparser',
      'perf',
    );
  }
  return join(homedir(), '.config', 'omnibox-queryparser', 'perf');
}

const n = Math.max(1, Math.min(100, Number(arg('--n', '20')) || 20));
const label = arg('--label', 'run');
const url = arg('--url', 'https://example.com');
const dir = arg('--dir', defaultDir());

// OMNIBOX_PERF_EXE 可指向已安装版本的 exe，用于给装上去的那份采真实样本。
// 已装 exe 自带 main，不能再传源码 main.mjs，否则会重复加载成两个 app。
const installedExe = process.env.OMNIBOX_PERF_EXE || '';
const appArgs = installedExe ? [] : [join(ROOT, 'electron', 'main.mjs')];
let electronBin = installedExe;
if (!electronBin) {
  try {
    electronBin = (await import('electron')).default;
  } catch {
    /* 找不到 electron */
  }
}
if (!electronBin || !existsSync(electronBin)) {
  console.error('[perf-sample] 找不到 Electron 可执行文件');
  process.exit(1);
}
mkdirSync(dir, { recursive: true });

const env = {
  ...process.env,
  OMNIBOX_PERF: '1',
  OMNIBOX_PERF_SAMPLE: '1',
  OMNIBOX_PERF_SAMPLE_N: String(n),
  OMNIBOX_PERF_SAMPLE_URL: url,
  OMNIBOX_PERF_LABEL: label,
  OMNIBOX_PERF_DIR: dir,
  OMNIBOX_HEADLESS: '1',
  OMNIBOX_NO_ENGINE: '1',
};
delete env.ELECTRON_RUN_AS_NODE;

console.log(`[perf-sample] ${n} 轮 · ${url} · 标签 ${label} · 目录 ${dir}`);
const installedCwd = installedExe ? join(dirname(installedExe), 'resources', 'app') : ROOT;
const child = spawn(electronBin, appArgs, {
  cwd: existsSync(installedCwd) ? installedCwd : ROOT,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let out = '';
child.stdout.on('data', (b) => {
  out += b.toString();
});
child.stderr.on('data', (b) => {
  out += b.toString();
});
const killer = setTimeout(() => {
  try {
    child.kill();
  } catch {
    /* ignore */
  }
}, 300000);
const status = await new Promise((r) => {
  child.on('error', () => r(-1));
  child.on('exit', (code) => r(code));
});
clearTimeout(killer);
for (const line of out.split(/\r?\n/).filter((l) => l.includes('[perf-sample]'))) {
  console.log('  | ' + line.trim());
}
if (status !== 0) {
  console.error(`[perf-sample] 采样失败 · exit=${status}`);
  console.error(out.trim().split(/\r?\n/).slice(-20).join('\n'));
  process.exit(1);
}

const summary = spawnSync(
  process.execPath,
  [join(ROOT, 'scripts', 'perf-baseline.mjs'), '--dir', dir, '--label', label],
  {
    cwd: ROOT,
    encoding: 'utf8',
  },
);
console.log(summary.stdout || '');
if (summary.stderr) console.error(summary.stderr);
console.log('[perf-sample] 完成。改动后请用同一 --n / --url 再采一组，然后 --labels 对照。');
