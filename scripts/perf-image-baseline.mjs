#!/usr/bin/env node
/**
 * 图片渲染基线采集（驱动方）
 * 用法：
 *   node scripts/perf-image-baseline.mjs                          # 默认 https://news.qq.com
 *   node scripts/perf-image-baseline.mjs https://www.aliyun.com   # 指定站点
 *   node scripts/perf-image-baseline.mjs <url> <label>            # 指定样本标签（baseline / after）
 *
 * 口径：Electron 真机加载 + 真实 createPerfCollector 采集 images 聚合，
 * 隔离 userData（空缓存冷启动），冷/热两轮对照缓存命中。不碰用户真实数据。
 * 证据：release/image-baseline-<label>-<host>.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'perf-image-baseline-child.mjs');
const URL_TARGET = process.argv[2] || 'https://news.qq.com';
const LABEL = process.argv[3] || 'baseline';

function safeHost(url) {
  try {
    return new URL(url).host.replace(/[^\w.-]/g, '_');
  } catch {
    return 'site';
  }
}

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[img-base] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const ud = join(tmpdir(), 'img-base-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = {
    ...process.env,
    IMG_URL: URL_TARGET,
    IMG_UD: ud,
    IMG_LABEL: LABEL,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  console.log('[img-base] 隔离 userData（空缓存冷启动）：' + ud);
  console.log('[img-base] 目标：' + URL_TARGET + ' · 标签：' + LABEL);
  const r = spawnSync(ELECTRON, [CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 150000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');

  const evPath = join(ud, 'image-baseline-evidence.json');
  if (!existsSync(evPath)) {
    console.error('[img-base] 未产出证据 JSON（退出码 ' + r.status + '）');
    process.exit(1);
  }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(join(ROOT, 'release'), { recursive: true });
  const out = join(ROOT, 'release', `image-baseline-${LABEL}-${safeHost(URL_TARGET)}.json`);
  writeFileSync(out, JSON.stringify({ ...evidence, driver: { exitCode: r.status, url: URL_TARGET, label: LABEL } }, null, 2));
  console.log('[img-base] 证据：' + out);
  console.log('[img-base] 结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL'));
  process.exitCode = evidence.allPass && r.status === 0 ? 0 : 1;
}

main();
