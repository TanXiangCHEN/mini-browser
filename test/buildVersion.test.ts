import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 版本注入契约（回归护栏）。
 *
 * 背景：版本号曾恒为 0.0.1，而 buildSeq 已到 33 —— 装上去的包在
 * app.getVersion() 层面无法区分，只能靠文件名时间戳辨认。
 * 已确认策略：version = `0.1.<buildSeq>`，由 build.mjs 在打包前写入
 * package.json（electron-builder 从这里读），打包后无条件还原。
 *
 * 这里锁住两件容易写错的事：
 *  1. withPackageVersion 必须 await fn —— 否则 finally 会在异步子进程
 *     还在读 package.json 时就还原，日志显示 0.1.34、装上去仍是 0.0.1；
 *  2. 还原走 finally，保证打包失败时源码树也不被污染。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = readFileSync(join(ROOT, 'scripts', 'build.mjs'), 'utf8');

function fnBody(): string {
  const start = BUILD.indexOf('async function withPackageVersion');
  expect(start).toBeGreaterThan(-1);
  const rest = BUILD.slice(start);
  const end = rest.indexOf('\n}\n');
  return rest.slice(0, end + 2);
}

describe('打包版本注入契约', () => {
  it('版本形态为 0.1.<buildSeq>', () => {
    expect(BUILD).toMatch(/const nextSeq = readBuildSeq\(\) \+ 1;/);
    expect(BUILD).toMatch(/const version = `0\.1\.\$\{nextSeq\}`;/);
  });

  it('withPackageVersion 是 async 且 await 了打包过程', () => {
    expect(BUILD).toMatch(/async function withPackageVersion/);
    const body = fnBody();
    // 关键：没有 await 的话 finally 会过早还原
    expect(body, '必须 await fn()，否则版本注入不生效').toMatch(/return await fn\(\);/);
  });

  it('还原放在 finally，打包抛错也不污染 package.json', () => {
    const body = fnBody();
    // 引号类型由 Prettier 决定（单/双），这里只校验结构
    expect(body).toMatch(/finally\s*\{[\s\S]*writeFileSync\(PKG_PATH, originalRaw, ['"]utf8['"]\)/);
  });

  it('打包调用被包在 withPackageVersion 里', () => {
    expect(BUILD).toMatch(/await withPackageVersion\(\s*version,\s*\(\)\s*=>\s*new Promise/);
  });

  it('buildSeq 只有一个来源，避免版本与清单记录不一致', () => {
    const decls = BUILD.match(/const nextSeq = readBuildSeq\(\) \+ 1;/g) || [];
    expect(decls.length, 'nextSeq 只能声明一次').toBe(1);
  });

  it('dry-run 不写 package.json（提前返回）', () => {
    // withPackageVersion 调用必须出现在 dryRun 判断之后
    const dryIdx = BUILD.indexOf('if (dryRun)');
    // 用「调用点」而非函数定义定位：定义在文件顶部，不能拿来比顺序
    const useIdx = BUILD.search(/await withPackageVersion\(\s*version/);
    expect(dryIdx).toBeGreaterThan(-1);
    expect(useIdx).toBeGreaterThan(dryIdx);
  });
});
