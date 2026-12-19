import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  WORK_FLAGS_DEFAULT_OFF,
  WORK_LINE_BUDGET,
  runWorkModeCheck,
} from '../electron/work/check-work-mode.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('Task 15 check-work-mode 静态门禁（U5）', () => {
  it('仓库源码全部通过，检查项不少于 30 且无 FAIL', async () => {
    const r = await runWorkModeCheck({ root: ROOT, fs });
    expect(r.failed, JSON.stringify(r.checks.filter((c) => !c.ok))).toBe(0);
    expect(r.ok).toBe(true);
    expect(r.passed).toBeGreaterThanOrEqual(30);
    for (const flag of WORK_FLAGS_DEFAULT_OFF) {
      expect(r.checks.some((c) => c.name.includes(flag) && c.ok)).toBe(true);
    }
    expect(r.checks.some((c) => c.name.includes('work/wire.mjs') && c.ok)).toBe(true);
  });

  it('相对路径 root 会先 resolve（--root . 可用）', async () => {
    const r = await runWorkModeCheck({ root: '.', fs });
    expect(r.ok).toBe(true);
    expect(r.failed).toBe(0);
  });

  it('flag rollout 非 0 或缺定义会被抓出', async () => {
    const r = await runWorkModeCheck({ root: ROOT, fs, flags: ['nonexistent.flag'] });
    expect(r.ok).toBe(false);
    expect(r.checks.some((c) => c.name.includes('nonexistent.flag') && !c.ok)).toBe(true);
  });

  it('行数超预算会 FAIL（可注入 lineBudget）', async () => {
    const r = await runWorkModeCheck({ root: ROOT, fs, lineBudget: { 'contracts.mjs': 10 } });
    const item = r.checks.find((c) => c.name.includes('contracts.mjs'));
    expect(item?.ok).toBe(false);
    expect(r.ok).toBe(false);
  });

  it('缺 root 直接 FAIL 并返回明确原因', async () => {
    const r = await runWorkModeCheck({ root: '' });
    expect(r.ok).toBe(false);
    expect(r.failed).toBe(1);
    expect(r.checks[0].detail).toContain('缺少 root');
  });

  it('行数预算常量覆盖关键模块且 delegation 有独立上限', () => {
    expect(WORK_LINE_BUDGET['delegation.mjs']).toBeGreaterThanOrEqual(400);
    expect(WORK_LINE_BUDGET['control.mjs']).toBeGreaterThanOrEqual(500);
    expect(WORK_FLAGS_DEFAULT_OFF).toHaveLength(4);
  });
});
