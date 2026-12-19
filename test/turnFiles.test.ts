//
// S10b 轮次文件台账：只恢复两类受控产物，路径越界拒收，回退幂等且不删除文件。
// 用真实临时目录跑，覆盖 .bak 覆盖恢复与沙箱目录隔离两条链路。
//
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const mod: any = await import(`${process.cwd()}/electron/aichat/turn-files.mjs`);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-turnfiles-'));
  const workspace = join(root, 'workspace');
  const backups = join(root, 'backups');
  const sandbox = join(root, 'cli-sandbox');
  const quarantine = join(root, 'quarantine');
  for (const d of [workspace, backups, sandbox, quarantine]) mkdirSync(d, { recursive: true });
  const store = mod.createTurnFileStore({
    file: join(root, 'turn-files.json'),
    workspaceRoot: workspace,
    backupRoot: backups,
    sandboxRoot: sandbox,
    quarantineDir: quarantine,
  });
  return { root, workspace, backups, sandbox, quarantine, store };
}

describe('turn-files：补丁回退', () => {
  it('用 .bak 覆盖恢复原内容，回退后台账清空且不重复覆盖', () => {
    const f = fixture();
    try {
      const target = join(f.workspace, 'doc.md');
      const backup = join(f.backups, 'p1.bak');
      writeFileSync(target, '新稿', 'utf8');
      writeFileSync(backup, '旧稿', 'utf8');
      expect(f.store.record('t1', { kind: 'patch', target, backup }).ok).toBe(true);
      expect(f.store.list('t1')).toHaveLength(1);
      const r = f.store.rollback('t1');
      expect(r.ok).toBe(true);
      expect(r.restored).toEqual([target]);
      expect(readFileSync(target, 'utf8')).toBe('旧稿');
      expect(f.store.list('t1')).toEqual([]);
      // 用户随后又改了文件，二次回退不能再把旧备份盖回去
      writeFileSync(target, '用户新稿', 'utf8');
      expect(f.store.rollback('t1').restored).toEqual([]);
      expect(readFileSync(target, 'utf8')).toBe('用户新稿');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});

describe('turn-files：CLI 沙箱回退', () => {
  it('整目录 rename 进隔离区，不删除原内容', () => {
    const f = fixture();
    try {
      const dir = join(f.sandbox, 'local', '2026-12-07-cmd');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'out.txt'), '产物', 'utf8');
      expect(f.store.record('t2', { kind: 'sandbox', path: dir }).ok).toBe(true);
      const r = f.store.rollback('t2');
      expect(r.ok).toBe(true);
      expect(existsSync(dir)).toBe(false);
      expect(r.restored).toHaveLength(1);
      expect(readFileSync(join(r.restored[0], 'out.txt'), 'utf8')).toBe('产物');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});

describe('turn-files：边界与有界', () => {
  it('路径越界 / 非法轮次 / 未知类型一律拒收', () => {
    const f = fixture();
    try {
      const outside = join(f.root, 'outside.txt');
      writeFileSync(outside, 'x', 'utf8');
      expect(
        f.store.record('t1', { kind: 'patch', target: outside, backup: join(f.backups, 'a.bak') })
          .code,
      ).toBe('ESCAPE_REJECTED');
      expect(f.store.record('t1', { kind: 'sandbox', path: outside }).code).toBe('ESCAPE_REJECTED');
      expect(
        f.store.record('../../etc', { kind: 'sandbox', path: join(f.sandbox, 'x') }).code,
      ).toBe('BAD_TURN');
      expect(f.store.record('t1', { kind: 'rm', path: join(f.sandbox, 'x') }).code).toBe(
        'BAD_KIND',
      );
      expect(f.store.count()).toBe(0);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('同轮同路径去重；台账落盘后换实例仍能回退', () => {
    const f = fixture();
    try {
      const dir = join(f.sandbox, 'local', 'dedup');
      mkdirSync(dir, { recursive: true });
      expect(f.store.record('t3', { kind: 'sandbox', path: dir }).ok).toBe(true);
      expect(f.store.record('t3', { kind: 'sandbox', path: dir }).code).toBe('DUPLICATE');
      expect(f.store.list('t3')).toHaveLength(1);
      const reopened = mod.createTurnFileStore({
        file: join(f.root, 'turn-files.json'),
        workspaceRoot: f.workspace,
        backupRoot: f.backups,
        sandboxRoot: f.sandbox,
        quarantineDir: f.quarantine,
      });
      expect(reopened.list('t3')).toHaveLength(1);
      expect(reopened.rollback('t3').restored).toHaveLength(1);
      expect(existsSync(dir)).toBe(false);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('supports created files, per-entry forgetting and dynamically registered workspace roots', () => {
    const f = fixture();
    try {
      const other = join(f.root, 'other-workspace');
      mkdirSync(other, { recursive: true });
      expect(f.store.registerWorkspaceRoot(other)).toMatchObject({ ok: true });
      const otherBackups = join(f.root, 'other-backups');
      expect(f.store.registerBackupRoot(otherBackups)).toMatchObject({ ok: true });
      const created = join(other, 'created.txt');
      const backup = join(otherBackups, 'created.bak');
      writeFileSync(created, 'new-content', 'utf8');
      expect(
        f.store.record('t4', {
          kind: 'patch',
          target: created,
          backup,
          existed: false,
          operation: 'add',
        }),
      ).toMatchObject({ ok: true });
      expect(f.store.rollback('t4')).toMatchObject({ ok: true, restored: [created] });
      expect(existsSync(created)).toBe(false);

      const existing = join(other, 'existing.txt');
      const existingBackup = join(f.backups, 'existing.bak');
      writeFileSync(existing, 'changed', 'utf8');
      f.store.record('t5', { kind: 'patch', target: existing, backup: existingBackup });
      expect(f.store.forget('t5', existing)).toMatchObject({ ok: true });
      expect(f.store.list('t5')).toEqual([]);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});
