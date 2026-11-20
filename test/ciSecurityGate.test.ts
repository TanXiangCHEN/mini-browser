import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 安全门禁在「未下载 Electron 二进制」环境下的行为契约。
 *
 * 背景（真实事故）：CI 的四个 job 曾经全部失败，耗时都在 21–28 秒。
 * 根因是 check-security.mjs 读取 node_modules/electron/dist/version 判 FAIL，
 * 而 CI 用 ELECTRON_SKIP_BINARY_DOWNLOAD=1 省掉 250MB 下载，该文件天然不存在。
 * 本地因为装了二进制，永远看不到这个问题。
 *
 * 正确行为：只要 package.json 声明了 electron，就降级为 WARN，不阻断。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEC = readFileSync(join(ROOT, 'scripts', 'check-security.mjs'), 'utf8');

describe('安全门禁对缺失 Electron 二进制的容忍', () => {
  it('读不到 dist/version 时不再直接判 FAIL', () => {
    // 旧写法是一进来就 FAIL；现在必须先判断是否有声明版本
    const idx = SEC.indexOf('if (!installed) {');
    expect(idx).toBeGreaterThan(-1);
    const block = SEC.slice(idx, idx + 700);
    expect(block, '不应无条件 FAIL').not.toMatch(
      /if \(!installed\) \{\s*rec\('FAIL', 'Electron 已安装版本'/,
    );
    // 应有「有声明 → WARN」的分支
    expect(block).toMatch(/rec\(\s*'WARN',\s*'Electron 二进制未下载'/);
  });

  it('仍保留「无声明版本」时的 FAIL', () => {
    const idx = SEC.indexOf('if (!installed) {');
    const block = SEC.slice(idx, idx + 900);
    expect(block).toMatch(/rec\('FAIL', 'Electron 声明版本'/);
  });

  it('后续版本比对对空 installed 安全（不会误报）', () => {
    // 两处比对都以 parseSemver(installed) 为前提
    const cmpCount = (SEC.match(/parseSemver\(installed\)/g) || []).length;
    expect(cmpCount).toBeGreaterThanOrEqual(2);
  });

  it('CI workflow 里确实用了跳过二进制下载的开关', () => {
    const ci = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('ELECTRON_SKIP_BINARY_DOWNLOAD');
  });
});
