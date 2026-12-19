import { describe, it, expect } from 'vitest';
import { rankChain, resolvePolicy, publicPolicies } from '../electron/manager/model-policy.mjs';

const chain = [
  { id: 'pro', model: 'opus-4', endpoint: 'https://api.example.com', apiKey: 'sk-secret' },
  { id: 'cheap', model: 'glm-4.7-flash', endpoint: 'https://api.example.com', apiKey: 'sk-cheap' },
  { id: 'fast', model: 'qwen-turbo', endpoint: 'https://api.example.com', apiKey: 'sk-fast' },
];

describe('第二期·省钱优先 / 效率优先模型策略', () => {
  it('省钱优先把 flash 排到 opus 前面，且不改原链', () => {
    const before = chain.map((c) => c.id);
    const ranked = rankChain(chain, 'cost', 'execute');
    expect(ranked[0].id).toBe('cheap');
    expect(ranked.map((c) => c.id)).not.toEqual(before);
    expect(chain.map((c) => c.id)).toEqual(before);
  });

  it('效率优先把 turbo 排在 slow 能力模型前面', () => {
    const withSlow = [
      { id: 'slow', model: 'deepseek-r1' },
      { id: 'quick', model: 'gpt-turbo' },
    ];
    expect(rankChain(withSlow, 'speed', 'execute')[0].id).toBe('quick');
  });

  it('规划/验收角色给能力项一点权重，但仍以策略为主', () => {
    const slowCapable = [
      { id: 'cheap', model: 'glm-flash' },
      { id: 'capable', model: 'claude-opus-4' },
    ];
    const exec = rankChain(slowCapable, 'cost', 'execute').map((c) => c.id);
    const plan = rankChain(slowCapable, 'cost', 'plan').map((c) => c.id);
    expect(exec[0]).toBe('cheap');
    expect(plan).toEqual(exec); // 策略权重仍高于角色微调
  });

  it('未知模型稳定保持原顺序，不猜造价格', () => {
    const unknown = [
      { id: 'a', model: 'my-private-llm' },
      { id: 'b', model: 'another-one' },
    ];
    expect(rankChain(unknown, 'cost').map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('非法策略回退省钱优先，公开清单不含密钥字段', () => {
    expect(resolvePolicy('??').id).toBe('cost');
    const pub = publicPolicies();
    expect(pub.map((p) => p.id)).toEqual(['cost', 'speed']);
    expect(JSON.stringify(pub)).not.toContain('apiKey');
  });

  it('推理档位参与路由但不改写原链', () => {
    const models = [
      { id: 'capable', model: 'claude-opus-4' },
      { id: 'fast', model: 'qwen-turbo' },
    ];
    expect(rankChain(models, 'cost', 'execute', 'deep')[0].id).toBe('capable');
    expect(rankChain(models, 'cost', 'execute', 'fast')[0].id).toBe('fast');
    expect(models.map((item) => item.id)).toEqual(['capable', 'fast']);
  });
});
