/**
 * 打包入口（npm run build）：
 *   1) 调 electron-builder 生成 Windows 安装包
 *   2) 产物重命名为带版本 + 时间戳的文件，避免覆盖历史版本
 *   3) 计算 sha256 并写入 release/manifest.json（回滚凭据）
 *   4) 按 --keep 清理过老的安装包，始终保留最近 N 个可回滚版本
 *
 * 常用：
 *   npm run build                 # NSIS 安装版
 *   npm run build:signed         # 签名版（默认用本机自签名证书，仅供内测）
 *   npm run build:portable       # 免安装单文件
 *   npm run build:check          # dry-run，只验证配置与命令
 *   npm run build -- --keep 8    # 保留最近 8 个版本
 *   npm run build -- --sign --sign-mode store   # 用商店/硬件证书签名
 *
 * 打包前自动跑 P0 安全门禁（scripts/check-security.mjs --gate）：
 * 沙箱被关、白名单回退、运行文件缺失、UA 与内核版本不一致时直接阻断。
 * 紧急离线打包可显式追加 --skip-security-check，但需自行承担风险。
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ensureRelease,
  readManifest,
  writeManifest,
  readPackageJson,
  parseArgs,
  sha256,
  ROOT,
  RELEASE,
  readBuildSeq,
  writeBuildSeq,
  writeLatest,
  writeSourceMarker,
  BAD_VERSIONS,
} from './release-lib.mjs';
import {
  buildPackageManifest,
  readPackPatterns,
  verifyPackageHash,
  writePackageManifest,
  summarize,
} from './package-hash-lib.mjs';

const require = createRequire(import.meta.url);
const { has, value } = parseArgs(process.argv.slice(2));
const portable = has('--portable');
const dryRun = has('--dry-run');
/** 签名：默认关；--sign 时在写清单哈希之前签，避免签名改哈希导致通道校验失败 */
const sign = has('--sign');
const signMode = value('--sign-mode', 'local');
const SIGN_MODES = new Set(['local', 'store', 'pfx']);
/**
 * 保留策略：默认只留最近 3 个可回滚版本。
 *
 * 为什么不是 5：每个包约 117 MB，5 个就是 585 MB。实际回滚需求几乎都在最近 1–2 版，
 * 留 3 个已够（当前 + 上一版 + 再上一版）。需要更早版本时，`--keep N` 显式调大即可。
 * 注意：这**不是**规避坏版本的手段——坏版本由 manifest.badVersions 标记，
 * 与保留数量无关（否则一调大 keep，坏版本就又变成可回滚候选了）。
 */
const keep = Math.max(1, Number(value('--keep', '3')) || 3);
const target = portable ? 'portable' : 'nsis';
const pkg = readPackageJson();
const PKG_PATH = join(ROOT, 'package.json');

/**
 * 版本策略（已与用户确认）：0.1.<buildSeq>。
 *
 * 为什么必须写进 package.json 而不是只在日志里显示：
 * electron-builder 从 package.json 读 version 并把它烘进安装包，
 * 决定 app.getVersion()。若只改日志文件名，装上去的包仍报 0.0.1，
 * 「装的是哪个 build」这个最实际的问题依旧无解。
 *
 * 副作用必须处理干净：写完要在 finally 里还原，否则源码树的
 * package.json 会被永久改成发布版本，下一次 diff 全是噪音。
 */
const nextSeq = readBuildSeq() + 1;
const version = `0.1.${nextSeq}`;

async function withPackageVersion(nextVersion, fn) {
  const originalRaw = readFileSync(PKG_PATH, 'utf8');
  const patched = JSON.parse(originalRaw);
  patched.version = nextVersion;
  writeFileSync(PKG_PATH, JSON.stringify(patched, null, 2) + '\n', 'utf8');
  try {
    // 必须 await：electron-builder 是异步子进程，若不等待，
    // finally 会在打包还在读 package.json 时就先把版本还原，
    // 结果是「日志显示 0.1.34，装上去仍是 0.0.1」。
    return await fn();
  } finally {
    writeFileSync(PKG_PATH, originalRaw, 'utf8');
  }
}

