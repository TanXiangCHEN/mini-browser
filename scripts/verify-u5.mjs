/**
 * U5 自检：Task 15 静态门禁 + canary 放量/回滚演练
 * 纯 Node 22 运行。运行：node --test verify-u5.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
function resolveAppRoot() {
  const explicit = process.env.MB_U5_APP;
  if (explicit) return path.resolve(explicit);
  const unpacked = path.join(REPO, 'release', 'win-unpacked', 'resources', 'app');
  if (fs.existsSync(path.join(unpacked, 'electron/work/check-work-mode.mjs'))) return unpacked;
  return REPO;
}
const APP = resolveAppRoot();
console.log(`[verify-u5] app root: ${APP}`);
const ROOT = APP;
const mod = (rel) => pathToFileURL(`${APP}/${rel}`).href;
const G = await import(mod('electron/work/check-work-mode.mjs'));
const C = await import(mod('electron/work/canary.mjs'));

// ---- 静态门禁 ----
test('门禁：真实 app 源码全部 PASS（32 项）', async () => {
  const r = await G.runWorkModeCheck({ root: ROOT, fs });
  assert.equal(r.failed, 0, JSON.stringify(r.checks.filter((c) => !c.ok)));
  assert.ok(r.passed >= 30);
});
test('门禁：flag rollout 非 0 会被抓出', async () => {
  const r = await G.runWorkModeCheck({ root: ROOT, fs });
  assert.ok(r.checks.some((c) => c.name.includes('agent.nativeSandbox') && c.ok));
  // 用注入的 flags 列表制造必失败用例
  const r2 = await G.runWorkModeCheck({ root: ROOT, fs, flags: ['nonexistent.flag'] });
  assert.equal(r2.ok, false);
  assert.ok(r2.checks.some((c) => c.name.includes('nonexistent.flag') && !c.ok));
});
test('门禁：行数超预算会 FAIL', async () => {
  const r = await G.runWorkModeCheck({ root: ROOT, fs, lineBudget: { 'contracts.mjs': 10 } });
  const c = r.checks.find((x) => x.name.includes('contracts.mjs'));
  assert.equal(c.ok, false);
});
test('门禁：缺 root 直接 FAIL', async () => {
  const r = await G.runWorkModeCheck({ root: '' });
  assert.equal(r.ok, false);
  assert.equal(r.failed, 1);
});

// ---- canary 放量 ----
test('canary：默认 internal(0%)，需连续 2 干净周期才晋级', async () => {
  const c = C.createCanary({ now: () => 1 });
  assert.equal(c.snapshot('agent.workRuntimeV2').stage, 'internal');
  assert.equal(c.promote('agent.workRuntimeV2').code, 'CYCLES_NOT_MET');
  c.reportCycle('agent.workRuntimeV2', { cycleId: 'c1' });
  assert.equal(c.promote('agent.workRuntimeV2').code, 'CYCLES_NOT_MET');
  c.reportCycle('agent.workRuntimeV2', { cycleId: 'c2' });
  const p = c.promote('agent.workRuntimeV2');
  assert.equal(p.ok, true);
  assert.equal(p.stage, 'p10');
  assert.equal(p.rollout, 10);
});
test('canary：P6 顺序 internal→10→25→100', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.nativeSandbox';
  const advance = () => {
    c.reportCycle(k);
    c.reportCycle(k);
    return c.promote(k);
  };
  assert.equal(advance().stage, 'p10');
  assert.equal(advance().stage, 'p25');
  assert.equal(advance().stage, 'p100');
  assert.equal(advance().code, 'MAX_STAGE');
});
test('canary：安全回归清零计数并在生产档急停回落 internal', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.reasoningControls';
  c.reportCycle(k);
  c.reportCycle(k);
  c.promote(k); // p10
  c.reportCycle(k);
  c.reportCycle(k);
  c.promote(k); // p25
  const r = c.reportCycle(k, { securityRegression: true, cycleId: 'bad' });
  assert.equal(r.regressed, true);
  assert.equal(c.snapshot(k).stage, 'internal');
  assert.equal(c.snapshot(k).cleanCycles, 0);
});
test('canary：非安全回归仅清零，不回落档位', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.desktopSemanticTools';
  c.reportCycle(k);
  c.reportCycle(k);
  c.promote(k); // p10
  c.reportCycle(k, { regressions: 1 });
  assert.equal(c.snapshot(k).stage, 'p10');
  assert.equal(c.snapshot(k).cleanCycles, 0);
});
test('canary：emergencyStop 无条件回落', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.workRuntimeV2';
  c.reportCycle(k);
  c.reportCycle(k);
  c.promote(k);
  const r = c.emergencyStop(k, 'security-incident');
  assert.equal(r.stage, 'internal');
  assert.equal(r.from, 'p10');
});
test('canary：未知 key / 非法 stage fail-closed', async () => {
  const c = C.createCanary({ now: () => 1 });
  assert.equal(c.promote('').code, 'BAD_KEY');
  assert.equal(c.reportCycle('').code, 'BAD_KEY');
  assert.throws(() => C.createCanary({ stages: ['bogus'] }));
});

// ---- 回滚演练 ----
test('回滚演练：完整通过 开→用→关→重启→legacy 可用且 pending 不静默执行', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.processTools';
  const d = c.startDrill(k);
  assert.equal(d.state, 'off');
  assert.equal(c.drillStep(k, 'on', { enabled: true }).state, 'on');
  assert.equal(c.drillStep(k, 'inUse', { used: true }).state, 'in-use');
  assert.equal(c.drillStep(k, 'offAgain', { enabled: false }).state, 'off-again');
  assert.equal(c.drillStep(k, 'restart', { restarted: true }).state, 'restarted');
  const fin = c.drillStep(k, 'verifyLegacy', { legacyAvailable: true, pending: true });
  assert.equal(fin.state, 'legacy-verified');
  assert.equal(fin.result, 'PASSED');
});
test('回滚演练：pending 静默执行 → FAILED', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.patchTransactionsV2';
  c.startDrill(k);
  c.drillStep(k, 'on', { enabled: true });
  c.drillStep(k, 'inUse', { used: true });
  c.drillStep(k, 'offAgain', { enabled: false });
  c.drillStep(k, 'restart', { restarted: true });
  const r = c.drillStep(k, 'verifyLegacy', {
    legacyAvailable: true,
    pending: true,
    pendingSilentlyExecuted: true,
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'DRILL_ASSERT');
  assert.equal(r.result, 'FAILED');
});
test('回滚演练：步骤乱序 → DRILL_STATE_MISMATCH', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.workspaceToolsV2';
  c.startDrill(k);
  const r = c.drillStep(k, 'restart', { restarted: true });
  assert.equal(r.code, 'DRILL_STATE_MISMATCH');
});
test('回滚演练：legacy 不可用 → FAILED', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.processTools';
  c.startDrill(k);
  c.drillStep(k, 'on', { enabled: true });
  c.drillStep(k, 'inUse', { used: true });
  c.drillStep(k, 'offAgain', { enabled: false });
  c.drillStep(k, 'restart', { restarted: true });
  const r = c.drillStep(k, 'verifyLegacy', { legacyAvailable: false, noPending: true });
  assert.equal(r.ok, false);
});
test('回滚演练：开启未观测到生效 → FAILED', async () => {
  const c = C.createCanary({ now: () => 1 });
  const k = 'agent.nativeSandbox';
  c.startDrill(k);
  const r = c.drillStep(k, 'on', { enabled: false });
  assert.equal(r.code, 'DRILL_ASSERT');
});
