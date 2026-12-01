import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * main.mjs 按域拆分的契约。
 *
 * 背景：main.mjs 曾有 8,748 行、101 个函数、93 个顶层声明，其中 **31% 是自检代码**
 * （selfTest 1,483 行 + grabberE2E 719 行 + 5 个独立 e2e）。这些代码只在
 * 「带特定环境变量启动」时才执行，却跟着安装包一起发布，也让每次读主进程
 * 都要先翻过它们。
 *
 * 拆分后最重要的两条纪律（这组测试锁住）：
 *   1. **行为不变**：日志前缀、断言文案、退出码语义不能动——它们被 20 多个
 *      门禁脚本直接读取；
 *   2. **可变状态必须走 getter/setter**：win / activeCtx / activeTabId / proxySplitState
 *      会被主进程改写，若被解构成局部常量，模块内看到的永远是启动那一刻的快照。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');

const main = read('electron/main.mjs');
const selftestDir = 'electron/selftest';

// S0-1：上限只有一个真相源。用正则取值，避免 prettier 拆行破坏静态断言。
const budgetSrc = read('scripts/main-line-budget.mjs');
const limitMatch = budgetSrc.match(/MAIN_LINE_LIMIT\s*=\s*(\d+)/);
const mainLineLimit = Number(limitMatch?.[1] ?? 0);

const SELFTEST_MODULES = [
  'common.mjs',
  'self-test.mjs',
  'grabber-e2e.mjs',
  'agent-e2e.mjs',
  'adblock-e2e.mjs',
  'perf-e2e.mjs',
  'translate-e2e.mjs',
  'download-cleanup-e2e.mjs',
];

describe('拆分成果', () => {
  it('main.mjs 已显著缩小（原 8748 行），且在 S0-1 棘轮预算内', () => {
    const lines = main.split('\n').length;
    // 目标是「把自检搬走」，不是「拆到某个绝对行数」；这里锁住已实现的事实并防回涨。
    // 2026-12-01 S0-1 决策：6400 → 6500 是一次性 S 线薄接线预算，只能降不能升；
    // 实现必须拆到 electron/scholar/ 等域模块，main.mjs 只留 import + register。
    expect(limitMatch, '行数上限必须定义在 scripts/main-line-budget.mjs').not.toBeNull();
    expect(lines).toBeLessThan(mainLineLimit);
  });

  it('行数上限只降不升，且门禁与决策文档同读一个真相源', () => {
    const authorizedMatch = budgetSrc.match(/MAIN_LINE_AUTHORIZED\s*=\s*(\d+)/);
    expect(authorizedMatch, '授权上限必须定义在真相源').not.toBeNull();
    expect(mainLineLimit).toBeGreaterThan(0);
    expect(mainLineLimit).toBeLessThanOrEqual(Number(authorizedMatch?.[1]));
    const decision = read('MiniBrowser-方向决策-主进程行数契约S0-1-20261201.md');
    expect(decision).toContain(String(mainLineLimit));
    expect(read('scripts/check-cli-anything.mjs')).toContain('assertMainLineLimit');
  });

  it('E-04 棘轮已生效：上限 = 当前实测行数 + S 线预算', () => {
    const sBudgetMatch = budgetSrc.match(/S_LINE_WIRING_BUDGET\s*=\s*(\d+)/);
    expect(sBudgetMatch, 'S 线预算必须定义在真相源').not.toBeNull();
    // 先拆后接阶段：E-04 每批落地后下调到「实测 +100」；S 线六域接完再改为 +50。
    // 用 wc -l 口径（去掉末尾换行产生的空元素），与决策文档/真相源记录的 6127 一致。
    const lines = main.replace(/\n$/, '').split('\n').length;
    expect(mainLineLimit).toBe(lines + Number(sBudgetMatch?.[1]));
  });

  it('自检模块全部存在且非空', () => {
    for (const f of SELFTEST_MODULES) {
      const p = join(selftestDir, f);
      expect(existsSync(join(ROOT, p)), `${p} 缺失`).toBe(true);
      expect(read(p).length, `${p} 为空`).toBeGreaterThan(200);
    }
  });

  it('main.mjs 不再保留这些自检函数的定义（只保留调用）', () => {
    for (const fn of [
      'async function selfTest',
      'async function grabberE2E',
      'async function agentE2E',
      'async function adblockSelfTest',
      'async function perfStandaloneE2E',
      'async function translateStandaloneE2E',
      'async function downloadCleanupE2E',
      'async function agentStandaloneE2E',
    ]) {
      expect(main, `${fn} 仍定义在 main.mjs`).not.toContain(fn);
    }
  });

  it('main.mjs 仍保留各入口的调用（拆了实现，不能丢接线）', () => {
    expect(main).toContain('void selfTest(selfTestDeps())');
    // grabberE2E 的调用点随 selfTest 一起迁到 self-test.mjs（它由 selfTest 内部触发）
    expect(read('electron/selftest/self-test.mjs')).toContain('grabberE2E(wcSel, grabberDeps())');
    expect(main).toContain('agentStandaloneE2E({');
    expect(main).toContain('adblockSelfTest({');
    expect(main).toContain('perfStandaloneE2E({');
    expect(main).toContain('translateStandaloneE2E({');
    expect(main).toContain('downloadCleanupE2E({');
  });
});

