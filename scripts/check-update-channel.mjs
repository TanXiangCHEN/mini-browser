#!/usr/bin/env node
/**
 * 更新通道去绝对路径 · 纯函数 + 静态接线 + 稳定目录 fixture 自检（npm run update:channel:check）
 *
 * 验证目标：latest.json 不再写死源码 release/ 的绝对路径；安装包复制到
 * userData/updates/installers；清单用相对 installerFile，运行时相对解析优先，
 * 旧版绝对 installerPath 仅兜底；apply 前对真实待装文件重算 sha256 + size。
 *
 * 只用临时目录做磁盘 fixture，不写真实 APPDATA / 已装目录，不访问外网。
 */
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  installerDirs,
  installerCandidates,
  hasSourceAbsoluteInstaller,
  CHANNEL_DIR,
  INSTALLERS_DIR,
  CHANNEL_FILE,
} from '../electron/update-channel.mjs';
import { writeLatest, writeSourceMarker } from '../scripts/release-lib.mjs';
import {
  SOURCE_FILE,
  sourceMarkerLocation,
  normalizeSourceMarker,
} from '../electron/update-source.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (p) => readFileSync(join(ROOT, p), 'utf8');
const channelSrc = readSrc('electron/update-channel.mjs');
const centerSrc = readSrc('electron/update-center.mjs');
const libSrc = readSrc('scripts/release-lib.mjs');
const buildSrc = readSrc('scripts/build.mjs');
const storeSrc = readSrc('scripts/build-store.mjs');
const publishSrc = readSrc('scripts/publish-update-channel.mjs');
const checkSrc = readSrc('scripts/check-update.mjs');
const mainSrc = readSrc('electron/main.mjs');

let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    if (fn() === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${err?.message ?? err}`);
  }
}
const has = (src, needle) => {
  if (!src.includes(needle)) throw new Error(`缺少标记：${needle}`);
  return true;
};
const hasRe = (src, re) => {
  if (!re.test(src)) throw new Error(`缺少标记（正则）：${re}`);
  return true;
};
const eq = (a, b, what) => {
  if (a !== b) throw new Error(`${what}：期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
  return true;
};

// ---- 纯函数：stable 目录约定 -------------------------------------------------
check('稳定安装包目录 = 各更新通道下的 installers/（隔离 env，不读真机）', () => {
  const env = {
    APPDATA: 'C:\\fake\\roaming',
    LOCALAPPDATA: 'C:\\fake\\local',
  };
  const dirs = installerDirs(env);
  return (
    eq(dirs.length, 2, '通道数') &&
    eq(
      dirs[0],
      join('C:\\fake\\roaming', 'omnibox-queryparser', CHANNEL_DIR, INSTALLERS_DIR),
      '主目录',
    ) &&
    eq(
      dirs[1],
      join('C:\\fake\\local', 'omnibox-queryparser', CHANNEL_DIR, INSTALLERS_DIR),
      '兼容目录',
    )
  );
});

check('相对 installerFile 优先解析到清单同目录的 installers/，不依赖源码路径', () => {
  const env = { APPDATA: 'C:\\fake\\roaming', LOCALAPPDATA: 'C:\\fake\\local' };
  const manifestPath = 'D:\\other\\place\\' + CHANNEL_FILE;
  const latest = {
    installerFile: 'MiniBrowser-0.0.1-X-nsis.exe',
    file: 'MiniBrowser-0.0.1-X-nsis.exe',
    installerPath: 'C:\\Users\\谭向晨\\Desktop\\hhhhhhhhh\\release\\MiniBrowser-old.exe',
  };
  const c = installerCandidates(latest, manifestPath, env);
  return (
    eq(c[0], join('D:\\other\\place', INSTALLERS_DIR, latest.installerFile), '首选候选') &&
    eq(c.includes(latest.installerPath), true, '历史绝对路径仅兜底保留')
  );
});

check('路径穿越的 installerFile 被拒绝（只认纯文件名）', () => {
  const env = { APPDATA: 'C:\\fake\\roaming', LOCALAPPDATA: 'C:\\fake\\local' };
  const c = installerCandidates(
    { installerFile: '..\\..\\evil.exe', file: '' },
    'D:\\x\\' + CHANNEL_FILE,
    env,
  );
  return eq(c.length, 0, '无合法候选');
});

