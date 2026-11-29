/**
 * 打包产物 / 回滚清单的共用工具。
 * manifest 是每个安装包的可信凭据：文件名、大小、sha256，回滚前必须校验。
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishDirs, installerDirs, CHANNEL_FILE } from '../electron/update-channel.mjs';
import { SOURCE_FILE } from '../electron/update-source.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..');
export const RELEASE = join(ROOT, 'release');
export const MANIFEST = join(RELEASE, 'manifest.json');

export function ensureRelease() {
  mkdirSync(RELEASE, { recursive: true });
}

/** 流式算 sha256，避免把上百 MB 的安装包整个读进内存 */
export function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * 已知坏版本：可以留在机器上，但**不应被当作可回滚目标**。
 *
 * 为什么要有这个字段：靠"少留几个包"来规避坏版本并不可靠——
 * 一旦哪天 `--keep` 调大，坏版本就会重新变成可回滚候选。
 * 把它们写成机器可读的事实，比写在文档里更可靠。
 *
 *   0.1.44 确认点显示错误
 *   0.1.45 / 0.1.46 急停后残留「正在操作」
 */
export const BAD_VERSIONS = ['0.1.44', '0.1.45', '0.1.46'];

export function emptyManifest() {
  return { app: 'omnibox-queryparser', current: null, entries: [], badVersions: [...BAD_VERSIONS] };
}

export function readManifest() {
  ensureRelease();
  if (!existsSync(MANIFEST)) return emptyManifest();
  try {
    const m = JSON.parse(readFileSync(MANIFEST, 'utf8'));
    if (!Array.isArray(m.entries)) return emptyManifest();
    return m;
  } catch {
    // manifest 损坏时不要覆盖：交给调用方决定是否重建，避免抹掉回滚凭据
    throw new Error(`回滚清单损坏，请先人工检查：${MANIFEST}`);
  }
}

export function writeManifest(manifest) {
  ensureRelease();
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

export function readPackageJson() {
  return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
}

export function parseArgs(argv) {
  const has = (name) => argv.includes(name);
  const value = (name, fallback) => {
    const i = argv.indexOf(name);
    return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
  };
  return { has, value };
}

/**
 * 自动更新闭环的构建序号（buildSeq）。
 * 与版本号解耦：每次成功打包 +1，单调递增；回滚/重装不改变序号，
 * 因此「运行中的 buildSeq < latest.buildSeq」即代表有更新可用。
 */
const BUILD_SEQ_FILE = join(RELEASE, 'buildSeq.json');

export function readBuildSeq() {
  ensureRelease();
  if (!existsSync(BUILD_SEQ_FILE)) return 0;
  try {
    const v = JSON.parse(readFileSync(BUILD_SEQ_FILE, 'utf8'));
    return Number.isInteger(v?.seq) ? v.seq : 0;
  } catch {
    return 0;
  }
}

export function writeBuildSeq(seq) {
  ensureRelease();
  writeFileSync(BUILD_SEQ_FILE, JSON.stringify({ seq }, null, 2) + '\n', 'utf8');
}

/**
 * 把安装包复制到稳定目录（userData/updates/installers），让已装版本的自动更新
 * 不再依赖源码目录。返回实际写入的目标路径，供自检核对。
 *   - 源：release/<file>（当前产物）；update:publish 场景下 release 已存在同名包
 *   - 目标：每个 installerDirs() 各一份；内容按 sha256 跳过重复复制
 *   - 上一版保留：release/manifest.json 里最近一条不同文件名的产物也复制过去，
 *     使稳定目录天然保留「当前 + 上一版」可回滚
 */
export function stageInstaller(file, opts = {}) {
  const releaseDir = opts.releaseDir || RELEASE;
  const source = join(releaseDir, file);
  if (!existsSync(source)) {
    throw new Error(`安装包不存在：${source}`);
  }
  const dirs = opts.dirs || installerDirs();
  const keep = opts.keepFiles || [];
  const copied = [];
  for (const dir of dirs) {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      continue;
    }
    for (const name of new Set([file, ...keep])) {
      const src = join(releaseDir, name);
      const dst = join(dir, name);
      if (!existsSync(src) || (existsSync(dst) && sameSha(dst, src))) continue;
      try {
        copyFileSync(src, dst);
        copied.push(dst);
      } catch {
        /* 单通道失败不阻断打包 */
      }
    }
  }
  return copied;
}

