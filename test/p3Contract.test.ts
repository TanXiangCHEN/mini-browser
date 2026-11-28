import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * P3 接线契约：崩溃上报与灰度开关必须同时具备内核、IPC、UI 与门禁四层。
 * 这里只做静态校验；真实行为由 scripts/check-crash-reporting.mjs 与
 * scripts/check-feature-flags.mjs 覆盖（含「默认零外发」的可执行证明）。
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');

const MAIN = read('electron/main.mjs');
const PRELOAD = read('electron/preload.cjs');
const APP = read('app.js');
const PKG = JSON.parse(read('package.json'));
const VERIFY = read('scripts/verify-all.mjs');

describe('P3 模块存在且可被纯 Node 导入', () => {
  for (const f of [
    'electron/reporting/crash.mjs',
    'electron/flags/manager.mjs',
    'electron/p3/main-wire.mjs',
    'electron/p1/main-wire.mjs',
    'scripts/check-crash-reporting.mjs',
    'scripts/check-feature-flags.mjs',
  ]) {
    it(`${f} 存在且非空`, () => {
      expect(existsSync(join(ROOT, f)), `${f} 缺失`).toBe(true);
      expect(read(f).length, `${f} 为空`).toBeGreaterThan(200);
    });
  }
  it('崩溃事件字段是白名单，不存在 URL / 标题 / 堆栈字段', () => {
    const src = read('electron/reporting/crash.mjs');
    for (const forbidden of ['event.url', 'event.title', 'event.stack', 'event.message']) {
      expect(src).not.toContain(forbidden);
    }
    expect(src).toContain('sanitizeCohorts');
    expect(src).toContain('sent: false');
  });
  it('未同意时 flush 直接跳过，不构造请求', () => {
    const src = read('electron/reporting/crash.mjs');
    expect(src).toMatch(
      /if \(!cfg\.enabled \|\| !cfg\.endpoint\) return \{ ok: true, skipped: "offline", sent: 0 \}/,
    );
  });
});

describe('P3 主进程 / preload 接线', () => {
  it('main.mjs 只保留一次接线调用与崩溃事件转发', () => {
    expect(MAIN).toContain('import { registerProductivity } from "./p1/main-wire.mjs"');
    expect(MAIN).toContain('import { reportRendererGone } from "./p3/main-wire.mjs"');
    expect(MAIN).toContain('reportRendererGone(reason, details?.exitCode)');
    expect(MAIN).toContain('void product.p3.flushOnStart()');
  });
  it('所有 IPC 走可信来源守卫', () => {
    const src = read('electron/p3/main-wire.mjs');
    expect(src).toContain('assertTrustedSender');
    for (const ch of [
      'crash:status',
      'crash:configure',
      'crash:list',
      'crash:flush',
      'crash:clear',
      'flags:status',
      'flags:is-enabled',
      'flags:set-override',
      'flags:reset-overrides',
    ]) {
      expect(src, `${ch} 未注册`).toContain(`"${ch}"`);
    }
  });
  it('preload 只暴露白名单 API，不暴露原始事件或安装 ID', () => {
    for (const api of [
      'crashStatus',
      'crashConfigure',
      'crashList',
      'crashFlush',
      'crashClear',
      'flagsStatus',
      'flagsSetOverride',
      'flagsResetOverrides',
    ]) {
      expect(PRELOAD, `${api} 未暴露`).toContain(`${api}:`);
    }
    expect(PRELOAD).not.toContain('installId:');
  });
});

describe('P3 UI 与门禁', () => {
  it('设置面板提供上报开关、端点、记录与灰度列表', () => {
    for (const id of [
      'crashEnabled',
      'crashEndpoint',
      'crashStatus',
      'crashDetailsBtn',
      'crashClearBtn',
      'flagList',
      'flagResetBtn',
    ]) {
      expect(APP, `${id} 缺失`).toContain(`id="${id}"`);
    }
    expect(APP).toContain("groups: ['去广告', '安全', '站点权限', '密码保险库', '稳定性与灰度']");
    expect(APP).toContain('wireP3Settings();');
  });
  it('npm scripts 与 verify:all 覆盖两个新门禁', () => {
    expect(PKG.scripts['crash:check']).toBe('node scripts/check-crash-reporting.mjs');
    expect(PKG.scripts['flags:check']).toBe('node scripts/check-feature-flags.mjs');
    for (const s of ["{ name: 'crash:check'", "{ name: 'flags:check'"]) {
      expect(VERIFY).toContain(s);
    }
  });
});