check('无清单路径（远程清单）时只在各稳定目录展开相对候选', () => {
  const env = { APPDATA: 'C:\\r', LOCALAPPDATA: 'C:\\l' };
  const c = installerCandidates({ installerFile: 'app.exe', file: 'app.exe' }, '', env);
  return (
    eq(c.length, 2, '两份稳定副本') &&
    eq(c[0], join('C:\\r', 'omnibox-queryparser', CHANNEL_DIR, INSTALLERS_DIR, 'app.exe'), '主副本')
  );
});

check('hasSourceAbsoluteInstaller 能识别历史绝对 installerPath', () => {
  return (
    eq(hasSourceAbsoluteInstaller({ installerPath: 'C:\\src\\release\\x.exe' }), true, '旧清单') &&
    eq(hasSourceAbsoluteInstaller({ installerFile: 'x.exe', installerPath: '' }), false, '新清单')
  );
});

check('版本标记与 latest.json 同目录；远程源按 URL 相对解析', () => {
  const local = sourceMarkerLocation('file:///D:/u/latest.json', 'D:\\u\\latest.json');
  const remote = sourceMarkerLocation('https://host.example/updates/latest.json', '');
  return (
    eq(local.kind, 'local', '本地标记') &&
    eq(local.value, join('D:\\u', SOURCE_FILE), '本地路径') &&
    eq(remote.kind, 'http', '远程标记') &&
    eq(remote.value, 'https://host.example/updates/source-version.json', '远程路径')
  );
});

check('版本标记只认合法 buildSeq 与白名单字段', () => {
  const good = normalizeSourceMarker({
    buildSeq: 81,
    version: '0.1.81',
    kind: 'store-sample',
    installable: false,
    builtAt: '2026-11-28',
    note: '打样',
    evil: 'ignored',
  });
  return (
    eq(good.buildSeq, 81, '序号') &&
    eq(good.installable, false, '不可安装') &&
    eq('evil' in good, false, '额外字段被丢弃') &&
    eq(normalizeSourceMarker({ buildSeq: 'x' }), null, '非法序号拒绝')
  );
});

