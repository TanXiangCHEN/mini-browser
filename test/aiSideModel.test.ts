import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const MODEL = require('../app/ai-side-model.cjs') as {
  MODES: readonly string[];
  MAX_COMPARE_PAGES: number;
  TAB_CONTEXT_CHARS: number;
  normalizeSideMode: (value: unknown, fallback?: string) => string;
  effectiveSideMode: (storedMode: unknown, open: boolean) => string;
  nextAiSideMode: (current: unknown, action: string) => string;
  normalizeWorkspaceView: (value: unknown) => string;
  listComparisonCandidates: (
    tabs: unknown[],
    options?: { max?: number },
  ) => Array<Record<string, unknown>>;
  selectComparisonPages: (
    tabs: unknown[],
    selectedIds: unknown[],
    max?: number,
  ) => Array<Record<string, unknown>>;
  estimateTokens: (text: string) => number;
  buildComparisonPreview: (
    pages: Array<Record<string, unknown>>,
    contexts?: Array<Record<string, unknown>>,
    maxChars?: number,
  ) => Record<string, unknown>;
  buildComparisonPrompt: (
    preview: Record<string, unknown>,
    hostOf?: (url: unknown) => string,
  ) => string;
};

describe('AI side model', () => {
  it('三态归一与 collapsed 推导', () => {
    expect(MODEL.MODES).toEqual(['collapsed', 'preview', 'work']);
    expect(MODEL.normalizeSideMode('preview')).toBe('preview');
    expect(MODEL.normalizeSideMode('bogus')).toBe('work');
    expect(MODEL.effectiveSideMode('preview', false)).toBe('collapsed');
    expect(MODEL.effectiveSideMode('preview', true)).toBe('preview');
  });

  it('toggle / open / close 保持现有语义', () => {
    expect(MODEL.nextAiSideMode('work', 'toggle')).toBe('preview');
    expect(MODEL.nextAiSideMode('preview', 'toggle')).toBe('work');
    expect(MODEL.nextAiSideMode('collapsed', 'open')).toBe('work');
    expect(MODEL.nextAiSideMode('preview', 'open')).toBe('preview');
    expect(MODEL.nextAiSideMode('preview', 'close')).toBe('collapsed');
  });

  it('工作区视图只允许 chat / groups / workspace', () => {
    expect(MODEL.normalizeWorkspaceView('groups')).toBe('groups');
    expect(MODEL.normalizeWorkspaceView('workspace')).toBe('workspace');
    expect(MODEL.normalizeWorkspaceView('research')).toBe('chat');
  });

  it('候选页排除起始页、无痕与隐藏标签', () => {
    const candidates = MODEL.listComparisonCandidates([
      { id: 's', kind: 'start', url: 'about:blank', title: '新标签页' },
      { id: 'a', kind: 'page', url: 'https://a.test', title: 'A' },
      { id: 'b', kind: 'page', url: 'https://b.test', title: 'B', incognito: true },
      { id: 'c', kind: 'page', url: 'https://c.test', title: 'C', hidden: true },
      { id: 'd', kind: 'page', url: 'file:///D:/doc.md', title: 'D' },
    ]);
    expect(candidates.map((page) => page.tabId)).toEqual(['a', 'd']);
  });

  it('只选用户勾选的页面，且最多四页', () => {
    const tabs = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
      id,
      kind: 'page',
      url: `https://${id}.test`,
      title: id.toUpperCase(),
    }));
    const pages = MODEL.selectComparisonPages(tabs, ['c', 'a', 'e', 'd', 'b']);
    expect(pages.map((page) => page.tabId)).toEqual(['a', 'b', 'c', 'd']);
    expect(MODEL.selectComparisonPages(tabs, ['z'])).toEqual([]);
  });

  it('预览给出字符数、估算 token、引文与隐私提示，并点名失败页', () => {
    const pages = [
      { tabId: 'a', title: '页面 A', url: 'https://a.test' },
      { tabId: 'b', title: '页面 B', url: 'https://b.test' },
    ];
    const preview = MODEL.buildComparisonPreview(pages, [
      { tabId: 'a', ok: true, text: '中文正文内容'.repeat(3), chars: 18 },
      { tabId: 'b', ok: false, reason: 'url-mismatch' },
    ]);
    expect(preview.pages).toMatchObject([
      { tabId: 'a', chars: 18, ok: true },
      { tabId: 'b', chars: 0, ok: false, reason: 'url-mismatch' },
    ]);
    expect(preview.okCount).toBe(1);
    expect(preview.estimatedTokens).toBeGreaterThan(0);
    expect(preview.citations).toHaveLength(2);
    expect(preview.failed).toEqual([{ tabId: 'b', title: '页面 B', reason: 'url-mismatch' }]);
    expect(String(preview.privacy)).toContain('未勾选页面不会被读取');
  });

  it('提示词带正文与 [n] 引文边界，不含 HTML', () => {
    const preview = MODEL.buildComparisonPreview(
      [
        { tabId: 'a', title: '页面 A', url: 'https://a.test' },
        { tabId: 'b', title: '', url: 'https://b.test' },
      ],
      [
        { tabId: 'a', ok: true, text: '这是 A 的正文' },
        { tabId: 'b', ok: false, reason: 'timeout' },
      ],
    );
    const prompt = MODEL.buildComparisonPrompt(preview, (url) =>
      String(url).replace('https://', ''),
    );
    expect(prompt).toContain('[1] 页面 A');
    expect(prompt).toContain('[2] b.test');
    expect(prompt).toContain('这是 A 的正文');
    expect(prompt).toContain('读取失败：timeout');
    expect(prompt).toContain('隐私边界');
    expect(prompt).not.toContain('<html');
  });

  it('token 估算随文本增长', () => {
    expect(MODEL.estimateTokens('中文')).toBe(1);
    expect(MODEL.estimateTokens('abcdefgh')).toBe(2);
  });
});
