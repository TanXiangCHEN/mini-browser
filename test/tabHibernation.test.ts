import { describe, expect, it } from 'vitest';
import {
  chooseHibernationCandidates,
  createMemoryPressureMonitor,
  captureTabContext,
  restoreTabContext,
  TAB_CONTEXT_SCRIPT,
} from '../electron/session/tab-hibernation.mjs';

const entry = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  active: false,
  audible: false,
  loading: false,
  pinned: false,
  keepAlive: false,
  hibernated: false,
  lastActiveAt: 1000,
  createdAt: 0,
  ...patch,
});

describe('chooseHibernationCandidates', () => {
  it('活动页、出声页、加载页、AI 驾驶保活页、置顶页和已休眠页永不入候选', () => {
    const entries = [
      entry('active', { active: true, lastActiveAt: 0 }),
      entry('audible', { audible: true, lastActiveAt: 0 }),
      entry('loading', { loading: true, lastActiveAt: 0 }),
      entry('keep', { keepAlive: true, lastActiveAt: 0 }),
      entry('pinned', { pinned: true, lastActiveAt: 0 }),
      entry('gone', { hibernated: true, lastActiveAt: 0 }),
    ];
    expect(
      chooseHibernationCandidates(entries, {
        now: 1000,
        maxLiveTabs: 1,
        idleMs: 0,
        pressure: true,
      }),
    ).toEqual([]);
  });

  it('空闲页超过阈值才休眠；未到阈值时只按活动上限回收', () => {
    const entries = [entry('fresh', { lastActiveAt: 900 }), entry('stale', { lastActiveAt: 100 })];
    expect(chooseHibernationCandidates(entries, { now: 1000, idleMs: 500 })).toEqual(['stale']);

    // 未达空闲阈值且未超过上限：一个都不回收
    expect(
      chooseHibernationCandidates(entries, { now: 1000, idleMs: 5000, maxLiveTabs: 10 }),
    ).toEqual([]);
  });

  it('活动视图超过上限时按最久未访问优先回收，且受保护页不占用压缩名额', () => {
    const entries = [
      entry('active', { active: true, lastActiveAt: 9999 }),
      ...Array.from({ length: 5 }, (_, i) => entry(`bg-${i}`, { lastActiveAt: 500 - i * 10 })),
    ];
    // 6 个存活、上限 4，其中 1 个受保护 → 需要释放 2 个最旧后台页
    expect(
      chooseHibernationCandidates(entries, { now: 10000, maxLiveTabs: 4, idleMs: 10 ** 9 }),
    ).toEqual(['bg-4', 'bg-3']);
  });

  it('内存压力触发时提前回收后台页，不受 30 分钟空闲阈值限制', () => {
    const entries = [
      entry('active', { active: true, lastActiveAt: 1000 }),
      entry('just-used', { lastActiveAt: 990 }),
    ];
    expect(
      chooseHibernationCandidates(entries, {
        now: 1000,
        idleMs: 30 * 60_000,
        maxLiveTabs: 24,
        pressure: false,
      }),
    ).toEqual([]);
    expect(
      chooseHibernationCandidates(entries, {
        now: 1000,
        idleMs: 30 * 60_000,
        maxLiveTabs: 24,
        pressure: true,
      }),
    ).toEqual(['just-used']);
  });

  it('相同访问时间用创建时间与 id 稳定排序，结果可复现', () => {
    const entries = [
      entry('b', { lastActiveAt: 100, createdAt: 20 }),
      entry('a', { lastActiveAt: 100, createdAt: 10 }),
      entry('c', { lastActiveAt: 100, createdAt: 10 }),
    ];
    expect(chooseHibernationCandidates(entries, { now: 1000, idleMs: 0, pressure: true })).toEqual([
      'a',
      'c',
      'b',
    ]);
  });
});

describe('createMemoryPressureMonitor', () => {
  it('阈值由系统总内存推导，工作集按 KB 求和', () => {
    const monitor = createMemoryPressureMonitor({
      totalMemoryBytes: 16 * 1024 ** 3,
      ratio: 0.25,
      minBytes: 0,
      maxBytes: 1024 ** 4,
      getMetrics: () => [
        { memory: { workingSetSize: 300 * 1024 } },
        { memory: { workingSetSize: 200 * 1024 } },
      ],
    });
    expect(monitor.thresholdBytes).toBe(4 * 1024 ** 3);
    expect(monitor.sample()).toEqual({
      usedBytes: 500 * 1024 ** 2,
      thresholdBytes: 4 * 1024 ** 3,
      underPressure: false,
    });
  });

  it('触发后进入冷却期，避免周期性误杀', () => {
    const monitor = createMemoryPressureMonitor({
      totalMemoryBytes: 1024 ** 3,
      ratio: 0.5,
      minBytes: 0,
      maxBytes: 1024 ** 4,
      cooldownMs: 1000,
      getMetrics: () => [{ memory: { workingSetSize: 600 * 1024 } }],
      now: () => 1000,
    });
    expect(monitor.take(1000)).toBe(true);
    expect(monitor.take(1500)).toBe(false);
    expect(monitor.take(2100)).toBe(true);
    monitor.reset();
    expect(monitor.take(2100)).toBe(true);
  });
});

describe('页面上下文保存与恢复', () => {
  it('抓取脚本包含 URL / 标题 / 滚动位置', () => {
    expect(TAB_CONTEXT_SCRIPT).toContain('location.href');
    expect(TAB_CONTEXT_SCRIPT).toContain('document.title');
    expect(TAB_CONTEXT_SCRIPT).toContain('window.scrollX');
    expect(TAB_CONTEXT_SCRIPT).toContain('window.scrollY');
  });

  it('超时或异常只返回 null，不影响休眠', async () => {
    const wc = {
      isDestroyed: () => false,
      executeJavaScript: () => new Promise(() => {}),
    };
    expect(await captureTabContext(wc, 5)).toBeNull();
    expect(await captureTabContext(null)).toBeNull();
  });

  it('恢复滚动位置时使用保存的整数值', async () => {
    let script = '';
    const wc = {
      isDestroyed: () => false,
      executeJavaScript: async (text: string) => {
        script = text;
      },
    };
    expect(await restoreTabContext(wc, { scrollX: 12.9, scrollY: -3 })).toBe(true);
    expect(script).toBe('window.scrollTo(12, 0);');
  });
});
