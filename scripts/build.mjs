/**
 * 打包入口（npm run build）：
 *   1) 调 electron-builder 生成 Windows 安装包
 *   2) 产物重命名为带版本 + 时间戳的文件，避免覆盖历史版本
 *   3) 计算 sha256 并写入 release/manifest.json（回滚凭据）
 *   4) 按 --keep 清理过老的安装包，始终保留最近 N 个可回滚版本
 *
 * 常用：
 *   npm run build                 # NSIS 安装版
 *   npm run build:portable       # 免安装单文件
 *   npm run build:check          # dry-run，只验证配置与命令
 *   npm run build -- --keep 8    # 保留最近 8 个版本
 *
 * 打包前自动跑 P0 安全门禁（scripts/check-security.mjs --gate）：
 * 沙箱被关、白名单回退、运行文件缺失、UA 与内核版本不一致时直接阻断。
 * 紧急离线打包可显式追加 --skip-security-check，但需自行承担风险。
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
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
} from './release-lib.mjs';

const require = createRequire(import.meta.url);
const { has, value } = parseArgs(process.argv.slice(2));
const portable = has('--portable');
const dryRun = has('--dry-run');
const keep = Math.max(1, Number(value('--keep', '5')) || 5);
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

  // 自动更新闭环：把构建序号烘焙进 app（让已装版本知道自己是什么 build）
  const builtAt = new Date().toISOString();
  writeFileSync(
    join(ROOT, 'electron', 'version-meta.json'),
    JSON.stringify({ buildSeq: nextSeq, version, builtAt, channel: 'stable' }, null, 2) + '\n',
    'utf8',
  );
  console.log(`[build] 构建序号 buildSeq=${nextSeq}（上一次 ${nextSeq - 1}）`);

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

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const finalName = `MiniBrowser-${version}-${stamp}-${target}.exe`;
  renameSync(join(RELEASE, produced), join(RELEASE, finalName));
  const finalPath = join(RELEASE, finalName);
  const digest = await sha256(finalPath);
  const size = statSync(finalPath).size;

  const manifest = readManifest();
  manifest.current = version;
  manifest.entries.unshift({
    version,
    buildSeq: nextSeq,
    builtAt,
    file: finalName,
    sha256: digest,
    size,
    target,
    electron: String(pkg.devDependencies?.electron || '').replace(/^\^/, ''),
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

  console.log('');
  console.log(`[build] 产物：release/${finalName}`);
  console.log(`[build] 大小：${fmtSize(size)}`);
  console.log(`[build] sha256：${digest}`);
  console.log(`[build] 可回滚版本：${manifest.entries.length} 个（清单 release/manifest.json）`);
  console.log(`[build] 构建序号：buildSeq=${nextSeq}（回滚清单已记录）`);
  console.log(
    `[build] 已发布 latest.json → release + 本机通道（buildSeq=${nextSeq}），安装包稳定副本 ${published.staged.length} 份`,
  );
  console.log(`[build] 回滚预演：npm run rollback -- --to ${version}`);
}

main().catch((err) => {
  console.error(`[build] 失败：${err.message}`);
  process.exit(1);
});
