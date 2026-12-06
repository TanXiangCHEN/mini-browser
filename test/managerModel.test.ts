import { describe, it, expect } from 'vitest';
import { parsePlan, createPlanner } from '../electron/manager/planner.mjs';
import { parseVerdict, createReviewer } from '../electron/manager/reviewer.mjs';

describe('M2 planner · 结构化拆解', () => {
  it('裸 JSON 数组解析 + 字段白名单收敛（额外字段被丢弃）', () => {
    const tasks = parsePlan(
      JSON.stringify([
        {
          id: 't1',
          title: '扫描文献',
          project: '综述',
          label: 'scan',
          channel: 'peer',
          acceptance: '产出清单',
          apiKey: 'SECRET_SHOULD_DROP',
          endpoint: 'https://evil.example',
        },
        { title: '分组', channel: 'weird-channel' },
      ]),
    );
    expect(tasks).not.toBeNull();
    expect(tasks!.length).toBe(2);
    expect(tasks![0].channel).toBe('peer');
    expect(tasks![0]).not.toHaveProperty('apiKey');
    expect(tasks![0]).not.toHaveProperty('endpoint');
    expect(tasks![1].channel).toBe('local'); // 非法通道归 local
    expect(tasks![1].id).toBe('task-2');
  });

  it('```json 围栏可解析；非数组/空数组/null 一律 fail-closed', () => {
    expect(parsePlan('```json\n[{"title":"A"}]\n```')?.[0].title).toBe('A');
    expect(parsePlan('{"title":"A"}')).toBeNull();
    expect(parsePlan('[]')).toBeNull();
    expect(parsePlan('这是一段解释文字')).toBeNull();
  });

  it('重复 id 不易名冲突，全部保留', () => {
    const tasks = parsePlan(
      JSON.stringify([
        { id: 'x', title: 'A' },
        { id: 'x', title: 'B' },
      ]),
    );
    expect(tasks!.map((t) => t.id)).toEqual(['x', 'x-2']);
  });

  it('未注入 send 时 plan() 抛 PLAN_FAILED；注入后走真实调用', async () => {
    await expect(createPlanner().plan({ goal: 'x' })).rejects.toMatchObject({
      code: 'PLAN_FAILED',
    });
    const planner = createPlanner({
      send: async () => ({ text: '[{"title":"子任务","channel":"local"}]' }),
    });
    const tasks = await planner.plan({ goal: '目标', channels: ['local', 'peer'] });
    expect(tasks[0].title).toBe('子任务');
  });
});

describe('M2 reviewer · 结构化验收', () => {
  it('pass/fail 解析 + reasons 截断 + fail-closed', () => {
    expect(parseVerdict('{"verdict":"pass","reasons":["达标"]}').verdict).toBe('pass');
    const fail = parseVerdict('```json\n{"verdict":"FAIL","reasons":["空","差"]}\n```');
    expect(fail.verdict).toBe('fail');
    expect(fail.parsed).toBe(true);
    const bad = parseVerdict('不是 JSON');
    expect(bad.verdict).toBe('fail');
    expect(bad.parsed).toBe(false);
    expect(bad.reasons.length).toBeGreaterThan(0);
  });

  it('空 artifact 直接 fail，不调用模型', async () => {
    let called = 0;
    const reviewer = createReviewer({
      send: async () => {
        called += 1;
        return { text: '{"verdict":"pass","reasons":[]}' };
      },
    });
    const v = await reviewer.review({ title: 'T', artifact: '', acceptance: '非空' });
    expect(v.verdict).toBe('fail');
    expect(v.ok).toBe(false);
    expect(called).toBe(0);
  });

  it('非空 artifact 走模型；模型解析不出时保守 fail（不误通过）', async () => {
    const okReviewer = createReviewer({
      send: async () => ({ text: '{"verdict":"pass","reasons":["符合标准"]}' }),
    });
    expect((await okReviewer.review({ artifact: '成果内容', title: 'T' })).verdict).toBe('pass');
    const ambiguous = createReviewer({ send: async () => ({ text: '可能是好的' }) });
    const v = await ambiguous.review({ artifact: '成果内容', title: 'T' });
    expect(v.verdict).toBe('fail');
    expect(v.parsed).toBe(false);
  });

  it('模型抛错时保守 fail 且理由截断，不抛出中断编排', async () => {
    const reviewer = createReviewer({
      send: async () => {
        throw new Error('x'.repeat(1000));
      },
    });
    const v = await reviewer.review({ artifact: '成果内容', title: 'T' });
    expect(v.verdict).toBe('fail');
    expect(v.ok).toBe(false);
    expect(v.reasons[0].length).toBeLessThanOrEqual(200);
  });
});
