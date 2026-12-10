import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  listCliAgents,
  matchCliAgent,
  buildCliPrompt,
  createCliRunner,
} from '../electron/manager/cli-agents.mjs';
import { createExecutor } from '../electron/manager/executor.mjs';

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  kill() { this.killed = true; return true; }
}

const participants = [
  { id: 'c1', name: '代码 agent', adapter: 'cli', command: 'codex', args: ['-p', '{prompt}'], role: 'engineer' },
  { id: 'c2', name: '坏参数', adapter: 'cli', command: 'rea', args: ['--api-key', 'sk-secret', '{prompt}'] },
  { id: 'c3', name: '换行命令', adapter: 'cli', command: 'echo\nrm -rf /' },
  { id: 'j1', name: '远程嘉宾', adapter: 'join', command: 'whatever' },
];

describe('第二期·桌面 CLI 成员唤醒', () => {
  it('只取白名单 CLI 成员，过滤密钥参数与危险命令', () => {
    const agents = listCliAgents(participants);
    expect(agents.map((a) => a.id)).toEqual(['c1', 'c2']);
    expect(agents[0].args).toEqual(['-p', '{prompt}']);
    expect(JSON.stringify(agents)).not.toContain('sk-secret');
    expect(JSON.stringify(agents)).not.toContain('rm -rf');
  });

  it('按指派成员 id / 名字匹配，未知不猜', () => {
    const agents = listCliAgents(participants);
    expect(matchCliAgent(agents, { assignee: 'peer:c1' })?.id).toBe('c1');
    expect(matchCliAgent(agents, { assigneeName: '代码 agent' })?.id).toBe('c1');
    expect(matchCliAgent(agents, { assignee: 'peer:unknown' })).toBeNull();
  });

  it('派单提示词带标题与验收标准且截断', () => {
    const p = buildCliPrompt({ title: '写综述', acceptance: '有目录' }, '总目标');
    expect(p).toContain('写综述');
    expect(p).toContain('有目录');
    expect(buildCliPrompt({ title: 'x'.repeat(9000) }).length).toBeLessThanOrEqual(4000);
  });

  it('唤醒成功后成果写回群，owner 显示真实成员名', async () => {
    const writes: any[] = [];
    const child = new FakeChild();
    const spawn = () => {
      queueMicrotask(() => {
        child.stdout.emit('data', '综述目录已完成');
        child.emit('close', 0);
      });
      return child;
    };
    const runner = createCliRunner({ spawn, report: (i: any) => { writes.push(i); return { ok: true }; } });
    const agents = listCliAgents(participants);
    const r = await runner.run(agents[0], { id: 't1', title: '写综述' }, { group: 'grp-1' });
    expect(r.ok).toBe(true);
    expect(r.text).toContain('综述目录');
    expect(writes[0].group).toBe('grp-1');
    expect(writes[0].name).toBe('代码 agent');
    expect(writes[0].content).toContain('综述目录');
    expect(runner.pending()).toBe(0);

    const ex = createExecutor({
      send: async () => ({ text: '模型成果' }),
      agentDispatch: async (task: any) =>
        task.assignee === 'peer:c1' ? { ok: true, text: '综述目录', agent: '代码 agent' } : null,
      agentOwner: (task: any) => task.assignee === 'peer:c1' ? '代码 agent' : '',
    });
    const dispatched = await ex.dispatch({ id: 't2', channel: 'local', assignee: 'peer:c1', title: '写综述' });
    expect((dispatched as any).owner).toBe('代码 agent');
    expect((await ex.collect({ taskId: 't2' }))?.artifact).toBe('综述目录');
  });

  it('非 CLI 任务继续走本地模型；CLI 失败不静默顶替', async () => {
    const ex = createExecutor({
      send: async () => ({ text: '模型成果' }),
      agentDispatch: async (task: any) =>
        task.assignee === 'peer:c1' ? { ok: false, code: 'CLI_FAILED' } : null,
    });
    const ok = await ex.dispatch({ id: 'a', channel: 'local', title: '普通任务' });
    expect((await ex.collect({ taskId: 'a' }))?.artifact).toBe('模型成果');
    await ex.dispatch({ id: 'b', channel: 'local', assignee: 'peer:c1', title: 'CLI 任务' });
    expect(await ex.collect({ taskId: 'b' })).toBeNull();
    expect(ok.ok).toBe(true);
  });

  it('立即终止会 kill 在跑的子进程', async () => {
    const child = new FakeChild();
    const runner = createCliRunner({ spawn: () => child, timeoutMs: 60_000 });
    void runner.run(listCliAgents(participants)[0], { id: 't' }, {});
    await new Promise((r) => setTimeout(r, 0));
    expect(runner.pending()).toBe(1);
    runner.killAll();
    expect(child.killed).toBe(true);
    child.emit('close', 1); // 让挂起的 Promise 收尾，避免测试句柄悬挂
  });
});
