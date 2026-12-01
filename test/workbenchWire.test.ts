import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupWorkbench } from '../electron/workbench/main-wire.mjs';

function harness(dir: string, trusted = true, scholarService: any = null) {
  const handlers = new Map<string, (event: any, arg: any) => Promise<any>>();
  const ipcMain = { handle: (name: string, fn: any) => handlers.set(name, fn) };
  const app = { getPath: () => dir };
  const api = setupWorkbench({
    ipcMain,
    app,
    assertTrustedSender: () => (trusted ? { ok: true } : { ok: false, error: 'untrusted sender' }),
    scholarService: () => scholarService,
  });
  const call = (name: string, arg: any = {}, event: any = {}) => handlers.get(name)!(event, arg);
  return { api, handlers, call };
}

describe('A 线 / S5 工作台 IPC 接线', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wb-wire-'));
  });
  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响结论 */
    }
  });

  it('注册全部 A-01/A-03/A-04/S5-3 IPC，来源守卫拒绝不可信 sender', async () => {
    const { handlers, call } = harness(dir);
    for (const name of [
      'workbench:templates',
      'workbench:template-apply',
      'workbench:artifact-add',
      'workbench:artifact-list',
      'workbench:artifact-remove',
      'workbench:artifact-versions',
      'workbench:artifact-version',
      'workbench:review-csv',
      'workbench:trace-query',
      'workbench:review-run',
    ]) {
      expect(handlers.has(name)).toBe(true);
    }
    const denied = await call('workbench:templates', {}, {});
    // 默认 harness trusted=true；另造一个不可信实例验证守卫
    expect((denied as any).ok).toBe(true);
    const untrusted = harness(dir, false);
    const blocked: any = await untrusted.call('workbench:templates', {});
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('untrusted');
  });

  it('综述流水线端到端：模板→检索→交付物→轨迹回查', async () => {
    const scholarService = {
      privacy: { isEnabled: () => true },
      scholarSearch: {
        search: async () => ({
          ok: true,
          items: [
            {
              title: 'RAG 研究',
              identifier: { kind: 'doi', value: '10.1/wire' },
              year: 2024,
              abstract: '研究 RAG 的评测',
              source: 'OpenAlex',
            },
          ],
          sources: [],
          dedup: { before: 1, after: 1, removed: 0 },
        }),
      },
    };
    const { call } = harness(dir, true, scholarService);
    const tpl: any = await call('workbench:template', { id: 'paper' });
    expect(tpl.scholar).toBe(true);
    expect(tpl.template.roles.length).toBe(4);

    const applied: any = await call('workbench:template-apply', { id: 'paper' });
    expect(applied.participants.length).toBe(4);

    const review: any = await call('workbench:review-run', {
      question: 'RAG 评测',
      include: ['RAG'],
      limit: 10,
      by: '检索员',
    });
    expect(review.ok).toBe(true);
    expect(review.artifactId).toMatch(/^af-/);

    const preview: any = await call('workbench:artifact-preview', { id: review.artifactId });
    expect(preview.content).toContain('10.1/wire');

    const trace: any = await call('workbench:trace-query', { artifactId: review.artifactId });
    expect(trace.claims.length).toBeGreaterThan(0);
    expect(trace.evidence.length).toBeGreaterThan(0);
  });

  it('隐私门关闭时综述零外发，且不产生交付物', async () => {
    let called = 0;
    const scholarService = {
      privacy: { isEnabled: () => false },
      scholarSearch: {
        search: async () => {
          called++;
          return { ok: true, items: [], sources: [] };
        },
      },
    };
    const { call } = harness(dir, true, scholarService);
    const review: any = await call('workbench:review-run', { question: 'RAG' });
    expect(review.ok).toBe(false);
    expect(review.error).toBe('SCHOLAR_DISABLED');
    expect(called).toBe(0);
    const list: any = await call('workbench:artifact-list', {});
    expect(list.items.length).toBe(0);
  });

  it('C6 版本历史：列表只回元信息，按需取某一版全文', async () => {
    const { call } = harness(dir);
    const added: any = await call('workbench:artifact-add', { title: '报告', content: 'v1' });
    await call('workbench:artifact-attach', {
      id: added.artifactId,
      content: 'v2',
      by: '用户',
      source: '编辑',
    });
    const meta: any = await call('workbench:artifact-versions', { id: added.artifactId });
    expect(meta.ok).toBe(true);
    expect(meta.versions).toHaveLength(2);
    expect(meta.versions[0]).not.toHaveProperty('content');
    const first: any = await call('workbench:artifact-version', {
      id: added.artifactId,
      version: 1,
    });
    expect(first.content).toBe('v1');
    const csv: any = await call('workbench:review-csv', {
      rows: [{ title: 'A, B', sample: '10', method: 'm' }],
    });
    expect(csv.csv).toContain('"A, B"');
  });

  it('交付物删除走严格确认闸', async () => {
    const { call } = harness(dir);
    const added: any = await call('workbench:artifact-add', { title: '报告', content: '正文' });
    expect(added.ok).toBe(true);
    const wrong: any = await call('workbench:artifact-remove', {
      id: added.artifactId,
      confirmId: 'wrong',
    });
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toBe('CONFIRM_REQUIRED');
    const ok: any = await call('workbench:artifact-remove', {
      id: added.artifactId,
      confirmId: added.artifactId,
    });
    expect(ok.ok).toBe(true);
  });
});
