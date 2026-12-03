import { describe, expect, it } from 'vitest';

import {
  FAIL_CODES,
  RESNAPSHOT_CODES,
  fail,
  isResnapshotCode,
  recoverFrom,
} from '../electron/agent/failure.mjs';

/**
 * P1 与 P2 的失败分类统一契约。
 *
 * P1 AX_STALE（角色编号过期）与 P2 PICK_OCCLUDED（选点被遮挡）、
 * VIEW_CHANGED（布局重排）在真机上是同一种恢复模式：重新取快照。
 * 这里锁住这个语义，防止两层各自演化后 AI 收到互相矛盾的恢复建议。
 */
describe('失败分类统一语义族', () => {
  it('AX_STALE / PICK_OCCLUDED / VIEW_CHANGED 都属于可重取快照族', () => {
    expect([...RESNAPSHOT_CODES]).toEqual(['AX_STALE', 'PICK_OCCLUDED', 'VIEW_CHANGED']);
    for (const code of RESNAPSHOT_CODES) {
      expect(FAIL_CODES[code], code).toBeDefined();
      expect(FAIL_CODES[code].retry, code).toBe(true);
      expect(isResnapshotCode(code), code).toBe(true);
    }
    // 反向边界：语义树读不到不是「快照过期」，不能混进这个族
    expect(isResnapshotCode('AX_UNAVAILABLE')).toBe(false);
    expect(isResnapshotCode('NO_TARGET')).toBe(false);
    expect(isResnapshotCode('UNKNOWN_CODE')).toBe(false);
  });

  it('三族的 hint 都是可提交的 action，且按通道分流', () => {
    for (const code of RESNAPSHOT_CODES) {
      const hint = FAIL_CODES[code].hint;
      expect(typeof hint.action, code).toBe('string');
      expect(hint.action.length, code).toBeGreaterThan(0);
      expect(FAIL_CODES[code].text.length, code).toBeGreaterThan(0);
    }
    // AX 通道必须带 mode:'ax'，否则重取回的是数字 ref，与 eN 不兼容
    expect(FAIL_CODES.AX_STALE.hint).toEqual({ action: 'observe', mode: 'ax' });
    // 视觉通道重取普通 observe（see 动作尚未产品化，不提交不存在的动作）
    expect(FAIL_CODES.PICK_OCCLUDED.hint).toEqual({ action: 'observe' });
    expect(FAIL_CODES.VIEW_CHANGED.hint).toEqual({ action: 'observe' });
  });

  it('fail() 抛出的错误保留分类码，recoverFrom 统一输出 resnapshot', () => {
    for (const code of RESNAPSHOT_CODES) {
      const e = fail(code, '真机失败详情');
      expect(e.code).toBe(code);
      expect(e.retryable).toBe(true);
      expect(e.message).toBe('真机失败详情');
      const rec = recoverFrom(e);
      expect(rec.code).toBe(code);
      expect(rec.retryable).toBe(true);
      expect(rec.resnapshot).toBe(true);
      expect(rec.hint).toEqual(FAIL_CODES[code].hint);
    }
  });

  it('不可恢复类与普通 Error 不标记为 resnapshot', () => {
    expect(recoverFrom(fail('AX_UNAVAILABLE')).resnapshot).toBe(false);
    expect(recoverFrom(fail('NEED_LOGIN')).resnapshot).toBe(false);
    expect(recoverFrom(new Error('未知错误')).resnapshot).toBe(false);
    expect(recoverFrom(fail('NO_SUCH_CODE')).code).toBe('FAILED');
  });
});
