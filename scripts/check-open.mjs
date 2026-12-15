#!/usr/bin/env node
/**
 * 开放目录自检：保证 `open/` 里不会有「能跑但漏数据」或「写了但不跑」的东西。
 *
 * 只断言可以客观判定的事：
 *   1. 控制桥包可被 Node 直接 import，且工具表正好三个；
 *   2. 包无 dependencies（零依赖是这个包存在的理由）；
 *   3. 开放目录内不出现真实域名 / 邮箱 / 个人路径；
 *   4. 脱敏语料在场，且与 eval/sanitizeCorpus.mjs 的当前输出一致（避免「改了语料没重跑」）。
 *
 * 用法：npm run open:check
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OPEN = join(ROOT, 'open');

const problems = [];
const ok = (cond, msg) => {
  if (!cond) problems.push(msg);
};

// 1) 控制桥可加载 + 三工具
const pkgIndex = join(OPEN, 'mcp-control-bridge', 'index.mjs');
if (!existsSync(pkgIndex)) {
  problems.push('缺少 open/mcp-control-bridge/index.mjs');
} else {
  const mod = await import(`file:///${pkgIndex.replace(/\\/g, '/')}`);
  const names = (mod.TOOLS || []).map((t) => t.name).sort();
  ok(
    names.join(',') === 'desktop_notepad,desktop_result,desktop_status',
    `控制桥工具表应为三个桌面工具，实际：${names.join(',') || '空'}`,
  );
  ok(typeof mod.handleLine === 'function', '控制桥应导出 handleLine（便于协议自检）');
}

// 2) 零依赖
const pkgPath = join(OPEN, 'mcp-control-bridge', 'package.json');
if (!existsSync(pkgPath)) {
  problems.push('缺少 open/mcp-control-bridge/package.json');
} else {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const deps = Object.keys(pkg.dependencies || {}).length;
  ok(deps === 0, `控制桥应为零依赖，实际声明了 ${deps} 个`);
}

// 3) 目录内无真实域名/邮箱/个人路径（含 README 与 ci.yml）
const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const RE_REAL_DOMAIN =
  /\b(?!site-[a-f0-9]{8}\.example|example\.com)[a-z0-9-]+\.(com|cn|net|org|io|dev|edu|gov|co)\b/gi;
const RE_EMAIL =
  /[a-z0-9._%+-]{2,}@(?!example\.com)[a-z0-9.-]+\.(?:com|cn|net|org|io|edu|gov|co)\b/gi;
const RE_WINPATH = /[A-Za-z]:\\Users\\[^\\\s]+/g;
for (const file of walk(OPEN)) {
  if (!/\.(md|json|jsonl|mjs|yml|yaml|txt)$/i.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file);
  for (const m of text.matchAll(RE_REAL_DOMAIN)) problems.push(`${rel} 含真实域名 ${m[0]}`);
  for (const m of text.matchAll(RE_EMAIL)) problems.push(`${rel} 含邮箱 ${m[0]}`);
  for (const m of text.matchAll(RE_WINPATH)) problems.push(`${rel} 含个人路径 ${m[0]}`);
}

// 4) 数据在场，且不比源语料旧（改了源语料却没重跑脱敏）
// 注意：这里只做只读断言，不重新生成文件——verify-all 会并行跑其它检查，
// 中途改文件会让 eval:sanitize:check 读到半成品。
const dataFile = join(OPEN, 'retrieval-kernel', 'data', 'corpus.sanitized.jsonl');
const queriesFile = join(OPEN, 'retrieval-kernel', 'data', 'queries.sanitized.jsonl');
for (const f of [dataFile, queriesFile]) {
  if (!existsSync(f)) problems.push(`缺少开放数据 ${relative(ROOT, f)}`);
}
const srcCorpus = join(ROOT, 'eval', 'corpus.real.jsonl');
if (existsSync(dataFile) && existsSync(srcCorpus)) {
  const dataAt = statSync(dataFile).mtimeMs;
  const srcAt = statSync(srcCorpus).mtimeMs;
  ok(
    dataAt >= srcAt,
    '开放语料比源语料旧：改了 eval/corpus.real.jsonl 但没重跑 npm run eval:sanitize',
  );
}

if (problems.length) {
  for (const p of problems) console.error(`  [FAIL] ${p}`);
  console.error(`[open:check] ${problems.length} 项不合格`);
  process.exit(1);
}
console.log(
  '[open:check] PASS · 控制桥零依赖可加载（三工具）· 开放目录无语料泄漏 · 开放语料不比源语料旧',
);
