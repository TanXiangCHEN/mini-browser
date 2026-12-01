import { describe, expect, it, vi } from 'vitest';
import { createPaperCard } from '../electron/scholar/paperCard.mjs';

/** S1-3 三态：缓存命中 / 穿透成功 / 离线失败；字段归一化不硬造。 */
function fakeFetchers(overrides: Record<string, any> = {}) {
  return {
    byCrossref: vi.fn(async () => ({
      ok: true,
      source: 'api.crossref.org',
      data: {
        title: ['Attention Is All You Need'],
        authors: [{ name: 'Vaswani' }, { name: 'Shazeer' }],
        published: { year: 2017 },
        'container-title': ['NeurIPS'],
        'is-referenced-by-count': 92000,
      },
      cached: false,
      stale: false,
      at: 1000,
    })),
    byArxiv: vi.fn(async () => ({ ok: false, error: 'offline' })),
    byPmid: vi.fn(async () => ({ ok: false, error: 'offline' })),
    byUnpaywall: vi.fn(async () => ({
      ok: true,
      source: 'api.unpaywall.org',
      data: { best_oa_location: { url_for_pdf: 'https://arxiv.org/pdf/1706.03762' } },
    })),
    ...overrides,
  } as any;
}

describe('论文卡片归一化', () => {
  it('Crossref 记录映射为统一卡片字段', async () => {
    const card = createPaperCard({ fetchers: fakeFetchers() });
    const r = await card.fromIdentifier('10.48550/arxiv.1706.03762');
    expect(r.ok).toBe(true);
    expect(r.title).toBe('Attention Is All You Need');
    expect(r.authors).toEqual(['Vaswani', 'Shazeer']);
    expect(r.year).toBe(2017);
    expect(r.venue).toBe('NeurIPS');
    expect(r.citations).toBe(92000);
    expect(r.url).toContain('doi.org');
  });

  it('缓存命中态：透传 cached/stale 标记', async () => {
    const f = fakeFetchers({
      byCrossref: vi.fn(async () => ({
        ok: true,
        source: 'api.crossref.org',
        data: { title: 'cached paper' },
        cached: true,
        stale: true,
        at: 500,
      })),
    });
    const r = await createPaperCard({ fetchers: f }).fromIdentifier('10.48550/cached2026');
    expect(r.cached).toBe(true);
    expect(r.stale).toBe(true);
    expect(r.fetchedAt).toBe(500);
  });

  it('离线失败态：明确失败且不硬造字段', async () => {
    const f = fakeFetchers({
      byCrossref: vi.fn(async () => ({ ok: false, error: 'offline' })),
    });
    const r = await createPaperCard({ fetchers: f }).fromIdentifier('10.48550/offline2026');
    expect(r.ok).toBe(false);
    expect(r.title).toBe('');
    expect(r.authors).toEqual([]);
    expect(r.error).toContain('offline');
  });

  it('从文本识别标识符，无命中返回 null', async () => {
    const card = createPaperCard({ fetchers: fakeFetchers() });
    const hit = await card.fromText('see arXiv:2301.12345v2 for details');
    expect(hit).not.toBeNull();
    expect(hit?.identifier.kind).toBe('arxiv');
    expect(await card.fromText('今天天气不错')).toBeNull();
  });

  it('enrichOa 只在缺 OA 且有 DOI 时请求 Unpaywall', async () => {
    const f = fakeFetchers();
    const card = createPaperCard({ fetchers: f });
    const base = await card.fromIdentifier('10.48550/arxiv.1706.03762');
    const enriched = await card.enrichOa(base);
    expect(enriched.oaUrl).toBe('https://arxiv.org/pdf/1706.03762');
    expect(f.byUnpaywall).toHaveBeenCalledTimes(1);
    await card.enrichOa(enriched);
    expect(f.byUnpaywall).toHaveBeenCalledTimes(1);
  });
});