function sameSha(a, b) {
  try {
    const h = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
    return h(a) === h(b);
  } catch {
    return false;
  }
}

/**
 * 发布「最新版」清单 latest.json。
 *   - release/latest.json：仓库内的真相源，可提交/同步到任意静态托管。
 *   - 本机默认更新通道（路径统一由 electron/update-channel.mjs 定义，双写）：
 *       %APPDATA%/omnibox-queryparser/updates/latest.json      —— userData 主通道
 *       %LOCALAPPDATA%/omnibox-queryparser/updates/latest.json —— 历史兼容通道
 *     让同机已装版本（新旧运行时都能）「开箱即查」到新构建，无需服务器。
 *
 * 去绝对路径：清单主字段 installerFile 只写文件名，安装包复制到稳定目录；
 * installerPath 保留为「稳定目录绝对路径」仅供旧版运行时兜底，绝不再指向源码 release/。
 * 返回 { written, staged }：written 为写入的通道清单，staged 为复制的安装包副本。
 */
export function writeLatest(meta, opts = {}) {
  const releaseDir = opts.releaseDir || RELEASE;
  const env = opts.env || process.env;
  ensureRelease();
  const file = String(opts.installerFile || meta.installerFile || meta.file || '');
  if (!file || file.includes('/') || file.includes('\\')) {
    throw new Error('writeLatest 需要纯文件名 installerFile/file，拒绝路径：' + file);
  }

  // 1) 先把安装包落到稳定目录（保持上一版可回滚）
  const keepFiles = opts.keepFiles || [];
  const staged = opts.skipStage
    ? []
    : stageInstaller(file, {
        dirs: opts.dirs || installerDirs(env),
        keepFiles,
        releaseDir,
      });

  // 2) 生成相对清单：绝不写源码 release 的绝对路径
  const primaryDir = installerDirs(env)[0];
  const out = {
    ...meta,
    file,
    installerFile: file,
    installerPath: primaryDir ? join(primaryDir, file) : '',
  };
  delete out.installerUrl; // 本机通道不发远程 URL；远程场景由调用方显式覆盖
  const json = JSON.stringify(out, null, 2) + '\n';
  writeFileSync(join(releaseDir, 'latest.json'), json, 'utf8');

  const written = [];
  for (const dir of publishDirs(env)) {
    try {
      mkdirSync(dir, { recursive: true });
      const p = join(dir, CHANNEL_FILE);
      writeFileSync(p, json, 'utf8');
      written.push(p);
    } catch {
      // 单个通道写入失败不阻断打包；远程 latest.json 仍可用
    }
  }
  return { written, staged, latest: out };
}

/**
 * 发布「源码 / 商店版本标记」：与 latest.json 同目录，但**不是安装包清单**。
 *
 * 用途：源码继续提交或打了商店 AppX 后，NSIS 的 latest.json 仍停在旧构建；
 * 已装版本靠这份标记才能发现「版本已迭代，但本通道没有可自动安装的包」。
 * 绝不写 release/latest.json，也不改 buildSeq.json，避免把不可安装的商店包
 * 当成可静默升级的 NSIS 版本。
 */
export function writeSourceMarker(meta, opts = {}) {
  const env = opts.env || process.env;
  const dirs = opts.dirs || publishDirs(env);
  const seq = Number(meta.buildSeq);
  if (!Number.isInteger(seq) || seq <= 0)
    throw new Error('版本标记 buildSeq 非法：' + meta.buildSeq);
  const out = {
    app: 'omnibox-queryparser',
    buildSeq: seq,
    version: String(meta.version || ''),
    kind: String(meta.kind || 'source'),
    installable: meta.installable === true,
    builtAt: String(meta.builtAt || ''),
    note: String(meta.note || ''),
    at: new Date().toISOString(),
  };
  const json = JSON.stringify(out, null, 2) + '\n';
  const written = [];
  for (const dir of dirs) {
    try {
      mkdirSync(dir, { recursive: true });
      const p = join(dir, SOURCE_FILE);
      writeFileSync(p, json, 'utf8');
      written.push(p);
    } catch {
      // 单个通道写入失败不阻断构建；另一个通道仍可发布
    }
  }
  return { written, marker: out };
}
