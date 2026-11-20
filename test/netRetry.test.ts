import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 网络失败退避重试契约。
 *
 * 背景（5 分钟连续采样，30 次实测）：
 *   本机到 github 的阻断是「按时间窗口成段出现」的——
 *   t+8s ~ t+161s 连续 153 秒全部失败（每次精确卡满超时），
 *   之后 t+170s 起连续 14 次全部成功（每次约 0.48s）。
 *
 * 关键推论：**失败后隔 0.6 秒重试必然还在同一个坏窗口里，纯属浪费。**
 * 早期版本就是 600ms 单次重试，因此对这类阻断完全无效。
 * 现改为递增间隔的退避重试，尽量跨过窗口边界。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(join(ROOT, 'app.js'), 'utf8');

describe('网络失败退避重试', () => {
  it('覆盖了断续阻断的典型错误码', () => {
    const start = APP.indexOf('const RETRYABLE_NET');
    expect(start).toBeGreaterThan(-1);
    const block = APP.slice(start, APP.indexOf(']);', start) + 3);
    for (const code of ['-101', '-118', '-105', '-7', '-21', '-100']) {
      expect(block, `${code} 应可重试`).toContain(code);
    }
    // -3 是用户主动中止，绝不应重试
    expect(block).not.toContain('-3,');
  });

  it('使用递增退避间隔，而不是固定短间隔', () => {
    const start = APP.indexOf('const NET_RETRY_DELAYS');
    expect(start).toBeGreaterThan(-1);
    const line = APP.slice(start, APP.indexOf('];', start) + 2);
    const delays = (line.match(/\d+/g) || []).map(Number);
    expect(delays.length).toBeGreaterThanOrEqual(3);
    // 必须递增
    for (let i = 1; i < delays.length; i++) {
      expect(delays[i]).toBeGreaterThan(delays[i - 1]);
    }
    // 首次间隔必须够长以跨过坏窗口（实测坏窗口以分钟计，2s 是折中下限）
    expect(delays[0]).toBeGreaterThanOrEqual(2000);
  });

  it('重试次数有上限，不会无限循环', () => {
    expect(APP).toMatch(/attempt < NET_RETRY_DELAYS\.length/);
    expect(APP).toMatch(/tab\.netRetryCount = attempt \+ 1/);
  });

  it('重试定时器可取消，且检查标签是否已关闭', () => {
    expect(APP).toMatch(/tab\.netRetryTimer = setTimeout/);
    // 标签已关闭就不再重载
    expect(APP).toMatch(/if \(!state\.tabs\.some\(\(t\) => t\.id === tab\.id\)\) return/);
    expect(APP).toMatch(/clearTimeout\(tab\.netRetryTimer\)/);
  });

  it('加载成功与新导航都会重置额度', () => {
    // 拿到标题 = 加载成功
    expect(APP).toMatch(/tab\.title = title \|\| tab\.title;[\s\S]{0,200}tab\.netRetryCount = 0/);
    // 新导航
    expect(APP).toMatch(/tab\.netRetryCount = 0;/);
  });

  it('重试分支必须先 return，不能同时渲染错误页', () => {
    const idx = APP.indexOf('if (canRetryNet)');
    expect(idx).toBeGreaterThan(-1);
    const seg = APP.slice(idx, idx + 700);
    expect(seg).toMatch(/return;/);
  });

  it('提示文案说明第几次与等待时长', () => {
    expect(APP).toMatch(/秒后自动重试（第 \$\{attempt \+ 1\}\/\$\{total\} 次）/);
  });
});
