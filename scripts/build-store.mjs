/**
 * Microsoft Store / MSIX 打样构建（npm run build:store）。
 *
 * 与 NSIS 构建（scripts/build.mjs）刻意分离：
 *   - 共用 electron-builder.store.yml 继承的文件白名单与版本注入策略；
 *   - 不写 release/manifest.json、release/latest.json、buildSeq.json；
 *   - 不发布可自更新的 latest.json / 安装包；只写不可安装的 source-version.json
 *     版本标记，让已装 NSIS 版自检能发现「源码已迭代，但商店包不走自更新」。
 *
 * 用法：
 *   npm run build:store -- --dry-run          # 只校验配置与命令
 *   npm run build:store                       # 产出 release/*.appx（未签名）
 *   npm run build:store -- --skip-security-check
 *
 * 签名交给 scripts/sign-appx.ps1，哈希在签名后由该脚本写回
 * release/store-build.json（签名会改变文件字节）。
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ROOT,
  RELEASE,
  parseArgs,
  readBuildSeq,
  sha256,
  ensureRelease,
  writeSourceMarker,
} from './release-lib.mjs';

const require = createRequire(import.meta.url);
const { has } = parseArgs(process.argv.slice(2));
const dryRun = has('--dry-run');
const PKG_PATH = join(ROOT, 'package.json');
const META_PATH = join(ROOT, 'electron', 'version-meta.json');
const CONFIG = 'electron-builder.store.yml';
/** 每次构建生成临时配置，把输出目录改到按版本隔离的 release/store/<version>/ */
const RUNTIME_CONFIG = join(ROOT, '.store-build.config.yml');
const STORE_OUT = join(RELEASE, 'store');
const STORE_META = join(RELEASE, 'store-build.json');

/**
 * 商店轨版本号独立递增：只读 NSIS 的 buildSeq.json 作为下界，不写它。
 * 否则连续两次 build:store 都会算出同一个版本，覆盖已有目录并被 appxSnapshot 判为「未产出新包」。
 */
function readStoreSeq() {
  const path = join(RELEASE, 'store-build.json');
  if (!existsSync(path)) return 0;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    return Number.isInteger(v?.buildSeq) ? v.buildSeq : 0;
  } catch {
    return 0;
  }
}

const nextSeq = Math.max(readBuildSeq(), readStoreSeq()) + 1;
const version = `0.1.${nextSeq}`;

