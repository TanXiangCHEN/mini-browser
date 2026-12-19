import { describe, expect, it } from 'vitest';
import {
  CANARY_STAGES,
  DEFAULT_CYCLES_REQUIRED,
  ROLLBACK_STATES,
  STAGE_ROLLOUT,
  createCanary,
} from '../electron/work/canary.mjs';

function makeCanary(extra: Record<string, unknown> = {}) {
  return createCanary({ now: () => 1, ...extra });
}

describe('Task 15 Canary 放量控制与回滚演练（U5）', () => {
  it('默认 internal(0%)，需连续 2 个干净周期才能晋级到 p10', () => {
    const c = makeCanary();
    const k = 'agent.workRuntimeV2';
    expect(c.snapshot(k)!.stage).toBe('internal');
    expect(c.promote(k).code).toBe('CYCLES_NOT_MET');
    c.reportCycle(k, { cycleId: 'c1' });
    expect(c.promote(k).code).toBe('CYCLES_NOT_MET');
    c.reportCycle(k, { cycleId: 'c2' });
    const p = c.promote(k);
    expect(p.ok).toBe(true);
    expect(p.stage).toBe('p10');
    expect(p.rollout).toBe(10);
    expect(c.snapshot(k)!.cleanCycles).toBe(0);
  });

  it('P6 顺序 internal→10→25→100，最高档返回 MAX_STAGE', () => {
    const c = makeCanary();
    const k = 'agent.nativeSandbox';
    const advance = () => {
      c.reportCycle(k);
      c.reportCycle(k);
      return c.promote(k);
    };
    expect(advance().stage).toBe('p10');
    expect(advance().stage).toBe('p25');
    expect(advance().stage).toBe('p100');
    expect(c.promote(k).code).toBe('MAX_STAGE');
    expect(CANARY_STAGES).toEqual(['internal', 'p10', 'p25', 'p100']);
    expect(STAGE_ROLLOUT).toEqual({ internal: 0, p10: 10, p25: 25, p100: 100 });
  });

  it('安全回归清零计数并在生产档急停回落 internal；非安全回归只清零不回落', () => {
    const c = makeCanary();
    const k = 'agent.reasoningControls';
    c.reportCycle(k);
    c.reportCycle(k);
    c.promote(k);
    c.reportCycle(k);
    c.reportCycle(k);
    c.promote(k);
    expect(c.snapshot(k)!.stage).toBe('p25');
    const r = c.reportCycle(k, { securityRegression: true, cycleId: 'bad' });
    expect(r.regressed).toBe(true);
    expect(c.snapshot(k)!.stage).toBe('internal');
    expect(c.snapshot(k)!.cleanCycles).toBe(0);

    const k2 = 'agent.desktopSemanticTools';
    c.reportCycle(k2);
    c.reportCycle(k2);
    c.promote(k2);
    c.reportCycle(k2, { regressions: 1 });
    expect(c.snapshot(k2)!.stage).toBe('p10');
    expect(c.snapshot(k2)!.cleanCycles).toBe(0);
  });

  it('emergencyStop 无条件回落并记录 from；setInternal 锁定 internal', () => {
    const c = makeCanary();
    const k = 'agent.workRuntimeV2';
    c.reportCycle(k);
    c.reportCycle(k);
    c.promote(k);
    const r = c.emergencyStop(k, 'security-incident');
    expect(r.stage).toBe('internal');
    expect(r.from).toBe('p10');
    expect(r.rollout).toBe(0);
    expect(c.setInternal(k).stage).toBe('internal');
  });

  it('未知 key 与非法 stage fail-closed', () => {
    const c = makeCanary();
    expect(c.promote('').code).toBe('BAD_KEY');
    expect(c.reportCycle('').code).toBe('BAD_KEY');
    expect(c.emergencyStop('').code).toBe('BAD_KEY');
    expect(c.startDrill('').code).toBe('BAD_KEY');
    expect(() => makeCanary({ stages: ['bogus'] })).toThrow();
  });

  it('回滚演练完整通过：开→用→关→重启→legacy 可用且 pending 不静默执行', () => {
    const c = makeCanary();
    const k = 'agent.processTools';
    expect(c.startDrill(k).state).toBe('off');
    expect(c.drillStep(k, 'on', { enabled: true }).state).toBe('on');
    expect(c.drillStep(k, 'inUse', { used: true }).state).toBe('in-use');
    expect(c.drillStep(k, 'offAgain', { enabled: false }).state).toBe('off-again');
    expect(c.drillStep(k, 'restart', { restarted: true }).state).toBe('restarted');
    const fin = c.drillStep(k, 'verifyLegacy', { legacyAvailable: true, pending: true });
    expect(fin.state).toBe('legacy-verified');
    expect(fin.result).toBe('PASSED');
    expect(ROLLBACK_STATES).toEqual([
      'off',
      'on',
      'in-use',
      'off-again',
      'restarted',
      'legacy-verified',
    ]);
  });

  it('回滚演练：pending 静默执行 / legacy 不可用 / 未确认 pending 均 FAILED', () => {
    const c = makeCanary();
    const k = 'agent.patchTransactionsV2';
    const runToRestart = () => {
      c.startDrill(k);
      c.drillStep(k, 'on', { enabled: true });
      c.drillStep(k, 'inUse', { used: true });
      c.drillStep(k, 'offAgain', { enabled: false });
      c.drillStep(k, 'restart', { restarted: true });
    };
    runToRestart();
    const silent = c.drillStep(k, 'verifyLegacy', {
      legacyAvailable: true,
      pending: true,
      pendingSilentlyExecuted: true,
    });
    expect(silent.code).toBe('DRILL_ASSERT');
    expect(silent.result).toBe('FAILED');

    runToRestart();
    const noLegacy = c.drillStep(k, 'verifyLegacy', { legacyAvailable: false, noPending: true });
    expect(noLegacy.ok).toBe(false);

    runToRestart();
    const noPendingObservation = c.drillStep(k, 'verifyLegacy', { legacyAvailable: true });
    expect(noPendingObservation.ok).toBe(false);
  });

  it('回滚演练：步骤乱序返回 DRILL_STATE_MISMATCH，开启未观测到生效 FAILED', () => {
    const k = 'agent.nativeSandbox';
    const c = makeCanary();
    c.startDrill(k);
    expect(c.drillStep(k, 'bogus').code).toBe('BAD_DRILL_ACTION');
    expect(c.drillStep(k, 'restart', { restarted: true }).code).toBe('DRILL_STATE_MISMATCH');

    const c2 = makeCanary();
    c2.startDrill(k);
    expect(c2.drillStep(k, 'on', { enabled: false }).code).toBe('DRILL_ASSERT');
    expect(c2.drillStep(k, 'inUse', { used: true }).code).toBe('NO_ACTIVE_DRILL');
    expect(DEFAULT_CYCLES_REQUIRED).toBe(2);
  });

  it('store 注入时持久化晋级结果，snapshot 可列出全部 flag', () => {
    const saved: Record<string, unknown> = {};
    const c = makeCanary({
      store: {
        set: (key: string, value: unknown) => {
          saved[key] = value;
        },
      },
    });
    const k = 'agent.workRuntimeV2';
    c.reportCycle(k);
    c.reportCycle(k);
    c.promote(k);
    expect((saved[k] as { stage: string }).stage).toBe('p10');
    expect(c.snapshot()!.flags).toEqual([{ key: k, stage: 'p10', rollout: 10, cleanCycles: 0 }]);
    expect(c.nextStageOf('p10')).toBe('p25');
    expect(c.nextStageOf('p100')).toBeNull();
  });
});
