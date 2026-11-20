#!/usr/bin/env node
/**
 * 生成内置本地信誉名单（hash 形式）。
 *
 * 输入：electron/reputation/seeds.json —— 人工维护的种子清单（明文，仅在仓库内）
 * 输出：electron/reputation/blocklist.json —— 运行时真正装载的名单，
 *       主机名以 sha256 存储，应用包内不出现任何明文域名。
 *
 * 运行：npm run build:reputation
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SEEDS = join(ROOT, 'electron', 'reputation', 'seeds.json');
const OUT = join(ROOT, 'electron', 'reputation', 'blocklist.json');

const VALID_CATS = new Set(['phishing', 'malware', 'scam', 'suspicious']);

if (!existsSync(SEEDS)) {
  console.error(`[reputation] 种子文件不存在：${SEEDS}`);
  process.exit(1);
}

const seeds = JSON.parse(readFileSync(SEEDS, 'utf8'));
const entries = [];
const seen = new Set();
let skipped = 0;

for (const e of seeds.entries || []) {
  const host = String(e?.host || '')
    .trim()
    .toLowerCase();
  if (!host || !host.includes('.')) {
    skipped += 1;
    continue;
  }
  const cat = VALID_CATS.has(e?.cat) ? e.cat : 'suspicious';
  const h = createHash('sha256').update(host).digest('hex');
  if (seen.has(h)) {
    skipped += 1;
    continue;
  }
  seen.add(h);
  entries.push({ h, cat });
}

entries.sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : 0));

const out = {
  version: seeds.version || 'unversioned',
  updatedAt: new Date().toISOString(),
  count: entries.length,
  note: '主机名以 sha256 存储，不含明文域名；由 scripts/build-reputation.mjs 从 seeds.json 生成。',
  entries,
};

writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');

console.log(`[reputation] 已生成 ${OUT}`);
console.log(`[reputation] 版本 v${out.version} · 条目 ${entries.length} 条 · 跳过 ${skipped} 条`);
