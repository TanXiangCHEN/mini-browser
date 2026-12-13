#!/usr/bin/env node
/**
 * 云更新源真机探针（驱动方）
 *   node scripts/cloud-client-check.mjs [目标URL]
 *     node scripts/cloud-client-check.mjs                          # 阿里云真实源
 *     node scripts/cloud-client-check.mjs http://127.0.0.1:8443/latest.json
 *
 * 口径：Electron 真机调用真实 update-center 的 checkUpdate（隔离 userData 清空态），
 *       只验证「读远程清单 + 解析 installerUrl + 判定新版本」，不执行 update:apply。
 * 证据：release/cloud-client-evidence.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'cloud-client-check-child.mjs');
const OUT = join(ROOT, 'release', 'cloud-client-evidence.json');
const REMOTE = process.argv[2] || 'http://101.201.211.182:8443/latest.json';

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[cloud-client] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const ud = join(tmpdir(), 'cloud-client-check-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, CC_UD: ud, CC_URL: REMOTE };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  console.log('[cloud-client] 隔离 userData（清空态）：' + ud);
  console.log('[cloud-client] 更新源：' + REMOTE);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');

  const evPath = join(ud, 'cloud-client-evidence.json');
  if (!existsSync(evPath)) {
    console.error('[cloud-client] 未产出证据 JSON（退出码 ' + r.status + '）');
    process.exit(1);
  }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(join(ROOT, 'release'), { recursive: true });
  writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  console.log('[cloud-client] 证据：' + OUT);
  console.log('[cloud-client] 结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL'));
  process.exitCode = evidence.allPass ? 0 : 1;
}

main();
