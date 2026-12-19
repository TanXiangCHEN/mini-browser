/**
 * U2 门禁逻辑本机验证（node --test verify-u2-gates.mjs）
 *
 * 目标：在「无真实桌面」的命令环境里，验证 U2 五项门禁中可由 Node 驱动的部分：
 *   - perf:e2e 的判定与退出码契约（perfStandaloneE2E，用 mock app/win/wc 注入）
 *   - 性能采集器 OMNIBOX_PERF 开关语义与 nav.jsonl 落盘字段
 *   - 启动预算判定接口（checkBudget / STARTUP_BUDGET，任务表 U3 红线口径）
 *   - main.mjs 中五项门禁的桌面隔离 userData 分支（静态断言，真实执行需桌面会话）
 *
 * 边界：frame:drag / startup:check:installed / startup:real:installed 属完整仓库 scripts 层
 * 与真实桌面，包内无对应脚本；本脚本只验证「运行时依赖是否就绪」，绝不声称门禁已通过。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
function resolveAppRoot() {
  const explicit = process.env.MB_U2_APP;
  if (explicit) return path.resolve(explicit);
  const unpacked = path.join(REPO, 'release', 'win-unpacked', 'resources', 'app');
  if (fs.existsSync(path.join(unpacked, 'electron/perf/startup-budget.mjs'))) return unpacked;
  return REPO;
}
const APP = resolveAppRoot();
console.log(`[verify-u2] app root: ${APP}`);
const mod = (rel) => pathToFileURL(APP + '/' + rel).href;

const C = await import(mod('electron/perf/collector.mjs'));
const E = await import(mod('electron/selftest/perf-e2e.mjs'));
const B = await import(mod('electron/perf/startup-budget.mjs'));

// ---------------------------------------------------------------------------
// 1. 性能采集开关语义
// ---------------------------------------------------------------------------
test('perfEnabled: 仅 OMNIBOX_PERF=1 开启', () => {
  assert.equal(C.perfEnabled({ OMNIBOX_PERF: '1' }), true);
  assert.equal(C.perfEnabled({ OMNIBOX_PERF: '0' }), false);
  assert.equal(C.perfEnabled({}), false);
  assert.equal(C.perfEnabled(undefined), false);
});

test('createPerfCollector: 关闭时零副作用（dir 空、beginNav/attach/writeFrame 无操作）', () => {
  const col = C.createPerfCollector({ userDataDir: () => '.', env: {} });
  assert.equal(col.enabled, false);
  assert.equal(col.label, 'run');
  assert.equal(col.dir(), '');
  assert.doesNotThrow(() => {
    col.beginNav('t', 'https://x');
    col.attach({}, 't');
    col.writeFrame({ p50: 1 });
  });
});

test('createPerfCollector: 开关/标签/隔离目录生效', () => {
  const tmp = fs.mkdtempSync(join(process.cwd(), '.tmp-u2-collector-'));
  try {
    const col = C.createPerfCollector({
      userDataDir: () => tmp,
      env: { OMNIBOX_PERF: '1', OMNIBOX_PERF_LABEL: 'baseline' },
    });
    assert.equal(col.enabled, true);
    assert.equal(col.label, 'baseline');
    assert.ok(col.dir().endsWith('perf'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const fakeNavDetail = {
  ok: true,
  ttfb: 12,
  dcl: 34,
  load: 56,
  resourceCount: 3,
  hosts: [{ host: 'x.test', count: 3, avg: 10, max: 20 }],
  images: { count: 1, bytes: 100, total: 8, max: 8, avg: 8, cacheHit: 0, opaque: 0 },
};

test('createPerfCollector: 导航样本落盘含 label/ttfb/images/detailOk', async () => {
  const tmp = fs.mkdtempSync(join(process.cwd(), '.tmp-u2-nav-'));
  try {
    let t = 1000;
    const col = C.createPerfCollector({
      userDataDir: () => tmp,
      env: { OMNIBOX_PERF: '1', OMNIBOX_PERF_LABEL: 'after' },
      now: () => t,
      execute: async () => fakeNavDetail,
    });
    col.beginNav('tab-1', 'https://x.test/');
    t += 200; // wall=200ms，越过 30ms 噪声阈值
    const wc = { getURL: () => 'https://x.test/', isDestroyed: () => false };
    await col.finishNav(wc, 'tab-1');
    const rows = fs
      .readFileSync(join(col.dir(), 'nav.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].label, 'after');
    assert.equal(rows[0].wall, 200);
    assert.equal(rows[0].ttfb, 12);
    assert.equal(rows[0].detailOk, true);
    assert.equal(rows[0].images.count, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('NAV_SCRIPT 只读 Performance API，不注册常驻监听', () => {
  const col = C.createPerfCollector({ userDataDir: () => '.', env: {} });
  assert.match(col.navScript, /getEntriesByType\('navigation'\)/);
  assert.match(col.navScript, /getEntriesByType\('resource'\)/);
  assert.match(col.navScript, /PerformanceResourceTiming|initiatorType|IMG_EXT|transferSize/);
  assert.doesNotMatch(col.navScript, /addEventListener|setInterval/);
});

// ---------------------------------------------------------------------------
// 2. perf:e2e 判定与退出码（注入 mock app/win/wc，真实驱动源码函数）
// ---------------------------------------------------------------------------
function makeE2EHarness({
  running = [true, false, true, true],
  reuseSame = true,
  perfEnabled = true,
  navWritten = true,
} = {}) {
  const tmp = fs.mkdtempSync(join(process.cwd(), '.tmp-u2-e2e-'));
  if (navWritten)
    fs.writeFileSync(
      join(tmp, 'nav.jsonl'),
      JSON.stringify({ label: 'run', wall: 120 }) + '\n',
      'utf8',
    );
  const calls = { exitCode: null, logs: [], executed: [] };
  let seq = 0;
  const ui = {
    executeJavaScript: async (script) => {
      calls.executed.push(script);
      // perfStandaloneE2E 中 ui 的 4 次 running()/reuse 读取按序返回
      if (/same:/.test(script)) return JSON.stringify({ same: reuseSame, running: true });
      if (/running\(\)/.test(script)) return running[Math.min(seq++, running.length - 1)];
      return true; // document.hidden 定义脚本
    },
  };
  const win = { webContents: ui };
  const app = {
    exit: (code) => {
      calls.exitCode = code;
    },
  };
  const perf = {
    enabled: perfEnabled,
    dir: () => tmp,
    beginNav: () => {},
  };
  const viewWc = {
    loadURL: async () => {},
    isLoading: () => false,
    once: () => {},
    getURL: () => 'data:text/html,fixture',
  };
  const entry = { id: 'perf-e2e-tab' };
  const deps = {
    app,
    win,
    perf,
    ensureView: () => entry,
    wcOf: () => viewWc,
    join,
    waitUiReady: async () => {},
  };
  return { deps, calls, tmp };
}

test('perf:e2e: 全 PASS → 结论 PASS / exit 0', async () => {
  const { deps, calls, tmp } = makeE2EHarness();
  const origLog = console.log;
  console.log = (m) => calls.logs.push(String(m));
  try {
    await E.perfStandaloneE2E(deps);
  } finally {
    console.log = origLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(calls.exitCode, 0);
  assert.ok(
    calls.logs.some((l) => /结论：PASS/.test(l)),
    calls.logs.join(' | '),
  );
  assert.ok(calls.logs.some((l) => /PASS\s+导航样本写入 nav\.jsonl/.test(l)));
  assert.equal(calls.logs.filter((l) => /^FAIL/.test(l)).length, 0);
});

test('perf:e2e: 动画不停转 → 有 FAIL / exit 1', async () => {
  const { deps, calls, tmp } = makeE2EHarness({ running: [true, true, true, true] });
  const origLog = console.log;
  console.log = (m) => calls.logs.push(String(m));
  try {
    await E.perfStandaloneE2E(deps);
  } finally {
    console.log = origLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(calls.exitCode, 1);
  assert.ok(calls.logs.some((l) => /结论：FAIL/.test(l)));
  assert.ok(calls.logs.some((l) => /FAIL\s+切到网页标签后动画自行停转/.test(l)));
});

test('perf:e2e: 骨架未复用 → FAIL', async () => {
  const { deps, calls, tmp } = makeE2EHarness({ reuseSame: false });
  const origLog = console.log;
  console.log = (m) => calls.logs.push(String(m));
  try {
    await E.perfStandaloneE2E(deps);
  } finally {
    console.log = origLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(calls.exitCode, 1);
  assert.ok(calls.logs.some((l) => /FAIL\s+重复渲染复用起始页骨架/.test(l)));
});

test('perf:e2e: 采集开关未生效 → FAIL', async () => {
  const { deps, calls, tmp } = makeE2EHarness({ perfEnabled: false, navWritten: false });
  const origLog = console.log;
  console.log = (m) => calls.logs.push(String(m));
  try {
    await E.perfStandaloneE2E(deps);
  } finally {
    console.log = origLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(calls.exitCode, 1);
  assert.ok(calls.logs.some((l) => /FAIL\s+采集开关已开启/.test(l)));
});

test('perf:e2e: 文案契约保留 PASS/FAIL 与结论关键字', () => {
  const src = fs.readFileSync(APP + '/electron/selftest/perf-e2e.mjs', 'utf8');
  assert.match(src, /结论：\$\{failed === 0 \? "PASS" : "FAIL"\}/);
  assert.match(src, /app\.exit\(failed \? 1 : 0\)/);
  assert.match(src, /export async function perfSampleRun/);
});

// ---------------------------------------------------------------------------
// 3. 启动预算判定接口（U2 startup 门禁依赖，U3 口径）
// ---------------------------------------------------------------------------
test('STARTUP_BUDGET 红线与任务表口径一致', () => {
  assert.equal(B.STARTUP_BUDGET.total.p50Hard, 2000);
  assert.equal(B.STARTUP_BUDGET.total.p50Target, 1800);
  assert.equal(B.STARTUP_BUDGET.total.p95Hard, 2100);
  assert.equal(B.STARTUP_BUDGET.minSamples, 3);
  assert.deepEqual([...B.STARTUP_BUDGET.segments], ['toReady', 'toWindow', 'toFirstPaint']);
});

test('checkBudget: 样本不足 → INCONCLUSIVE（不误报 PASS）', () => {
  const r = B.checkBudget([
    { total: 1900, toReady: 250, toWindow: 300, toFirstPaint: 1350 },
    { total: 1910, toReady: 250, toWindow: 300, toFirstPaint: 1360 },
  ]);
  assert.equal(r.status, 'INCONCLUSIVE');
});

test('checkBudget: 越红线 → FAIL；达目标 → PASS（两态可判定）', () => {
  const row = (t) => ({ total: t, toReady: 250, toWindow: 300, toFirstPaint: t - 550 });
  const fail = B.checkBudget([2080, 2090, 2070].map(row));
  assert.equal(fail.status, 'FAIL');
  const pass = B.checkBudget([1750, 1760, 1740].map(row));
  assert.equal(pass.status, 'PASS');
});

// ---------------------------------------------------------------------------
// 4. main.mjs 桌面门禁分发与隔离 userData（静态断言，执行需真实桌面）
// ---------------------------------------------------------------------------
test('main.mjs: 五项门禁相关环境变量与隔离分支齐备', () => {
  const src = fs.readFileSync(APP + '/electron/main.mjs', 'utf8');
  for (const env of [
    'OMNIBOX_PERF_E2E',
    'OMNIBOX_PERF_SAMPLE',
    'OMNIBOX_STARTUP_PROBE',
    'OMNIBOX_SELFTEST',
  ]) {
    assert.ok(src.includes(env), `缺少 ${env}`);
  }
  assert.match(
    src,
    /perfStandaloneE2E\(\{ app, win, perf, ensureView, wcOf, join, waitUiReady \}\)/,
  );
  assert.match(src, /perfSampleRun\(\{ app, win, perf, ensureView, wcOf \}\)/);
  assert.match(src, /app\.setPath\("userData", dir\)/);
  assert.match(src, /omnibox-\$\{e2eTag\}-e2e-\$\{process\.pid\}/);
});

test('main.mjs: 隔离目录注释明确不污染真实配置', () => {
  const src = fs.readFileSync(APP + '/electron/main.mjs', 'utf8');
  assert.match(src, /不读也不写用户真实会话/);
  assert.match(src, /避免历史会话\/规则影响测量/);
});
