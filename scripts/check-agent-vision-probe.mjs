/**
 * P2 · 视觉兜底真机探针（驱动方）
 *
 * 用法：
 *   node scripts/check-agent-vision-probe.mjs              # 真值坐标校验通道 + 产出标注图
 *   node scripts/check-agent-vision-probe.mjs --pick=420,412 # 用模型给出的图像坐标点击
 *
 * 标注图固定留在 release/agent-vision-evidence/annotated.png，便于人工/视觉模型查看。
 * 刻意不进 verify:all:fast：需要真实 GUI 与合成器。
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'agent-vision-probe-child.mjs');
const OUT = join(ROOT, 'release', 'agent-vision-evidence');
const PICK = (process.argv.find((a) => a.startsWith('--pick=')) || '').slice(7);
const KEEP = process.argv.includes('--keep');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[vision-probe] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  mkdirSync(OUT, { recursive: true });
  const ud = mkdtempSync(join(tmpdir(), 'vision-probe-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  env.AX_V_ROOT = ROOT;
  env.AX_V_UD = ud;
  env.AX_V_PICK = PICK;

  console.log(
    '[vision-probe] 启动真实 Electron 视觉探针' + (PICK ? '（模型选点 ' + PICK + '）' : ''),
  );
  const r = spawnSync(ELECTRON, [CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 90000,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  console.error(
    '[vision-probe] 子进程 rc=' +
      r.status +
      ' signal=' +
      r.signal +
      ' error=' +
      (r.error?.message || '-'),
  );

  const file = join(ud, 'vision-evidence.json');
  if (!existsSync(file)) {
    console.error('FAIL 未生成证据文件');
    process.exit(1);
  }
  const ev = JSON.parse(readFileSync(file, 'utf8'));
  if (ev.geometry) {
    copyFileSync(join(ud, 'annotated.png'), join(OUT, 'annotated.png'));
    console.log('[vision-probe] 标注图：' + join(OUT, 'annotated.png'));
    console.log('[vision-probe] 几何：' + JSON.stringify(ev.geometry));
  }
  if (ev.pick) console.log('[vision-probe] 选点：' + JSON.stringify(ev.pick));
  if (ev.error) console.error('[vision-probe] 子进程错误：' + ev.error);
  for (const [k, v] of Object.entries(ev.checks || {})) {
    console.log('[vision-probe] ' + k + ' = ' + v);
  }

  copyFileSync(file, join(OUT, 'vision-evidence.json'));
  if (KEEP) console.log('[vision-probe] 临时目录保留：' + ud);
  else {
    try {
      rmSync(ud, { recursive: true, force: true });
    } catch {
      /* Windows 句柄可能延迟释放 */
    }
  }

  const ok = r.status === 0 && Object.values(ev.checks || {}).every((v) => v === true);
  console.log(ok ? 'PASS P2 真机视觉探针' : 'FAIL P2 真机视觉探针');
  process.exit(ok ? 0 : 1);
}

main();
