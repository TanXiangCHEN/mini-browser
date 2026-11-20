#!/usr/bin/env node
/**
 * 地址栏本地引擎自检：验证 scripts/build-omni.mjs 生成的 electron/omni/engine.js
 * 确实导出了打包版 index.html 依赖的纯函数，且拼音 / 指令 / 分类行为正确。
 *
 * 运行：npm run omni:test
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const HERE = dirname(fileURLToPath(import.meta.url));
const enginePath = join(HERE, '..', 'electron', 'omni', 'engine.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log('  [OK] ' + name);
}

// engine.js 是 IIFE（var MiniQuery = (()=>{...})()），用 new Function 隔离作用域取值
const code = readFileSync(enginePath, 'utf8');
const MiniQuery = new Function(code + '\nreturn MiniQuery;')();

check('引擎文件存在且导出 MiniQuery 全局', () => {
  assert.ok(MiniQuery && typeof MiniQuery === 'object');
  assert.equal(typeof MiniQuery.pinyinFields, 'function');
  assert.equal(typeof MiniQuery.extractDirectives, 'function');
  assert.equal(typeof MiniQuery.classifyForms, 'function');
  assert.equal(typeof MiniQuery.parseQuery, 'function');
});

check('拼音转写：百度 ↔ baidu / 知乎 ↔ zhihu', () => {
  const a = MiniQuery.pinyinFields('百度');
  assert.equal(a.full, 'bai du');
  assert.equal(a.initials, 'bd');
  const b = MiniQuery.pinyinFields('baidu');
  assert.equal(b.full, 'baidu');
  const c = MiniQuery.pinyinFields('知乎');
  assert.equal(c.full, 'zhi hu');
  assert.equal(c.initials, 'zh');
});

check('指令解析：!g / !bd 提取 bang', () => {
  assert.equal(MiniQuery.extractDirectives('!g foo').directives[0].value, 'g');
  assert.equal(MiniQuery.extractDirectives('!bd 火锅').directives[0].value, 'bd');
  // 无指令时返回空
  assert.equal(MiniQuery.extractDirectives('普通搜索词').directives.length, 0);
});

check('输入分类：域名形态识别', () => {
  const s = MiniQuery.classifyForms('www.baidu.com', {
    enableCalculator: true,
    intranetNames: new Set(),
    brandSet: new Set(),
  });
  assert.equal(s.isDomainLike, true);
  assert.equal(s.tldKnown, true);
  assert.equal(s.hasScheme, false);
});

check('拼音匹配：baidu 能命中「百度」的拼音', () => {
  const needle = 'baidu';
  const n = MiniQuery.pinyinFields(needle).full.replace(/\s+/g, ''); // baidu
  const title = MiniQuery.pinyinFields('百度').full.replace(/\s+/g, ''); // baidu
  assert.ok(title.includes(n) || n.includes(title), `期望 ${title} 与 ${n} 互含`);
});

console.log(`[omni] ${passed} 项检查完成 · 引擎导出与解析行为正确`);
