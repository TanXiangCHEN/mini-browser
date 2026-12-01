import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLibraryStore } from '../electron/scholar/store.mjs';
import { glossText } from '../electron/translate/dictionary.mjs';

describe('S4-3 个人术语表', () => {
  let dir: string;
  let store: any;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'scholar-glossary-'));
    store = createLibraryStore({ dir });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('增删查与重启回读，全部落在本机 library.db', () => {
    expect(store.glossaryAdd('  attention  ', ' 注意力机制 ').ok).toBe(true);
    expect(store.glossaryAdd('transformer', '变换器').ok).toBe(true);
    expect(store.glossaryList()).toHaveLength(2);
    expect(store.glossaryAdd('', '空').ok).toBe(false);
    store.close();
    store = createLibraryStore({ dir });
    expect(
      store
        .glossaryList()
        .map((x: any) => x.term)
        .sort(),
    ).toEqual(['attention', 'transformer']);
    expect(store.glossaryRemove('attention').ok).toBe(true);
    expect(store.glossaryList()).toHaveLength(1);
  });

  it('applyGlossary 最长优先、ASCII 词边界，不误改子串', () => {
    store.glossaryAdd('attention', '注意力');
    store.glossaryAdd('self-attention', '自注意力');
    expect(store.applyGlossary('self-attention and attention')).toBe('自注意力 and 注意力');
    expect(store.applyGlossary('attentionall')).toBe('attentionall');
    expect(store.applyGlossary('参见 Attention 机制')).toBe('参见 注意力 机制');
  });

  it('翻译链路优先套用个人术语，URL 与内置词典不被二次改写', () => {
    store.glossaryAdd('browser', '浏览器（我的译法）');
    const custom = store.glossaryList();
    const r = glossText('Open browser at https://example.com/browser', custom);
    expect(r.text).toContain('浏览器（我的译法）');
    expect(r.text).toContain('https://example.com/browser');
    expect(r.hits).toBeGreaterThan(0);
    expect(glossText('无英文', custom).hits).toBe(0);
    expect(glossText('Open settings').text).toContain('设置');
  });
});
