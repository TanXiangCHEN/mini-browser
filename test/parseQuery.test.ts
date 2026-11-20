import { describe, expect, it, vi } from 'vitest';
import {
  extractDirectives,
  parseQuery,
  type ParseConfig,
  type ParseResult,
} from '../src/queryParser';

const cfg: ParseConfig = {
  enableCalculator: true,
  intranetNames: new Set(['wiki']),
  brandSet: new Set(['zhihu']),
  remoteSuggestions: true,
};

const parse = (raw: string, extra: Partial<Parameters<typeof parseQuery>[0]> = {}): ParseResult =>
  parseQuery({
    raw,
    now: 0,
    locale: 'zh-CN',
    config: cfg,
    ...extra,
  });

const totalIntent = (r: ParseResult): number => Object.values(r.intents).reduce((a, b) => a + b, 0);

describe('extractDirectives', () => {
  it('>设置', () => {
    const r = extractDirectives('>设置');
    expect(r.directives).toEqual([{ type: 'command', value: '设置', start: 0, end: 3 }]);
    expect(r.rest).toBe('');
    expect(r.restStart).toBe(3);
  });

  it('>打开 设置：command 取整段剩余文本', () => {
    const r = extractDirectives('>打开 设置');
    expect(r.directives).toEqual([{ type: 'command', value: '打开 设置', start: 0, end: 6 }]);
    expect(r.rest).toBe('');
    expect(r.restStart).toBe(6);
  });

  it('＞ 设置：全角指令符 + 空白', () => {
    const r = extractDirectives('＞ 设置');
    expect(r.directives).toEqual([{ type: 'command', value: '设置', start: 0, end: 4 }]);
    expect(r.rest).toBe('');
    expect(r.restStart).toBe(4);
  });

  it('@bilibili.com 猫', () => {
    const r = extractDirectives('@bilibili.com 猫');
    expect(r.directives).toEqual([{ type: 'site', value: 'bilibili.com', start: 0, end: 13 }]);
    expect(r.rest).toBe('猫');
    expect(r.restStart).toBe(14);
  });

  it('!g react hooks', () => {
    const r = extractDirectives('!g react hooks');
    expect(r.directives).toEqual([{ type: 'bang', value: 'g', start: 0, end: 2 }]);
    expect(r.rest).toBe('react hooks');
    expect(r.restStart).toBe(3);
  });

  it("前导空白：'   >帮助'", () => {
    const r = extractDirectives('   >帮助');
    expect(r.directives).toEqual([{ type: 'command', value: '帮助', start: 3, end: 6 }]);
    expect(r.rest).toBe('');
    expect(r.restStart).toBe(6);
  });

  it('a > b / user@host.com 不识别', () => {
    expect(extractDirectives('a > b').directives).toEqual([]);
    expect(extractDirectives('a > b').rest).toBe('a > b');
    expect(extractDirectives('user@host.com').directives).toEqual([]);
    expect(extractDirectives('user@host.com').rest).toBe('user@host.com');
  });

  it('单独的 > 与 @ 不识别，原样进 rest', () => {
    const gt = extractDirectives('>');
    expect(gt.directives).toEqual([]);
    expect(gt.rest).toBe('>');
    expect(gt.restStart).toBe(0);

    const at = extractDirectives('@');
    expect(at.directives).toEqual([]);
    expect(at.rest).toBe('@');
    expect(at.restStart).toBe(0);
  });

  it('> @site 只抽第一个', () => {
    const r = extractDirectives('> @site');
    expect(r.directives).toHaveLength(1);
    expect(r.directives[0].type).toBe('command');
    expect(r.directives[0].value).toBe('@site');
    expect(r.rest).toBe('');
    expect(r.restStart).toBe(7);
  });
});

