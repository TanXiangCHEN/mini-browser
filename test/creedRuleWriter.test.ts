import { describe, expect, it } from 'vitest';
import {
  sanitizeReason,
  layerToKind,
  rejectionToRule,
  recordRejection,
} from '../electron/creed/rule-writer.mjs';
import { agentCreed } from '../electron/creed/creed.mjs';
import { parseRulesJson, toRulesJson } from '../electron/creed/style-rules.mjs';
import { createOrchestrator } from '../electron/manager/orchestrator.mjs';
import { createMemoryStore } from '../electron/manager/store.mjs';

describe('C3 · 驳回理由自动归类回写', () => {
  it('先脱敏再归类：凭据、端点与人工前缀不落盘', () => {
    const clean = sanitizeReason(
      '[人工否决·user] 命名不统一旧稿混放 sk-abcdefghijklmnop 见 https://example.com/a?key=sk-abcdefghijklmnop',
    );
    expect(clean).not.toContain('人工否决');
    expect(clean).not.toContain('sk-abcdefghijklmnop');
    expect(clean).not.toContain('https://example.com');
    expect(clean).toContain('命名不统一旧稿混放');
  });

  it('五层归类带层前缀，审美与其他层映射到既有两类', () => {
    const cases: Array<[string, string, string]> = [
      ['命名不统一、旧稿混放', 'workspace', 'style-guide'],
      ['交稿前没自检，又犯同样错误', 'checklist', 'style-guide'],
      ['配色审美不对，科技蓝光喧宾夺主', 'aesthetic', 'aesthetic'],
      ['风格指南不统一，模板没复用', 'style-guide', 'style-guide'],
      ['终检时手滑漏了低级错误', 'final', 'style-guide'],
    ];
    for (const [reason, layer, kind] of cases) {
      const rule = rejectionToRule({ reason, title: '写一篇选题文章', origin: 'model' });
      expect(rule).not.toBeNull();
      expect(rule!.layer).toBe(layer);
      expect(rule!.kind).toBe(kind);
      expect(rule!.text).toContain('[第');
      expect(rule!.text).toContain('判定能发');
      expect(rule!.source).toBe('reject:model');
    }
    expect(layerToKind('aesthetic')).toBe('aesthetic');
    expect(layerToKind('anything')).toBe('style-guide');
  });

  it('过短或只剩脱敏占位的理由不制造噪声规则', () => {
    expect(rejectionToRule({ reason: '  ' })).toBeNull();
    expect(rejectionToRule({ reason: 'sk-abcdefghijklmnop' })).toBeNull();
  });

  it('稳定 id + mergeRules 去重，上限 12 条', () => {
    const first = recordRejection({ reason: '交稿前没自检', origin: 'model' }, []);
    expect(first.ok).toBe(true);
    expect(first.added).toBe(true);
    const again = recordRejection({ reason: '交稿前没自检', origin: 'model' }, first.rules);
    expect(again.added).toBe(false);
    expect(again.rules).toHaveLength(1);
    let rules: any[] = [];
    for (let i = 0; i < 20; i++) {
      rules = recordRejection({ reason: `第${i}批旧稿混入正式目录`, origin: 'human' }, rules).rules;
    }
    expect(rules.length).toBeLessThanOrEqual(12);
    expect(parseRulesJson(toRulesJson(rules)).length).toBe(rules.length);
  });

  it('回写规则下次注入自动带上', () => {
    const r = rejectionToRule({ reason: '配色审美不对，科技蓝光喧宾夺主' });
    const prompt = agentCreed('reviewer', 'visual', [r!]);
    expect(prompt).toContain('科技蓝光喧宾夺主');
    expect(prompt).toContain('审美规矩');
  });

  it('编排器驳回时按来源回写；回调异常不打断状态机', async () => {
    const sinkCalls: any[] = [];
    let sinkThrows = false;
    const orch = createOrchestrator({
      workspace: { quarantine: () => ({ ok: true }) },
      planner: { plan: async () => [{ id: 't1', title: '写一篇选题文章', channel: 'local' }] },
      executor: {
        dispatch: async () => ({ ok: true }),
        collect: async () => ({ artifact: '成果草稿' }),
        finalize: async () => ({ ok: true, synced: true }),
      },
      reviewer: {
        review: async () => ({
          verdict: 'fail',
          reasons: ['交稿前没自检'],
          checklist: { total: 12, failed: [], passed: 12, complete: true },
        }),
      },
      ruleSink: (input) => {
        sinkCalls.push(input);
        if (sinkThrows) throw new Error('disk full');
        return { ok: true, added: true, layer: 'checklist', scene: 'writing' };
      },
    });
    orch.start({ goal: '写一篇选题文章', durationMs: 5 * 60 * 1000 });
    await orch.tick();
    await orch.tick();
    expect(sinkCalls).toHaveLength(1);
    expect(sinkCalls[0].origin).toBe('model');
    expect(sinkCalls[0].reason).toContain('交稿前没自检');
    expect(orch.audit().some((e: any) => e.event === 'creed:rule-recorded')).toBe(true);

    sinkThrows = true;
    const manual = createOrchestrator({
      planner: { plan: async () => [{ id: 't2', title: '修 bug', channel: 'local' }] },
      executor: {
        dispatch: async () => ({ ok: true }),
        collect: async () => ({ artifact: '已修复' }),
        finalize: async () => ({ ok: true, synced: true }),
      },
      reviewer: { review: async () => ({ verdict: 'fail', reasons: ['低级错误'] }) },
      ruleSink: () => {
        throw new Error('disk full');
      },
    });
    manual.start({ goal: '修 bug', durationMs: 5 * 60 * 1000 });
    await manual.tick();
    await manual.tick();
    expect(manual.audit().some((e: any) => e.event === 'creed:rule-failed')).toBe(true);
    expect(manual.state().status).not.toBe('failed');
  });

  it('人工否决也回写，origin 固定为 human', async () => {
    const sinkCalls: any[] = [];
    const store = createMemoryStore();
    const orch = createOrchestrator({
      store,
      planner: { plan: async () => [{ id: 't1', title: '做封面', channel: 'local' }] },
      executor: {
        dispatch: async () => ({ ok: true }),
        collect: async () => ({ artifact: '封面草稿' }),
        finalize: async () => ({ ok: true, synced: true }),
      },
      ruleSink: (input) => {
        sinkCalls.push(input);
        return { ok: true, added: true, layer: 'aesthetic', scene: 'visual' };
      },
    });
    orch.start({ goal: '做封面', durationMs: 5 * 60 * 1000 });
    await orch.tick();
    const runId = String((orch.state() as any).runId);
    const tasks = store.getTasks(runId);
    tasks[0].status = 'review';
    tasks[0].artifact = '封面草稿';
    store.saveTasks(runId, tasks);
    await orch.rejectHuman('t1', '审美不对，科技蓝光喧宾夺主', 'user');
    expect(sinkCalls).toHaveLength(1);
    expect(sinkCalls[0].origin).toBe('human');
  });
});
