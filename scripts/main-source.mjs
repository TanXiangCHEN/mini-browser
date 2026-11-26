/**
 * 让既有自检脚本在「main.mjs 已按域拆分」后仍能工作。
 *
 * 背景（与 ui-source.mjs 同一类问题）：2026-11-25 把主进程里的自检代码
 * （selfTest 1483 行 + grabberE2E 719 行 + 5 个独立 e2e）迁到 electron/selftest/。
 * 有 20 多个门禁脚本对 `electron/main.mjs` 做**源码文本匹配**
 * （例如检查 `P2d 停滞看门狗`、`ezgif` 之类的标记还在不在）。
 * 如果只读 main.mjs，这些断言会全部失败——但它们检查的语义并没有变，
 * 只是代码换了文件。
 *
 * 做法：readMainSource(ROOT) 返回「main.mjs + electron/selftest/*.mjs 拼合后的文本」。
 * 断言语义不变，也不会因为将来再次拆分而失配。
 *
 * 注意边界：这个拼合文本只用于**标记存在性**检查，不能用来验证
 * 「某段代码在哪个文件里」。真要验归属，请直接读具体文件。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** electron/selftest/ 下所有 .mjs（按名排序，保证拼接稳定） */
export function selftestFiles(root) {
  const dir = join(root, 'electron', 'selftest');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.mjs'))
    .sort()
    .map((f) => join(dir, f));
}

/**
 * 读取「主进程源码」的全量文本：main.mjs + electron/selftest/*.mjs。
 * 用于源码标记类断言（`s.includes('某标记')`），语义与原 main.mjs 等价。
 *
 * @param {string} root 项目根目录
 * @returns {string}
 */
export function readMainSource(root) {
  const mainPath = join(root, 'electron', 'main.mjs');
  const main = existsSync(mainPath) ? readFileSync(mainPath, 'utf8') : '';
  const parts = selftestFiles(root).map((p) => readFileSync(p, 'utf8'));
  return [main, ...parts].join('\n');
}

/**
 * 只读某个具体主进程模块（拆分后按需定位）。
 * 例：readMainPart(root, 'selftest/grabber-e2e.mjs')
 */
export function readMainPart(root, rel) {
  const p = join(root, 'electron', rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}
