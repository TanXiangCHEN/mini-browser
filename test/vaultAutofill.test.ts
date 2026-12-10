import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const engineMod: any = await import(`${root}/electron/vault/engine.mjs`);
const autoMod: any = await import(`${root}/electron/vault/autofill.mjs`);
const { createVaultEngine, buildFillScript } = engineMod;
const { createVaultAutofill } = autoMod;

const MASTER = 'test-master-1234';
const dirs: string[] = [];
function makeVault(reputation: any = null) {
  const dir = mkdtempSync(join(tmpdir(), 'mb-vault-auto-'));
  dirs.push(dir);
  const vault = createVaultEngine({ dir, reputation });
  expect(vault.setup(MASTER).ok).toBe(true);
  return { vault, dir };
}
function wc(url: string, id = 7) {
  return { id, getURL: () => url };
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('保险库自动保存', () => {
  it('询问模式：明文不落盘、UI 载荷无密码，确认后才加密写入', () => {
    const { vault, dir } = makeVault();
    const events: any[] = [];
    const af = createVaultAutofill({ vault, sendToUI: (t: string, p: any) => events.push([t, p]) });
    const r = af.capture({
      wc: wc('https://example.com/login'),
      payload: { username: 'alice', password: 's3cret-value' },
    });
    expect(r.ok).toBe(true);
    expect(r.mode).toBe('ask');
    expect(typeof r.token).toBe('string');
    expect(events).toHaveLength(1);
    expect(events[0][0]).toBe('omnibox:vault-save-ask');
    expect(JSON.stringify(events[0][1])).not.toContain('s3cret-value');
    expect(readFileSync(join(dir, 'vault.json'), 'utf8')).not.toContain('s3cret-value');

    expect(af.confirm(r.token, false)).toEqual({ ok: true, saved: false, site: 'example.com' });
    expect(vault.getState().count).toBe(0);

    const again = af.capture({
      wc: wc('https://example.com/login'),
      payload: { username: 'alice', password: 's3cret-value' },
    });
    const saved = af.confirm(again.token, true);
    expect(saved.ok).toBe(true);
    expect(saved.saved).toBe(true);
    expect(vault.getState().count).toBe(1);
    expect(readFileSync(join(dir, 'vault.json'), 'utf8')).not.toContain('s3cret-value');
    expect(af.pendingCount()).toBe(0);
  });

  it('同站点同账号覆盖更新，不产生重复条目', () => {
    const { vault } = makeVault();
    const af = createVaultAutofill({ vault });
    for (const password of ['first-pass', 'second-pass']) {
      const r = af.capture({
        wc: wc('https://example.com/login'),
        payload: { username: 'alice', password },
      });
      // 没有 sendToUI 时走 ui-unavailable；直接测 engine.upsert 的覆盖语义
      expect(r.ok === true || r.reason === 'ui-unavailable').toBe(true);
    }
    expect(vault.upsert({ url: 'https://example.com/login', username: 'alice', password: 'first-pass' }).ok).toBe(true);
    const up = vault.upsert({ url: 'https://example.com/login', username: 'alice', password: 'second-pass' });
    expect(up.ok).toBe(true);
    expect(up.updated).toBe(true);
    expect(vault.getState().count).toBe(1);
  });

  it('锁定 / 关闭 / 风险站点 / 改密空值一律拒绝捕获', () => {
    const blocked = { check: () => ({ blocked: true, reason: 'test' }) };
    const { vault } = makeVault(blocked);
    const af = createVaultAutofill({ vault, reputation: blocked });
    const payload = { username: 'alice', password: 'pw-12345678' };
    expect(af.capture({ wc: wc('https://evil.example/login'), payload }).reason).toBe('blocked-site');
    expect(af.capture({ wc: wc('file:///C:/app/index.html'), payload }).reason).toBe('invalid-site');
    const normal = createVaultAutofill({ vault });
    expect(normal.capture({ wc: wc('https://example.com/login'), payload: { ...payload, password: '' } }).reason).toBe('empty');
    vault.lock();
    expect(normal.capture({ wc: wc('https://example.com/login'), payload }).reason).toBe('locked');
  });

  it('silent 模式直接落盘且不暂留明文', () => {
    const { vault } = makeVault();
    const af = createVaultAutofill({ vault });
    expect(vault.setSettings({ saveMode: 'silent' }).ok).toBe(true);
    const r = af.capture({
      wc: wc('https://example.com/login'),
      payload: { username: 'bob', password: 'silent-password' },
    });
    expect(r.mode).toBe('silent');
    expect(r.ok).toBe(true);
    expect(af.pendingCount()).toBe(0);
    expect(vault.getState().count).toBe(1);
  });
});

describe('保险库自动填充与查看', () => {
  it('单条凭据且输入框为空时自动填充，不覆盖已输入内容', async () => {
    const { vault } = makeVault();
    expect(
      vault.add({ url: 'https://example.com/login', username: 'alice', password: 'pw-12345678' }).ok,
    ).toBe(true);
    const scripts: string[] = [];
    const af = createVaultAutofill({
      vault,
      execute: async (_wc: any, script: string) => {
        scripts.push(script);
        return { ok: true, filled: ['username', 'password'] };
      },
    });
    const r = await af.autoFill({ wc: wc('https://example.com/login'), url: 'https://example.com/login' });
    expect(r.ok).toBe(true);
    expect(r.filled).toContain('password');
    expect(scripts[0]).toContain('onlyEmpty = true');
    // 近期重复不重复注入
    const again = await af.autoFill({ wc: wc('https://example.com/login'), url: 'https://example.com/login' });
    expect(again.reason).toBe('recent');
    expect(scripts).toHaveLength(1);
  });

  it('多条凭据不猜，锁定 / 关闭时不填', async () => {
    const { vault } = makeVault();
    vault.add({ url: 'https://example.com/login', username: 'a', password: 'p1-12345678' });
    vault.add({ url: 'https://example.com/login', username: 'b', password: 'p2-12345678' });
    let calls = 0;
    const af = createVaultAutofill({
      vault,
      execute: async () => {
        calls++;
        return { ok: true };
      },
    });
    const r = await af.autoFill({ wc: wc('https://example.com/login'), url: 'https://example.com/login' });
    expect(r.reason).toBe('no-unique');
    expect(calls).toBe(0);
    vault.setSettings({ autoFill: false });
    expect((await af.autoFill({ wc: wc('https://example.com/login'), url: 'https://example.com/login' })).reason).toBe('skip');
  });

  it('reveal 只在解锁态返回明文，settings 持久化后可读回', () => {
    const { vault, dir } = makeVault();
    const added = vault.add({ url: 'https://example.com', username: 'alice', password: 'plain-secret' });
    expect(added.ok).toBe(true);
    const shown = vault.reveal(added.id);
    expect(shown.username).toBe('alice');
    expect(shown.password).toBe('plain-secret');
    vault.lock();
    expect(vault.reveal(added.id).ok).toBe(false);
    expect(vault.unlock(MASTER).ok).toBe(true);
    expect(vault.reveal(added.id).password).toBe('plain-secret');

    expect(vault.setSettings({ autoSave: false, autoFill: false, saveMode: 'ask' }).ok).toBe(true);
    const raw = JSON.parse(readFileSync(join(dir, 'vault.json'), 'utf8'));
    expect(raw.meta.settings.autoSave).toBe(false);
    expect(raw.meta.settings.autoFill).toBe(false);
    vault.lock();
    vault.unlock(MASTER);
    expect(vault.getState().settings.autoSave).toBe(false);
  });

  it('填充脚本的 onlyEmpty 开关不影响手动填充', () => {
    const entry = { username: 'alice', password: 'pw' };
    expect(buildFillScript(entry)).toContain('const onlyEmpty = false;');
    expect(buildFillScript(entry, { onlyEmpty: true })).toContain('const onlyEmpty = true;');
  });
});
