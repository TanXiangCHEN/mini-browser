/**
 * 包 ↔ 源码一致性校验的共享实现。
 *
 * 背景：`check-security.mjs` 原先只抽查 7 个固定文件，而 `electron/` 下有 60+ 模块。
 * 0.1.47 那次「包与源码不符」正是靠人工比对才发现的 5 个 DIFF 文件，
 * 全部落在抽查盲区里——门禁给出 PASS，实际装的不是源码那版。
 *
 * 这里把证据强度补到全量：
 *   1. 打包末尾把 win-unpacked/resources/app 的**每一个文件**算 sha256，
 *      写入 release/package-manifest.json；
 *   2. 校验时拿清单逐条比对源码，任何 DIFF 指名到文件；
 *   3. 反向核对「源码应打包集合」与「清单集合」，防止漏打或多打。
 *
 * 唯一例外是 package.json：electron-builder 会裁掉 devDependencies 并注入版本号，
 * 逐字节比对必然误报，因此改为语义校验（版本 + main + type）。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** 这些目录不进包，枚举源码时应跳过（与 electron-builder 的 !node_modules 一致） */
const SKIP_DIRS = new Set(['node_modules']);

/** 构建期会改写、只能语义校验的文件 */
export const SEMANTIC_ONLY = new Set(['package.json']);

function toPosix(p) {
  return p.split(sep).join('/');
}

/** 递归枚举文件（相对路径，统一用 / 分隔），跳过 SKIP_DIRS */
export function walkFiles(root, { skipDirs = SKIP_DIRS } = {}) {
  const out = [];
  const walk = (dir) => {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      return; // 目录不可读时跳过，由上层报告缺失
    }
    for (const name of names) {
      if (skipDirs.has(name)) continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) out.push(toPosix(relative(root, full)));
    }
  };
  walk(root);
  return out.sort();
}

