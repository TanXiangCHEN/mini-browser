import { describe, expect, it } from 'vitest';
import {
  detectIdentifiers,
  identifierUrl,
  IDENTIFIER_KINDS,
  isIdentifier,
  normalizeIdentifier,
} from '../electron/scholar/meta.mjs';

/**
 * S0-2 标识符识别纯函数池（未接线）的离线判据。
 * 只测识别与归一化；fetchers.mjs 属于 B4，本轮不存在也不应被依赖。
 */

describe('学术标识符识别', () => {
  it('识别 DOI / arXiv 新旧式 / PMID / PMCID', () => {
    expect(detectIdentifiers('https://doi.org/10.1038/s41586-021-03819-2').doi).toBe(
      '10.1038/s41586-021-03819-2',
    );
    expect(detectIdentifiers('arXiv:2301.12345v2').arxiv).toBe('2301.12345v2');
    expect(detectIdentifiers('hep-th/9901001').arxiv).toBe('hep-th/9901001');
    expect(detectIdentifiers('PMID: 34567890').pmid).toBe('34567890');
    expect(detectIdentifiers('https://pmc.ncbi.nlm.nih.gov/articles/PMC8123456/').pmcid).toBe(
      'PMC8123456',
    );
  });

  it('负例不误报', () => {
    for (const bad of [
      '10.1234',
      '10.abc/xyz',
      'arXiv:abc',
      'PMID:abc',
      'PMC123',
      'https://example.com/a/b',
      '12345678',
    ]) {
      expect(detectIdentifiers(bad).identifiers, bad).toEqual([]);
      expect(isIdentifier(bad), bad).toBe(false);
    }
  });

  it('多标识符按出现顺序去重返回', () => {
    const found = detectIdentifiers('See 10.1000/abc and arXiv:2301.12345, again 10.1000/abc');
    expect(found.identifiers).toEqual([
      { kind: IDENTIFIER_KINDS.DOI, value: '10.1000/abc' },
      { kind: IDENTIFIER_KINDS.ARXIV, value: '2301.12345' },
    ]);
  });

  it('归一化与规范 URL 仅做字符串处理，不发起请求', () => {
    expect(normalizeIdentifier('doi:10.1000/abc')).toEqual({
      kind: IDENTIFIER_KINDS.DOI,
      value: '10.1000/abc',
    });
    expect(normalizeIdentifier('')).toBeNull();
    expect(identifierUrl({ kind: IDENTIFIER_KINDS.DOI, value: '10.1000/abc' })).toBe(
      'https://doi.org/10.1000/abc',
    );
    expect(identifierUrl({ kind: IDENTIFIER_KINDS.PMID, value: '34567890' })).toBe(
      'https://pubmed.ncbi.nlm.nih.gov/34567890/',
    );
    expect(identifierUrl('garbage')).toBeNull();
  });
});
