import { describe, it, expect, vi } from 'vitest';
import {
  verifyCitations,
  selectChunks,
  createPaperChat,
  PAPER_CHAT_SYSTEM,
} from '../electron/scholar/paperChat.mjs';

const CHUNKS = [
  { index: 0, text: '[p1-b1-s1] 本文提出 Transformer 架构。\n' },
  { index: 1, text: '[p2-b1-s1] 编码器由六个相同层组成。\n' },
  { index: 2, text: '[p2-b2-s1] 数据集使用 WMT 2014。\n' },
];
const IDS = ['p1-b1-s1', 'p2-b1-s1', 'p2-b2-s1'];

describe('S4-2 论文问答 · 句级引用三处强制', () => {
  it('prompt 强制逐句锚点与无依据直说', () => {
    expect(PAPER_CHAT_SYSTEM).toContain('必须紧跟原文锚点');
    expect(PAPER_CHAT_SYSTEM).toContain('原文未提及');
    expect(PAPER_CHAT_SYSTEM).toContain('不得编造');
  });

  it('核验器区分合法 / 编造 / 无锚点', () => {
    const ok = verifyCitations('结论。[p1-b1-s1] 另证。[p2-b1-s1]', IDS);
    expect(ok).toMatchObject({ total: 2, valid: 2, ok: true });
    expect(ok.invalid).toEqual([]);
    const bad = verifyCitations('结论。[p9-b9-s9]', IDS);
    expect(bad.ok).toBe(false);
    expect(bad.invalid).toEqual(['p9-b9-s9']);
    const none = verifyCitations('没有任何引用。', IDS);
    expect(none.unanchored).toBe(true);
    expect(none.ok).toBe(false);
  });

  it('本地选块按问题相关性排序，不改写原文', () => {
    const picked = selectChunks(CHUNKS, '编码器有几层');
    expect(picked[0].index).toBe(1);
    expect(picked[0].text).toContain('[p2-b1-s1]');
    expect(selectChunks([], '任何问题')).toEqual([]);
  });

  it('ask 注入原文与问题，回来先核验再交付', async () => {
    let seen: any = null;
    const chat = vi.fn(async (p: any) => {
      seen = p;
      return { text: '编码器六层。[p2-b1-s1]' };
    });
    const bot = createPaperChat({
      getSecrets: () => ({ endpoint: 'https://api.example/v1', model: 'm', apiKey: 'secret' }),
      chatCompletion: chat,
    });
    const r = await bot.ask({
      question: '编码器几层',
      chunks: CHUNKS,
      anchors: IDS.map((id) => ({ id, page: 1, block: id.split('-s')[0], text: id })),
    });
    expect(r.ok).toBe(true);
    expect(r.answer).toContain('[p2-b1-s1]');
    expect(r.citations?.ok).toBe(true);
    expect(r.warned).toBe(false);
    expect(String(seen.messages[1].content)).toContain('编码器几层');
    expect(seen.messages[0].content).toContain('原文锚点');
    expect(seen.apiKey).toBe('secret');
  });

  it('编造锚点标 warned，绝不谎称核验通过', async () => {
    const bot = createPaperChat({
      getSecrets: () => ({ endpoint: 'https://api.example/v1', model: 'm' }),
      chatCompletion: async () => ({ text: '据称如此。[p9-b9-s9]' }),
    });
    const r = await bot.ask({
      question: '？',
      chunks: CHUNKS,
      anchors: IDS.map((id) => ({ id, page: 1, block: id.split('-s')[0], text: id })),
    });
    expect(r.ok).toBe(true);
    expect(r.warned).toBe(true);
    expect(r.citations?.invalid).toEqual(['p9-b9-s9']);
  });

  it('未配置模型 / 无原文片段时明确失败', async () => {
    const noCfg = createPaperChat({ getSecrets: () => null });
    const a = await noCfg.ask({ question: '？', chunks: CHUNKS });
    expect(a.ok).toBe(false);
    expect(a.error).toContain('配置');
    const cfg = createPaperChat({ getSecrets: () => ({ endpoint: 'https://x', model: 'm' }) });
    const b = await cfg.ask({ question: '？', chunks: [] });
    expect(b.ok).toBe(false);
    expect(b.error).toContain('原文片段');
  });
});