function builderCli() {
  const pkgPath = require.resolve('electron-builder/package.json');
  const bp = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const rel = typeof bp.bin === 'string' ? bp.bin : bp.bin['electron-builder'];
  const cli = join(dirname(pkgPath), String(rel).replace(/^\.\//, ''));
  if (!existsSync(cli)) throw new Error(`找不到 electron-builder CLI：${cli}`);
  return cli;
}

function runSecurityGate() {
  if (has('--skip-security-check')) {
    console.log('[store] 已显式跳过安全门禁（--skip-security-check）');
    return;
  }
  const gate = join(ROOT, 'scripts', 'check-security.mjs');
  if (!existsSync(gate)) throw new Error('缺少安全门禁脚本 scripts/check-security.mjs，拒绝打包');
  const r = spawnSync(process.execPath, [gate, '--gate'], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('安全门禁未通过，已阻断商店版打包');
}

async function withPackageVersion(nextVersion, fn) {
  const originalRaw = readFileSync(PKG_PATH, 'utf8');
  const patched = JSON.parse(originalRaw);
  patched.version = nextVersion;
  writeFileSync(PKG_PATH, JSON.stringify(patched, null, 2) + '\n', 'utf8');
  try {
    // electron-builder 是异步子进程，必须等它退出后再还原 package.json
    return await fn();
  } finally {
    writeFileSync(PKG_PATH, originalRaw, 'utf8');
  }
}

/**
 * 把商店标记烘焙进包内元数据：运行时 isStoreBuild() 只读这份文件，
 * 不依赖构建机的环境变量。打包结束后还原源码文件，避免污染工作区。
 */
async function withStoreMeta(nextVersion, nextSeq, fn) {
  const original = readFileSync(META_PATH, 'utf8');
  const patched = {
    ...JSON.parse(original),
    buildSeq: nextSeq,
    version: nextVersion,
    builtAt: new Date().toISOString(),
    channel: 'stable',
    storeBuild: true,
  };
  writeFileSync(META_PATH, JSON.stringify(patched, null, 2) + '\n', 'utf8');
  try {
    return await fn();
  } finally {
    writeFileSync(META_PATH, original, 'utf8');
  }
}

function appxSnapshot(dir) {
  ensureRelease();
  const map = new Map();
  if (!existsSync(dir)) return map;
  for (const name of readdirSync(dir)) {
    if (!/\.appx$/i.test(name)) continue;
    const file = join(dir, name);
    if (statSync(file).isFile()) map.set(name, statSync(file).mtimeMs);
  }
  return map;
}

async function main() {
  if (!existsSync(join(ROOT, CONFIG))) throw new Error(`缺少商店构建配置 ${CONFIG}`);
  runSecurityGate();

  // 安全钩子不允许 electron-builder 清空已有 win-unpacked（>50 文件）。
  // 用按版本隔离的输出目录，让构建永远写新目录，不去删别人的产物。
  const outDir = join(STORE_OUT, version);
  const runtimeCfg = [
    readFileSync(join(ROOT, CONFIG), 'utf8').trimEnd(),
    '',
    '# 运行时注入：按版本隔离输出，避免清空既有打包目录',
    'directories:',
    `  output: release/store/${version}`,
    '',
  ].join('\n');
  writeFileSync(RUNTIME_CONFIG, runtimeCfg, 'utf8');

  const args = [
    builderCli(),
    '--win',
    'appx',
    '--x64',
    '--config',
    RUNTIME_CONFIG,
    '--publish',
    'never',
  ];
  console.log(`[store] 打样构建 · version=${version} · buildSeq=${nextSeq} · config=${CONFIG}`);
  console.log(`[store] 输出目录：release/store/${version}（按版本隔离，不清空既有一产物）`);
  console.log(`[store] 命令：node ${args.join(' ')}`);
  if (dryRun) {
    rmSync(RUNTIME_CONFIG, { force: true });
    console.log('[store] dry-run：配置与命令已校验，未执行打包。');
    return;
  }

  const before = appxSnapshot(outDir);
  try {
    await withPackageVersion(version, () =>
      withStoreMeta(
        version,
        nextSeq,
        () =>
          new Promise((resolve, reject) => {
            const child = spawn(process.execPath, args, {
              cwd: ROOT,
              stdio: 'inherit',
              env: { ...process.env, OMNIBOX_STORE_BUILD: '1' },
            });
            child.on('error', reject);
            child.on('exit', (code) =>
              code === 0 ? resolve() : reject(new Error(`electron-builder 退出码 ${code}`)),
            );
          }),
      ),
    );
  } finally {
    rmSync(RUNTIME_CONFIG, { force: true });
  }
  const produced = [...appxSnapshot(outDir).keys()].filter((name) => !before.has(name));
  if (!produced.length) throw new Error('未发现新生成的 .appx，打包可能失败');
  const file = produced[0];
  const path = join(outDir, file);
  const digest = await sha256(path);
  const size = statSync(path).size;

  // 只写独立元数据，绝不触碰 NSIS 的 manifest / latest / buildSeq
  const meta = {
    buildSeq: nextSeq,
    version,
    builtAt: new Date().toISOString(),
    appx: `store/${version}/${file}`,
    target: 'appx',
    signed: false,
    sha256: digest,
    size,
    note: '打样产物；未签名前 sha256 会在 sign-appx.ps1 签名后更新',
  };
  writeFileSync(STORE_META, JSON.stringify(meta, null, 2) + '\n', 'utf8');
  const marker = writeSourceMarker({
    buildSeq: nextSeq,
    version,
    builtAt: meta.builtAt,
    kind: 'store-sample',
    installable: false,
    note: 'Microsoft Store 打样构建；不走 NSIS 自更新通道，请在商店获取或另行打包 NSIS 版本。',
  });
  console.log(
    `[store] 版本标记已发布到本机更新通道（buildSeq=${nextSeq}，不可安装）：${marker.written.length} 份`,
  );
  console.log('');
  console.log(`[store] 产物：release/store/${version}/${file}`);
  console.log(`[store] 大小：${(size / 1048576).toFixed(1)} MB`);
  console.log(`[store] sha256（签名前）：${digest}`);
  console.log('[store] 下一步：powershell -ExecutionPolicy Bypass -File .\\scripts\\sign-appx.ps1');
}

main().catch((err) => {
  console.error(`[store] 失败：${err.message}`);
  process.exit(1);
});
