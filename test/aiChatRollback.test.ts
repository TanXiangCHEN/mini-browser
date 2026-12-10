//
// S10 对话回退契约（纯逻辑，不依赖网络）：
//   - 按可见轮次下标截断，turns 与模型上下文同步；
//   - 回退事件带 turns / removed / turnIndex，供持久化与 UI 回放；
//   - 本地历史整段替换，不残留已删轮次；
//   - 运行中拒绝，避免工具动作与日志回放在同一时刻互相踩踏。
//
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// 与 aiChatFailover.test.ts 同款：动态模板字符串 import，绕开 .mjs 无声明文件的静态解析
const ROOT = join(process.cwd());
const sessionMod: any = await import(`${ROOT}/electron/aichat/session.mjs`);
const convMod: any = await import(`${ROOT}/electron/aichat/conversations.mjs`);

const FOUR = [
  { role: 'user', text: '第一问', turnId: 't-alpha' },
  { role: 'assistant', text: '第一答', turnId: 't-alpha' },
  { role: 'user', text: '第二问', turnId: 't-beta' },
  { role: 'assistant', text: '第二答', turnId: 't-beta' },
];

describe('session.rollback：按可见轮次截断', () => {
  function make(events: any[] = [], turns: any[] = FOUR) {
    return sessionMod.createAiChatSession({
      initialTurns: turns,
      onEvent: (e: any) => events.push(e),
    });
  }

  it('越界 / 非整数下标拒绝，且不动会话', () => {
    const events: any[] = [];
    const s = make(events);
    for (const bad of [-1, 4, 99, 'x', 1.5, null, undefined]) {
      const r = s.rollback(bad);
      expect(r.ok).toBe(false);
    }
    expect(s.transcript()).toEqual(FOUR);
    expect(s.state().messageCount).toBe(4);
    expect(events.some((e) => e.type === 'rollback')).toBe(false);
  });

  it('回退到第二问：只留第一轮，事件字段完整，上下文同步', () => {
    const events: any[] = [];
    const s = make(events);
    const r = s.rollback(2);
    expect(r.ok).toBe(true);
    expect(r.removed).toBe(2);
    expect(s.transcript()).toEqual(FOUR.slice(0, 2));
    expect(s.state().messageCount).toBe(2);
    const ev = events.find((e) => e.type === 'rollback');
    expect(ev.turnIndex).toBe(2);
    expect(ev.removed).toBe(2);
    expect(ev.turns).toEqual(FOUR.slice(0, 2));
  });

  it('回退到 0 清空可见历史，但会话对象仍可继续用', () => {
    const events: any[] = [];
    const s = make(events);
    expect(s.rollback(0)).toMatchObject({ ok: true, removed: 4 });
    expect(s.transcript()).toEqual([]);
    expect(s.state().messageCount).toBe(0);
    expect(events.filter((e) => e.type === 'tab-unlink-all')).toHaveLength(0); // 没有标签就不发空事件
  });

  it('回退按被删轮次触发文件恢复回调，结果并入事件', () => {
    const calls: string[] = [];
    const events: any[] = [];
    const s = sessionMod.createAiChatSession({
      initialTurns: FOUR,
      onEvent: (e: any) => events.push(e),
      fileRollback: (turnId: string) => {
        calls.push(turnId);
        return { ok: true, turnId, restored: ['f1'], skipped: [], errors: [] };
      },
    });
    const r = s.rollback(2);
    expect(calls).toEqual(['t-beta']); // 只恢复被删轮次，不动保留的第一轮
    expect(r.files.restored).toEqual(['f1']);
    const ev = events.find((e) => e.type === 'rollback');
    expect(ev.files.restored).toEqual(['f1']);
  });

  it('回退重置本轮任务指标与标签痕迹，不回滚累计 token', () => {
    const events: any[] = [];
    const s = make(events);
    s.rollback(3);
    const stats = events.filter((e) => e.type === 'task_stats').at(-1);
    expect(stats.tools).toBe(0);
    expect(stats.rounds).toBe(0);
    // 累计 usage 只由真实调用写入，回退不伪造消耗变化
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(0);
  });
});

describe('conversations：rollback 事件同步本地历史', () => {
  it('整段替换 turns，已删轮次不残留', () => {
    const replaced: { id: string; turns: any[] }[] = [];
    const hook: { emit?: (e: any) => void } = {};
    let kept: any[] = FOUR; // 真实会话先截断 transcript 再发 rollback 事件
    const history = {
      list: () => [{ id: 'c1', title: '对话', createdAt: 1 }],
      get: () => ({ turns: FOUR }),
      replaceTurns: (id: string, turns: any[]) => replaced.push({ id, turns }),
      upsertConv: vi.fn(),
      rename: vi.fn(),
      setWork: vi.fn(),
      remove: vi.fn(),
    };
    const set = convMod.createConversationSet({
      history,
      factory: ({ onEvent }: any) => {
        hook.emit = onEvent;
        return {
          transcript: () => kept,
          state: () => ({ running: false }),
          stop: () => {},
        };
      },
    });
    expect(set.historyFor('c1').turns).toEqual(FOUR);
    kept = FOUR.slice(0, 2);
    hook.emit?.({ type: 'rollback', turnIndex: 2, removed: 2, turns: kept });
    expect(replaced.at(-1)).toEqual({ id: 'c1', turns: FOUR.slice(0, 2) });
  });
});
