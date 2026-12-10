//
// 麦克风权限契约（纯逻辑，不依赖 Electron）：
//   - 起始页是 loadFile 出来的 file:// 页面，拿不到 host；
//   - 同步检查不能把「未记忆的询问类权限」提前判否，否则 getUserMedia
//     还没走到授权弹窗就直接 NotAllowedError；
//   - 明确拒绝过的站点仍要在同步检查阶段拦住，避免重复弹窗。
//
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(process.cwd());
const mod: any = await import(`${ROOT}/electron/permissions.mjs`);

function makeGate(opts: { autoAllow?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'perm-mic-'));
  const store = mod.createSitePermissionStore(dir);
  const asked: any[] = [];
  let gate: any;
  gate = mod.createPermissionGate({
    store,
    classify: (p: string) => mod.classifyPermission(p, false),
    ask: (req: any) => {
      asked.push(req);
      if (opts.autoAllow) gate.resolve(req.id, 'allow', false);
    },
  });
  return { gate, store, asked, dir };
}

describe('麦克风权限：file:// 起始页不再被同步检查提前拒绝', () => {
  it('未记忆的询问类权限放行，明确拒绝的站点仍然拦住', () => {
    const { gate, store, dir } = makeGate();
    try {
      // file:// 起始页：host 为空，必须放行到请求层弹窗
      expect(gate.check({ permission: 'media', origin: 'file:///C:/app/index.html' })).toBe(true);
      expect(gate.check({ permission: 'microphone', origin: 'file:///C:/app/index.html' })).toBe(true);
      // 普通站点未记忆时同样交给请求层
      expect(gate.check({ permission: 'media', origin: 'https://example.com/' })).toBe(true);
      // 已明确拒绝 / 允许的结论保持原样
      store.set('example.com', 'media', 'deny');
      expect(gate.check({ permission: 'media', origin: 'https://example.com/' })).toBe(false);
      store.set('example.com', 'media', 'allow');
      expect(gate.check({ permission: 'media', origin: 'https://example.com/' })).toBe(true);
      // 硬件接口硬拒绝不受影响
      expect(gate.check({ permission: 'serial', origin: 'https://example.com/' })).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('有 host 的站点请求会进入授权弹窗，用户允许后回调 true', async () => {
    const ctx = makeGate({ autoAllow: true });
    try {
      const ok = await new Promise<boolean>((resolve) => {
        ctx.gate.handle({
          wc: { getURL: () => 'https://example.com/page' },
          permission: 'media',
          callback: resolve,
          details: { requestingUrl: 'https://example.com/page', mediaTypes: ['audio'] },
        });
      });
      expect(ok).toBe(true);
      expect(ctx.asked).toHaveLength(1);
      expect(ctx.asked[0].label).toBe('麦克风');
    } finally {
      rmSync(ctx.dir, { recursive: true, force: true });
    }
  });

  it('file:// 起始页的媒体请求静默放行，不进入弹窗队列', async () => {
    const ctx = makeGate();
    try {
      const ok = await new Promise<boolean>((resolve) => {
        ctx.gate.handle({
          wc: { getURL: () => 'file:///C:/app/index.html' },
          permission: 'media',
          callback: resolve,
          details: { requestingUrl: 'file:///C:/app/index.html', mediaTypes: ['audio'] },
        });
      });
      expect(ok).toBe(true);
      expect(ctx.asked).toHaveLength(0);
    } finally {
      rmSync(ctx.dir, { recursive: true, force: true });
    }
  });
});
