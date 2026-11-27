/**
 * MSIX / Store 打样静态契约。
 *
 * 验证 W3+W9 打样的三件事：
 *   1) appx 配置继承 NSIS 白名单、只打 appx、声明 runFullTrust；
 *   2) 商店构建脚本不会写 NSIS 发布链（manifest / latest / buildSeq / 自更新）；
 *   3) 签名脚本存在且不修改发布清单。
 *
 * --built 时追加检查 release/store-build.json 指向的产物存在且哈希吻合。
 */
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ROOT, RELEASE } from './release-lib.mjs';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  PASS ${name}`);
    pass++;
  } catch (err) {
    console.error(`  FAIL ${name}: ${err.message}`);
    fail++;
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg);
}
function read(rel) {
  const p = join(ROOT, rel);
  ok(existsSync(p), `缺少文件 ${rel}`);
  return readFileSync(p, 'utf8');
}
function hashFile(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

const storeCfg = read('electron-builder.store.yml');
const baseCfg = read('electron-builder.yml');
const buildScript = read('scripts/build-store.mjs');
const signScript = read('scripts/sign-appx.ps1');

check('appx 配置继承 NSIS 主配置', () => {
  ok(/extends:\s*\.\/electron-builder\.yml/.test(storeCfg), '未继承 electron-builder.yml');
  ok(/artifactName:/.test(storeCfg), 'appx 产物命名未覆盖');
});

check('appx 目标与身份字段齐全', () => {
  const winBlock = storeCfg.slice(storeCfg.indexOf('win:'), storeCfg.indexOf('appx:'));
  ok(/target:\s*\n\s*-\s*appx/.test(winBlock), 'win.target 未设为 appx');
  ok(!/\bnsis\b/.test(winBlock), '商店配置里仍有 nsis 目标');
  for (const key of ['applicationId:', 'identityName:', 'publisher:', 'publisherDisplayName:']) {
    ok(storeCfg.includes(key), `appx.${key.replace(':', '')} 缺失`);
  }
});

check('只声明 runFullTrust 能力', () => {
  const capBlock = storeCfg.slice(storeCfg.indexOf('capabilities:'));
  ok(/-\s*runFullTrust/.test(capBlock), '缺 runFullTrust');
  ok(!/broadFileSystemAccess|documentsLibrary|internetClientServer/.test(storeCfg), '含不必要/受限能力');
});

check('NSIS 主配置未被商店构建改写', () => {
  ok(/win:\s*\n\s*target:\s*\n\s*-\s*nsis/.test(baseCfg), 'NSIS 目标被改动');
  ok(/artifactName: 'MiniBrowser-\$\{version\}-Setup\.\$\{ext\}'/.test(baseCfg), 'NSIS 产物命名被改动');
});

check('商店构建不触碰 NSIS 发布链与自更新', () => {
  ok(buildScript.includes('CONFIG'), '未使用 appx 专用配置');
  ok(buildScript.includes('RUNTIME_CONFIG'), '未生成按版本隔离的运行时配置');
  ok(buildScript.includes('release/store/${version}'), '未隔离商店产物目录');
  ok(/'--win',\s*'appx'/.test(buildScript), '未指定 appx 目标');
  ok(buildScript.includes('OMNIBOX_STORE_BUILD'), '未打商店构建标记');
  ok(buildScript.includes('withPackageVersion'), '未复用版本注入');
  for (const forbidden of [
    'writeBuildSeq(',
    'writeLatest(',
    'writeManifest(',
    'stageInstaller(',
    'publish-update-channel',
    'update:publish',
    'spawn(exePath',
  ]) {
    ok(!buildScript.includes(forbidden), `商店构建里出现 ${forbidden}`);
  }
});

check('签名脚本只签 appx 并回写独立元数据', () => {
  ok(/signtool/.test(signScript) && /\/fd/.test(signScript), '未调用 SignTool 做 SHA256 签名');
  ok(/Get-AuthenticodeSignature/.test(signScript), '签名后未验证状态');
  ok(/store-build\.json/.test(signScript), '未回写 store-build.json');
  ok(!/manifest\.json|latest\.json/.test(signScript), '签名脚本触碰了 NSIS 发布清单');
});

if (process.argv.includes('--built')) {
  const metaPath = join(RELEASE, 'store-build.json');
  check('已产出 appx 且哈希与元数据一致', () => {
    ok(existsSync(metaPath), '缺少 release/store-build.json，先跑 npm run build:store');
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    const file = join(RELEASE, meta.appx || '');
    ok(existsSync(file), `产物不存在：${meta.appx}`);
    ok(hashFile(file) === meta.sha256, 'sha256 与产物不一致（签名后需重跑 sign-appx.ps1）');
    ok(meta.signed === true, 'appx 仍未签名');
    ok(typeof meta.signer === 'string' && meta.signer.length > 0, '缺签名者信息');
  });
}

console.log(`[msix:check] ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
