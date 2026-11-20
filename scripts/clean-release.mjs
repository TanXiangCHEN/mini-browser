#!/usr/bin/env node
/**
 * release/ 清理：只删构建残留，不动清单引用的安装包与当前产物。
 *
 * 删除对象： win-unpacked.backup-*  /  win-unpacked.prebuild-*  /  win-unpacked.interrupted-*
 * 保留对象： win-unpacked（当前产物） + manifest.json 里引用的所有 .exe + 其它元数据
 *
 * 用法：
 *   node scripts/clean-release.mjs            # 预演，只打印不删
 *   node scripts/clean-release.mjs --apply    # 真正删除
 */
import { readdirSync, statSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const RELEASE = join(ROOT, 'release');
const APPLY = process.argv.includes('--apply');

// 只匹配构建残留目录，绝不匹配 win-unpacked 本体
//   win-unpacked.backup-* / win-unpacked.prebuild-* / win-unpacked.interrupted-*
//   .old-win-unpacked-*   （替换产物时的旧目录，隐藏目录，du release/* 不会列出）
const STALE = /^(?:win-unpacked\.(?:backup|prebuild|interrupted)-|\.old-win-unpacked-)/;

function dirSizeMB(p) {
  let total = 0;
  const walk = (d) => {
    let ents = [];
    try {
      ents = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else {
        try {
          total += statSync(f).size;
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(p);
  return total / 1048576;
}

if (!existsSync(RELEASE)) {
  console.error('[clean-release] 找不到 release 目录');
  process.exit(1);
}

// 1) 读清单，收集所有被引用的产物文件名（这些绝对不能删）
const keepFiles = new Set();
const mf = join(RELEASE, 'manifest.json');
if (existsSync(mf)) {
  let raw = '';
  try {
    raw = readFileSync(mf, 'utf8');
  } catch (e) {
    console.error('[clean-release] manifest.json 读取失败，为保证安全中止:', e.message);
    process.exit(1);
  }
  for (const m of raw.matchAll(/"file"\s*:\s*"([^"]+)"/g)) keepFiles.add(m[1]);
  // 顺带兜底：清单里出现过的任何文件名
  for (const m of raw.matchAll(/"([A-Za-z0-9._-]+\.(?:exe|blockmap|yml|json))"/g))
    keepFiles.add(m[1]);
}

const all = readdirSync(RELEASE, { withFileTypes: true });
const targets = [];
const kept = [];

for (const e of all) {
  const p = join(RELEASE, e.name);
  const isStaleDir = e.isDirectory() && STALE.test(e.name) && !keepFiles.has(e.name);
  if (isStaleDir) {
    targets.push({ name: e.name, path: p, sizeMB: dirSizeMB(p) });
  } else {
    const size = e.isDirectory()
      ? dirSizeMB(p)
      : (() => {
          try {
            return statSync(p).size / 1048576;
          } catch {
            return 0;
          }
        })();
    kept.push({ name: e.name, isDir: e.isDirectory(), sizeMB: size });
  }
}

const before = dirSizeMB(RELEASE);
const freed = targets.reduce((s, t) => s + t.sizeMB, 0);

console.log('=== 将删除（构建残留目录）===');
if (targets.length === 0) console.log('  （无，已是干净状态）');
for (const t of targets) console.log(`  ${t.sizeMB.toFixed(0).padStart(7)} MB  ${t.name}`);
console.log(`  —— 合计约 ${freed.toFixed(0)} MB`);

console.log('\n=== 保留 ===');
for (const k of kept.sort((a, b) => b.sizeMB - a.sizeMB)) {
  const sz = k.sizeMB >= 1 ? `${k.sizeMB.toFixed(0).padStart(7)} MB` : '        -';
  console.log(`  ${k.isDir ? '[DIR ]' : '[FILE]'} ${sz}  ${k.name}`);
}

console.log(
  `\n清理前 release 合计：${before.toFixed(0)} MB（约 ${(before / 1024).toFixed(2)} GB）`,
);
console.log(
  `清理后预计    ：${(before - freed).toFixed(0)} MB（约 ${((before - freed) / 1024).toFixed(2)} GB）`,
);

if (!APPLY) {
  console.log('\n[预演] 未删除任何文件。确认无误后执行： node scripts/clean-release.mjs --apply');
  process.exit(0);
}

console.log('\n===== 开始删除 =====');
let ok = 0,
  fail = 0;
for (const t of targets) {
  try {
    rmSync(t.path, { recursive: true, force: true });
    ok++;
    console.log(`  已删除 ${t.name}`);
  } catch (err) {
    fail++;
    console.error(`  删除失败 ${t.name}: ${err.message}`);
  }
}

const after = dirSizeMB(RELEASE);
console.log(`\n[完成] 成功 ${ok} 个，失败 ${fail} 个`);
console.log(
  `release 现在：${after.toFixed(0)} MB（约 ${(after / 1024).toFixed(2)} GB），共释放 ${(before - after).toFixed(0)} MB`,
);
if (fail > 0) process.exit(1);
