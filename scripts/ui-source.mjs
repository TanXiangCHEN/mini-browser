/**
 * 让既有自检脚本在「index.html 已拆分」后仍能工作。
 *
 * 背景：阶段 2 把内联 CSS/JS 拆成 app.css / app.js，index.html 只剩骨架。
 * 有 6 个自检脚本对 index.html 做源码文本匹配（如检查 `const sizeText = hasTotal`
 * 是否存在于「UI 源码」中）。如果只读 index.html，这些断言会全部失败——
 * 但它们检查的语义并没有变，只是文件换了位置。
 *
 * 做法：把 readUi(ROOT) 作为统一入口，返回「骨架 + app.css + app.js + app/ 下纯函数」
 * 拼合后的文本。
 * 断言语义不变，也不会因为将来再拆文件而再次失配。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 读取「UI 源码」的全量文本：index.html + app.css + app.js + app/ui-pure.cjs
 * + app/shortcuts-registry.cjs（存在才拼）。
 * @param {string} root 项目根目录
 * @returns {string}
 */
export function readUiSource(root) {
  const readIf = (p) => {
    const full = join(root, p);
    return existsSync(full) ? readFileSync(full, 'utf8') : '';
  };
  return [
    readIf('index.html'),
    readIf('app.css'),
    readIf('app.js'),
    // 纯函数被抽走后，针对它们的源码断言要能在这里看到（如 escapeHtml 的转义表）
    readIf('app/ui-pure.cjs'),
    // 快捷键注册表 UMD：源码断言要能看到 combo / RESERVED 定义
    readIf('app/shortcuts-registry.cjs'),
    // 按需主题：静态检查需要看到注册表、加载器、分组构建器与拆分后的 CSS
    readIf('app/skins/registry.cjs'),
    readIf('app/skin-loader.cjs'),
    readIf('app/skins/skin8.cjs'),
    readIf('app/skins/skin6.cjs'),
    readIf('app/skins/ui10.cjs'),
    readIf('themes/palette.css'),
    readIf('themes/aurora-page.css'),
    readIf('themes/skin8.css'),
    readIf('themes/skin6.css'),
    readIf('themes/ui10.css'),
  ].join('\n');
}

/** 单独读取某个 UI 文件（拆分后按需定位） */
export function readUiPart(root, name) {
  const full = join(root, name);
  return existsSync(full) ? readFileSync(full, 'utf8') : '';
}
