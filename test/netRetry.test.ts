import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 网络失败自动重试契约。
 *
 * 背景（实测）：本机到 github 等境外站点存在断续阻断——TCP 能连上，
 * TLS 握手被静默丢弃，表现为 ERR_CONNECTION_RESET(-101) / 连接超时(-118)。
 * 同一 URL 隔几秒重试常能成功（curl 8/8 与 Electron 2/4 都观察到）。
 *
 * 因此对这类"重试有意义"的错误码自动重放一次，而不是直接甩错误页。
 * 关键约束：每个 tab 只自动重试一次，否则"失败→重试→失败"会变成死循环。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(join(ROOT, 'app.js'), 'utf8');

describe('网络失败自动重试', () => {
  it('覆盖了断续阻断的典型错误码', () => {
    const start = APP.indexOf('const RETRYABLE_NET');
    expect(start).toBeGreaterThan(-1);
    const block = APP.slice(start, APP.indexOf(']);', start) + 3);
    // -101 连接被重置（截图里的 ERR_CONNECTION_RESET）、-118 TCP 超时、-105 DNS 失败
    for (const code of ['-101', '-118', '-105', '-7', '-21', '-100']) {
      expect(block, `${code} 应可重试`).toContain(code);
    }
    // -3 是用户主动中止，绝不应重试
    expect(block).not.toContain('-3,');
  });

  it('每个标签最多自动重试一次', () => {
    expect(APP).toMatch(
      /const canRetryNet = RETRYABLE_NET\.has\(Number\(code\)\) && !tab\.netRetried/,
    );
    expect(APP).toMatch(/tab\.netRetried = true/);
  });

  it('新导航会重置重试额度，自动重试不会（避免死循环）', () => {
    // loadTabUrl 里重置
    expect(APP).toMatch(/tab\.netRetried = false/);
    // 自动重试走 reloadTab，而 reload 在主进程直接调 webContents.reload()，
    // 不经过 loadTabUrl —— 所以额度不会被重置
    const main = readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8');
    const reload = main.slice(
      main.indexOf('ipcMain.on("tab:reload"'),
      main.indexOf('ipcMain.on("tab:reload"') + 200,
    );
    expect(reload).toMatch(/\.reload\(\)/);
  });

  it('重试有延迟且给出用户提示', () => {
    expect(APP).toMatch(/setTimeout\(\(\) => \{\s*try \{\s*reloadTab\(tab\);/);
    expect(APP).toMatch(/正在自动重试/);
  });

  it('重试时不能直接渲染错误页（先返回）', () => {
    const idx = APP.indexOf('if (canRetryNet)');
    expect(idx).toBeGreaterThan(-1);
    const seg = APP.slice(idx, idx + 400);
    // 重试分支必须 return，否则会同时显示错误页
    expect(seg).toMatch(/return;/);
  });
});
