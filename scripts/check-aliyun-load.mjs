#!/usr/bin/env node
/**
 * 阿里云首页加载真机探针（驱动方）
 * 用法：node scripts/check-aliyun-load.mjs [目标URL]
 *   node scripts/check-aliyun-load.mjs                          # https://www.aliyun.com
 *   node scripts/check-aliyun-load.mjs https://<域名>:8443/...  # 也可测自建服务
 *
 * 口径：Electron 真机加载回读，隔离 userData（清空态），不碰用户真实浏览器数据。
 * 证据：release/aliyun-load-evidence.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'check-aliyun-load-child.mjs');
const OUT = join(ROOT, 'release', 'aliyun-load-evidence.json');
const URL_TARGET = process.argv[2] || 'https://www.aliyun.com';

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[aliyun-probe] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const ud = join(tmpdir(), 'aliyun-probe-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, ALIYUN_UD: ud, ALIYUN_URL: URL_TARGET };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  console.log('[aliyun-probe] 隔离 userData（清空态）：' + ud);
  console.log('[aliyun-probe] 目标：' + URL_TARGET);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');

  const evPath = join(ud, 'aliyun-evidence.json');
  if (!existsSync(evPath)) {
    console.error('[aliyun-probe] 未产出证据 JSON（退出码 ' + r.status + '）');
    process.exit(1);
  }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(join(ROOT, 'release'), { recursive: true });
  writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  console.log('[aliyun-probe] 证据：' + OUT);
  console.log('[aliyun-probe] 结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL'));
  process.exitCode = evidence.allPass ? 0 : 1;
}

main();
