#!/usr/bin/env node
/**
 * P0-0 安全底座门禁：把「升级之后敢不敢确认没坏」变成一条可重复执行的命令。
 *
 * 判定分级：
 *   FAIL  阻断打包（配置回退、隔离被关掉、运行文件缺失、内核大版本与 UA 常量不一致）
 *   WARN  只提示（版本落后于 npm latest、产物未重打包、离线查不到版本、安装包未签名）
 *   INFO  事实记录，不参与判定
 *   PASS  通过
 *
 * 用法：
 *   npm run security:check                       完整报告
 *   node scripts/check-security.mjs --gate       build.mjs 前置：精简输出，FAIL 时非零退出
 *   node scripts/check-security.mjs --strict     WARN 也按失败处理（发版前手动跑）
 *   node scripts/check-security.mjs --package-strict
 *                                                包与源码不一致时判 FAIL（发版/验收前核对用）
 *   node scripts/check-security.mjs --offline    跳过 npm 查询（断网 / 加快门禁）
 *   node scripts/check-security.mjs --json       机器可读结果
 *
 * 「包内文件哈希」一项现在是**全量**比对（读 release/package-manifest.json），
 * 原先只抽查 7 个固定文件，`electron/` 下 60+ 模块全在盲区。
 * 默认档不一致只报 WARN，以免「改一行源码未重打包」就让日常门禁常态报红；
 * 真正的硬拦截在打包流程本身：build.mjs 生成清单后立即核对，不一致直接构建失败。
 *
 * 逃生舱：build.mjs 支持 --skip-security-check；仅在明确知道为何跳过时使用。
 */
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { runInNewContext } from 'node:vm';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { ROOT, RELEASE } from './release-lib.mjs';
import {
  readPackageManifest,
  readPackPatterns,
  verifyPackageHash,
  summarize,
} from './package-hash-lib.mjs';

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const OFFLINE = has('--offline');
const STRICT = has('--strict');
const GATE = has('--gate');
const JSON_OUT = has('--json');
/**
 * --package-strict：包与源码不一致时判 FAIL（而非 WARN）。
 *
 * 为什么默认不是 FAIL：`security:check` 在 `verify:all:fast` 里，开发中改一行源码
 * 就会「源码比包新」。若默认 FAIL，每次改动都要先花几分钟重打包才能让日常门禁转绿——
 * 门禁一旦常态报红，人就会开始忽略它（本项目 stream:check 假失败已付过这个代价）。
 *
 * 所以分三档：
 *   打包末尾  → 不一致即抛错，构建失败（最严，且只有这一刻判断最准）
 *   本命令默认 → WARN，逐文件指名，不阻断日常循环
 *   --package-strict → FAIL，供发版前 / 验收前的显式核对
 */
const PACKAGE_STRICT = has('--package-strict');
const NET_TIMEOUT = GATE ? 5000 : 10000;
// GATE 模式跳过「产物状态」整段：打包前源码必然比旧产物新，比对只会产生噪音

const results = [];
/** escalate=false 用于「已知取舍」类告警：--strict 也不该把它们升级成失败 */
function rec(level, name, detail, escalate = true) {
  results.push({ level, name, detail, escalate });
  if (!JSON_OUT && (!GATE || level === 'FAIL' || level === 'WARN')) {
    const tag = { PASS: 'PASS', WARN: 'WARN', FAIL: 'FAIL', INFO: 'INFO' }[level];
    console.log(`  [${tag}] ${name}${detail ? ` · ${detail}` : ''}`);
  }
}

