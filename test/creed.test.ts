import { describe, expect, it } from 'vitest';
import {
  LAYERS,
  RULES,
  SCENES,
  META_RULE,
  DEFAULT_LAYER,
  DEFAULT_SCENE,
  resolveLayer,
  resolveScene,
  classifyLayer,
  matchScene,
  selfCheckList,
  fullCreed,
  compact,
  sceneCreed,
  chatCreed,
  agentCreed,
} from '../electron/creed/creed.mjs';

describe('准则单一真相源：通用底座 + 场景包', () => {
  it('五层/五条/元规则结构齐备且不可为空', () => {
    expect(LAYERS.map((l) => l.id)).toEqual([
      'workspace',
      'checklist',
      'aesthetic',
      'style-guide',
      'final',
    ]);
    expect(RULES.map((r) => r.id)).toEqual([
      'language',
      'plan-first',
      'engineering',
      'security',
      'verify',
    ]);
    expect(META_RULE.rule).toContain('本该在哪一层被拦住');
    for (const l of LAYERS) expect(l.rule.length).toBeGreaterThan(20);
    for (const r of RULES) expect(r.rule.length).toBeGreaterThan(20);
  });

  it('场景包覆盖六类且每包含审美与判定能发', () => {
    expect(SCENES.map((s) => s.id)).toEqual([
      'writing',
      'visual',
      'video',
      'code',
      'academic',
      'automation',
    ]);
    for (const s of SCENES) {
      expect(s.creed).toContain('判定能发');
      expect(s.keywords.length).toBeGreaterThan(3);
    }
    const video = SCENES.find((s) => s.id === 'video')!;
    expect(video.creed).toContain('片头不超过 3 秒');
    const visual = SCENES.find((s) => s.id === 'visual')!;
    expect(visual.creed).toContain('科技蓝光');
  });

  it('白名单收敛：未知输入回退默认，不抛错', () => {
    expect(resolveLayer('random')).toBe(DEFAULT_LAYER);
    expect(resolveLayer(null)).toBe(DEFAULT_LAYER);
    expect(resolveLayer('aesthetic')).toBe('aesthetic');
    expect(resolveScene('VIDEO')).toBe('video');
    expect(resolveScene('nope')).toBe(DEFAULT_SCENE);
    expect(resolveScene(undefined)).toBe(DEFAULT_SCENE);
  });

  it('场景识别：命中按关键词计数，未命中只走通用', () => {
    expect(matchScene('帮我剪一个短视频，片头字幕').scene).toBe('video');
    expect(matchScene('写一篇关于选题的文章').scene).toBe('writing');
    expect(matchScene('修一下这个 bug 并跑测试').scene).toBe('code');
    const none = matchScene('今天天气怎么样');
    expect(none.scene).toBe(DEFAULT_SCENE);
    expect(none.matched).toBe(false);
    expect(matchScene('x'.repeat(5000)).scene).toBe(DEFAULT_SCENE); // 超长截断后无命中
  });

  it('责任层分类：四类有明确关键词，模糊理由回补拦网', () => {
    expect(classifyLayer('命名不统一，旧稿和可用稿混放').layer).toBe('workspace');
    expect(classifyLayer('交稿前没自检，又犯同样的错').layer).toBe('checklist');
    expect(classifyLayer('科技蓝光不好看，审美不对').layer).toBe('aesthetic');
    expect(classifyLayer('交付前没检查，低级错误').layer).toBe('final');
    const vague = classifyLayer('这个不太行');
    expect(vague.layer).toBe(DEFAULT_LAYER);
    expect(vague.matched).toBe(false);
  });

  it('注入分层：通用短版常驻，场景命中才追加', () => {
    const base = compact();
    expect(base).toContain('简体中文');
    expect(base.length).toBeLessThan(500);
    expect(chatCreed()).toBe('\n\n内置工作准则（每轮遵守）：' + base);
    expect(chatCreed('随便聊聊')).not.toContain('场景准则');
    const videoChat = chatCreed('做一个视频片头');
    expect(videoChat).toContain('场景准则（视频与片头）');
    expect(videoChat).toContain('科技蓝光');
    expect(sceneCreed('general')).toBe('');
    expect(sceneCreed('video')).toContain('片头不超过 3 秒');
  });

  it('agent 按角色裁剪：规划无安全红线细节，验收含不确定 fail，执行含密钥红线', () => {
    const plan = agentCreed('planner');
    const review = agentCreed('reviewer');
    const exec = agentCreed('executor');
    expect(plan).toContain('先给简洁计划');
    expect(plan).not.toContain('硬编码 API Key');
    expect(review).toContain('不确定时倾向 fail');
    expect(review).toContain('审美');
    expect(exec).toContain('硬编码 API Key');
    expect(exec).toContain('已实测');
    expect(agentCreed('planner', 'video')).toContain('场景准则（视频与片头）');
  });

  it('自检清单与长版全文：命中场景时追加场景项，长度受控', () => {
    const general = selfCheckList();
    const withScene = selfCheckList('video');
    expect(general.length).toBe(LAYERS.length + RULES.length + 1);
    expect(withScene.length).toBe(general.length + 1);
    expect(withScene.some((x) => x.includes('场景·视频与片头'))).toBe(true);
    const full = fullCreed();
    expect(full).toContain('【五条工作准则 · 通用】');
    expect(full).toContain('【场景包 · 命中才追加】');
    expect(full.length).toBeLessThanOrEqual(4000);
  });
});
