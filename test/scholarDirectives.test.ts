import { describe, expect, it } from 'vitest';
import {
  extractDirectives,
  parseQuery,
  scoreIntents,
  type IntentKey,
  type ParseConfig,
} from '../src/queryParser';

const cfg: ParseConfig = {
  enableCalculator: true,
  intranetNames: new Set(['wiki']),
  brandSet: new Set(['zhihu']),
  remoteSuggestions: true,
};

/**
 * S2-1 判据：指令命中 100%（确定性），非指令查询与现状零差异。
 * 红线：不动 IntentKey 联合类型 / INTENT_KEYS / scoreIntents 打分规则。
 */
describe('S2-1 学术指令前缀', () => {
  it('论文: / scholar: 均确定性命中，value 为查询词', () => {
    for (const raw of [
      '论文: 图神经网络',
      '论文：图神经网络',
      'scholar: attention is all you need',
      'scholar：attention is all you need',
    ]) {
      const r = extractDirectives(raw);
      expect(r.directives).toHaveLength(1);
      expect(r.directives[0].type).toBe('scholar');
      expect(r.directives[0].value).toMatch(/图神经网络|attention is all you need/);
      expect(r.rest).toBe(r.directives[0].value);
    }
  });

  it('允许前置空白，start 指向前缀真实起点', () => {
    const r = extractDirectives('   scholar:  graph neural network');
    expect(r.directives[0].type).toBe('scholar');
    expect(r.directives[0].start).toBe(3);
    expect(r.rest).toBe('graph neural network');
    expect(r.restStart).toBe(13);
  });

  it('空值不视为指令，原样保留在 rest', () => {
    for (const raw of ['论文:', 'scholar:', ' 论文：  ']) {
      const r = extractDirectives(raw);
      expect(r.directives).toEqual([]);
      expect(r.rest).toBe(raw.trimStart());
    }
  });

  it('非指令查询零差异：普通词 / 中段前缀 / 既有单字符指令 / URL', () => {
    const cases = [
      '图神经网络',
      'a 论文: 图神经网络',
      'user@host.com',
      '>设置',
      '@bilibili.com 猫',
      '!g react hooks',
      'https://example.com/论文:foo',
      'SCHOLAR: uppercase',
    ];
    for (const raw of cases) {
      const r = extractDirectives(raw);
      expect(r.directives.some((d) => d.type === 'scholar')).toBe(false);
    }
  });

  it('parseQuery 保留 scholar directive，且不污染 IntentKey 集合', () => {
    const parsed = parseQuery({
      raw: '论文: 图神经网络',
      now: 0,
      locale: 'zh-CN',
      config: cfg,
    } as any);
    expect(parsed.directives.some((d) => d.type === 'scholar')).toBe(true);
    const keys = Object.keys(parsed.intents).sort();
    expect(keys).toEqual(
      (['navigate', 'search', 'local', 'command', 'siteSearch'] as IntentKey[]).sort(),
    );
  });

  it('scoreIntents 对 scholar 前缀不新增意图键（回归护栏）', () => {
    const scores = scoreIntents(
      {
        hasScheme: false,
        isIPv4: false,
        isIPv6: false,
        isLocalhost: false,
        isDomainLike: false,
        tldKnown: false,
        isBrandOnly: false,
        isEmailLike: false,
        trailingDot: false,
        isMath: false,
      } as any,
      [{ type: 'scholar', value: '图神经网络', start: 0, end: 10 }],
      '图神经网络',
      null,
    );
    expect(Object.keys(scores).sort()).toEqual(
      (['navigate', 'search', 'local', 'command', 'siteSearch'] as IntentKey[]).sort(),
    );
  });
});
