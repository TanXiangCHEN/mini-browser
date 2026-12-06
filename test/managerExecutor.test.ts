import { describe, it, expect } from 'vitest';
import { isLoopbackEndpoint, createExecutor } from '../electron/manager/executor.mjs';

describe('M3 executor · 端点白名单', () => {
  it('回环地址放行，公网地址一律拒绝', () => {
    expect(isLoopbackEndpoint('')).toBe(true);
    expect(isLoopbackEndpoint('http://127.0.0.1:17861')).toBe(true);
    expect(isLoopbackEndpoint('localhost:11434')).toBe(true);
    expect(isLoopbackEndpoint('http://[::1]:8080')).toBe(true);
    expect(isLoopbackEndpoint('https://api.openai.com/v1')).toBe(false);
    expect(isLoopbackEndpoint('http://192.168.1.10:8000')).toBe(false);
    expect(isLoopbackEndpoint('not a url')).toBe(false);
  });
});

describe('M3 executor · local 通道', () => {
  it('派单 → 模型执行 → collect 回读 artifact', async () => {
    const exec = createExecutor({
      send: async () => ({ text: '这是可验收的成果正文。' }),
    });
    const d = await exec.dispatch({
      id: 't1',
      channel: 'local',
      title: '写清单',
      acceptance: '含 3 项',
    });
    expect(d.ok).toBe(true);
    expect(d.channel).toBe('local');
    const c = await exec.collect({ taskId: 't1' });
    expect(c?.artifact).toBe('这是可验收的成果正文。');
    expect(c?.status).toBe('done');
    expect(exec.pendingCount()).toBe(0);
  });

  it('未完工/空成果 collect 返回 null；模型抛错不中断', async () => {
    const exec = createExecutor({ send: async () => ({ text: '   ' }) });
    await exec.dispatch({ id: 't1', channel: 'local', title: '空成果' });
    expect(await exec.collect({ taskId: 't1' })).toBeNull();

    const bad = createExecutor({
      send: async () => {
        throw new Error('boom');
      },
    });
    expect((await bad.dispatch({ id: 't2', channel: 'local', title: 'x' })).ok).toBe(true);
    expect(await bad.collect({ taskId: 't2' })).toBeNull();
  });

  it('未注入 send 时派单返回 CHANNEL_UNAVAILABLE', async () => {
    const d = await createExecutor().dispatch({ id: 't1', channel: 'local', title: 'x' });
    expect(d.ok).toBe(false);
    expect(d.code).toBe('CHANNEL_UNAVAILABLE');
  });

  it('artifact 截断到 4000 字', async () => {
    const exec = createExecutor({ send: async () => ({ text: '甲'.repeat(9000) }) });
    await exec.dispatch({ id: 't1', channel: 'local', title: 'x' });
    const c = await exec.collect({ taskId: 't1' });
    expect(c?.artifact.length).toBe(4000);
  });
});

describe('M3 executor · peer 通道与降级', () => {
  const makeRt = () => {
    let tasks: any[] = [];
    return {
      taskAction: async (input: any) => {
        if (input.action !== 'create') return { ok: false };
        const t = { id: 'rt-' + tasks.length, title: input.title, status: 'open', artifact: '' };
        tasks.push(t);
        return { ok: true, task: { ...t } };
      },
      taskList: () => tasks.map((t) => ({ ...t })),
      complete: (id: string, artifact: string) => {
        const t = tasks.find((x) => x.id === id);
        if (t) {
          t.status = 'done';
          t.artifact = artifact;
        }
      },
    };
  };

  it('peer 建单 → /report 完工 → collect 回读 artifact', async () => {
    const rt = makeRt();
    const exec = createExecutor({ roundtable: rt });
    const d = await exec.dispatch({
      id: 'm1',
      channel: 'peer',
      title: '嘉宾任务',
      endpoint: 'http://127.0.0.1:17861',
    });
    expect(d.ok).toBe(true);
    expect(d.channel).toBe('peer');
    expect(await exec.collect({ taskId: 'm1', channel: 'peer' })).toBeNull(); // 未完工
    rt.complete('rt-0', '嘉宾回报的成果');
    const c = await exec.collect({ taskId: 'm1', channel: 'peer' });
    expect(c?.artifact).toBe('嘉宾回报的成果');
    expect(c?.channel).toBe('peer');
  });

  it('peer 不可用自动降级 local', async () => {
    const exec = createExecutor({ send: async () => ({ text: '本地兜底成果' }) });
    const d = await exec.dispatch({ id: 'm2', channel: 'peer', title: '任务' });
    expect(d.ok).toBe(true);
    expect(d.channel).toBe('local');
    const c = await exec.collect({ taskId: 'm2' });
    expect(c?.artifact).toBe('本地兜底成果');
  });

  it('peer 公网端点硬拒绝，不降级（安全边界不可绕过）', async () => {
    let sendCalled = 0;
    const exec = createExecutor({
      roundtable: makeRt(),
      send: async () => {
        sendCalled += 1;
        return { text: '不该执行' };
      },
    });
    const d = await exec.dispatch({
      id: 'm3',
      channel: 'peer',
      title: '任务',
      endpoint: 'https://evil.example/v1',
    });
    expect(d.ok).toBe(false);
    expect(d.code).toBe('CHANNEL_UNAVAILABLE');
    expect(sendCalled).toBe(0);
  });

  it('peer 未完工时 collect 不谎报，返回 null', async () => {
    const rt = makeRt();
    const exec = createExecutor({ roundtable: rt });
    await exec.dispatch({ id: 'm4', channel: 'peer', title: '任务' });
    expect(await exec.collect({ taskId: 'm4', channel: 'peer' })).toBeNull();
    expect(exec.pendingCount()).toBe(1);
  });
});
