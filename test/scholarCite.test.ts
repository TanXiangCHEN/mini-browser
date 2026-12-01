import { describe, expect, it } from 'vitest';
import {
  CITE_STYLES,
  formatApa,
  formatBibtex,
  formatCSLJSON,
  formatCitation,
  formatGbt7714,
} from '../electron/scholar/cite.mjs';

/**
 * S1-1 引文格式化纯函数池（未接线）的离线判据。
 * 不依赖网络、文件与当前时间；缺字段不允许出现 undefined。
 */

const RECORD = {
  authors: [
    { family: 'Smith', given: 'John' },
    { family: 'Doe', given: 'Alice B' },
  ],
  year: 2021,
  title: 'Attention in browsers',
  venue: 'Journal of Web Research',
  volume: '12',
  issue: '3',
  pages: '123-135',
  doi: 'https://doi.org/10.1000/abc',
};

describe('引文格式化', () => {
  it('APA 7 含作者、年份、卷期页与 DOI，不重复句点', () => {
    expect(formatApa(RECORD)).toBe(
      'Smith, J., Doe, A. B. (2021). Attention in browsers. Journal of Web Research, 12(3), 123-135. https://doi.org/10.1000/abc',
    );
  });

  it('GB/T 7714 期刊格式为 刊名, 年, 卷(期):页码', () => {
    expect(formatGbt7714(RECORD)).toBe(
      'Smith J, Doe A B. Attention in browsers[J]. Journal of Web Research, 2021, 12(3):123-135. DOI:10.1000/abc.',
    );
  });

  it('BibTeX 键确定且字段齐全', () => {
    const bib = formatBibtex(RECORD);
    expect(bib.startsWith('@article{smith2021attention,\n')).toBe(true);
    expect(bib).toContain('author = {Smith, John and Doe, Alice B}');
    expect(bib).toContain('journal = {Journal of Web Research}');
    expect(bib).toContain('doi = {10.1000/abc}');
  });

  it('CSL-JSON 输出结构化对象，空字段不落键', () => {
    const csl = formatCSLJSON(RECORD);
    expect(csl.type).toBe('article-journal');
    expect(csl.author).toEqual([
      { family: 'Smith', given: 'John' },
      { family: 'Doe', given: 'Alice B' },
    ]);
    expect(csl.issued).toEqual({ 'date-parts': [[2021]] });
    expect(csl.DOI).toBe('10.1000/abc');
    expect('publisher' in csl).toBe(false);
  });

  it('formatCitation 四种样式与确定性', () => {
    expect(CITE_STYLES).toEqual(['apa', 'gbt7714', 'bibtex', 'csl-json']);
    expect(formatCitation(RECORD, 'apa')).toBe(formatApa(RECORD));
    expect(JSON.parse(formatCitation(RECORD, 'csl-json'))).toEqual(formatCSLJSON(RECORD));
    expect(formatApa(RECORD)).toBe(formatApa(RECORD));
    expect(() => formatCitation(RECORD, 'mla')).toThrow(/UNKNOWN_STYLE/);
  });

  it('缺字段不产生 undefined，中文作者按整体姓氏处理', () => {
    const sparse = formatApa({ title: 'Untitled', authors: ['张三'] });
    expect(sparse).toContain('张三');
    expect(sparse).not.toContain('undefined');
    expect(formatGbt7714({ title: '无年份' })).not.toContain('undefined');
    expect(formatBibtex({ title: '空记录' })).toContain('title = {空记录}');
  });
});
