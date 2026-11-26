import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createStartupMeter, startupMeterEnabled } from '../electron/perf/startup.mjs';

/**
 * 启动埋点与预算契约。
 *
 * 背景：0.1.48 只做过「启动 6 秒进程存活」的冒烟——那只证明能起，不证明起得快。
 * 启动性能的退化是**无声的**：每次加一个 await 就慢一点，没人会察觉，
 * 直到用户开始抱怨「打开要等一下」。所以需要三段埋点 + 相对预算红线。
 *
 * 三条关键约束（这组测试逐条锁住）：
 *   1. 默认零开销：没开 OMNIBOX_PERF 时不建目录、不写文件；
 *   2. 缺段必须是 null 而不是 0——用 0 冒充会让缺失样本混进基线，把中位数拉低；
 *   3. 预算口径是「基线 p50 × (1+20%)」，且样本不足不建基线。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = readFileSync(join(ROOT, 'scripts', 'startup-budget.mjs'), 'utf8');
const main = readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8');

const created: string[] = [];
afterEach(() => {
  for (const d of created.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响断言 */
    }
  }
});

function tmpDir(prefix = 'startup-') {
  const d = mkdtempSync(join(tmpdir(), prefix));
  created.push(d);
  return d;
}

describe('默认零开销', () => {
  it('未开 OMNIBOX_PERF 时 enabled=false 且不写盘', () => {
    expect(startupMeterEnabled({})).toBe(false);
    expect(startupMeterEnabled({ OMNIBOX_PERF: '0' })).toBe(false);
    expect(startupMeterEnabled({ OMNIBOX_PERF: '1' })).toBe(true);

    const dir = tmpDir();
    const meter = createStartupMeter({ userDataDir: () => dir, env: {} });
    expect(meter.enabled).toBe(false);
    meter.mark('ready');
    meter.mark('firstPaint');
    expect(meter.finish()).toBeNull();
    // 关键：没开开关时不应该创建 perf 目录
    expect(existsSync(join(dir, 'perf'))).toBe(false);
  });

  it('开启后才建目录并逐行追加', () => {
    const dir = tmpDir();
    let t = 1000;
    const meter = createStartupMeter({
      userDataDir: () => dir,
      env: { OMNIBOX_PERF: '1', OMNIBOX_PERF_LABEL: 'unit' },
      t0: 1000,
      now: () => t,
    });
    expect(meter.enabled).toBe(true);
    t = 1100;
    meter.mark('ready');
    t = 1200;
    meter.mark('window');
    t = 1500;
    meter.mark('firstPaint');
    const row = meter.finish();
    expect(row).not.toBeNull();
    expect(row!.toReady).toBe(100);
    expect(row!.toWindow).toBe(100);
    expect(row!.toFirstPaint).toBe(300);
    expect(row!.total).toBe(500);

    const file = join(dir, 'perf', 'startup.jsonl');
    expect(existsSync(file)).toBe(true);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.length).toBe(1);
    expect(JSON.parse(lines[0]).label).toBe('unit');
  });

  it('finish 只写一次，重复调用不产生重复样本', () => {
    const dir = tmpDir();
    let t = 0;
    const meter = createStartupMeter({
      userDataDir: () => dir,
      env: { OMNIBOX_PERF: '1' },
      t0: 0,
      now: () => t,
    });
    t = 100;
    meter.mark('ready');
    t = 200;
    meter.mark('firstPaint');
    expect(meter.finish()).not.toBeNull();
    expect(meter.finish()).toBeNull();
    const file = join(dir, 'perf', 'startup.jsonl');
    expect(readFileSync(file, 'utf8').trim().split('\n').length).toBe(1);
  });

  it('同名打点只记第一次（重复标记不得覆盖真实时刻）', () => {
    const dir = tmpDir();
    let t = 0;
    const meter = createStartupMeter({
      userDataDir: () => dir,
      env: { OMNIBOX_PERF: '1' },
      t0: 0,
      now: () => t,
    });
    t = 100;
    meter.mark('ready');
    t = 900; // 若被覆盖，toReady 会变成 900
    meter.mark('ready');
    expect(meter.marks().ready).toBe(100);
  });
});

describe('缺段必须是 null 而不是 0', () => {
  it('只有 ready 时，窗口/首帧相关字段为 null', () => {
    const dir = tmpDir();
    let t = 0;
    const meter = createStartupMeter({
      userDataDir: () => dir,
      env: { OMNIBOX_PERF: '1' },
      t0: 0,
      now: () => t,
    });
    t = 100;
    meter.mark('ready');
    const row = meter.finish();
    expect(row).not.toBeNull();
    // 用 0 冒充会让缺失样本混进基线，把 p50 拉低 → 误判"变快了"
    expect(row!.toReady).toBe(100);
    expect(row!.toWindow).toBeNull();
    expect(row!.toFirstPaint).toBeNull();
    expect(row!.total).toBeNull();
  });
});

describe('预算判定口径', () => {
  it('红线 = 基线 p50 × (1+20%)，且用中位数而非均值', () => {
    expect(script).toMatch(/redlineP50:\s*Math\.round\(p50 \* \(1 \+ TOLERANCE\)\)/);
    expect(script).toMatch(/percentile\(totals,\s*0\.5\)/);
    expect(script).toMatch(/const TOLERANCE = Number\(value\('--tolerance', '0\.2'\)\)/);
  });

  it('样本不足不建基线、不判定（避免把偶然波动当基线）', () => {
    expect(script).toMatch(/if \(rows\.length < 2\)/);
    expect(script).toContain('不建立基线也不判定');
  });

  it('超预算时非零退出，PASS 时正常返回', () => {
    expect(script).toMatch(/if \(over\)/);
    expect(script).toContain('process.exitCode = 1');
  });

  it('有预热机制并默认丢弃第一次（首次启动常因文件缓存为空而偏慢）', () => {
    expect(script).toMatch(/WARMUP/);
    expect(script).toContain("value('--warmup', '1')");
  });
});

describe('main.mjs 接线', () => {
  it('三段打点都在正确位置', () => {
    // ready 必须在 whenReady 回调里，不能在模块顶层（那时 app 还没 ready）
    expect(main).toMatch(/app\.whenReady\(\)\.then\(async \(\) => \{\s*\n\s*\/\/ 启动埋点第一段/);
    expect(main).toContain('startupMeter.mark("window")');
    expect(main).toContain('startupMeter.mark("firstPaint")');
  });

  it('首帧用 requestAnimationFrame 判定，而不是只看 did-finish-load', () => {
    // did-finish-load 只表示 HTML 解析完，此时首帧可能还没画
    expect(main).toContain('requestAnimationFrame');
    expect(main).toMatch(/startupMeter\.mark\("firstPaint"\)/);
  });

  it('启动探针模式会自行退出，供连测使用', () => {
    expect(main).toContain('OMNIBOX_STARTUP_PROBE');
    expect(main).toMatch(/app\.exit\(0\)/);
  });

  it('探针模式用隔离 userData 且不抢单实例锁', () => {
    // 反复拉起/退出：抢锁会与用户正在用的实例互斥，导致测不到
    const isTestBlock = main.slice(
      main.indexOf('const isTestEnv'),
      main.indexOf('try {', main.indexOf('const isTestEnv')),
    );
    expect(isTestBlock).toContain('OMNIBOX_STARTUP_PROBE');
    expect(main).toContain('"startup"');
  });
});
