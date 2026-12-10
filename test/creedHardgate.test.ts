import { describe, expect, it } from 'vitest';
import { basename, dirname, join } from 'node:path';
import {
  createWorkspaceStore,
  safeTopic,
  usableName,
  USABLE_DIR,
  QUARANTINE_DIR,
} from '../electron/creed/workspace-store.mjs';
import {
  normalizeRule,
  mergeRules,
  rulesForScene,
  styleRulesText,
  parseRulesJson,
  toRulesJson,
} from '../electron/creed/style-rules.mjs';
import { finalCheck } from '../electron/creed/final-check.mjs';
import { selfCheckItems, agentCreed, projectRuleText } from '../electron/creed/creed.mjs';
import {
  createReviewer,
  mechanicalChecklist,
  parseVerdict,
} from '../electron/manager/reviewer.mjs';
import { createOrchestrator } from '../electron/manager/orchestrator.mjs';

function memFs() {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  return {
    files,
    dirs,
    mkdirSync(p: string) {
      dirs.add(p);
    },
    writeFileSync(p: string, d: string) {
      files.set(p, d);
    },
    renameSync(a: string, b: string) {
      const v = files.get(a);
      if (v === undefined) throw new Error('ENOENT');
      files.set(b, v);
      files.delete(a);
    },
    existsSync(p: string) {
      return files.has(p) || dirs.has(p);
    },
    readdirSync(p: string) {
      return [...files.keys()].filter((k) => dirname(k) === p).map((k) => basename(k));
    },
  };
}

describe('C2 第一层 · 工作空间硬闸', () => {
  it('命名规范与路径白名单收敛', () => {
    expect(usableName('写一篇选题文章')).toBe('写一篇选题文章-可用.md');
    expect(usableName('x', '.exe')).toBe('x-可用.md');
    expect(safeTopic('../evil\\path')).not.toContain('/');
    expect(safeTopic('')).toBe('未命名');
  });

  it('同主题只留一份可用件，旧稿 rename 到隔离目录且不删除', () => {
    const fs = memFs();
    const ws = createWorkspaceStore({ dir: join('data', 'workspace'), fs, now: () => 1000 });
    expect(ws.usableDir.endsWith(USABLE_DIR)).toBe(true);
    expect(ws.quarantineDir.endsWith(QUARANTINE_DIR)).toBe(true);
    const first = ws.commit({ topic: '文章', content: '第一版' });
    expect(first.ok).toBe(true);
    const second = ws.commit({ topic: '文章', content: '第二版' });
    expect(second.ok).toBe(true);
    expect(ws.listUsable()).toEqual([usableName('文章')]);
    expect(ws.listQuarantine()).toHaveLength(1);
    expect([...fs.files.values()]).toContain('第一版');
    expect([...fs.files.values()]).toContain('第二版');
    expect(ws.assertSingle('文章').ok).toBe(true);
  });

  it('隔离是幂等的；写入异常 fail-closed 不抛', () => {
    const fs = memFs();
    const ws = createWorkspaceStore({ dir: 'data/w', fs, now: () => 2000 });
    ws.commit({ topic: '封面', content: '旧稿' });
    expect(ws.quarantine({ topic: '封面' }).ok).toBe(true);
    expect(ws.listUsable()).toHaveLength(0);
    expect(ws.quarantine({ topic: '封面' }).ok).toBe(true);
    const broken = createWorkspaceStore({
      dir: 'data/w',
      fs: {
        ...fs,
        writeFileSync: () => {
          throw new Error('disk full');
        },
      },
    });
    const r = broken.commit({ topic: '封面', content: '新稿' });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('WORKSPACE_WRITE_FAILED');
  });
});

describe('C2 第三/四层 · 审美与风格规则沉淀', () => {
  it('归一化白名单、去重与场景过滤', () => {
    const rules = mergeRules([
      { id: 'a', kind: 'aesthetic', scene: 'video', text: '片头不要长 Logo 动画' },
      { id: 'b', kind: 'style-guide', scene: 'general', text: '蓝色只用于主行动按钮' },
      { id: 'c', kind: 'danger', scene: 'video', text: '越权类别' },
      { id: 'a', kind: 'aesthetic', scene: 'video', text: '片头不要长 Logo 动画' },
      { text: '   ' },
    ]);
    expect(rules).toHaveLength(2);
    expect(rules[1].kind).toBe('style-guide');
    expect(rulesForScene(rules, 'video')).toHaveLength(2);
    expect(rulesForScene(rules, 'code')).toHaveLength(1);
    expect(styleRulesText(rules, 'video')).toContain('[a] 片头不要长 Logo 动画');
    expect(agentCreed('reviewer', 'video', rules)).toContain('蓝色只用于主行动按钮');
    expect(projectRuleText(rules)).toContain('项目沉淀规则');
  });

  it('坏 JSON 不进提示词，落盘格式只含白名单字段', () => {
    expect(parseRulesJson('{oops')).toEqual([]);
    const rules = mergeRules([{ kind: 'aesthetic', scene: 'visual', text: '主体一眼可辨' }]);
    const text = toRulesJson(rules);
    expect(parseRulesJson(text)[0].text).toBe('主体一眼可辨');
    expect(text).not.toContain('endpoint');
  });
});

