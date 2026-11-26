#!/usr/bin/env node
/**
 * release/ 清理：默认只删构建残留，不动清单引用的安装包与当前产物。
 *
 * 默认删除： win-unpacked.backup-* / win-unpacked.prebuild-* / win-unpacked.interrupted-*
 * 默认保留： win-unpacked（当前产物） + manifest.json 里引用的所有 .exe 与 .blockmap + 其它元数据
 *
 * 额外清理（默认关闭，需显式开关）：
 *   --blockmap   孤儿 blockmap（同名 exe 已不存在，差分索引已无用）
 *   --unpacked   win-unpacked 解包产物（约 360 MB；注意 installed:* 门禁依赖它，删后需重打包才能跑）
 *
 * 用法：
 *   node scripts/clean-release.mjs                      # 预演，只打印不删
 *   node scripts/clean-release.mjs --apply              # 只删构建残留
 *   node scripts/clean-release.mjs --blockmap --apply   # 再清孤儿 blockmap
 *   node scripts/clean-release.mjs --blockmap --unpacked --apply   # 彻底瘦身
 *
 * 设计原则：**默认保守**。清理是不可逆的，误删一个可回滚的安装包，
 * 代价远大于多留几百 MB。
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

/**
 * 从产物文件名里取语义版本号，如
 *   MiniBrowser-0.1.50-Setup.exe.blockmap        → 0.1.50
 *   MiniBrowser-0.1.50-20261125082542-nsis.exe   → 0.1.50
 * 取不到返回空串（调用方据此跳过判定，避免误删）。
 */
function versionOf(name) {
  const m = /^MiniBrowser-([0-9]+(?:\.[0-9]+)*)/i.exec(String(name || ''));
  return m ? m[1] : '';
}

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

/**
 * 额外清理项（默认关闭，需显式开关）：
 *   --blockmap  删「exe 已不在」的孤儿 .blockmap（增量更新用的差分索引，包没了就无用）
 *   --unpacked  删 win-unpacked（解包产物，360 MB；但 installed:* 门禁依赖它，所以要显式开）
 */
const CLEAN_BLOCKMAP = process.argv.includes('--blockmap');
const CLEAN_UNPACKED = process.argv.includes('--unpacked');

for (const e of all) {
  const p = join(RELEASE, e.name);
  const isStaleDir = e.isDirectory() && STALE.test(e.name) && !keepFiles.has(e.name);
  if (isStaleDir) {
    targets.push({ name: e.name, path: p, sizeMB: dirSizeMB(p), kind: '构建残留目录' });
    continue;
  }
  /**
   * 孤儿 blockmap：判据是「该版本号已不在清单里」。
   *
   * 为什么不能按「同名 exe 是否存在」判定：electron-builder 先产出
   * `MiniBrowser-<ver>-Setup.exe` + 同名 `.blockmap`，随后 build.mjs 把 exe
   * **重命名为带时间戳的名字**，而 **blockmap 没跟着改名**。于是
   * `MiniBrowser-0.1.50-Setup.exe.blockmap` 对应的 exe 永远不存在——
   * 按同名判定会把**每个新包的 blockmap 都误判为孤儿**（实现时实测踩到）。
   *
   * 正确判据：从 blockmap 文件名里取版本号，看清单里是否还有该版本的包。
   * 有 → 它是那个包的差分索引，保留；没有 → 才是真孤儿。
   */
  if (e.isFile() && CLEAN_BLOCKMAP && /\.blockmap$/i.test(e.name)) {
    const ver = versionOf(e.name);
    const listed = new Set([...keepFiles].map(versionOf).filter(Boolean));
    if (ver && !listed.has(ver)) {
      const sizeMB = (() => {
        try {
          return statSync(p).size / 1048576;
        } catch {
          return 0;
        }
      })();
      targets.push({ name: e.name, path: p, sizeMB, kind: '孤儿 blockmap' });
      continue;
    }
  }
  // 解包产物：显式要求才删，且只删这一层目录本身
  if (e.isDirectory() && e.name === 'win-unpacked') {
    if (CLEAN_UNPACKED) {
      targets.push({ name: e.name, path: p, sizeMB: dirSizeMB(p), kind: '解包产物' });
      continue;
    }
  }
  {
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

console.log('=== 将删除 ===');
if (targets.length === 0) console.log('  （无，已是干净状态）');
const byKind = {};
for (const t of targets) {
  (byKind[t.kind] ||= []).push(t);
}
for (const [kind, list] of Object.entries(byKind)) {
  console.log(`\n  ── ${kind}（${list.length} 项）`);
  for (const t of list.sort((a, b) => b.sizeMB - a.sizeMB)) {
    console.log(`  ${t.sizeMB.toFixed(1).padStart(7)} MB  ${t.name}`);
  }
}
console.log(`\n  —— 合计约 ${freed.toFixed(0)} MB`);

console.log('\n=== 保留 ===');
for (const k of kept.sort((a, b) => b.sizeMB - a.sizeMB)) {
  const sz = k.sizeMB >= 1 ? `${k.sizeMB.toFixed(0).padStart(7)} MB` : '        -';
  console.log(`  ${k.isDir ? '[DIR ]' : '[FILE]'} ${sz}  ${k.name}`);
}
if (!CLEAN_BLOCKMAP) {
  console.log('\n  · 孤儿 blockmap 未纳入（加 --blockmap 可清理）');
}
if (!CLEAN_UNPACKED && existsSync(join(RELEASE, 'win-unpacked'))) {
  console.log('  · win-unpacked 未纳入（加 --unpacked 可清理；注意 installed:* 门禁依赖它）');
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
