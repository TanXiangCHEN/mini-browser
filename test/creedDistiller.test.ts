import { describe, expect, it } from 'vitest';
import { distill, distillConversation, distillRun } from '../electron/creed/distiller.mjs';
import { createRuleStore } from '../electron/creed/rule-store.mjs';
import { parseRulesJson } from '../electron/creed/style-rules.mjs';
import { agentCreed } from '../electron/creed/creed.mjs';

function memFs(initial: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initial));
  return {
    files,
    mkdirSync: (_p: string) => {},
    readFileSync: (p: string) => {
      const v = files.get(p);
      if (v === undefined) throw new Error('ENOENT');
      return v;
    },
    writeFileSync: (p: string, d: string) => {
      files.set(p, d);
    },
  };
}

describe('C4 · 工作模式经验蒸馏', () => {
  it('从失败与纠正信号蒸馏规则，脱敏且只记拦网文本', () => {
    const r = distillConversation({
      goal: '写一篇选题文章',
      turns: [
        { role: 'user', text: '帮我写一篇选题文章' },
        { role: 'assistant', text: '已完成草稿' },
        { role: 'user', text: '不对，交稿前没自检，又犯同样的错误' },
        {
          role: 'assistant',
          text: '重试失败：端点 sk-abcdefghijklmnop https://example.com/key 无法访问',
        },
      ],
    });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(false);
    expect(r.rules.length).toBeGreaterThan(0);
    expect(r.rules.length).toBeLessThanOrEqual(3);
    expect(r.rules.every((x) => x.source === 'distill:chat')).toBe(true);
    expect(JSON.stringify(r.rules)).not.toContain('sk-abcdefghijklmnop');
    expect(JSON.stringify(r.rules)).not.toContain('https://example.com');
    expect(r.distilled[0].text).toContain('判定能发');
  });

  it('没有失败或纠正信号就不制造噪声规则', () => {
    const r = distillConversation({
      turns: [
        { role: 'user', text: '写一篇选题文章' },
        { role: 'assistant', text: '已完成，结构完整' },
      ],
    });
    expect(r.skipped).toBe(true);
    expect(r.rules).toEqual([]);
    expect(r.reason).toContain('不制造噪声');
  });

  it('统一入口按 kind 分流，未知来源 fail-closed', () => {
    expect(distill({ kind: 'chat', turns: [] }).skipped).toBe(true);
    expect(distill({ kind: '???' }).ok).toBe(false);
  });
});

describe('C4 · 项目群经验蒸馏', () => {
  const summary = {
    goal: '写一篇综述',
    tasks: [
      { title: '起草', status: 'accepted', note: '', reviewChecklist: { failed: [] } },
      {
        title: '校对',
        status: 'rejected',
        note: '配色审美不对，科技蓝光喧宾夺主',
        reviewChecklist: {
          failed: [{ id: 'layer-aesthetic', reason: '没有写清什么才算对' }],
        },
      },
    ],
    delivery: {
      status: 'pending',
      items: [{ id: 'report-written', ok: false, reason: '报告写入失败' }],
    },
  };

  it('从驳回理由、自检未过项与终检未过项提炼规则', () => {
    const r = distillRun({ summary });
    expect(r.ok).toBe(true);
    expect(r.rules.length).toBeGreaterThanOrEqual(2);
    expect(r.rules.every((x) => x.source === 'distill:run')).toBe(true);
    expect(r.rules.some((x) => x.layer === 'aesthetic')).toBe(true);
    expect(r.rules.some((x) => x.text.includes('报告写入失败'))).toBe(true);
  });

  it('终检可交付且无失败任务时不蒸馏', () => {
    const r = distillRun({
      summary: {
        goal: '修 bug',
        tasks: [{ status: 'accepted', note: '' }],
        delivery: { status: 'ready', items: [] },
      },
    });
    expect(r.skipped).toBe(true);
    expect(r.rules).toEqual([]);
  });

  it('蒸馏出的规则与 C3 同格式去重后可直接注入', () => {
    const r = distillRun({ summary });
    const injected = agentCreed('reviewer', 'writing', r.rules);
    expect(injected).toContain(r.rules[0].text.slice(0, 40));
    expect(injected).toContain('判定能发');
  });
});

describe('C4 · 共用规则存储', () => {
  const file = 'C:/tmp/creed/rules.json';

  it('坏 JSON 按空规则处理，写入只含白名单字段', () => {
    const fs = memFs({ [file]: '{oops' });
    const store = createRuleStore({ file, fs });
    expect(store.load()).toEqual([]);
    const saved = store.persist(
      distillConversation({
        turns: [{ role: 'user', text: '不对，交稿前没自检' }],
      }).rules,
    );
    expect(saved.length).toBeGreaterThan(0);
    expect(parseRulesJson(fs.files.get(file)!).length).toBe(saved.length);
    expect(fs.files.get(file)).not.toContain('endpoint');
  });

  it('两个入口的蒸馏结果合并去重且不超过 12 条', () => {
    const fs = memFs();
    const store = createRuleStore({ file, fs });
    const chat = distillConversation({ turns: [{ role: 'user', text: '不对，交稿前没自检' }] });
    const run = distillRun({
      summary: { tasks: [{ status: 'rejected', note: '不对，交稿前没自检' }] },
    });
    const merged = store.persist([...store.load(), ...chat.rules, ...run.rules]);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toContain('自检');
  });
});