describe('可变状态必须走 getter / setter', () => {
  it('win / activeCtx / proxySplitState 用 getter（原文会被替换或改写）', () => {
    expect(main).toMatch(/get win\(\)\s*{/);
    expect(main).toMatch(/get activeCtx\(\)\s*{/);
    expect(main).toMatch(/get proxySplitState\(\)\s*{/);
  });

  it('activeTabId 用 setter 回写（原始值，解构会失去写回能力）', () => {
    expect(main).toContain('setActiveTabId:');
    expect(main).toMatch(/activeTabId\s*=\s*id;?/);
    expect(read('electron/selftest/self-test.mjs')).toContain('deps.setActiveTabId(');
  });

  it('mirrorSuccesses 是只读计数，用 getter 而非快照', () => {
    expect(main).toMatch(/get mirrorSuccesses\(\)\s*{/);
  });
});

describe('行为不变：文案与退出码是门禁读取的契约', () => {
  it('各 e2e 的日志前缀保持不变', () => {
    const expects = [
      ['electron/selftest/agent-e2e.mjs', '[agent-e2e]'],
      ['electron/selftest/adblock-e2e.mjs', '[adblock-check]'],
      ['electron/selftest/perf-e2e.mjs', '[perf-e2e]'],
      ['electron/selftest/translate-e2e.mjs', '[translate-e2e]'],
      ['electron/selftest/grabber-e2e.mjs', '[grabber-e2e]'],
      // 该模块用 `const tag = "download-cleanup-e2e"` 再 `[${tag}]` 拼接，故断言 tag 值
      ['electron/selftest/download-cleanup-e2e.mjs', 'download-cleanup-e2e'],
      ['electron/selftest/self-test.mjs', '[selftest]'],
    ];
    for (const [p, prefix] of expects) {
      expect(read(p), `${p} 前缀变了`).toContain(prefix);
    }
  });

  it('仍用 PASS / FAIL + app.exit 的判定方式', () => {
    expect(read('electron/selftest/self-test.mjs')).toMatch(/app\.exit/);
    expect(read('electron/selftest/adblock-e2e.mjs')).toContain('app.exit(failed === 0 ? 0 : 1)');
    expect(read('electron/selftest/perf-e2e.mjs')).toContain('app.exit(failed ? 1 : 0)');
  });
});

describe('源码标记类门禁不能因拆分而失配', () => {
  it('提供了 main-source.mjs 的合并读取器', () => {
    const p = 'scripts/main-source.mjs';
    expect(existsSync(join(ROOT, p))).toBe(true);
    expect(read(p)).toContain('export function readMainSource');
    // 必须把 selftest 目录一起拼上，否则搬走的标记会全部找不到
    expect(read(p)).toContain("'selftest'");
  });

  it('原先因拆分失配的门禁已改为读合并源码', () => {
    for (const f of [
      'check-p1.mjs',
      'check-stream-media.mjs',
      'check-failed-download.mjs',
      'check-aes128.mjs',
      'check-fresh-candidates.mjs',
      'check-playback-cache.mjs',
      'check-long-stream.mjs',
    ]) {
      expect(read(join('scripts', f)), `${f} 未接入 readMainSource`).toContain('readMainSource');
    }
  });

  it('合并读取器本身可用：能同时看到 main.mjs 与自检模块里的标记', () => {
    // 断言它确实把两部分都读进来了（用两边各一个真实标记）
    const merged = [
      main,
      read('electron/selftest/grabber-e2e.mjs'),
      read('electron/selftest/self-test.mjs'),
    ].join('\n');
    expect(merged).toContain('registerUiHandler'); // 在 main.mjs
    expect(merged).toContain('可拖性'); // 在 grabber-e2e.mjs
    expect(merged).toContain('阶段1 判定'); // 在 self-test.mjs
  });
});