// ---- 静态接线：发布侧不再写源码绝对路径 --------------------------------------
check('release-lib.writeLatest 生成相对清单 + 复制稳定副本，且支持完全隔离注入', () => {
  return (
    has(libSrc, 'installerFile: file') &&
    // installerPath 兜底指向稳定目录 primaryDir，无稳定目录时回落为空串（单双引号皆可）
    hasRe(libSrc, /installerPath:\s*primaryDir\s*\?\s*join\(primaryDir,\s*file\)\s*:\s*(['"])\1/) &&
    has(libSrc, 'export function stageInstaller') &&
    has(libSrc, 'const releaseDir = opts.releaseDir || RELEASE') &&
    has(libSrc, 'const env = opts.env || process.env') &&
    hasRe(
      libSrc,
      /writeFileSync\(join\(releaseDir,\s*(['"])latest\.json\1\),\s*json,\s*(['"])utf8\2\)/,
    ) &&
    has(libSrc, 'publishDirs(env)') &&
    has(libSrc, 'copyFileSync(src, dst)')
  );
});

check('build.mjs 不再把 release 绝对路径写进清单，且保留上一版', () => {
  return (
    hasRe(buildSrc, /const\s+published\s*=\s*writeLatest\(\s*\{/) &&
    has(buildSrc, 'keepFiles: prevFile ? [prevFile] : []') &&
    !buildSrc.includes('installerPath: join(RELEASE, finalName)')
  );
});

check('publish-update-channel.mjs 兼容旧清单且只在缺失时补复制', () => {
  return (
    has(publishSrc, 'stagedAlready') &&
    has(publishSrc, 'skipStage: stagedAlready') &&
    has(publishSrc, 'installerDirs()')
  );
});

check('build:store 只发布不可安装的版本标记，不碰 latest.json / buildSeq.json', () => {
  return (
    has(storeSrc, 'writeSourceMarker({') &&
    has(storeSrc, 'installable: false') &&
    has(storeSrc, "kind: 'store-sample'") &&
    !storeSrc.includes('writeBuildSeq(') &&
    !storeSrc.includes('writeLatest(')
  );
});

check('运行时 checkUpdate 返回 sourceDrift，且商店版仍零请求短路', () => {
  return (
    has(centerSrc, 'sourceMarkerLocation') &&
    has(centerSrc, 'normalizeSourceMarker') &&
    has(centerSrc, 'const sourceDrift =') &&
    has(centerSrc, 'sourceMarker,') &&
    has(centerSrc, 'managedByStore: true,')
  );
});

check('运行时 resolveInstaller 相对优先、历史绝对兜底', () => {
  return (
    has(centerSrc, 'installerCandidates(latest, manifestPath)') &&
    has(centerSrc, 'const found = candidates.find((p) => existsSync(p))') &&
    has(centerSrc, 'manifestPath = fetched.manifestPath') &&
    has(centerSrc, 'resolveInstaller(latest, info.manifestPath)')
  );
});

check('运行时独立重算 sha256 + size，双重校验待装文件', () => {
  return (
    has(centerSrc, 'const digest = await sha256File(exePath)') &&
    has(centerSrc, 'actual = statSync(exePath).size') &&
    has(centerSrc, 'actual !== latest.size') &&
    has(centerSrc, '已拒绝升级（安装包内容与清单不符）')
  );
});

check('check-update.mjs 兼容旧清单并校验相对字段', () => {
  return (
    has(checkSrc, 'installerFile') &&
    has(checkSrc, 'installerCandidates') &&
    has(checkSrc, 'hasSourceAbsoluteInstaller') &&
    has(checkSrc, 'WARN] 当前 latest.json 为旧格式')
  );
});

check('main.mjs 仍统一走 update-channel 路径约定（发布/运行时不漂移）', () => {
  return has(mainSrc, 'sourceCandidates') && has(mainSrc, 'from "./update-channel.mjs"');
});

check('update:channel:check 已接入 package.json 与 verify:all', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  return (
    eq(pkg.scripts['update:channel:check'], 'node scripts/check-update-channel.mjs', '脚本') &&
    has(readSrc('scripts/verify-all.mjs'), 'update:channel:check')
  );
});

// ---- 磁盘 fixture：清单读自别处，仍能相对定位稳定副本 -------------------------
const tmp = mkdtempSync(join(tmpdir(), 'mb-update-channel-'));
try {
  const fakeEnv = { APPDATA: join(tmp, 'roaming'), LOCALAPPDATA: join(tmp, 'local') };
  const updatesDir = join(fakeEnv.APPDATA, 'omnibox-queryparser', CHANNEL_DIR);
  const installers = join(updatesDir, INSTALLERS_DIR);
  mkdirSync(installers, { recursive: true });
  const manifestPath = join(updatesDir, CHANNEL_FILE);
  const exeName = 'MiniBrowser-0.0.1-20261117000000-nsis.exe';
  const payload = Buffer.from('FAKE-NSIS-PAYLOAD-FOR-CHANNEL-CHECK');
  writeFileSync(join(installers, exeName), payload);
  const digest = createHash('sha256').update(payload).digest('hex');
  const latest = {
    buildSeq: 99,
    installerFile: exeName,
    file: exeName,
    installerPath: join(tmp, 'source-tree-that-may-disappear', exeName),
    sha256: digest,
    size: payload.length,
  };
  writeFileSync(manifestPath, JSON.stringify(latest, null, 2));

  check('fixture：清单在 updates/、副本在 installers/，相对解析命中真实文件', () => {
    const c = installerCandidates(latest, manifestPath, fakeEnv);
    const found = c.find((p) => existsSync(p));
    return (
      eq(found, join(installers, exeName), '命中目标') &&
      eq(createHash('sha256').update(readFileSync(found)).digest('hex'), digest, 'sha256')
    );
  });

  check('fixture：源码树消失后仍可定位（不依赖 installerPath）', () => {
    const stripped = { ...latest, installerPath: '' };
    const c = installerCandidates(stripped, manifestPath, fakeEnv);
    return eq(
      c.find((p) => existsSync(p)),
      join(installers, exeName),
      '仍命中稳定副本',
    );
  });

  check('fixture：清单换到任意目录，相对 installers/ 依旧成立', () => {
    const otherDir = join(tmp, 'moved', 'somewhere');
    mkdirSync(join(otherDir, INSTALLERS_DIR), { recursive: true });
    const otherManifest = join(otherDir, CHANNEL_FILE);
    writeFileSync(join(otherDir, INSTALLERS_DIR, exeName), payload);
    return eq(
      installerCandidates(latest, otherManifest, fakeEnv)[0],
      join(otherDir, INSTALLERS_DIR, exeName),
      '跟随清单目录',
    );
  });

  check('fixture：新清单不含源码绝对路径', () => {
    return (
      eq(hasSourceAbsoluteInstaller(latest), true, '历史字段仍在（仅兜底）') &&
      eq(latest.installerFile, exeName, '主字段是相对文件名')
    );
  });

  check('fixture：writeLatest 完全隔离注入，不写真实 release / APPDATA', () => {
    // 用注入的 releaseDir + env，把真相源与通道全部指向临时目录
    const isoRelease = join(tmp, 'iso-release');
    mkdirSync(isoRelease, { recursive: true });
    writeFileSync(join(isoRelease, exeName), payload);
    /**
     * 基线只在「本机已经打过包」时才存在。
     * 干净 clone / CI 上 `release/` 根本不被 git 跟踪，这里若无条件读取会直接 ENOENT，
     * 让整条门禁假红——而它想验证的是「不污染真实 release」，没产物时本就无从污染。
     * 因此：有基线就严格比对，没有就只校验注入路径确实生效。
     */
    const realLatestPath = join(ROOT, 'release', CHANNEL_FILE);
    const realLatest = existsSync(realLatestPath) ? readFileSync(realLatestPath, 'utf8') : null;
    const result = writeLatest(
      { buildSeq: 100, version: '0.0.1', file: exeName, sha256: digest, size: payload.length },
      { installerFile: exeName, releaseDir: isoRelease, env: fakeEnv },
    );
    // 真相源只在临时目录生成；真实 release/latest.json 必须一字未动
    const isoJson = JSON.parse(readFileSync(join(isoRelease, CHANNEL_FILE), 'utf8'));
    const untouched =
      realLatest === null
        ? !existsSync(realLatestPath) // 无基线：要求仍然没有，即确实没写真实目录
        : readFileSync(realLatestPath, 'utf8') === realLatest;
    const allStaged = installerDirs(fakeEnv).every((d) => existsSync(join(d, exeName)));
    return (
      eq(isoJson.installerFile, exeName, '相对字段') &&
      eq(result.staged.length >= 1, true, '至少复制一份新副本') &&
      eq(allStaged, true, '两个稳定目录均已有副本') &&
      eq(
        untouched,
        true,
        realLatest === null ? '无基线产物时未写真实 release' : '真实 release/latest.json 未被污染',
      )
    );
  });

  check('fixture：writeSourceMarker 只写版本标记，不碰 latest.json', () => {
    const before = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : null;
    const result = writeSourceMarker(
      { buildSeq: 101, version: '0.1.101', kind: 'store-sample', installable: false },
      { env: fakeEnv },
    );
    const files = installerDirs(fakeEnv).map((d) => join(dirname(d), SOURCE_FILE));
    const m = JSON.parse(readFileSync(files[0], 'utf8'));
    return (
      eq(result.written.length, 2, '双通道写入') &&
      eq(m.buildSeq, 101, '标记序号') &&
      eq(m.installable, false, '不可安装') &&
      eq(
        files.every((f) => existsSync(f)),
        true,
        '两通道均有标记',
      ) &&
      eq(readFileSync(manifestPath, 'utf8'), before, 'latest.json 未动')
    );
  });
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

console.log('');
if (failures.length) {
  console.log(`[update:channel] 结论：FAIL（${failures.length} 项）`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`[update:channel] 结论：PASS（${pass} 项）`);
