import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isWithinDir, isIncompleteState } from '../electron/download-cleanup.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXE = process.env.OMNIBOX_DOWNLOAD_CLEANUP_EXE || '';

let pass = 0,
  fail = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}${extra ? ' · ' + extra : ''}`);
  } else {
    fail += 1;
    fails.push(name);
    console.log(`  FAIL ${name}${extra ? ' · ' + extra : ''}`);
  }
}

// ---- 快速自检：路径护栏 + 状态判定（纯函数，不启动浏览器） ----
function quickChecks() {
  console.log('[quick] 下载清理纯函数自检');
  const dl = 'C:\\Users\\x\\Downloads';
  const cop = join(dl, 'MiniBrowser-Copies');
  check('isWithinDir：子路径命中', isWithinDir(join(dl, 'a.mp4'), dl));
  check('isWithinDir：目录本身命中', isWithinDir(dl, dl));
  check('isWithinDir：资源拷贝子目录命中', isWithinDir(join(cop, 'v.mp4'), cop));
  check('isWithinDir：兄弟目录不命中', !isWithinDir('C:\\Users\\x\\Desktop\\a.mp4', dl));
  check('isWithinDir：上级目录不命中', !isWithinDir(join(dl, '..', 'secret'), dl));
  check('isWithinDir：空参数安全', !isWithinDir('', dl) && !isWithinDir(dl, ''));
  check('isIncompleteState：completed 否', isIncompleteState('completed') === false);
  check(
    'isIncompleteState：其余皆未完成',
    ['cancelled', 'paused', 'failed', 'interrupted', 'progressing', 'unknown'].every(
      (s) => isIncompleteState(s) === true,
    ),
  );
}

// ---- 真 Chromium 端到端 ----
async function runE2E() {
  console.log('[e2e] 真实 Chromium 端到端');
  let electronBin = null;
  try {
    electronBin = (await import('electron')).default;
  } catch {
    /* 找不到 electron */
  }
  const useExe = EXE && existsSync(EXE);
  if (!useExe && !electronBin) {
    console.log('  FAIL 找不到 Electron 可执行文件');
    fail += 1;
    fails.push('Electron 可执行文件');
    return;
  }
  // ELECTRON_RUN_AS_NODE / NODE_OPTIONS 会让 electron.exe 退化成普通 node 去解析 main，
  // 表现为「electron does not provide an export named 'app'」；启动 Electron 运行时必须剥离。
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  env.OMNIBOX_DOWNLOAD_CLEANUP_E2E = '1';
  env.OMNIBOX_HEADLESS = '1';
  env.OMNIBOX_NO_ENGINE = '1';
  const child = spawn(
    useExe ? EXE : electronBin,
    useExe ? [] : [join(ROOT, 'electron', 'main.mjs')],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  let out = '';
  child.stdout.on('data', (d) => {
    out += d.toString();
  });
  child.stderr.on('data', (d) => {
    out += d.toString();
  });
  await new Promise((res) => child.on('close', res));
  const ok = /\[download-cleanup-e2e\] 结论：PASS/.test(out);
  if (ok) {
    pass += 1;
    console.log('  ok  真浏览器：删目录内残留 / 护栏拦外部 / 保护 completed');
  } else {
    fail += 1;
    fails.push('真实浏览器端到端');
    console.log('  FAIL 真实浏览器端到端');
    console.log('  ── child 完整输出（最后 40 行）──');
    console.log(out.trim().split(/\r?\n/).slice(-40).join('\n').replace(/^/gm, '  | '));
  }
}

(async () => {
  console.log('=== 下载清理自检 ===');
  quickChecks();
  if (process.argv.includes('--e2e-only') || process.argv.includes('--all')) {
    await runE2E();
  }
  console.log(`\n结论：${fail === 0 ? 'PASS' : 'FAIL'}（快速 ${pass} 项，未通过 ${fail} 项）`);
  if (fails.length) console.log('未通过：' + fails.join('、'));
  process.exit(fail ? 1 : 0);
})();
