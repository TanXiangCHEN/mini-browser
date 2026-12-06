import { describe, expect, it } from 'vitest';

import { createSummarizer } from '../electron/manager/summarizer.mjs';
import { createSqliteStore } from '../electron/manager/sqlite-store.mjs';

/**
 * M5 总结交付单测：报告落盘（只记归因无密钥）、群汇报摘要、SQLite store 接口一致。
 * 用注入的 fs / openDatabase 假实现，不依赖真实 Electron / SQLite 运行时。
 */

function fakeFs() {
  const files = new Map<string, string>();
  return {
    files,
    mkdirSync: () => {},
    writeFileSync: (p: string, d: string) => {
      files.set(p, d);
    },
  };
}

const sampleSummary = {
  runId: 'run-20261206',
  goal: '生成文献综述目录',
  startedAt: 1_000,
  endedAt: 61_000,
  elapsedMs: 60_000,
  endReason: 'deadline',
  stats: {
    planned: 2,
    dispatched: 3,
    accepted: 1,
    rejected: 1,
    timedOut: 0,
    exhausted: 0,
    interrupted: 0,
    errors: 0,
  },
  tasks: [
    {
      id: 't1',
      title: '综述目录',
      channel: 'peer',
      status: 'accepted',
      attempts: 0,
      artifactChars: 120,
      note: '验收通过',
      reviewOrigin: 'model',
    },
    {
      id: 't2',
      title: '案例整理',
      channel: 'local',
      status: 'failed',
      attempts: 3,
      artifactChars: 0,
      note: '重试次数已用尽',
      reviewOrigin: 'human',
    },
  ],
};

describe('M5 summarizer 报告落盘', () => {
  it('写 summary.md 与 evidence.json，evidence 只记归因字段不泄漏密钥/prompt', () => {
    const fsm = fakeFs();
    const sum = createSummarizer({ dir: '/runs', fs: fsm as any, now: () => 99_000 });
    const r = sum.writeReport(sampleSummary, [
      { event: 'task:accepted', at: 1_500, taskId: 't1' },
      { event: 'task:gate-failed', at: 2_000, taskId: 't2', code: 'GATE_FAILED' },
    ]);
    expect(r.ok).toBe(true);
    expect(r.summaryPath).toContain('summary.md');
    expect(r.evidencePath).toContain('evidence.json');
    const md = fsm.files.get(r.summaryPath!)!;
    expect(md).toContain('生成文献综述目录');
    expect(md).toContain('综述目录');
    expect(md).toContain('1 分 0 秒');
    const ev = JSON.parse(fsm.files.get(r.evidencePath!)!);
    expect(ev.generatedAt).toBe(99_000);
    expect(ev.tasks[0]).toMatchObject({
      taskId: 't1',
      channel: 'peer',
      verdict: 'pass',
      reviewOrigin: 'model',
      artifactChars: 120,
    });
    expect(ev.tasks[1].verdict).toBe('fail');
    // 绝不透传原始 note / artifact / key / prompt
    const raw = JSON.stringify(ev);
    expect(raw).not.toContain('验收通过');
    expect(raw).not.toContain('sk-');
    expect(raw).not.toContain('apiKey');
    expect(ev.audit[0]).toMatchObject({ event: 'task:accepted', taskId: 't1' });
  });

  it('拒绝无 runId 的摘要，不落盘', () => {
    const fsm = fakeFs();
    const sum = createSummarizer({ dir: '/runs', fs: fsm as any });
    expect(sum.writeReport({ goal: 'x' }).ok).toBe(false);
    expect(fsm.files.size).toBe(0);
  });
});

