/**
 * D-08 · 显示环境矩阵运行器
 *
 * 在当前显示环境下依次跑三项桌面检查，记录环境画像 + 每项结果与耗时，
 * 输出一份结构化证据（JSON）+ 可读摘要，供拼装 D-08 矩阵表。
 *
 *   node scripts/run-display-matrix.mjs --label "125%"
 *
 * 为什么单独抽一个运行器：矩阵要的不是"一次跑通"，而是**同一台机器、
 * 不同环境**下的可比结果。把环境画像和三检查绑在一起记录，才能事后核对
 * "这条结果是哪个环境出的"。
 *
 * 不改显示设置、不改产品代码；只读环境 + 跑检查。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = join(ROOT, 'release', 'd08-display-matrix');
const labelArgIdx = process.argv.indexOf('--label');
const LABEL = labelArgIdx >= 0 ? process.argv[labelArgIdx + 1] : 'current';

const CHECKS = [
  { id: 'desktop:uia', label: 'UIA 协议与安全边界' },
  { id: 'desktop:notepad', label: '记事本闭环（真实窗口）' },
  // explorer:cn 不在 verify-all 里，单独跑
  { id: 'desktop:explorer:cn', label: '资源管理器中文路径闭环' },
];

function runNode(args, timeout = 300000) {
  const r = spawnSync('node', args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return { status: r.status, signal: r.signal, out };
}

/** 读环境画像：优先用 DPI-aware 探针，退回普通探针 */
function environment() {
  const aware = join(ROOT, 'scripts', 'display-probe-dpi.mjs');
  if (existsSync(aware)) {
    const r = runNode([aware, '--json'], 120000);
    if (r.status === 0) {
      try {
        return { source: 'dpi-aware', ...JSON.parse(r.out) };
      } catch {
        /* 落到普通探针 */
      }
    }
  }
  const plain = runNode([join(ROOT, 'scripts', 'display-probe-basic.mjs'), '--json'], 120000);
  try {
    return { source: 'fallback', ...JSON.parse(plain.out) };
  } catch {
    return { source: 'none', error: '环境探针失败' };
  }
}

function parseCheck(out) {
  // 取关键判据行：PASS/FAIL 与 ✓ 行，便于写进报告
  const lines = out.split(/\r?\n/);
  const pass = lines.filter((l) => /^\s*[✓]|PASS/.test(l)).map((l) => l.trim());
  const fail = lines.filter((l) => /^\s*[✗]|FAIL/.test(l)).map((l) => l.trim());
  return { pass: pass.slice(0, 20), fail: fail.slice(0, 10) };
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const env = environment();
  const t0 = Date.now();
  const results = [];

  for (const c of CHECKS) {
    // 统一走 npm run，且**只在这里计时**。
    // 曾经的缺陷：先试 verify-all --only，未注册项会立刻返回（几十毫秒），
    // 于是把"未匹配"的 70ms 当成真实耗时记进矩阵，与真实 22s 严重不符。
    const t = Date.now();
    const r = spawnSync('npm', ['run', c.id], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 300000,
      shell: process.platform === 'win32',
      env: { ...process.env, FORCE_COLOR: '0' },
    });
    const ms = Date.now() - t;
    const finalOut = `${r.stdout || ''}${r.stderr || ''}`;
    const status = r.status;
    // 判据：退出码 0 且没有 FAIL 行；同时要求有实质输出（防"空跑成功"）
    const hasSubstance = /✓|PASS/.test(finalOut);
    const ok = status === 0 && !/FAIL/.test(finalOut) && hasSubstance;
    const detail = parseCheck(finalOut);
    results.push({ id: c.id, label: c.label, ok, ms, status, via: 'npm', ...detail });
    console.log(`[d08] ${ok ? 'PASS' : 'FAIL'} ${c.id} (${ms}ms)`);
  }

  const evidence = {
    label: LABEL,
    ranAt: new Date().toISOString(),
    totalMs: Date.now() - t0,
    environment: env,
    results,
    allPass: results.every((r) => r.ok),
  };
  const file = join(OUT_DIR, `matrix-${LABEL.replace(/[^\w%.-]/g, '_')}.json`);
  writeFileSync(file, JSON.stringify(evidence, null, 2), 'utf8');

  // 环境与结果一行式摘要，便于贴进报告
  const scale = env.scaleFromDpi ?? env.scalePercent ?? 0;
  console.log('');
  console.log(
    `[d08] 环境：缩放≈${scale}% · 屏幕数=${env.screenCount ?? '?'} · 物理=${env.physicalResolution || '?'} · ` +
      `逻辑=${env.screens?.[0] ? env.screens[0].width + 'x' + env.screens[0].height : '?'}`,
  );
  console.log(
    `[d08] 三项合计 ${evidence.allPass ? '全部通过' : '有失败'} · 总耗时 ${evidence.totalMs}ms`,
  );
  console.log(`[d08] 证据：${file}`);
  process.exit(evidence.allPass ? 0 : 1);
}

main();
