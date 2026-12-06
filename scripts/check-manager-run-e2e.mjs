/**
 * AI 项目群 · M6 完整 run 真机验收（驱动方）
 *
 * 启动真实 Electron 子进程跑 scripts/manager-run-e2e-child.mjs：
 * 真实 key + 真实模型 + 真实 roundtable 内核，跑「规划→派单→回报→审核→回炉→
 * 到点总结落盘+群汇报」完整闭环。倒计时用假 clock 加速，不真的等窗口。
 *
 * 用法：npm run manager:run:e2e [-- --keep]
 * 刻意不进 verify:all:fast：需要真实网络 + 真实 key，烧 token 且非确定性。
 *
 * 安全：真实配置只读；证据写临时目录可清理；apiKey 不出现在 stdout（子进程自检）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'manager-run-e2e-child.mjs');
const KEEP = process.argv.includes('--keep');
const CONFIG_DIR =
  process.env.MANAGER_RUN_CONFIG_DIR ||
  join(homedir(), 'AppData', 'Roaming', 'omnibox-queryparser', 'aichat');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[manager-run] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  if (!existsSync(join(CONFIG_DIR, 'config.json'))) {
    console.error('[manager-run] 找不到真实 aichat 配置：' + CONFIG_DIR);
    process.exit(1);
  }

  const ud = mkdtempSync(join(tmpdir(), 'manager-run-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.NODE_EXTRA_CA_CERTS;
  env.MANAGER_RUN_E2E_ROOT = ROOT;
  env.MANAGER_RUN_E2E_CONFIG_DIR = CONFIG_DIR;
  env.MANAGER_RUN_E2E_UD = ud;

  console.log('[manager-run] 启动真实 Electron 完整 run 验收（只读真实配置，假 clock 加速）…');
  const r = spawnSync(ELECTRON, [CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 300000,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  console.error(
    '[manager-run] 子进程 rc=' +
      r.status +
      ' signal=' +
      (r.signal || '-') +
      ' error=' +
      (r.error?.message || '-'),
  );

  const file = join(ud, 'manager-run-evidence.json');
  let ev;
  try {
    ev = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    console.error('FAIL 未生成证据文件');
    if (!KEEP) {
      try {
        rmSync(ud, { recursive: true, force: true });
      } catch {}
    }
    process.exit(1);
  }

  console.log('[manager-run] 连接链：' + ev.chainLength + ' 档');
  for (const c of ev.chainMeta || [])
    console.log(
      '[manager-run]   ' + c.id + ' @ ' + c.host + ' model=' + c.model + ' hasKey=' + c.hasKey,
    );
  console.log('[manager-run] meta = ' + JSON.stringify(ev.meta));
  if (ev.error) console.error('[manager-run] 子进程错误：' + ev.error);

  const required = [
    'chainReady',
    'planned',
    'reviewed',
    'runDone',
    'reportWritten',
    'announced',
    'noKeyLeak',
  ];
  let pass = 0;
  for (const k of required) {
    const ok = ev.checks?.[k] === true;
    console.log((ok ? '  ok  ' : '  FAIL  ') + k);
    if (ok) pass += 1;
  }
  const ok = pass === required.length;
  console.log(
    ok ? 'PASS M6 完整 run 真机验收' : `FAIL M6 完整 run 真机验收（${pass}/${required.length}）`,
  );
  if (KEEP) console.log('[manager-run] 临时目录保留：' + ud);
  else {
    try {
      rmSync(ud, { recursive: true, force: true });
    } catch {}
  }
  process.exit(ok ? 0 : 1);
}

main();
