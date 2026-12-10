//
// 第一期：成员统一视图 / 管理员风格 / 用户指定任务 纯逻辑契约
//   - 成员清单脱敏：endpoint / apiKey / joinToken / command 不出现在任何字段
//   - 勾选解析 fail-closed：未知 id 忽略，通道按成员种类派生
//   - 管理员风格：非法回退 balanced，验收提示词所有风格都保留 fail 底线
//   - 用户任务优先：与规划任务合并时用户任务在前、按 id 去重、有上限
//
import { describe, expect, it } from 'vitest';
import {
  buildMembers,
  resolveSelection,
  localMembersFromConnections,
  peerMembersFromParticipants,
} from '../electron/manager/members.mjs';
import { resolveStyle, styleReviewInstruction, publicStyles } from '../electron/manager/style.mjs';
import { normalizeManualTasks, mergeTasks, markAdminTasks } from '../electron/manager/manual-tasks.mjs';

describe('成员统一视图：脱敏与勾选', () => {
  it('合并两类成员，id 带来源前缀，敏感字段全部剔除', () => {
    const members = buildMembers({
      connections: [
        {
          id: 'c1',
          label: '主模型',
          model: 'deepseek-v4',
          endpoint: 'https://secret.example/v1',
          apiKey: 'sk-SECRET',
          keyRef: 'vault-ref',
          hasKey: true,
          ready: true,
        },
      ],
      participants: [
        {
          id: 'p1',
          name: '代码 agent',
          role: ' engineer ',
          capability: 'code',
          joinToken: 'JOIN_SECRET',
          apiKey: 'sk-PEER',
          command: 'cmd.exe',
          args: ['/c', 'evil'],
          hasToken: true,
        },
      ],
    });
    expect(members.map((m) => m.id)).toEqual(['local:c1', 'peer:p1']);
    const serialized = JSON.stringify(members);
    for (const leak of ['secret.example', 'sk-SECRET', 'vault-ref', 'JOIN_SECRET', 'sk-PEER', 'cmd.exe', 'evil']) {
      expect(serialized).not.toContain(leak);
    }
    expect(members[0].kind).toBe('local');
    expect(members[1].kind).toBe('peer');
    expect(members[1].role).toBe('engineer');
  });

  it('手动添加的本地成员可移除，设置里的连接不可从面板移除', () => {
    const local = localMembersFromConnections([
      { id: 'primary', model: 'm1' },
      { id: 'mgr-abc', model: 'm2' },
    ]);
    expect(local.find((m) => m.id === 'local:primary')?.removable).toBe(false);
    expect(local.find((m) => m.id === 'local:mgr-abc')?.removable).toBe(true);
  });

  it('勾选解析只认清单内 id，并派生 local/peer 通道', () => {
    const members = buildMembers({
      connections: [{ id: 'c1', label: '本地', model: 'm' }],
      participants: [{ id: 'p1', name: '嘉宾', hasToken: true }],
    });
    const picked = resolveSelection(members, ['local:c1', 'peer:p1', 'unknown', 'local:c1']);
    expect(picked.members.map((m) => m.id)).toEqual(['local:c1', 'peer:p1']);
    expect(picked.channels).toEqual(['local', 'peer']);
    expect(resolveSelection(members, ['bogus']).channels).toEqual([]);
  });

  it('嘉宾清单为空或异常输入时不抛错', () => {
    expect(peerMembersFromParticipants(undefined)).toEqual([]);
    expect(buildMembers({}).length).toBe(0);
  });
});

describe('管理员风格', () => {
  it('非法风格回退 balanced，公开清单不含提示词正文', () => {
    expect(resolveStyle('nonsense').id).toBe('balanced');
    expect(resolveStyle('rigorous').id).toBe('rigorous');
    const list = publicStyles();
    expect(list.length).toBeGreaterThanOrEqual(3);
    for (const s of list) expect(Object.keys(s).sort()).toEqual(['hint', 'id', 'label']);
  });

  it('所有风格的验收提示词都保留 fail 底线', () => {
    for (const s of publicStyles()) {
      expect(styleReviewInstruction(s.id)).toContain('fail');
    }
  });
});

describe('用户指定任务与管理员分配', () => {
  const members = buildMembers({
    connections: [{ id: 'c1', model: 'm' }],
    participants: [{ id: 'p1', name: '代码 agent', capability: 'code' }],
  });

  it('用户任务按成员白名单指派：非法 assignee 回退 local', () => {
    const tasks = normalizeManualTasks(
      [
        { title: '写代码', assignee: 'peer:p1' },
        { title: '总结', assignee: 'not-a-member' },
      ],
      members,
    );
    expect(tasks[0].origin).toBe('user');
    expect(tasks[0].channel).toBe('peer');
    expect(tasks[0].assigneeName).toBe('代码 agent');
    expect(tasks[1].channel).toBe('local');
    expect(tasks[1].assignee).toBe('');
  });

  it('用户任务优先于规划任务，按 id 去重且有上限', () => {
    const user = normalizeManualTasks([{ id: 'same', title: '用户版' }], members);
    const admin = markAdminTasks([{ id: 'same', title: '模型版' }, { id: 't2', title: '第二项' }]);
    expect(admin[0].origin).toBe('admin');
    const merged = mergeTasks(user, admin, 20);
    expect(merged.map((t) => t.id)).toEqual(['same', 't2']);
    expect(merged[0].title).toBe('用户版');
  });

  it('数量上限 20，超出的用户任务被丢弃', () => {
    const raw = Array.from({ length: 30 }, (_, i) => ({ title: '任务' + i }));
    expect(normalizeManualTasks(raw, members).length).toBe(20);
  });
});
