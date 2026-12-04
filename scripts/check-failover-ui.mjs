#!/usr/bin/env node
/**
 * 阶段1 模型 failover · 真机 UI 闭环验证（驱动方）
 *
 * 不动产品代码、不打包、不装：spawn Electron 子进程加载真实 index.html/app.js/preload
 * + 真实 registerAiChat 全链路。两个 mock SSE 端点在子进程内部起（主档 503 → 备用成功），
 * 经真实 UI/IPC 配双连接、发一条消息，回读切换提示与回复、端点命中与 key 使用。
 *
 * 用法：npm run failover:ui
 * 产物：release/failover-ui-evidence/（截图 + 证据 JSON）
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'failover-ui-child.mjs');
const OUT_DIR = join(ROOT, 'release', 'failover-ui-evidence');
const KEEP = process.argv.includes('--keep');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[failover-ui] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  if (!existsSync(CHILD)) {
    console.error('[failover-ui] 缺少子进程脚本：' + CHILD);
    process.exit(1);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const ud = mkdtempSync(join(tmpdir(), 'failover-ui-'));

  // 宿主可能残留 ELECTRON_RUN_AS_NODE=1，会让 electron.exe 退化成纯 Node。
  const childEnv = { ...process.env, FAILOVER_ROOT: ROOT, FAILOVER_UD: ud };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  let result;
  try {
    // Chromium 网络栈不读 NO_PROXY，显式关代理；mock 在子进程内起，不经跨进程网络
    result = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
      cwd: ROOT,
      env: childEnv,
      encoding: 'utf8',
      timeout: 120000,
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    console.error(
      '[failover-ui] 子进程 rc=' +
        result.status +
        ' signal=' +
        result.signal +
        ' error=' +
        (result.error?.message || '-'),
    );
  } catch (e) {
    console.error('[failover-ui] spawn 异常：' + (e?.message || e));
  }

  const evFile = join(ud, 'failover-ui-evidence.json');
  if (!existsSync(evFile)) {
    console.error('FAIL 未生成证据文件（rc=' + result?.status + '）');
    process.exit(1);
  }
  const ev = JSON.parse(readFileSync(evFile, 'utf8'));
  for (const [k, v] of Object.entries(ev.checks || {}))
    console.log('[failover-ui] ' + k + ' = ' + v);
  console.log('[failover-ui] 主档命中=' + ev.hits?.primary + ' 备用命中=' + ev.hits?.backup);
  console.log('[failover-ui] 主档 authorization=' + (ev.keys?.primary || '(无)'));
  console.log('[failover-ui] 备用 authorization=' + (ev.keys?.backup || '(无)'));

  const checks = ev.checks || {};
  const ok = Object.values(checks).every((v) => v === true) && result?.status === 0;

  // 拷贝证据到 release 目录
  let copied = 0;
  for (const f of readdirSync(ud)) {
    if (f.endsWith('.png') || f.endsWith('.json')) {
      writeFileSync(join(OUT_DIR, f), readFileSync(join(ud, f)));
      copied += 1;
    }
  }
  console.log('[failover-ui] 证据已拷贝 ' + copied + ' 个文件 → ' + OUT_DIR);

  if (KEEP) console.log('[failover-ui] 临时目录保留：' + ud);
  else {
    try {
      rmSync(ud, { recursive: true, force: true });
    } catch {
      /* Windows 句柄可能延迟释放 */
    }
  }

  console.log(
    ok ? 'PASS 阶段1 failover 真机 UI 闭环' : 'FAIL 阶段1 failover 真机 UI 判据未全部满足',
  );
  process.exit(ok ? 0 : 1);
}

main();