export function sha256File(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

/**
 * 从 electron-builder.yml 的 files 段读出白名单。
 * 只处理本项目实际用到的语法：普通路径、`**`、`*`、以及 `!` 开头的排除项。
 * 有意不引入 minimatch：门禁脚本不该因为少装一个间接依赖就崩掉。
 *
 * 注意必须剥离行尾内联注释：`- '!electron/adblock/content-preload.cjs' # 死文件…`
 * 若把注释当值，排除规则会整条失效，反把本该排除的文件算成「漏打」。
 */
export function readPackPatterns(ymlText) {
  const block = /^files:\s*\n([\s\S]*?)(?=^[A-Za-z]|\Z)/m.exec(ymlText)?.[1] ?? '';
  const entries = [...block.matchAll(/^[ \t]+-[ \t]+(.+?)\s*$/gm)]
    .map((m) => cleanYamlScalar(m[1]))
    .filter(Boolean);
  const includes = entries.filter((e) => !e.startsWith('!'));
  const excludes = entries.filter((e) => e.startsWith('!')).map((e) => e.slice(1));
  return { includes, excludes };
}

/**
 * 取 YAML 标量的实际值：
 *   1) 以引号开头 → 取到配对的收尾引号为止（引号内的 # 是值的一部分）；
 *   2) 否则 → 取第一个「空白 + #」之前的部分（行尾注释）。
 */
export function cleanYamlScalar(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const q = s[0];
  if (q === "'" || q === '"') {
    const end = s.indexOf(q, 1);
    return end === -1 ? s.slice(1) : s.slice(1, end).trim();
  }
  const hash = s.search(/\s#/);
  return (hash === -1 ? s : s.slice(0, hash)).trim();
}

/** glob → RegExp；本项目只需要 ** 与 * 两种通配 */
export function globToRegExp(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      // `**/*` 与 `**` 都视为「任意深度任意内容」
      re += '[^]*';
      i += 1;
      if (pattern[i + 1] === '/') i += 1;
    } else if (c === '*') {
      re += '[^/]*';
    } else if ('\\^$.|?+()[]{}'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return new RegExp('^' + re + '$');
}

/**
 * 源码侧「按配置应当进包」的文件集合。
 * 与真实产物做双向核对：少了说明漏打，多了说明配置没排除。
 */
export function expectedSourceFiles(root, patterns) {
  const incRe = patterns.includes.map(globToRegExp);
  const excRe = patterns.excludes.map(globToRegExp);
  const candidates = [];
  for (const p of patterns.includes) {
    // 只枚举「目录型」模式（带通配）的根目录，精确文件名直接判断存在性
    if (!p.includes('*')) {
      if (existsSync(join(root, p))) candidates.push(p);
      continue;
    }
    const base = p.split('*')[0];
    const dir = base.endsWith('/') ? base.slice(0, -1) : base;
    if (!dir || !existsSync(join(root, dir))) continue;
    candidates.push(...walkFiles(join(root, dir)).map((rel) => toPosix(join(dir, rel))));
  }
  const set = new Set();
  for (const rel of candidates) {
    if (!incRe.some((r) => r.test(rel))) continue;
    if (excRe.some((r) => r.test(rel))) continue;
    set.add(rel);
  }
  return set;
}

/**
 * 生成清单：以真实产物为真相源，逐个文件算 sha256。
 * 返回写盘的对象，便于调用方打日志或直接断言。
 */
export function buildPackageManifest({ appDir, sourceRoot, version, buildSeq, patterns }) {
  if (!existsSync(appDir)) throw new Error(`解包产物不存在：${appDir}`);
  const files = walkFiles(appDir);
  const hashes = {};
  for (const rel of files) hashes[rel] = sha256File(join(appDir, rel));
  // 注意：白名单推导必须以**源码根**为准。若拿包目录推导，
  // 「漏打」的文件本来就不在包内，白名单永远命中不到它，等于自证清白。
  const src = sourceRoot || appDir;
  const manifest = {
    app: 'omnibox-queryparser',
    version: version || null,
    buildSeq: buildSeq ?? null,
    generatedAt: new Date().toISOString(),
    algorithm: 'sha256',
    fileCount: files.length,
    // package.json 由构建器裁剪/注入，标记出来让校验方走语义分支
    semanticOnly: [...SEMANTIC_ONLY],
    files: hashes,
  };
  if (patterns) {
    const expected = [...expectedSourceFiles(src, patterns)].sort();
    manifest.configDrift = {
      expectedCount: expected.length,
      actualCount: files.length,
      missing: expected.filter((f) => !hashes[f]),
      extra: files.filter((f) => !expected.includes(f)),
    };
  }
  return manifest;
}

export function writePackageManifest(path, manifest) {
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

export function readPackageManifest(path) {
  if (!existsSync(path)) return null;
  try {
    const m = JSON.parse(readFileSync(path, 'utf8'));
    return m && typeof m.files === 'object' ? m : null;
  } catch {
    // 清单损坏时当作「没有清单」处理：由调用方决定是提示重建还是阻断
    return null;
  }
}

/**
 * 三方核对：源码 ↔ 清单 ↔ 包内实际文件。
 * 返回结构里的每个数组都已排序，调用方可直接拼日志或断言。
 */
export function verifyPackageHash({ sourceRoot, appDir, manifest, patterns, expectedVersion }) {
  const out = {
    present: !!manifest,
    fileCount: manifest?.fileCount ?? 0,
    same: 0,
    diff: [],
    absentInSource: [], // 清单有，源码没有（文件被删了却没重打包）
    packedMissing: [], // 清单有，包内实际没有
    packedExtra: [], // 包内实际有，清单没有
    expectedMissing: [], // 源码应打包，清单没有
    configDrift: null,
    pkg: null,
    versionMismatch: null,
  };
  if (!manifest) return out;

  const listed = Object.keys(manifest.files).sort();
  for (const rel of listed) {
    const src = join(sourceRoot, rel);
    if (!existsSync(src)) {
      out.absentInSource.push(rel);
      continue;
    }
    if (manifest.semanticOnly?.includes(rel)) {
      // package.json：只比语义字段，不比字节
      let packed = null;
      try {
        packed = JSON.parse(readFileSync(join(appDir, rel), 'utf8'));
      } catch {
        out.packedMissing.push(rel);
        continue;
      }
      const srcPkg = JSON.parse(readFileSync(src, 'utf8'));
      out.pkg = { version: packed.version, main: packed.main, type: packed.type };
      if (packed.main !== srcPkg.main) out.diff.push(rel + '（main 字段不一致）');
      else if (packed.type !== srcPkg.type) out.diff.push(rel + '（type 字段不一致）');
      else out.same += 1;
      continue;
    }
    if (sha256File(src) === manifest.files[rel]) out.same += 1;
    else out.diff.push(rel);
  }

  if (appDir && existsSync(appDir)) {
    const actual = walkFiles(appDir);
    for (const rel of actual) if (!manifest.files[rel]) out.packedExtra.push(rel);
    for (const rel of listed) if (!actual.includes(rel)) out.packedMissing.push(rel);
  } else {
    out.appDirMissing = true;
  }

  if (patterns) {
    const expected = expectedSourceFiles(sourceRoot, patterns);
    for (const rel of expected) if (!manifest.files[rel]) out.expectedMissing.push(rel);
    out.configDrift = {
      expectedCount: expected.size,
      listedCount: listed.length,
    };
  }

  if (expectedVersion && manifest.version && manifest.version !== expectedVersion) {
    out.versionMismatch = { manifest: manifest.version, expected: expectedVersion };
  }

  for (const k of ['diff', 'absentInSource', 'packedMissing', 'packedExtra', 'expectedMissing']) {
    out[k].sort();
  }
  return out;
}

/** 把核对结果压成一行人话，供两个门禁脚本共用 */
export function summarize(result) {
  if (!result.present) return '尚无包清单（先 npm run build）';
  const total = result.fileCount || 0;
  const problems = [];
  if (result.diff.length)
    problems.push(`源码已变更 ${result.diff.length}：${result.diff.join(', ')}`);
  if (result.absentInSource.length)
    problems.push(
      `源码已删除 ${result.absentInSource.length}：${result.absentInSource.join(', ')}`,
    );
  if (result.packedMissing.length)
    problems.push(`包内缺失 ${result.packedMissing.length}：${result.packedMissing.join(', ')}`);
  if (result.packedExtra.length)
    problems.push(`包内多出 ${result.packedExtra.length}：${result.packedExtra.join(', ')}`);
  if (result.expectedMissing.length)
    problems.push(`漏打 ${result.expectedMissing.length}：${result.expectedMissing.join(', ')}`);
  if (result.versionMismatch)
    problems.push(
      `清单版本 ${result.versionMismatch.manifest} ≠ 当前 ${result.versionMismatch.expected}`,
    );
  if (!problems.length) return `${result.same}/${total} 全部与源码一致`;
  return `${result.same}/${total} 一致 · ${problems.join(' · ')}`;
}
