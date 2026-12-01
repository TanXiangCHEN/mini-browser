import { describe, expect, it, vi } from 'vitest';
import {
  createScholarSearch,
  dedupItems,
  normalizeDoi,
  normalizeTitle,
  parsePubmedAbstracts,
  reconstructAbstract,
} from '../electron/scholar/search.mjs';

/** S2-2 判据：三源聚合、DOI 归一去重、单源失败不阻断、零隐私外发由 fetchers 保证。 */
const openAlexResult = (items: any[]) => ({ ok: true, data: { results: items } });
const arxivResult = (xml: string) => ({ ok: true, data: xml });
const pubmedIds = (ids: string[]) => ({ ok: true, data: { esearchresult: { idlist: ids } } });

function mockFetchers(overrides: Record<string, any> = {}) {
  return {
    byOpenAlex: vi.fn(async () => openAlexResult([])),
    searchArxiv: vi.fn(async () => arxivResult('')),
    searchPubMed: vi.fn(async () => pubmedIds([])),
    byPmid: vi.fn(async () => ({ ok: false })),
    ...overrides,
  } as any;
}

describe('S2-2 学术聚合检索', () => {
  it('DOI 归一：剥 doi.org 前缀、大小写、尾部标点', () => {
    expect(normalizeDoi('https://doi.org/10.1038/S41586-021-03819-2.')).toBe(
      '10.1038/s41586-021-03819-2',
    );
    expect(normalizeDoi(' DOI:10.1000/XyZ ')).toBe('10.1000/xyz');
    expect(normalizeTitle('Graph <b>Neural</b> Networks!')).toBe('graph neural networks');
  });

  it('三源并行聚合，DOI 变体归一后只保留一条', async () => {
    const fetchers = mockFetchers({
      byOpenAlex: vi.fn(async () =>
        openAlexResult([
          {
            doi: 'https://doi.org/10.1038/S41586-021-03819-2',
            title: 'Attention Is All You Need',
            authors: [{ author: { display_name: 'A Vaswani' } }],
            publication_year: 2017,
            cited_by_count: 100,
          },
          { doi: '10.1000/unique', title: 'Unique Paper', publication_year: 2020 },
        ]),
      ),
      searchArxiv: vi.fn(async () =>
        arxivResult(
          '<feed><entry><id>http://arxiv.org/abs/2301.12345v1</id>' +
            '<title>Attention Is All You Need</title>' +
            '<arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">10.1038/s41586-021-03819-2</arxiv:doi>' +
            '<published>2017-06-12T00:00:00Z</published>' +
            '<author><name>A Vaswani</name></author>' +
            '<link href="http://arxiv.org/pdf/2301.12345v1" title="pdf"/>' +
            '</entry></feed>',
        ),
      ),
      searchPubMed: vi.fn(async () => pubmedIds(['12345'])),
      byPmid: vi.fn(async () => ({
        ok: true,
        data: {
          result: {
            '12345': {
              title: 'PubMed Paper',
              pubdate: '2022 Mar',
              fulljournalname: 'J Test',
              authors: [{ name: 'B Smith' }],
              articleids: [{ idtype: 'doi', value: '10.1000/pubmed' }],
            },
          },
        },
      })),
    });
    const r = await createScholarSearch({ fetchers }).search('attention');
    expect(r.ok).toBe(true);
    expect(r.sources.map((s: any) => s.name)).toEqual(['OpenAlex', 'arXiv', 'PubMed']);
    expect(r.sources.every((s: any) => s.ok)).toBe(true);
    expect(r.items.map((x: any) => x.doi)).toEqual([
      '10.1038/s41586-021-03819-2',
      '10.1000/unique',
      '10.1000/pubmed',
    ]);
    expect(r.dedup.before).toBe(4);
    expect(r.dedup.after).toBe(3);
    expect(r.items[0].source).toBe('OpenAlex');
    expect(r.items[0].citations).toBe(100);
    expect(r.items[2].venue).toBe('J Test');
  });

  it('C1 摘要还原 + 分页：三源摘要齐全，offset/limit 生效', async () => {
    expect(reconstructAbstract({ Hello: [0], world: [1], '': [2] })).toBe('Hello world');
    const efetch =
      '<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>9</PMID>' +
      '<Article><Abstract><AbstractText>Pub abstract</AbstractText></Abstract></Article>' +
      '</MedlineCitation></PubmedArticle></PubmedArticleSet>';
    expect(parsePubmedAbstracts(efetch).get('9')).toBe('Pub abstract');

    const fetchers = mockFetchers({
      byOpenAlex: vi.fn(async () =>
        openAlexResult([
          {
            doi: '10.1/x',
            title: 'X',
            publication_year: 2020,
            abstract_inverted_index: { Hello: [0], world: [1] },
          },
        ]),
      ),
      searchArxiv: vi.fn(async () =>
        arxivResult(
          '<feed><entry><id>http://arxiv.org/abs/1</id><title>A</title>' +
            '<summary>Arxiv abstract</summary><published>2021-01-01</published></entry></feed>',
        ),
      ),
      searchPubMed: vi.fn(async () => pubmedIds(['9'])),
      byPmid: vi.fn(async () => ({
        ok: true,
        data: { result: { '9': { title: 'P', pubdate: '2022', authors: [] } } },
      })),
      byPmidAbstracts: vi.fn(async () => ({ ok: true, data: efetch })),
    });
    const r = await createScholarSearch({ fetchers }).search('q', { limit: 2, offset: 1 });
    expect(r.items.map((x: any) => x.abstract)).toEqual(['Arxiv abstract', 'Pub abstract']);
    expect(r.page).toMatchObject({ limit: 2, offset: 1, total: 3, hasMore: false });

    const head = await createScholarSearch({ fetchers }).search('q', { limit: 3 });
    expect(head.items[0].abstract).toBe('Hello world');
    expect(head.page?.hasMore).toBe(false);
  });

  it('单源失败不阻断其余源，失败原因留痕', async () => {
    const fetchers = mockFetchers({
      byOpenAlex: vi.fn(async () => ({ ok: false, error: 'HTTP 429' })),
    });
    const r = await createScholarSearch({ fetchers }).search('graph');
    expect(r.ok).toBe(true);
    expect(r.sources[0].ok).toBe(false);
    expect(r.sources[0].error).toBe('HTTP 429');
    expect(r.sources[1].ok).toBe(true);
  });

  it('隐私门关闭时 fetchers 抛错，被隔离为源失败且零结果', async () => {
    const disabled = vi.fn(async () => {
      throw new Error('disabled');
    });
    const r = await createScholarSearch({
      fetchers: mockFetchers({
        byOpenAlex: disabled,
        searchArxiv: disabled,
        searchPubMed: disabled,
      }),
    }).search('anything');
    expect(r.ok).toBe(false);
    expect(r.items).toEqual([]);
    expect(r.sources.every((s: any) => !s.ok && /disabled/.test(s.error))).toBe(true);
  });

  it('空查询与标题兜底去重', async () => {
    expect((await createScholarSearch({ fetchers: mockFetchers() }).search('  ')).error).toBe(
      'empty-query',
    );
    const out = dedupItems([
      { title: 'Graph Neural Networks', doi: '' },
      { title: 'graph neural networks!', doi: '' },
      { title: 'Other', doi: '' },
    ]);
    expect(out.map((x: any) => x.title)).toEqual(['Graph Neural Networks', 'Other']);
  });
});
