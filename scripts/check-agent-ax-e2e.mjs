/**
 * P1 · CDP AX 语义快照真机冒烟（驱动方）
 *
 * 启动真实 Electron 子进程跑 scripts/agent-ax-e2e-child.mjs，读取证据并输出判据。
 * 用法：npm run agent:ax:e2e
 * 刻意不进 verify:all:fast：那条链是无 GUI 的纯 Node 门禁，本脚本需要真实 Chromium AX 树。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'agent-ax-e2e-child.mjs');
const KEEP = process.argv.includes('--keep');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[ax-e2e] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const ud = mkdtempSync(join(tmpdir(), 'ax-e2e-'));
  const env = { ...process.env };
  // 宿主若残留这两个变量，electron.exe 会退化成普通 Node，起不来真正的 GUI 进程。
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  env.AX_E2E_ROOT = ROOT;
  env.AX_E2E_UD = ud;

  console.log('[ax-e2e] 启动真实 Electron 冒烟…');
  const r = spawnSync(ELECTRON, [CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 90000,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  console.error(
    '[ax-e2e] 子进程 rc=' +
      r.status +
      ' signal=' +
      r.signal +
      ' error=' +
      (r.error?.message || '-'),
  );

  const file = join(ud, 'ax-e2e-evidence.json');
  if (!existsSync(file)) {
    console.error('FAIL 未生成证据文件');
    process.exit(1);
  }
  const ev = JSON.parse(readFileSync(file, 'utf8'));
  if (ev.debugger) console.log('[ax-e2e] debugger ' + JSON.stringify(ev.debugger));
  if (ev.error) console.error('[ax-e2e] 子进程错误：' + ev.error);
  for (const [k, v] of Object.entries(ev.checks || {})) {
    console.log('[ax-e2e] ' + k + ' = ' + v);
  }

  if (KEEP) console.log('[ax-e2e] 临时目录保留：' + ud);
  else {
    try {
      rmSync(ud, { recursive: true, force: true });
    } catch {
      /* Windows 句柄可能延迟释放 */
    }
  }

  const ok = r.status === 0 && Object.values(ev.checks || {}).every((v) => v === true);
  console.log(ok ? 'PASS P1 真机 CDP AX 冒烟' : 'FAIL P1 真机 CDP AX 冒烟');
  process.exit(ok ? 0 : 1);
}

main();