describe('C2 第五层 · 终检不谎报', () => {
  const good = {
    status: 'accepted',
    artifact: '可交付成果',
    reviewOrigin: 'model',
    reviewChecklist: { total: 12, failed: [], passed: 12, complete: true, source: 'model' },
  };

  it('拦网齐全才 ready', () => {
    const r = finalCheck({ tasks: [{ ...good }], summary: { goal: '写一篇选题文章' } });
    expect(r.status).toBe('ready');
    expect(r.failed).toEqual([]);
    expect(r.checklistTotal).toBeGreaterThan(10);
  });

  it('缺逐条判定 / 空成果 / 在途任务 / 工作空间多份都标 pending', () => {
    const r = finalCheck({
      tasks: [
        { ...good, reviewChecklist: { ...good.reviewChecklist, complete: false } },
        { ...good, id: '2', status: 'inflight' },
      ],
      summary: { goal: '写一篇选题文章' },
      workspace: { assertSingle: () => ({ ok: false, count: 2, code: 'MULTIPLE_USABLE' }) },
    });
    expect(r.status).toBe('pending');
    expect(r.failed).toContain('checklist-passed');
    expect(r.failed).toContain('tasks-settled');
    expect(r.failed).toContain('workspace-single');
  });

  it('疑似凭据形态直接 pending', () => {
    const r = finalCheck({
      tasks: [{ ...good, artifact: 'key=sk-abcdefghijklmnop' }],
      summary: { goal: '修复 bug' },
    });
    expect(r.failed).toContain('no-secret');
  });
});

describe('C2 第二层 · 验收器逐条判定', () => {
  const ids = new Set(selfCheckItems().map((x) => x.id));

  it('模型写了 pass 但有未过项，硬闸改判 fail', () => {
    const r = parseVerdict(
      JSON.stringify({
        verdict: 'pass',
        reasons: [],
        checks: [{ id: 'rule-verify', reason: '没验证' }],
      }),
      { allowedIds: ids },
    );
    expect(r.verdict).toBe('fail');
    expect(r.checklist.complete).toBe(true);
    expect(r.checklist.failed[0].id).toBe('rule-verify');
  });

  it('非白名单 id 视为未逐条判定；机械兜底能拦住空成果与凭据', () => {
    const bad = parseVerdict(
      JSON.stringify({ verdict: 'pass', checks: [{ id: 'hack', reason: 'x' }] }),
      {
        allowedIds: ids,
      },
    );
    expect(bad.checklist.complete).toBe(false);
    const m = mechanicalChecklist('sk-abcdefghijklmnop', '可运行', selfCheckItems());
    expect(m.failed.length).toBeGreaterThan(0);
    expect(m.source).toBe('mechanical');
  });

  it('模型回传完整空 checks 时放行且标记 complete', async () => {
    const reviewer = createReviewer({
      send: async () => ({
        text: JSON.stringify({ verdict: 'pass', reasons: ['达标'], checks: [] }),
      }),
    });
    const v = await reviewer.review({
      title: '写一篇选题文章',
      artifact: '完整文章正文',
      acceptance: '结构完整',
      rules: [{ kind: 'aesthetic', scene: 'writing', text: '结论先行' }],
    });
    expect(v.verdict).toBe('pass');
    expect(v.checklist?.complete).toBe(true);
    expect(v.checklist?.source).toBe('model');
  });

  it('缺 checks 时走机械兜底，缺判定不会被标成完整', async () => {
    const reviewer = createReviewer({
      send: async () => ({ text: JSON.stringify({ verdict: 'pass', reasons: ['达标'] }) }),
    });
    const v = await reviewer.review({ title: '修 bug', artifact: '修复完成', acceptance: '' });
    expect(v.checklist?.source).toBe('mechanical');
    expect(v.checklist?.complete).toBe(false);
  });
});

describe('C2 编排器联动', () => {
  it('驳回时把可用件挪进隔离目录；终态无通过项时 delivery=pending', async () => {
    const quarantined: string[] = [];
    const workspace = {
      assertSingle: () => ({ ok: true, count: 1, files: [], code: null }),
      quarantine: ({ topic }: { topic?: unknown }) => {
        quarantined.push(String(topic));
        return { ok: true, quarantined: [] };
      },
    };
    let t = 1000;
    const orch = createOrchestrator({
      now: () => t,
      workspace,
      planner: { plan: async () => [{ id: 't1', title: '起草文章', channel: 'local' }] },
      executor: {
        dispatch: async () => ({ ok: true }),
        collect: async () => ({ artifact: '成果草稿' }),
        finalize: async () => ({ ok: true, synced: true }),
      },
      reviewer: {
        review: async () => ({
          verdict: 'fail',
          reasons: ['自检未过'],
          checklist: {
            total: 12,
            failed: [{ id: 'rule-verify', reason: '自检未过' }],
            passed: 11,
            complete: true,
            source: 'model',
          },
        }),
      },
    });
    orch.start({ goal: '写一篇选题文章', durationMs: 5 * 60 * 1000 });
    await orch.tick();
    await orch.tick();
    await orch.tick();
    orch.stop('human', 'immediate');
    expect(quarantined).toContain('起草文章');
    const state = orch.state() as any;
    expect(state.summary.delivery.status).toBe('pending');
    expect(state.summary.tasks[0].reviewChecklist.complete).toBe(true);
  });
});
