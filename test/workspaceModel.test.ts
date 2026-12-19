import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const MODEL = require('../app/workspace-model.cjs') as {
  LIMIT: number;
  SECTIONS: Array<{ key: string; title: string; hint: string; empty: string }>;
  metaLine: (parts: unknown[], limit?: number) => string;
  buildWorkspaceRows: (
    input: {
      tabs?: unknown[];
      groups?: unknown[];
      library?: unknown;
      convs?: unknown;
      assets?: unknown;
    },
    options?: { statusLabels?: Record<string, string> },
  ) => {
    groups: Array<Record<string, unknown>>;
    library: Array<Record<string, unknown>>;
    notes: Array<Record<string, unknown>>;
    tasks: Array<Record<string, unknown>>;
    outputs: Array<Record<string, unknown>>;
    failed: Record<string, boolean>;
    totals: Record<string, number>;
  };
  sectionHtml: (
    section: { key: string; title: string; hint: string; empty: string },
    rows: Array<Record<string, unknown>>,
    failed: boolean,
    escapeHtml: (value: unknown) => string,
  ) => string;
  buildWorkspaceHtml: (
    data: {
      groups: Array<Record<string, unknown>>;
      library: Array<Record<string, unknown>>;
      notes: Array<Record<string, unknown>>;
      tasks: Array<Record<string, unknown>>;
      outputs: Array<Record<string, unknown>>;
      failed: Record<string, boolean>;
      totals: Record<string, number>;
    },
    escapeHtml: (value: unknown) => string,
  ) => string;
};

describe('workspace model', () => {
  it('空数据返回五桶全空、零总计、零失败', () => {
    const data = MODEL.buildWorkspaceRows({
      tabs: [],
      groups: [],
      library: { ok: true, items: [], total: 0, stats: { notes: 0 } },
      convs: { ok: true, conversations: [] },
      assets: { ok: true, items: [] },
    });
    expect(data.groups).toEqual([]);
    expect(data.library).toEqual([]);
    expect(data.notes).toEqual([]);
    expect(data.tasks).toEqual([]);
    expect(data.outputs).toEqual([]);
    expect(data.totals).toEqual({ library: 0, notes: 0, tasks: 0, outputs: 0 });
    expect(Object.values(data.failed).every((value) => value === false)).toBe(true);
  });

  it('单路失败只影响对应桶，文献失败同时影响笔记接口状态', () => {
    const data = MODEL.buildWorkspaceRows({
      tabs: [],
      groups: [],
      library: null,
      convs: { ok: false },
      assets: { ok: true, items: [{ id: 'a1', title: '产物', source: 'workbench' }] },
    });
    expect(data.failed).toEqual({
      groups: false,
      library: true,
      notes: true,
      tasks: true,
      outputs: false,
    });
    expect(data.outputs).toHaveLength(1);
  });

  it('笔记只输出归属和条数，不复制正文', () => {
    const data = MODEL.buildWorkspaceRows({
      library: {
        ok: true,
        total: 1,
        stats: { notes: 2 },
        items: [
          {
            id: 'p1',
            title: '论文 A',
            tags: ['检索'],
            noteCount: 2,
            noteText: '不应进入投影的秘密正文',
          },
        ],
      },
    });
    expect(data.notes).toHaveLength(1);
    expect(String(data.notes[0].meta)).toContain('2 条笔记');
    expect(JSON.stringify(data.notes)).not.toContain('不应进入投影');
  });

  it('五桶每桶最多三条，但总计如实保留', () => {
    const make = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, title: `${prefix}-${i}` }));
    const data = MODEL.buildWorkspaceRows({
      groups: make('g', 5),
      tabs: [],
      library: { ok: true, items: make('p', 5), total: 7, stats: { notes: 6 } },
      convs: { ok: true, conversations: make('c', 5) },
      assets: {
        ok: true,
        items: make('a', 5).map((item) => ({ ...item, source: 'workbench' })),
      },
    });
    expect(MODEL.LIMIT).toBe(3);
    expect(data.groups).toHaveLength(3);
    expect(data.library).toHaveLength(3);
    expect(data.notes).toHaveLength(0);
    expect(data.tasks).toHaveLength(3);
    expect(data.outputs).toHaveLength(3);
    expect(data.totals).toEqual({ library: 7, notes: 6, tasks: 5, outputs: 5 });
  });

  it('标签组计入真实标签数并提供首个标签标题', () => {
    const data = MODEL.buildWorkspaceRows({
      groups: [{ id: 'g1', name: '研究' }],
      tabs: [
        { groupId: 'g1', title: '论文 A' },
        { groupId: 'g1', title: '论文 B' },
        { groupId: 'g2', title: '其他' },
      ],
    });
    expect(data.groups[0]).toMatchObject({ id: 'g1', act: 'group', title: '研究' });
    expect(String(data.groups[0].meta)).toContain('2 个标签');
    expect(String(data.groups[0].meta)).toContain('论文 A');
  });

  it('失败态 HTML 明确限定影响范围', () => {
    const html = MODEL.sectionHtml(MODEL.SECTIONS[1], [], true, (value) =>
      String(value).replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    );
    expect(html).toContain('读取失败');
    expect(html).toContain('其他分区不受影响');
  });

  it('整页 HTML 在通道失败时显示破折号而不是假零', () => {
    const data = MODEL.buildWorkspaceRows({
      library: null,
      convs: { ok: true, conversations: [] },
      assets: { ok: true, items: [] },
    });
    const html = MODEL.buildWorkspaceHtml(data, (value) => String(value));
    expect(html).toContain('资料 — · 笔记 —');
  });
});