function read(rel) {
  const p = join(ROOT, rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

/** 语义版本比较：只关心 major.minor.patch，忽略预发布标签 */
function parseSemver(v) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function cmpVer(a, b) {
  const x = parseSemver(a),
    y = parseSemver(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** 不启动 GUI 就能拿到真实内核版本：Electron 以纯 Node 身份运行时仍带 process.versions.chrome */
function runtimeVersions() {
  const exe = join(
    ROOT,
    'node_modules',
    'electron',
    'dist',
    process.platform === 'win32' ? 'electron.exe' : 'electron',
  );
  if (!existsSync(exe)) return null;
  try {
    const r = spawnSync(
      exe,
      [
        '-p',
        'JSON.stringify({chrome:process.versions.chrome,electron:process.versions.electron,node:process.versions.node})',
      ],
      {
        encoding: 'utf8',
        timeout: 12000,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
      },
    );
    if (r.status !== 0 || !r.stdout) return null;
    return JSON.parse(r.stdout.trim());
  } catch {
    return null;
  }
}

async function registryInfo() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), NET_TIMEOUT);
  try {
    const res = await fetch('https://registry.npmjs.org/electron', { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const versions = Object.keys(j.versions || {});
    return { latest: j['dist-tags']?.latest ?? null, versions };
  } finally {
    clearTimeout(timer);
  }
}

/** 递归列出 electron/ 下的运行时源码（排除自检与草稿） */
function walkElectron(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === '_draft') continue;
      walkElectron(full, out);
    } else if (/\.(mjs|cjs|js)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** PE 可选头里的 IMAGE_DIRECTORY_ENTRY_SECURITY：不依赖 PowerShell 就能判断有无 Authenticode 签名 */
function authenticodeSize(file) {
  let fd;
  try {
    const buf = Buffer.alloc(4096);
    fd = openSync(file, 'r');
    readSync(fd, buf, 0, buf.length, 0);
    closeSync(fd);
    fd = null;
    const pe = buf.readUInt32LE(0x3c);
    if (buf.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null;
    const opt = pe + 24;
    const magic = buf.readUInt16LE(opt);
    const dd = opt + (magic === 0x20b ? 112 : 96);
    return buf.readUInt32LE(dd + 4 * 8 + 4); // Security Directory 的 Size
  } catch {
    return null;
  } finally {
    if (fd !== null && fd !== undefined)
      try {
        closeSync(fd);
      } catch {
        /* 忽略 */
      }
  }
}

// ---------------------------------------------------------------------------
// 1. 版本链路
// ---------------------------------------------------------------------------
function checkVersions(runtime) {
  const pkg = JSON.parse(read('package.json') || '{}');
  const declared = String(pkg.devDependencies?.electron ?? '').replace(/^[^\d]*/, '');
  const installed = (read('node_modules/electron/dist/version') || '').trim();
  const chrome = runtime?.chrome ?? null;

  if (!installed) {
    // dist/version 只在「真的下载了 Electron 二进制」时才存在。
    // CI 用 ELECTRON_SKIP_BINARY_DOWNLOAD=1 省掉 250MB 下载，此时该文件天然缺失——
    // 这不是配置错误，不该判 FAIL（早期版本就是判 FAIL，导致 CI 四个 job 全挂）。
    // 只要 devDependencies 里声明了 electron，就降级为 WARN 并跳过后续版本比对。
    if (declared) {
      rec(
        'WARN',
        'Electron 二进制未下载',
        `ELECTRON_SKIP_BINARY_DOWNLOAD 生效（声明 ${declared}），跳过二进制版本比对`,
      );
    } else {
      rec('FAIL', 'Electron 声明版本', 'package.json 缺 devDependencies.electron');
    }
  } else if (!declared) {
    rec('FAIL', 'Electron 声明版本', 'package.json 缺 devDependencies.electron');
  } else if (
    parseSemver(declared) &&
    parseSemver(installed) &&
    parseSemver(declared)[0] !== parseSemver(installed)[0]
  ) {
    rec('FAIL', 'Electron 版本主版本一致', `声明 ${declared} / 已装 ${installed}`);
  } else {
    rec('PASS', 'Electron 版本一致', `声明 ${declared} / 已装 ${installed}`);
  }

  if (runtime?.electron && parseSemver(installed) && parseSemver(runtime.electron)) {
    const c = cmpVer(installed, runtime.electron);
    rec(
      c === 0 ? 'PASS' : 'FAIL',
      '已装二进制与 dist 版本一致',
      `dist/version=${installed} / 运行时=${runtime.electron}`,
    );
  }
  rec(
    chrome ? 'PASS' : 'WARN',
    'Chromium 内核版本',
    chrome ? `${chrome} · Node ${runtime.node}` : '无法读取（二进制缺失或 spawn 失败）',
  );
  return { declared, installed, chrome };
}

async function checkUpstream(installed) {
  if (OFFLINE) {
    rec('WARN', '上游版本巡检', '--offline：跳过 npm 查询', false);
    return;
  }
  let info;
  try {
    info = await registryInfo();
  } catch (e) {
    rec(
      'WARN',
      '上游版本巡检',
      `npm 源不可达（${e.message}），改跑 npm run security:check 手动确认`,
      false,
    );
    return;
  }
  const { latest, versions } = info;
  if (!latest) {
    rec('WARN', '上游版本巡检', 'npm 返回无 dist-tags.latest');
    return;
  }

  const iv = parseSemver(installed);
  // 同一条 major.minor 维护线上还有几个补丁没打
  const line = iv
    ? versions
        .filter((v) => {
          const p = parseSemver(v);
          return p && p[0] === iv[0] && p[1] === iv[1] && /^\d+\.\d+\.\d+$/.test(v);
        })
        .sort(cmpVer)
    : [];
  const lineTop = line.at(-1) ?? null;
  const behind = lineTop ? parseSemver(lineTop)[2] - iv[2] : 0;
  const c = cmpVer(installed, latest);

  if (c === null) rec('WARN', '上游版本巡检', `无法比较 ${installed} / ${latest}`);
  else if (c < 0) {
    rec(
      'WARN',
      '上游版本巡检',
      `落后最新版：${installed} → ${latest}；当前维护线最新 ${lineTop ?? '?'}（落后 ${behind} 个补丁）`,
    );
  } else {
    rec('PASS', '上游版本巡检', `已是 npm latest ${latest}；维护线最新 ${lineTop ?? '?'}`);
  }
  rec(
    'INFO',
    'Electron 结构性滞后',
    'Electron 的 Chromium 通常落后 Chrome 稳定版 1~2 代，升级 Electron 只能追平 Electron 线',
  );
}

// ---------------------------------------------------------------------------
// 2. 打包配置 / 攻击面
// ---------------------------------------------------------------------------
function checkBuildConfig() {
  const yml = read('electron-builder.yml');
  if (!yml) {
    rec('FAIL', '打包配置', 'electron-builder.yml 不存在');
    return;
  }
  // files 段里允许 # 注释与空行；一直读到下一个顶层键为止
  const block = /^files:\s*\n([\s\S]*?)(?=^[A-Za-z]|\Z)/m.exec(yml)?.[1] ?? '';
  const files = [...block.matchAll(/^[ \t]+-[ \t]+(.+?)\s*$/gm)].map((m) =>
    m[1].trim().replace(/^["']|["']$/g, ''),
  );

  const hasNM = files.some((f) => /^!\*{0,2}\/?node_modules\/(?:\*\*|\*)/.test(f));
  rec(
    hasNM ? 'PASS' : 'FAIL',
    '白名单排除 node_modules',
    hasNM
      ? files.find((f) => /node_modules/.test(f))
      : 'files 缺 !node_modules/**（约 256 MB 无用依赖会进包）',
  );

  const dead = '!electron/adblock/content-preload.cjs';
  rec(files.includes(dead) || yml.includes(dead) ? 'PASS' : 'FAIL', '白名单排除死文件', dead);

  /**
   * UI 三件套必须同时在 files 与磁盘上。
   *
   * 阶段 2 把内联 CSS/JS 拆成 app.css / app.js，index.html 只剩骨架。
   * 少了任何一个，打包版会**白屏**——而且源码模式下一切正常，只有装上才发现，
   * 属于最贵的一类错误。所以这里做成硬断言：白名单里有、磁盘上也要有。
   */
  const uiParts = ['index.html', 'app.css', 'app.js'];
  const missingInYml = uiParts.filter((f) => !files.includes(f));
  const missingOnDisk = uiParts.filter((f) => !existsSync(join(ROOT, f)));
  if (missingInYml.length || missingOnDisk.length) {
    rec(
      'FAIL',
      'UI 三件套完整',
      [
        missingOnDisk.length ? `磁盘缺失：${missingOnDisk.join(', ')}` : '',
        missingInYml.length ? `files 白名单缺失：${missingInYml.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    );
  } else {
    rec('PASS', 'UI 三件套完整', 'index.html + app.css + app.js 均在白名单且存在');
  }

  /** P0 3D 面板脚本：根目录两个文件，必须与 index.html 的 <script> 引用同进包。 */
  const model3dParts = ['model3d-viewer.js', 'model3d-panel.cjs'];
  const m3MissingYml = model3dParts.filter((f) => !files.includes(f));
  const m3MissingDisk = model3dParts.filter((f) => !existsSync(join(ROOT, f)));
  rec(
    m3MissingYml.length === 0 && m3MissingDisk.length === 0 ? 'PASS' : 'FAIL',
    '3D 面板脚本完整',
    m3MissingYml.length || m3MissingDisk.length
      ? [
          m3MissingDisk.length ? `磁盘缺失：${m3MissingDisk.join(', ')}` : '',
          m3MissingYml.length ? `files 白名单缺失：${m3MissingYml.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : 'model3d-viewer.js + model3d-panel.cjs 均在白名单且存在',
  );

  const skinParts = [
    'app/skins/registry.cjs',
    'app/skin-loader.cjs',
    'app/skins/skin8.cjs',
    'app/skins/skin6.cjs',
    'app/skins/ui10.cjs',
    'themes/palette.css',
    'themes/aurora-page.css',
    'themes/skin8.css',
    'themes/skin6.css',
    'themes/ui10.css',
  ];
  const skinMissingOnDisk = skinParts.filter((file) => !existsSync(join(ROOT, file)));
  const skinWhitelisted = files.includes('app/**/*') && files.includes('themes/**/*');
  rec(
    skinWhitelisted && skinMissingOnDisk.length === 0 ? 'PASS' : 'FAIL',
    '按需主题资源完整',
    skinMissingOnDisk.length
      ? `磁盘缺失：${skinMissingOnDisk.join(', ')}`
      : '注册表、加载器、三组构建器与五组主题 CSS 均在包白名单',
  );

  // YAML 允许行尾 # 注释，所有断言都按「值 + 可选注释」匹配
  const ymlVal = (key) => new RegExp(`^${key}:\\s*(\\S+)`, 'm').exec(yml)?.[1] ?? null;
  rec(
    ymlVal('publish') === 'null' ? 'PASS' : 'FAIL',
    '发布通道关闭',
    `publish: ${ymlVal('publish') ?? '(未声明)'}`,
  );
  rec(
    ymlVal('asar') === 'false' ? 'PASS' : 'WARN',
    'asar 关闭（既有取舍）',
    'preload 为 .cjs 散文件，保持 asar:false 以便文件级回滚',
    false,
  );
  rec(
    ymlVal('npmRebuild') === 'false' ? 'PASS' : 'WARN',
    '原生模块重编译关闭',
    `npmRebuild: ${ymlVal('npmRebuild')}（预期 false）`,
    false,
  );
}

/** 运行时零 npm 依赖是「可以排除 node_modules」的前提，这里把它变成硬断言 */
function checkRuntimeImports() {
  const main = read('electron/main.mjs');
  if (!main) {
    rec('FAIL', '主进程入口', 'electron/main.mjs 不存在');
    return;
  }

  const ROOT_DIR = join(ROOT, 'electron');
  const bareFiles = [];
  const bareSet = new Set();
  for (const file of walkElectron(ROOT_DIR)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/^\s*import\s[^;]*?\sfrom\s+["']([^"']+)["']/gm)) {
      const spec = m[1];
      if (spec.startsWith('.') || spec === 'electron' || spec.startsWith('node:')) continue;
      bareSet.add(spec);
      bareFiles.push(relative(ROOT, file) + ' → ' + spec);
    }
  }
  const illegal = [...bareSet];
  rec(
    illegal.length ? 'FAIL' : 'PASS',
    '主进程零 npm 运行依赖',
    illegal.length
      ? `不允许的裸模块（安装包不含 node_modules）：${bareFiles.join('; ')}`
      : 'electron/ 下全部导入均为 electron / node:* / 相对路径',
  );

  // 递归核对所有相对 import 指向的文件确实存在，且都落在白名单 electron/**/* 内
  let missing = [],
    total = 0;
  const rootDir = join(ROOT, 'electron');
  for (const file of walkElectron(rootDir)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*)["'](\.[^"']+)["']/g)) {
      total++;
      const target = join(dirname(file), m[1]);
      if (!existsSync(target) && !existsSync(target + '.mjs') && !existsSync(target + '.cjs')) {
        missing.push(`${relative(ROOT, file)} → ${m[1]}`);
      }
    }
  }
  rec(
    missing.length ? 'FAIL' : 'PASS',
    '相对 import 目标完整',
    missing.length
      ? `缺失：${missing.slice(0, 3).join('; ')}`
      : `electron/ 下 ${total} 处引用全部可解析`,
  );
}

function checkSandbox() {
  const src = read('electron/main.mjs') ?? '';
  // 只认行首的配置项，忽略注释里提到的 "sandbox:true"
  const flags = [...src.matchAll(/^[ \t]*sandbox\s*:\s*(true|false)\s*,?\s*$/gm)].map((m) => m[1]);
  const bad = flags.filter((f) => f !== 'true').length;
  if (!flags.length) rec('FAIL', '渲染进程沙箱', '未找到任何 sandbox 配置');
  else
    rec(
      bad ? 'FAIL' : 'PASS',
      '渲染进程沙箱',
      bad
        ? `${bad}/${flags.length} 处为 sandbox:false`
        : `${flags.length} 处 webPreferences 全部 sandbox:true`,
    );

  const preload = read('electron/preload.cjs') ?? '';
  const requires = [...preload.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
  const illegal = requires.filter((m) => m !== 'electron' && !m.startsWith('node:'));
  rec(
    illegal.length ? 'FAIL' : 'PASS',
    'UI preload 兼容 sandbox',
    illegal.length
      ? `sandbox 下不可 require：${illegal.join(', ')}`
      : `仅 require ${requires.join(', ') || '(无)'}；process.platform 由沙箱 polyfill 提供`,
  );
}

function verifySandboxHelper(dir, label) {
  const exe = join(dir, 'mbx-sandbox-host.exe');
  const manifestFile = join(dir, 'sandbox-host.json');
  if (!existsSync(exe) || !existsSync(manifestFile)) return { ok: false, missing: true };
  try {
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const hash = createHash('sha256').update(readFileSync(exe)).digest('hex');
    if (manifest.protocolVersion !== 1 || manifest.sha256 !== hash) {
      return { ok: false, error: `${label} manifest hash/version mismatch` };
    }
    const probe = spawnSync(exe, ['probe'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    });
    const line =
      String(probe.stdout || '')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .at(-1) || '';
    const event = JSON.parse(line);
    if (
      probe.status !== 0 ||
      event.protocolVersion !== 1 ||
      event.appContainer !== true ||
      event.jobObject !== true
    ) {
      return { ok: false, error: `${label} handshake failed` };
    }
    return { ok: true, bytes: manifest.bytes || statSync(exe).size, hash };
  } catch (error) {
    return { ok: false, error: `${label} verification failed: ${error?.message || error}` };
  }
}

function checkNativeSandboxHost() {
  const yml = read('electron-builder.yml') || '';
  const packagedConfig =
    yml.includes('to: sandbox-host/mbx-sandbox-host.exe') &&
    yml.includes('to: sandbox-host/sandbox-host.json');
  rec(
    packagedConfig ? 'PASS' : 'FAIL',
    '沙箱宿主打包声明',
    packagedConfig
      ? '独立 exe 与 manifest 均进入 extraResources'
      : 'electron-builder.yml 缺少沙箱宿主资源',
  );

  const source = verifySandboxHelper(join(ROOT, 'dist', 'sandbox-host'), 'source sandbox host');
  if (source.ok) {
    rec('PASS', '沙箱宿主源码产物', `AppContainer/Job Object 握手通过 · sha256=${source.hash}`);
  } else if (source.missing) {
    rec('INFO', '沙箱宿主源码产物', 'dist/sandbox-host 尚未构建（实际打包前自动构建）');
  } else {
    rec('FAIL', '沙箱宿主源码产物', source.error);
  }

  const packedDir = join(RELEASE, 'win-unpacked', 'resources', 'sandbox-host');
  if (existsSync(RELEASE)) {
    const packed = verifySandboxHelper(packedDir, 'packed sandbox host');
    if (packed.ok) rec('PASS', '沙箱宿主包内资源', `握手通过 · sha256=${packed.hash}`);
    else if (packed.missing)
      rec(
        PACKAGE_STRICT ? 'FAIL' : 'WARN',
        '沙箱宿主包内资源',
        '旧 release 不含 sandbox-host；重新打包后同步',
        false,
      );
    else rec('FAIL', '沙箱宿主包内资源', packed.error);
  }
}

/** 升级 Electron 会换 Chromium 大版本，UA 兜底常量必须跟着改，否则指纹自相矛盾 */
function checkUaConsistency(chrome) {
  const major = chrome ? Number(String(chrome).split('.')[0]) : null;
  if (!major) {
    rec('WARN', 'UA 内核版本一致性', '拿不到 Chromium 版本，跳过');
    return;
  }

  const targets = [
    'electron/main.mjs',
    'electron/privacy/inject.cjs',
    ...readdirSync(join(ROOT, 'scripts'))
      .filter((f) => /\.(mjs|cjs|js)$/.test(f) && f !== 'check-security.mjs')
      .map((f) => `scripts/${f}`),
  ];
  const stale = [];
  for (const rel of targets) {
    const src = read(rel);
    if (!src) continue;
    // 只扫**代码**：注释里写死「实测真 Chrome 157 → 157.0.8103.51」是文档说明，
    // 不是需要跟着内核升级的常量。误报会让门禁失去意义。
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    // Chrome/131.0.0.0 字面量、chromeMajor = 130、process.versions.chrome || "131.0.0.0"
    const pats = [
      /Chrome\/(\d{2,3})\.\d+\.\d+\.\d+/g, // Chrome/131.0.0.0
      /chromeMajor\s*=\s*(\d{2,3})\b/g, // var chromeMajor = 130
      /\|\|\s*["'](\d{2,3})\.\d+\.\d+\.\d+["']/g, // versions.chrome || "131.0.0.0"
      /["'](\d{2,3})\.0\.0\.0["']/g, // 独立版本字面量
    ];
    for (const re of pats) {
      for (const m of code.matchAll(re)) {
        const v = Number(m[1]);
        if (Number.isFinite(v) && v >= 100 && v <= 999 && v !== major) {
          stale.push(`${rel}:${m[1]}`);
        }
      }
    }
  }
  const uniq = [...new Set(stale)];
  rec(
    uniq.length ? 'FAIL' : 'PASS',
    'UA 常量与内核大版本一致',
    uniq.length
      ? `仍写死旧版：${uniq.slice(0, 6).join(', ')}（应为 ${major}）`
      : `全部对齐 Chrome ${major}`,
  );
}

// ---------------------------------------------------------------------------
// 3. 产物状态（信息性，不阻断）
// ---------------------------------------------------------------------------
/**
 * 包 ↔ 源码一致性（全量）。
 *
 * 历史：这里原先只抽查 7 个固定文件，`electron/` 下 60+ 模块全在盲区。
 * 0.1.47 那次「装上去的不是源码那版」有 5 个 DIFF 全落在盲区，靠人工比对才发现。
 *
 * 现在分档判定，且**每个 DIFF 都指名到文件**（只报个数等于没报）：
 *   PASS  全量一致
 *   WARN  默认档：包与源码不一致（日常开发中改源码未重打包属常态，不应常态报红）
 *   FAIL  --package-strict 档：同一条件下阻断，供发版前 / 验收前的显式核对
 *   WARN  尚无包清单（旧产物，未按新流程构建过），附「请重新打包」指引
 * 另：打包流程本身（scripts/build.mjs）在生成清单后立即核对，不一致直接让构建失败。
 */
function checkPackageHash() {
  const unpacked = join(RELEASE, 'win-unpacked', 'resources', 'app');
  const manifestPath = join(RELEASE, 'package-manifest.json');

  if (!existsSync(unpacked)) {
    rec('INFO', '包内文件校验', '尚无 win-unpacked 产物');
    return;
  }

  const manifest = readPackageManifest(manifestPath);
  if (!manifest) {
    // 旧产物没有清单：不能因为"没清单"就判失败，但必须说清证据强度不足
    rec(
      'WARN',
      '包内文件哈希',
      '无 release/package-manifest.json（旧产物）。请重新执行 npm run build 以生成全量清单',
      false,
    );
    checkPackedNodeModules(unpacked);
    return;
  }

  const patterns = readPackPatterns(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'));
  const version = read('electron/version-meta.json')
    ? JSON.parse(read('electron/version-meta.json') || '{}').version
    : null;
  const result = verifyPackageHash({
    sourceRoot: ROOT,
    appDir: unpacked,
    manifest,
    patterns,
    expectedVersion: version,
  });

  const total = manifest.fileCount || 0;
  const drift =
    result.diff.length ||
    result.absentInSource.length ||
    result.packedMissing.length ||
    result.packedExtra.length ||
    result.expectedMissing.length ||
    result.versionMismatch;
  rec(
    drift ? (PACKAGE_STRICT ? 'FAIL' : 'WARN') : 'PASS',
    '包内文件哈希',
    `${summarize(result)}（全量 ${total} 个文件）` +
      (drift && !PACKAGE_STRICT ? '；需重新打包后才会同步（发版前请加 --package-strict）' : ''),
  );

  // 清单里登记了 semanticOnly，但仍要显式记录实际版本，便于解释「为什么 package.json 不比字节」
  if (result.pkg) {
    rec(
      'INFO',
      '包内版本',
      `package.json version=${result.pkg.version ?? '(缺失)'} · main=${result.pkg.main ?? '(缺失)'} · type=${result.pkg.type ?? '(缺失)'}（该文件走语义校验，不比字节）`,
    );
  }

  checkPackedNodeModules(unpacked);
}

/** node_modules 是否被打进包：与「包清单」分开记，因为它同时影响体积与缺模块风险 */
function checkPackedNodeModules(unpacked) {
  const packedNM = existsSync(join(unpacked, 'node_modules'));
  rec(
    packedNM ? 'WARN' : 'INFO',
    '包内 node_modules',
    packedNM ? '旧产物仍含 node_modules，重新打包后才会消失' : '旧产物已不含 node_modules',
  );
}

function checkArtifacts() {
  checkPackageHash();
  // 干净 clone（含 CI）没有 release/：产物类校验的前提不在场，
  // 应记为 INFO 跳过，而不是让 readdirSync 抛异常把整个门禁判红。
  if (!existsSync(RELEASE)) {
    rec('INFO', '产物状态', 'release/ 不在场（干净 clone / CI），跳过安装包与签名校验');
    return;
  }
  const exes = readdirSync(RELEASE)
    .filter((f) => /\.exe$/i.test(f))
    .map((f) => ({
      f,
      t: statSync(join(RELEASE, f)).mtimeMs,
    }))
    .sort((a, b) => b.t - a.t);
  if (!exes.length) {
    rec('INFO', '安装包签名', 'release/ 下暂无 .exe');
    return;
  }
  const newest = join(RELEASE, exes[0].f);
  const sig = authenticodeSize(newest);
  rec(
    sig && sig > 0 ? 'PASS' : 'WARN',
    '安装包签名',
    sig === null
      ? '无法解析 PE 头'
      : sig > 0
        ? `已签名（证书表 ${sig} B）· ${exes[0].f}`
        : `未签名 · ${exes[0].f}（本机自用为已知取舍；分发前需 OV 证书）`,
    false,
  );
}

// ---------------------------------------------------------------------------
// Task 10：IPC 门面收口。旧平铺 API 只在 legacy 下保留，顶层键数有硬上限。
// ---------------------------------------------------------------------------
function checkIpcFacade() {
  const preload = read('electron/preload.cjs');
  const facade = read('app/omnibox-facade.cjs');
  const html = read('index.html');
  if (!preload || !facade || !html) {
    rec('FAIL', 'IPC 门面', 'preload / facade / index.html 缺任一');
    return;
  }

  // 直接跑一遍 preload（mock electron），从运行时暴露对象取键，避免第二份映射镜像漂移。
  let exposed = null;
  try {
    runInNewContext(
      preload,
      {
        process,
        console,
        require: (id) =>
          id === 'electron'
            ? {
                contextBridge: {
                  exposeInMainWorld: (_key, api) => {
                    exposed = api;
                  },
                },
                ipcRenderer: { invoke() {}, send() {}, on() {}, removeListener() {} },
              }
            : null,
      },
      { filename: 'electron/preload.cjs' },
    );
  } catch (err) {
    rec('FAIL', 'IPC 门面执行', err?.message || String(err));
    return;
  }
  if (!exposed || typeof exposed !== 'object') {
    rec('FAIL', 'IPC 门面执行', 'preload 未暴露 omnibox 对象');
    return;
  }

  const domains = ['tabs', 'search', 'library', 'ai', 'workspace', 'settings', 'remaining'];
  const top = Object.keys(exposed).length;
  const meta = top - domains.length - (exposed.legacy ? 1 : 0);
  rec(
    top <= 15 && domains.every((d) => exposed[d]) && !!exposed.legacy ? 'PASS' : 'FAIL',
    'IPC 门面顶层键',
    `${top} = ${meta} 元信息 + ${domains.length} 域 + legacy（上限 15）`,
  );
  rec(
    /contextBridge\.exposeInMainWorld\('omnibox',\s*buildFacadeApi\(flat\)\)/.test(preload)
      ? 'PASS'
      : 'FAIL',
    'IPC 门面组装出口',
    '唯一出口 buildFacadeApi(flat)，不得把平铺对象直接暴露',
  );
  const legacyCount = Object.keys(exposed.legacy || {}).length;
  rec(
    legacyCount <= 393 ? 'PASS' : 'FAIL',
    '旧平铺 API 棘轮',
    `${legacyCount} 键（基线 382 + Task 13 工作控制面 9 + P0 3D 导出 2 = 393，此后只减不增）`,
  );
  rec(
    html.includes('app/omnibox-facade.cjs') ? 'PASS' : 'FAIL',
    '渲染层门面装载',
    'index.html 在 app.js 之前加载 omnibox-facade.cjs',
  );

  for (const rel of ['app.js', 'output/MBX-融合版-R3-208/app.js']) {
    const src = read(rel);
    if (!src) {
      rec('WARN', `UI 调用点 ${rel}`, '文件不在场，跳过');
      continue;
    }
    const flatCalls = src
      .split('\n')
      .filter(
        (line) =>
          /window\.omnibox\.[A-Za-z_$]/.test(line) &&
          !/^\s*(\/\/|\*)/.test(line) &&
          !line.includes('const omni ='),
      );
    rec(
      flatCalls.length === 0 ? 'PASS' : 'FAIL',
      `UI 调用点 ${rel}`,
      flatCalls.length ? `仍有 ${flatCalls.length} 处平铺调用` : '统一走 omni facade',
    );
  }
}

// ---------------------------------------------------------------------------

async function main() {
  if (!JSON_OUT && !GATE) {
    console.log('[security] P0 安全底座门禁 · 项目：Mini Browser');
    console.log(
      `[security] 模式：${OFFLINE ? '离线' : '联网'}${STRICT ? ' · strict' : ''} · ${new Date().toLocaleString('zh-CN')}`,
    );
    console.log('');
    console.log('· 版本与上游');
  }
  const runtime = runtimeVersions();
  const { installed } = checkVersions(runtime);
  await checkUpstream(installed);

  if (!JSON_OUT && !GATE) console.log('\n· 攻击面与打包配置');
  checkBuildConfig();
  checkRuntimeImports();
  checkIpcFacade();
  checkSandbox();
  checkNativeSandboxHost();
  checkUaConsistency(runtime?.chrome);

  if (!JSON_OUT && !GATE) console.log('\n· 产物状态');
  if (!GATE) checkArtifacts();

  const fails = results.filter((r) => r.level === 'FAIL');
  const warns = results.filter((r) => r.level === 'WARN');
  const passes = results.filter((r) => r.level === 'PASS');
  const blocked = fails.length > 0 || (STRICT && warns.some((w) => w.escalate !== false));

  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: !blocked, results }, null, 2));
  } else {
    console.log('');
    console.log(
      `[security] ${passes.length} PASS · ${warns.length} WARN · ${fails.length} FAIL → ${blocked ? 'BLOCKED' : 'OK'}`,
    );
    if (GATE && blocked) fails.forEach((f) => console.log(`  ! ${f.name}：${f.detail}`));
  }
  if (blocked) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`[security] 门禁自身异常：${err.stack || err.message}`);
  process.exit(1);
});
