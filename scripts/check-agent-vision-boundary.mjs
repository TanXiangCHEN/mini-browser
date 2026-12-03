/**
 * P2 · 视觉兜底边界探针（驱动方）
 *
 * 用法：
 *   node scripts/check-agent-vision-boundary.mjs --scenario=scroll
 *   node scripts/check-agent-vision-boundary.mjs --scenario=iframe-same
 *   node scripts/check-agent-vision-boundary.mjs --scenario=iframe-cross
 *   node scripts/check-agent-vision-boundary.mjs --scenario=live
 *   ... --pick=520,300   # 追加模型给出的图像坐标
 *
 * 截图按场景留档：release/agent-vision-evidence/<scenario>.png
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'agent-vision-boundary-child.mjs');
const OUT = join(ROOT, 'release', 'agent-vision-evidence');
const scenarioArg = process.argv.find((a) => a.startsWith('--scenario='));
const SCENARIO = scenarioArg ? scenarioArg.slice(11) : 'scroll';
const pickArg = process.argv.find((a) => a.startsWith('--pick='));
const PICK = pickArg ? pickArg.slice(7) : '';
const KEEP = process.argv.includes('--keep');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[boundary] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const valid = ['scroll', 'iframe-same', 'iframe-cross', 'live', 'overlay', 'reflow'];
  if (!valid.includes(SCENARIO)) {
    console.error('[boundary] 未知场景 ' + SCENARIO + '，可选：' + valid.join(', '));
    process.exit(1);
  }
  mkdirSync(OUT, { recursive: true });
  const ud = mkdtempSync(join(tmpdir(), 'boundary-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  env.AX_V_UD = ud;
  env.AX_V_SCENARIO = SCENARIO;
  env.AX_V_PICK = PICK;

  console.log('[boundary] 场景 ' + SCENARIO + (PICK ? ' · 模型选点 ' + PICK : ' · 真值坐标'));
  const r = spawnSync(ELECTRON, [CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 120000,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  console.error(
    '[boundary] 子进程 rc=' +
      r.status +
      ' signal=' +
      r.signal +
      ' error=' +
      (r.error?.message || '-'),
  );

  const file = join(ud, 'boundary-evidence.json');
  if (!existsSync(file)) {
    console.error('FAIL 未生成证据文件');
    process.exit(1);
  }
  const ev = JSON.parse(readFileSync(file, 'utf8'));
  if (ev.geometry) {
    copyFileSync(join(ud, 'annotated.png'), join(OUT, SCENARIO + '.png'));
    console.log('[boundary] 标注图：' + join(OUT, SCENARIO + '.png'));
    console.log('[boundary] 几何：' + JSON.stringify(ev.geometry));
  }
  if (ev.pick) console.log('[boundary] 选点：' + JSON.stringify(ev.pick));
  if (ev.adversarial) console.log('[boundary] 对抗结果：' + JSON.stringify(ev.adversarial));
  if (ev.click) console.log('[boundary] 回读：' + JSON.stringify(ev.click).slice(0, 200));
  if (ev.error) console.error('[boundary] 子进程错误：' + ev.error);
  for (const [k, v] of Object.entries(ev.checks || {})) console.log('[boundary] ' + k + ' = ' + v);

  copyFileSync(file, join(OUT, SCENARIO + '-evidence.json'));
  if (KEEP) console.log('[boundary] 临时目录保留：' + ud);
  else {
    try {
      rmSync(ud, { recursive: true, force: true });
    } catch {
      /* Windows 句柄可能延迟释放 */
    }
  }

  const ok = r.status === 0 && Object.values(ev.checks || {}).every((v) => v === true);
  console.log(ok ? 'PASS 边界场景 ' + SCENARIO : 'FAIL 边界场景 ' + SCENARIO);
  process.exit(ok ? 0 : 1);
}

main();