describe('parseQuery 主流程', () => {
  it('ＧitＨub．com 端到端：navigate 高', () => {
    const r = parse('ＧitＨub．com');
    expect(r.normalized).toBe('github.com');
    expect(r.rest).toBe('ＧitＨub．com');
    expect(r.restStart).toBe(0);
    expect(r.directives).toEqual([]);
    expect(r.intents.navigate).toBeGreaterThan(0.9);
    expect(r.variants.some((v) => v.kind === 'norm')).toBe(true);
    expect(r.variants.some((v) => v.kind === 'raw')).toBe(true);
    expect(r.notes).toEqual([]);
    expect(r.tokens.map((t) => t.text)).toEqual(['github', 'com']);
    expect(totalIntent(r)).toBeCloseTo(1, 9);
  });

  it('>设置：command 高、rest 为空', () => {
    const r = parse('>设置');
    expect(r.directives).toHaveLength(1);
    expect(r.directives[0].type).toBe('command');
    expect(r.rest).toBe('');
    expect(r.restStart).toBe(3);
    expect(r.intents.command).toBeGreaterThan(0.9);
    expect(totalIntent(r)).toBeCloseTo(1, 9);
  });

  it('!g react hooks：bang 参与打分并给出 engineHint', () => {
    const r = parse('!g react hooks');
    expect(r.directives).toHaveLength(1);
    expect(r.directives[0]).toMatchObject({ type: 'bang', value: 'g' });
    expect(r.engineHint).toBe('g');
    expect(r.rest).toBe('react hooks');
    expect(r.intents.search).toBeGreaterThanOrEqual(0.9);
    expect(r.intents.navigate).toBe(0);
    expect(r.intents.command).toBe(0);
    expect(totalIntent(r)).toBeCloseTo(1, 9);
  });

  it('空串返回空态且不抛', () => {
    const r = parse('');
    expect(r.notes).toContain('empty');
    expect(r.tokens).toEqual([]);
    expect(r.directives).toEqual([]);
    expect(r.variants).toEqual([]);
    expect(r.normalized).toBe('');
    expect(r.offsetMap).toEqual(Int32Array.from([0]));
    expect(r.plan.localChannels).toContain('hot');
    expect(r.plan.localChannels).toContain('trie');
    expect(r.intents.search).toBeGreaterThan(0);
  });

  it('纯空白也返回空态', () => {
    const r = parse('   \t\n');
    expect(r.notes).toContain('empty');
    expect(r.rest).toBe('');
    expect(r.tokens).toEqual([]);
    expect(r.variants).toEqual([]);
  });

  it('localHint 抛异常时结果仍可用', () => {
    const port = {
      prefixHit: (): never => {
        throw new Error('boom');
      },
    };
    const r = parse('github.com', { localHint: port });
    expect(r.normalized).toBe('github.com');
    expect(r.intents.navigate).toBeGreaterThan(0.9);
    expect(r.tokens.length).toBeGreaterThan(0);
  });

  it('localHint 返回异常值按 null 处理', () => {
    const port = {
      prefixHit: () =>
        ({ exact: 'yes', prefixLen: NaN }) as unknown as {
          exact: boolean;
          prefixLen: number;
        },
    };
    const r = parse('github.com', { localHint: port });
    expect(r.intents.local).toBe(0);
    expect(r.intents.navigate).toBeGreaterThan(0.9);
  });

  it('localHint 调用次数：github.com 一次、空串零次', () => {
    const spy1 = vi.fn((_text: string) => null);
    parse('github.com', { localHint: { prefixHit: spy1 } });
    expect(spy1).toHaveBeenCalledTimes(1);
    expect(spy1.mock.calls[0][0]).toBe('github.com');

    const spy2 = vi.fn((_text: string) => null);
    parse('', { localHint: { prefixHit: spy2 } });
    expect(spy2).toHaveBeenCalledTimes(0);
  });

  it('内部异常降级：notes 标明原因，search 有值，plan 有 hot/trie', () => {
    // config 为 null 时 buildRecallPlan 会抛错，用于验证整条链路的降级兜底
    const r = parse('intranet', { config: null as unknown as ParseConfig });
    expect(r.notes.some((n) => n.startsWith('degraded'))).toBe(true);
    expect(r.intents.search).toBeGreaterThan(0);
    expect(r.plan.localChannels).toContain('hot');
    expect(r.plan.localChannels).toContain('trie');
  });

  it('随机 500 条输入不抛异常', () => {
    const alphabet = [
      'a',
      'Z',
      '0',
      '中',
      '文',
      '😀',
      ' ',
      '\t',
      '\n',
      '\u0000',
      '\u200b',
      '>',
      '@',
      '!',
      '＞',
      '＠',
      '！',
      '.',
      '-',
      '/',
      '：',
      'é',
    ];
    for (let i = 0; i < 500; i += 1) {
      const len = Math.floor(Math.random() * 30);
      let s = '';
      for (let j = 0; j < len; j += 1) {
        s += alphabet[Math.floor(Math.random() * alphabet.length)];
      }
      const r = parse(s);
      expect(typeof r.normalized).toBe('string');
      expect(Array.isArray(r.tokens)).toBe(true);
      expect(Array.isArray(r.variants)).toBe(true);
      expect(Array.isArray(r.notes)).toBe(true);
      expect(r.plan.localChannels.length).toBeGreaterThan(0);
      expect(totalIntent(r)).toBeCloseTo(1, 9);
    }
  });
});

describe('parseQuery 映射联动', () => {
  it('restStart > 0 时，原文区间 = restStart + offsetMap', () => {
    const raw = '  @b.com ＧitＨub．com';
    const r = parse(raw);
    expect(r.restStart).toBeGreaterThan(0);
    expect(r.rest).toBe('ＧitＨub．com');
    expect(r.normalized).toBe('github.com');

    const token = r.tokens.find((t) => t.text === 'github')!;
    expect(token).toBeTruthy();

    const original = raw.slice(
      r.restStart + r.offsetMap[token.start],
      r.restStart + r.offsetMap[token.end],
    );
    expect(original).toBe('ＧitＨub');
  });
});
