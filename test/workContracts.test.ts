import { describe, expect, it } from 'vitest';
import {
  WORK_PROTOCOL_VERSION,
  normalizeWorkConfig,
  workConfigDefaults,
} from '../electron/work/contracts.mjs';

describe('normalizeWorkConfig', () => {
  it('normalizes the safe defaults', () => {
    const r = normalizeWorkConfig({ workspaceRoot: 'D:\\project' });
    expect(r).toEqual({
      ok: true,
      value: {
        version: WORK_PROTOCOL_VERSION,
        workspaceRoot: 'D:\\project',
        sandbox: 'workspace-write',
        approval: 'on-risk',
        network: 'off',
        desktop: 'off',
        reasoning: 'auto',
      },
    });
  });

  it('returns a fresh default object', () => {
    const a = workConfigDefaults();
    const b = workConfigDefaults();
    expect(a).not.toBe(b);
  });

  it('rejects a missing or relative workspace', () => {
    expect(normalizeWorkConfig({})).toMatchObject({ ok: false, code: 'NO_WORKSPACE' });
    expect(normalizeWorkConfig({ workspaceRoot: 'relative\\project' })).toMatchObject({
      ok: false,
      code: 'WORKSPACE_NOT_ABSOLUTE',
    });
  });

  it('rejects a UNC workspace before widening filesystem reach', () => {
    expect(normalizeWorkConfig({ workspaceRoot: '\\\\server\\share' })).toMatchObject({
      ok: false,
      code: 'UNC_WORKSPACE_UNSUPPORTED',
    });
  });

  it('rejects full access with blanket never approval', () => {
    expect(
      normalizeWorkConfig({
        workspaceRoot: 'D:\\project',
        sandbox: 'full-access',
        approval: 'never',
      }),
    ).toMatchObject({ ok: false, code: 'UNSAFE_APPROVAL' });
  });

  it('rejects desktop writes in a read-only task', () => {
    expect(
      normalizeWorkConfig({
        workspaceRoot: 'D:\\project',
        sandbox: 'read-only',
        desktop: 'write-approved',
      }),
    ).toMatchObject({ ok: false, code: 'READ_ONLY_DESKTOP_WRITE' });
  });
});