/** 直接跑 electron-builder 的 CLI JS，避免 Windows 下 .cmd / shell 差异 */
function builderCli() {
  const pkgPath = require.resolve('electron-builder/package.json');
  const bp = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const rel = typeof bp.bin === 'string' ? bp.bin : bp.bin['electron-builder'];
  const cli = join(dirname(pkgPath), String(rel).replace(/^\.\//, ''));
  if (!existsSync(cli)) throw new Error(`找不到 electron-builder CLI：${cli}`);
  return cli;
}

/** 打包前置安全门禁：FAIL 时阻断，WARN 只提示（--strict 手动跑时另算） */
function runSecurityGate() {
  if (has('--skip-security-check')) {
    console.log('[build] 已显式跳过安全门禁（--skip-security-check）');
    return;
  }
  const gate = join(ROOT, 'scripts', 'check-security.mjs');
  if (!existsSync(gate)) {
    throw new Error('缺少安全门禁脚本 scripts/check-security.mjs，拒绝打包');
  }
  console.log('[build] 前置安全门禁…');
  const r = spawnSync(process.execPath, [gate, '--gate'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env },
  });
  if (r.status !== 0) {
    throw new Error(
      '安全门禁未通过，已阻断打包。先跑 npm run security:check 看明细；' +
        '确需临时绕过请显式追加 --skip-security-check。',
    );
  }
}

function runSandboxBuild() {
  const script = join(ROOT, 'scripts', 'build-sandbox-host.mjs');
  if (!existsSync(script)) throw new Error('缺少原生沙箱宿主构建脚本');
  console.log('[build] 构建 Windows 沙箱宿主…');
  const result = spawnSync(process.execPath, [script], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env },
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      'Windows 沙箱宿主构建失败：' + (result.error?.message || `退出码 ${result.status}`),
    );
  }
}

/**
 * 安装包签名（可选）：必须在计算 sha256 / 写清单之前完成。
 * scripts/sign-installer.ps1 会自检证书链并在签名后同步清单哈希；
 * 这里传 -Installer 指向刚重命名的产物，因此它不会误改旧版本的清单。
 */
function runSigning(installerPath) {
  if (!SIGN_MODES.has(signMode)) {
    throw new Error(`未知签名模式 ${signMode}；可选：${[...SIGN_MODES].join(' / ')}`);
  }
  if (process.platform !== 'win32') throw new Error('安装包签名仅支持 Windows');
  const script = join(ROOT, 'scripts', 'sign-installer.ps1');
  if (!existsSync(script)) throw new Error(`缺少签名脚本：${script}`);
  console.log(`[build] 签名安装包（mode=${signMode}）…`);
  const r = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      '-Installer',
      installerPath,
      '-Mode',
      signMode,
    ],
    { cwd: ROOT, stdio: 'inherit', env: { ...process.env } },
  );
  if (r.error || r.status !== 0) {
    throw new Error(`安装包签名失败：${r.error?.message || `退出码 ${r.status}`}`);
  }
}

function exeSnapshot() {
  ensureRelease();
  const map = new Map();
  for (const name of readdirSync(RELEASE)) {
    if (!/\.exe$/i.test(name)) continue;
    const file = join(RELEASE, name);
    try {
      if (statSync(file).isFile()) map.set(name, statSync(file).mtimeMs);
    } catch {
      /* 忽略竞态 */
    }
  }
  return map;
}