describe('M5 summarizer 群内汇报', () => {
  it('以任务管理者署名发 /report 摘要，不回灌 artifact 全文', async () => {
    const calls: any[] = [];
    const sum = createSummarizer({
      dir: '/runs',
      fs: fakeFs() as any,
      report: (input) => {
        calls.push(input);
        return { ok: true };
      },
    });
    const r = (await sum.announce(sampleSummary)) as any;
    expect(r.ok).toBe(true);
    expect(calls[0].name).toBe('任务管理者');
    expect(calls[0].project).toBe('自动化任务总结');
    expect(calls[0].content).toContain('完成 1 项');
    expect(calls[0].content.length).toBeLessThan(800);
  });

  it('未接 report 时跳过不报错', async () => {
    const sum = createSummarizer({ dir: '/runs', fs: fakeFs() as any });
    expect(((await sum.announce(sampleSummary)) as any).skipped).toBe(true);
  });
});

describe('M5 SQLite store 接口与内存版一致', () => {
  it('createRun / saveTasks / audit 深拷贝与回读正确', () => {
    // 用最小内存 SQL 假后端，只验证 store 的调用形状与深拷贝语义
    const rows = { runs: new Map(), tasks: new Map(), audit: new Map() };
    const fakeDb = {
      kind: 'fake',
      pragma: () => {},
      exec: (sql: string) => {
        if (/DELETE FROM runs/.test(sql)) {
          rows.runs.clear();
          rows.tasks.clear();
          rows.audit.clear();
        }
      },
      prepare: (sql: string) => {
        if (/INSERT INTO runs/.test(sql))
          return {
            run: (id: string, payload: string) => rows.runs.set(id, payload),
          };
        if (/SELECT payload FROM runs WHERE/.test(sql))
          return {
            get: (id: string) => (rows.runs.has(id) ? { payload: rows.runs.get(id) } : undefined),
          };
        if (/SELECT payload FROM runs$/.test(sql))
          return { all: () => [...rows.runs.values()].map((payload) => ({ payload })) };
        if (/INSERT INTO tasks/.test(sql))
          return {
            run: (rid: string, tid: string, payload: string) =>
              rows.tasks.set(rid + '|' + tid, payload),
          };
        if (/SELECT payload FROM tasks/.test(sql))
          return {
            all: (rid: string) =>
              [...rows.tasks.entries()]
                .filter(([k]) => k.startsWith(rid + '|'))
                .map(([, p]) => ({ payload: p })),
          };
        if (/DELETE FROM tasks/.test(sql))
          return {
            run: (rid: string) => {
              for (const k of [...rows.tasks.keys()])
                if (k.startsWith(rid + '|')) rows.tasks.delete(k);
            },
          };
        if (/MAX\(seq\)/.test(sql))
          return {
            get: (rid: string) => ({
              n: [...rows.audit.keys()].filter((k) => k.startsWith(rid + '|')).length,
            }),
          };
        if (/INSERT INTO audit/.test(sql))
          return {
            run: (rid: string, seq: number, payload: string) =>
              rows.audit.set(rid + '|' + seq, payload),
          };
        if (/SELECT payload FROM audit/.test(sql))
          return {
            all: (rid: string) =>
              [...rows.audit.entries()]
                .filter(([k]) => k.startsWith(rid + '|'))
                .map(([, p]) => ({ payload: p })),
          };
        throw new Error('unexpected SQL: ' + sql);
      },
      transaction: (fn: Function) => () => fn(),
      close: () => {},
    };
    const store = createSqliteStore({
      dir: '/tmp-manager',
      mkdir: () => {},
      openDatabase: () => fakeDb as any,
    });
    store.createRun({ runId: 'r', status: 'planning' });
    store.saveTasks('r', [{ id: 't', status: 'pending', attempts: 0 }]);
    const tasks = store.getTasks('r');
    tasks[0].status = 'hacked';
    expect(store.getTasks('r')[0].status).toBe('pending');
    store.appendAudit('r', { event: 'run:start', at: 1 });
    expect(store.auditFor('r')[0].event).toBe('run:start');
    expect(store.updateRun('r', { status: 'done' })!.status).toBe('done');
    expect(store.getRun('r')!.status).toBe('done');
    expect(store.backendKind()).toBe('fake');
    store.close();
  });
});
