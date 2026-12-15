#!/usr/bin/env node
/**
 * 语料脱敏：把真实抓取语料变成可公开的结构等价版本。
 *
 * 为什么不能直接开源 eval/corpus.real.jsonl：里面有真实域名、真实标题、正文片段，
 * 等于把别人的浏览痕迹和抓取来源一起公开。这里只做「替换实体、保留结构」，
 * 不重新采样、不改字段语义，避免脱敏后评测口径悄悄变化。
 *
 * 用法：
 *   npm run eval:sanitize          生成 open/retrieval-kernel/data/corpus.sanitized.jsonl（+ queries）
 *   npm run eval:sanitize:check    自检：零真实域名/邮箱/个人路径 + 两次生成完全一致
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
const SRC_CORPUS = join(ROOT, 'eval', 'corpus.real.jsonl');
const SRC_QUERIES = join(ROOT, 'eval', 'queries.addressbar.jsonl');
const OUT_DIR = join(ROOT, 'open', 'retrieval-kernel', 'data');
const OUT_CORPUS = join(OUT_DIR, 'corpus.sanitized.jsonl');
const OUT_QUERIES = join(OUT_DIR, 'queries.sanitized.jsonl');

const hash8 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 8);

/** 域名 → site-<hash8>.example；路径段 → p1/p2…；保留层数与是否 https */
function sanitizeUrl(raw) {
  try {
    const u = new URL(raw);
    const segs = u.pathname
      .split('/')
      .filter(Boolean)
      .map((_, i) => `p${i + 1}`);
    const path = segs.length ? `/${segs.join('/')}` : '/';
    return `${u.protocol}//site-${hash8(u.hostname)}.example${path}`;
  } catch {
    return 'https://site-invalid.example/';
  }
}

const RE_URL = /https?:\/\/[^\s"'<>)\]]+/g;
// 只认真正的邮箱形状（local ≥2 且 TLD 在常见集合内）：
// 语料里有 `@admin.register`、`@filename.js` 这类代码片段，不能当邮箱替换掉
const RE_EMAIL = /[a-z0-9._%+-]{2,}@[a-z0-9.-]+\.(?:com|cn|net|org|io|edu|gov|co|me|mail)\b/gi;
const RE_WINPATH = /[A-Za-z]:\\Users\\[^\\\s]+/g;
const RE_IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

const RE_BARE_DOMAIN = /\b(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|dev|edu|gov|co)\b/gi;

function scrubText(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(RE_URL, (m) => sanitizeUrl(m))
    .replace(RE_BARE_DOMAIN, (m) => `site-${hash8(m.toLowerCase())}.example`)
    .replace(RE_EMAIL, 'user@example.com')
    .replace(RE_WINPATH, 'C:\\Users\\user')
    .replace(RE_IPV4, '192.0.2.1');
}

const readJsonl = (p) =>
  readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

/**
 * 深度清洗：语料里的 hreflang / mirrorOf / archivedFrom 等字段也带真实 URL，
 * 只洗 title/body 会留下一半痕迹（实测还剩 746 处），所以按字段递归处理。
 */
function deepSanitize(v, key = '') {
  if (typeof v === 'string') {
    if (/^(url|expectedUrl)$/i.test(key) || /^https?:\/\//i.test(v)) return sanitizeUrl(v);
    return scrubText(v);
  }
  if (Array.isArray(v)) return v.map((x) => deepSanitize(x, key));
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepSanitize(x, k)]));
  return v;
}

function build() {
  const corpus = readJsonl(SRC_CORPUS).map((r) => deepSanitize(r));
  const queries = existsSync(SRC_QUERIES) ? readJsonl(SRC_QUERIES).map((q) => deepSanitize(q)) : [];
  return { corpus, queries };
}

/** 违规检测：只看「必须为零」的三类，避免把示例域名误判 */
function violations(text) {
  const bad = [];
  const realDomain =
    /\b(?!site-[a-f0-9]{8}\.example|example\.com)[a-z0-9-]+\.(com|cn|net|org|io|dev|edu|gov|co)\b/gi;
  for (const m of text.matchAll(realDomain)) bad.push(`真实域名 ${m[0]}`);
  for (const m of text.matchAll(
    /[a-z0-9._%+-]{2,}@(?!example\.com)[a-z0-9.-]+\.(?:com|cn|net|org|io|edu|gov|co|me|mail)\b/gi,
  ))
    bad.push(`邮箱 ${m[0]}`);
  for (const m of text.matchAll(/[A-Za-z]:\\Users\\[^\\\s]+/g)) bad.push(`个人路径 ${m[0]}`);
  return bad;
}

const { corpus, queries } = build();
const corpusText = `${corpus.map((r) => JSON.stringify(r)).join('\n')}\n`;
const queriesText = queries.length ? `${queries.map((q) => JSON.stringify(q)).join('\n')}\n` : '';

if (CHECK) {
  const first = JSON.stringify({ corpus: corpusText, queries: queriesText });
  const again = build();
  const second = JSON.stringify({
    corpus: `${again.corpus.map((r) => JSON.stringify(r)).join('\n')}\n`,
    queries: again.queries.length
      ? `${again.queries.map((q) => JSON.stringify(q)).join('\n')}\n`
      : '',
  });
  const v = violations(`${corpusText}${queriesText}`);
  const problems = [];
  if (v.length) problems.push(`发现 ${v.length} 处未脱敏：${v.slice(0, 5).join(' ; ')}`);
  if (first !== second) problems.push('两次生成结果不一致（脱敏不确定，无法复跑对比）');
  if (!corpus.length) problems.push('语料为空');
  if (problems.length) {
    for (const p of problems) console.error(`[sanitize:check] ${p}`);
    console.error('[sanitize:check] FAIL');
    process.exit(1);
  }
  console.log(
    `[sanitize:check] PASS · 语料 ${corpus.length} 条 / 查询 ${queries.length} 条 · 零真实域名、零邮箱、零个人路径、两次生成一致`,
  );
  process.exit(0);
}

mkdirSync(dirname(OUT_CORPUS), { recursive: true });
writeFileSync(OUT_CORPUS, corpusText, 'utf8');
if (queriesText) writeFileSync(OUT_QUERIES, queriesText, 'utf8');
const v = violations(`${corpusText}${queriesText}`);
console.log(
  `[sanitize] 已写入 ${OUT_CORPUS.replace(ROOT, '').replace(/^[\\/]/, '')}（${corpus.length} 条）` +
    (queriesText
      ? ` + ${OUT_QUERIES.replace(ROOT, '').replace(/^[\\/]/, '')}（${queries.length} 条）`
      : ''),
);
if (v.length) {
  console.error(`[sanitize] 仍有 ${v.length} 处疑似未脱敏，先跑 eval:sanitize:check 看明细`);
  process.exitCode = 1;
}
