import { describe, it, expect } from 'vitest';
import { join, resolve } from 'node:path';
import {
  renderExport,
  parseBibtex,
  defaultFileName,
  saveDialogFilters,
  assertSafeExportPath,
} from '../electron/scholar/export.mjs';

const PAPER = {
  title: 'Deep Residual Learning for Image Recognition',
  authors: ['He, Kaiming', 'Zhang, Xiangyu'],
  year: 2016,
  venue: 'CVPR',
  doi: '10.1109/CVPR.2016.90',
  url: 'https://doi.org/10.1109/CVPR.2016.90',
};

describe('S3-3 citation export', () => {
  it('BibTeX 复用 cite.mjs 格式，Zotero 可导入', () => {
    const out = renderExport([PAPER], 'bibtex');
    expect(out).toContain('@article{');
    expect(out).toContain('title = {Deep Residual Learning for Image Recognition}');
    expect(out).toContain('author = {He, Kaiming and Zhang, Xiangyu}');
    expect(out).toContain('doi = {10.1109/CVPR.2016.90}');
    expect(out).toContain('% 共 1 条');
  });

  it('CSL-JSON 输出为合法 JSON 数组', () => {
    const out = renderExport([PAPER], 'csl-json');
    const parsed = JSON.parse(out);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0].title).toBe(PAPER.title);
    expect(parsed[0].DOI).toBe(PAPER.doi);
    expect(parsed[0].author).toHaveLength(2);
  });

  it('空库返回空字符串，不写占位文件', () => {
    expect(renderExport([], 'bibtex')).toBe('');
    expect(renderExport([], 'csl-json')).toBe('');
  });

  it('默认文件名与对话框过滤器按格式给出', () => {
    expect(defaultFileName('bibtex')).toMatch(/\.bib$/);
    expect(defaultFileName('csl-json')).toMatch(/\.json$/);
    expect(saveDialogFilters('bibtex')[0].extensions).toEqual(['bib']);
    expect(saveDialogFilters('csl-json')[0].extensions).toEqual(['json']);
  });

  it('C3 .bib 导入：字段映射、逗号字段与 DOI 归一', () => {
    const rows = parseBibtex(
      [
        '@article{vaswani2017,',
        ' title={Attention Is All You Need},',
        ' author={Vaswani, Ashish and Shazeer, Noam},',
        ' year={2017},',
        ' journal={NeurIPS},',
        ' doi={https://doi.org/10.5555/3295222}',
        '}',
        '@book{x, title="Book, with comma", author="A and B", year=2020}',
      ].join('\n'),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      identifier: { kind: 'doi', value: '10.5555/3295222' },
      title: 'Attention Is All You Need',
      year: 2017,
      venue: 'NeurIPS',
    });
    expect(rows[0].authors).toEqual(['Vaswani, Ashish', 'Shazeer, Noam']);
    expect(rows[1].title).toBe('Book, with comma');
    expect(rows[1].identifier).toEqual({ kind: 'bibtex', value: 'x' });
  });

  it('路径安全：绝对路径 + 正确扩展名通过', () => {
    const target = join(resolve('/'), 'tmp', 'library.bib');
    expect(assertSafeExportPath(target, 'bibtex')).toBe(resolve(target));
  });

  it('负例：相对路径 / 扩展名不符 / 路径穿越 / 控制字符全拒绝', () => {
    const codeOf = (fn: () => unknown) => {
      try {
        fn();
        return null;
      } catch (e: any) {
        return e.code;
      }
    };
    expect(codeOf(() => assertSafeExportPath('library.bib', 'bibtex'))).toBe('RELATIVE_PATH');
    expect(codeOf(() => assertSafeExportPath('/tmp/library.json', 'bibtex'))).toBe('BAD_EXTENSION');
    expect(codeOf(() => assertSafeExportPath('/tmp/../etc/library.bib', 'bibtex'))).toBe(
      'PATH_TRAVERSAL',
    );
    expect(codeOf(() => assertSafeExportPath('/tmp/lib\nrary.bib', 'bibtex'))).toBe('UNSAFE_PATH');
    expect(codeOf(() => assertSafeExportPath('', 'bibtex'))).toBe('EMPTY_PATH');
  });
});