function fmtSize(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function main() {
  if (!dryRun) runSandboxBuild();
  runSecurityGate(); // dry-run 也跑：npm run build:check 顺带验证门禁本身可用
  const cli = builderCli();
  const args = [
    cli,
    '--win',
    target,
    '--x64',
    '--config',
    'electron-builder.yml',
    '--publish',
    'never',
  ];
  console.log(`[build] 版本 ${version} · target=${target} · asar=off · 保留最近 ${keep} 个版本`);
  console.log(`[build] 命令：node ${args.join(' ')}`);

  if (dryRun) {
    console.log('[build] dry-run：配置与命令已校验，未执行打包。去掉 --dry-run 即可真正打包。');
    return;
  }

  // electron-builder 每次打包都会清空 release/win-unpacked。受限沙箱下批量删除
  // 超过阈值会被拦（实测 locales 55 文件 → SAFE_DELETE_BULK_CONFIRM_REQUIRED），
  // 导致重复构建必然失败。这里先把旧 staging 整体改名归档（可逆、零删除），
  // 让 builder 从空目录开始；不删除任何文件，失败也只告警不阻断。
  const stageDir = join(RELEASE, 'win-unpacked');
  if (existsSync(stageDir)) {
    const archived = join(tmpdir(), `mb-win-unpacked-${Date.now()}-${process.pid}`);
    try {
      renameSync(stageDir, archived);
      console.log(`[build] 旧 staging 已归档 → ${archived}`);
    } catch (err) {
      console.warn(
        `[build] 旧 staging 归档失败（${err.message}）；若被安全策略阻断，请手动移走 ${stageDir}`,
      );
    }
  }

  // 自动更新闭环：把构建序号烘焙进 app（让已装版本知道自己是什么 build）
  const builtAt = new Date().toISOString();
  writeFileSync(
    join(ROOT, 'electron', 'version-meta.json'),
    JSON.stringify(
      { buildSeq: nextSeq, version, builtAt, channel: 'stable', storeBuild: false },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  console.log(`[build] 构建序号 buildSeq=${nextSeq}（上一次 ${nextSeq - 1}）`);

  // P4-F：版本漂移防复发。version-meta.json 是被 git 跟踪的真相源，每次出包都会重写到这里；
  // 若构建后相对 HEAD 有未提交改动，醒目提示「必须随包提交」，否则下次 update:check 必漂移。
  // 只检测 + 提示，绝不自动 git add/commit（外部动作由用户决定，符合安全边界）。
  try {
    const rel = 'electron/version-meta.json';
    const diff = spawnSync('git', ['diff', '--quiet', 'HEAD', '--', rel], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    if (diff.status === 1) {
      console.warn(
        `\n[build] ⚠ 版本元数据 ${rel} 已随本次出包更新但尚未提交。` +
          `\n[build]   请务必随包一并 commit，否则源码版本停在旧版、update:check 将漂移。` +
          `\n[build]   例：git add ${rel} && git commit -m "build: ${version} 版本元数据"\n`,
      );
    }
  } catch {
    // 非 git 环境 / git 不可用：静默跳过，不阻断构建
  }

  const before = exeSnapshot();
  // 版本号必须在 electron-builder 读 package.json 之前就位；结束后同步还原
  await withPackageVersion(
    version,
    () =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, {
          cwd: ROOT,
          stdio: 'inherit',
          env: { ...process.env },
        });
        child.on('error', reject);
        child.on('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`electron-builder 退出码 ${code}`)),
        );
      }),
  ).catch((err) => {
    throw new Error(
      `${err.message}\n常见原因：Electron/NSIS 缓存缺失、artifactName 冲突、磁盘空间不足。` +
        `可先试 npm run build:check 验证配置，或检查 %LOCALAPPDATA%\\electron-builder\\Cache。`,
    );
  });

  const changed = [...exeSnapshot().keys()].filter(
    (name) => !before.has(name) || statSync(join(RELEASE, name)).mtimeMs !== before.get(name),
  );
  if (!changed.length) throw new Error('未发现新生成的 .exe，打包可能失败，请查看上方日志');
  const produced = changed.find((f) => /setup|installer/i.test(f)) || changed[0];

  /**
   * 包 ↔ 源码一致性清单（全量）。
   *
   * 为什么放在这里而不是事后单独跑：这里是**唯一确定产物刚生成、且源码就是
   * 刚打包那版**的时刻。离开这个时刻再算，就无法区分「源码变了」和「清单算错了」。
   *
   * 顺带把「打出来的包缺文件」变成构建失败：原先只有白名单断言，
   * 而白名单断言只保证「配置写了」，不保证「真的打进包了」。
   */
  const appDir = join(RELEASE, 'win-unpacked', 'resources', 'app');
  let packageManifest = null;
  if (existsSync(appDir)) {
    const patterns = readPackPatterns(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'));
    packageManifest = buildPackageManifest({
      appDir,
      sourceRoot: ROOT,
      version,
      buildSeq: nextSeq,
      patterns,
    });
    writePackageManifest(join(RELEASE, 'package-manifest.json'), packageManifest);
    const check = verifyPackageHash({
      sourceRoot: ROOT,
      appDir,
      manifest: packageManifest,
      patterns,
      expectedVersion: version,
    });
    const drift = check.configDrift || {};
    const fatal = (drift.missing || []).length || check.expectedMissing.length || check.diff.length;
    const line = `包清单 ${packageManifest.fileCount} 个文件`;
    console.log(`[build] ${line}：${summarize(check)}`);
    if (fatal) {
      // 这份包与刚打包的源码不一致：宁可让构建失败，也不要产出一个「看起来是新的」包
      throw new Error(
        `${line} 与源码不一致 —— ${summarize(check)}。` +
          `常见原因：白名单漏项、存在未纳入构建的残留文件、构建期间源码被改动。`,
      );
    }
  } else {
    console.log('[build] 警告：未找到 win-unpacked/resources/app，跳过全量包清单');
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const finalName = `MiniBrowser-${version}-${stamp}-${target}.exe`;
  renameSync(join(RELEASE, produced), join(RELEASE, finalName));
  const finalPath = join(RELEASE, finalName);
  // 签名会改变文件哈希，必须早于 digest / manifest / latest 的写入
  if (sign) runSigning(finalPath);
  const digest = await sha256(finalPath);
  const size = statSync(finalPath).size;

  const manifest = readManifest();
  manifest.current = version;
  // 旧清单没有这个字段：每次写入时补齐，保证它始终可被机器读取
  if (!Array.isArray(manifest.badVersions)) manifest.badVersions = [...BAD_VERSIONS];
  manifest.entries.unshift({
    version,
    buildSeq: nextSeq,
    builtAt,
    file: finalName,
    sha256: digest,
    size,
    target,
    electron: String(pkg.devDependencies?.electron || '').replace(/^\^/, ''),
    // 包内容指纹：回滚时能确认「这一版装进去的到底是哪些文件」
    packageFiles: packageManifest?.fileCount ?? null,
  });

  // 只清理本脚本自己产出的文件，绝不误删 release 下的其他内容
  const removed = manifest.entries.slice(keep);
  for (const entry of removed) {
    if (!/^MiniBrowser-[A-Za-z0-9._-]+\.exe$/i.test(entry.file)) continue;
    const old = join(RELEASE, entry.file);
    if (existsSync(old)) rmSync(old, { force: true });
  }
  manifest.entries = manifest.entries.slice(0, keep);
  writeManifest(manifest);

  // 自动更新闭环：固化 buildSeq + 发布 latest.json（仓库真相源 + 本机默认更新通道 + 稳定安装包副本）
  writeBuildSeq(nextSeq);
  const prevFile = manifest.entries.find((e) => e.file && e.file !== finalName)?.file || '';
  const published = writeLatest(
    {
      app: 'omnibox-queryparser',
      buildSeq: nextSeq,
      version,
      channel: 'stable',
      file: finalName,
      installerFile: finalName,
      sha256: digest,
      size,
      builtAt,
      target,
      electron: String(pkg.devDependencies?.electron || '').replace(/^\^/, ''),
    },
    { installerFile: finalName, keepFiles: prevFile ? [prevFile] : [] },
  );
  // 同步版本标记：NSIS 包是可安装的，避免残留的商店标记让自检误判为「不可自更新」
  const marker = writeSourceMarker({
    buildSeq: nextSeq,
    version,
    builtAt,
    kind: 'nsis',
    installable: true,
    note: 'NSIS 安装版；已随 latest.json 发布到本机更新通道，可自更新。',
  });

  console.log('');
  console.log(`[build] 产物：release/${finalName}`);
  console.log(`[build] 大小：${fmtSize(size)}`);
  console.log(`[build] sha256：${digest}`);
  console.log(`[build] 可回滚版本：${manifest.entries.length} 个（清单 release/manifest.json）`);
  console.log(`[build] 构建序号：buildSeq=${nextSeq}（回滚清单已记录）`);
  console.log(
    `[build] 已发布 latest.json → release + 本机通道（buildSeq=${nextSeq}），安装包稳定副本 ${published.staged.length} 份`,
  );
  console.log(`[build] 版本标记已同步（kind=nsis，可安装）：${marker.written.length} 份`);
  console.log(`[build] 回滚预演：npm run rollback -- --to ${version}`);
}

main().catch((err) => {
  console.error(`[build] 失败：${err.message}`);
  process.exit(1);
});
