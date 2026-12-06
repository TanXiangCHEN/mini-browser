/**
 * AI 项目群 · 真机模型效果验证（驱动方）
 *
 * 启动真实 Electron 子进程跑 scripts/manager-model-e2e-child.mjs，
 * 用真实 userData/aichat 配置与 DPAPI vault 调真实模型，读证据输出判据。
 *
 * 用法：npm run manager:model:e2e [-- --keep]
 * 刻意不进 verify:all:fast：需要真实网络 + 真实 key，会消耗 token，且非确定性。
 *
 * 安全：配置目录只读（绝不删除/写入），证据写到临时目录并可清理；
 *       apiKey 不出现在驱动 stdout（子进程已自检）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'manager-model-e2e-child.mjs');
const KEEP = process.argv.includes('--keep');
// 真实 aichat 配置目录（只读）。允许环境变量覆盖以便换机器/隔离测试。
const CONFIG_DIR =
  process.env.MANAGER_MODEL_CONFIG_DIR ||
  join(homedir(), 'AppData', 'Roaming', 'omnibox-queryparser', 'aichat');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[manager-model] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  if (!existsSync(join(CONFIG_DIR, 'config.json'))) {
    console.error('[manager-model] 找不到真实 aichat 配置：' + CONFIG_DIR);
    process.exit(1);
  }

  const ud = mkdtempSync(join(tmpdir(), 'manager-model-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.NODE_EXTRA_CA_CERTS;
  env.MANAGER_MODEL_E2E_ROOT = ROOT;
  env.MANAGER_MODEL_E2E_CONFIG_DIR = CONFIG_DIR;
  env.MANAGER_MODEL_E2E_UD = ud;

  console.log('[manager-model] 启动真实 Electron 模型验证（只读真实配置）…');
  const r = spawnSync(ELECTRON, [CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 300000,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  console.error(
    '[manager-model] 子进程 rc=' +
      r.status +
      ' signal=' +
      r.signal +
      ' error=' +
      (r.error?.message || '-'),
  );

  const file = join(ud, 'manager-model-evidence.json');
  if (!existsSync(file)) {
    console.error('FAIL 未生成证据文件（可能 key 明文自检失败或配置无法解密）');
    if (!KEEP) {
      try {
        rmSync(ud, { recursive: true, force: true });
      } catch {
        /* Win 句柄延迟 */
      }
    }
    process.exit(1);
  }
  const ev = JSON.parse(readFileSync(file, 'utf8'));

  console.log('[manager-model] 连接链：' + ev.chainLength + ' 档');
  for (const c of ev.chainMeta || []) {
    console.log(
      '[manager-model]   ' +
        (c.isActive ? '* ' : '  ') +
        c.id +
        ' @ ' +
        c.host +
        ' model=' +
        c.model +
        ' hasKey=' +
        c.hasKey,
    );
  }
  if (ev.error) console.error('[manager-model] 子进程错误：' + ev.error);
  if (ev.hello) {
    console.log(
      '[manager-model] 连通：' +
        ev.hello.chars +
        ' 字 / ' +
        ev.hello.ms +
        'ms / tokens=' +
        JSON.stringify(ev.hello.usage),
    );
  }
  if (ev.plan) {
    console.log(
      '[manager-model] planner：' +
        ev.plan.count +
        ' 任务 / ' +
        ev.plan.ms +
        'ms / parser=' +
        ev.plan.parser +
        ' / ' +
        JSON.stringify(ev.plan.titles),
    );
  }
  if (ev.review) {
    console.log(
      '[manager-model] reviewer：verdict=' +
        ev.review.verdict +
        ' / ' +
        ev.review.ms +
        'ms / reasons=' +
        JSON.stringify(ev.review.reasons),
    );
  }
  for (const [k, v] of Object.entries(ev.checks || {})) {
    console.log('[manager-model] CHECK ' + k + ' = ' + v);
  }

  if (KEEP) console.log('[manager-model] 临时目录保留：' + ud);
  else {
    try {
      rmSync(ud, { recursive: true, force: true });
    } catch {
      /* Win 句柄延迟 */
    }
  }

  const ok = r.status === 0 && Object.values(ev.checks || {}).every((v) => v === true);
  console.log(ok ? 'PASS 真机模型效果验证' : 'FAIL 真机模型效果验证');
  process.exit(ok ? 0 : 1);
}

main();
