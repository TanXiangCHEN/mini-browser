/**
 * MSIX / Store 打样静态契约。
 *
 * 验证四件事：
 *   1) appx 配置继承 NSIS 白名单、只打 appx、声明 runFullTrust；
 *   2) 商店构建脚本不会写 NSIS 发布链（manifest / latest / buildSeq / 自更新）；
 *   3) W4：运行时 + UI 双轨关闭自更新（managedByStore，零请求零 spawn）；
 *   4) W5：协议由 AppX manifest 声明，运行时跳过注册表写入；
 *   5) W6：外部 CLI 依赖三层禁用且有 Partner Center 披露文案；
 *   6) 签名脚本存在且不修改发布清单。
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
  ok(
    !/broadFileSystemAccess|documentsLibrary|internetClientServer/.test(storeCfg),
    '含不必要/受限能力',
  );
});

check('NSIS 主配置未被商店构建改写', () => {
  ok(/win:\s*\n\s*target:\s*\n\s*-\s*nsis/.test(baseCfg), 'NSIS 目标被改动');
  ok(
    /artifactName: 'MiniBrowser-\$\{version\}-Setup\.\$\{ext\}'/.test(baseCfg),
    'NSIS 产物命名被改动',
  );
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

// ---- W4：自更新关闭（构建标记 + 运行时 + UI 三层）----
const modeModule = read('electron/store-mode.mjs');
const updateSrc = read('electron/update-center.mjs');
const uiSrc = read('app.js');
const nsBuild = read('scripts/build.mjs');

check('商店标记烘焙进包内元数据且双轨构建各自写入', () => {
  ok(modeModule.includes('export function isStoreBuild()'), '缺运行时构建模式判定');
  ok(modeModule.includes('version-meta.json'), '构建标记未从包内元数据读取');
  ok(nsBuild.includes('storeBuild: false'), 'NSIS 构建未显式写 storeBuild: false');
  ok(buildScript.includes('storeBuild: true'), '商店构建未写 storeBuild: true');
  ok(buildScript.includes('withStoreMeta'), '商店构建没有还原元数据的包装');
});

check('商店版 update:check/apply 在请求与 spawn 之前短路', () => {
  ok(updateSrc.includes('managedByStore: true'), '未返回 managedByStore 标记');
  const checkAt = updateSrc.indexOf('async function checkUpdate');
  const guardAt = updateSrc.indexOf('if (current.storeBuild)', checkAt);
  const fetchAt = updateSrc.indexOf('fetchLatest(getSourceUrl())', checkAt);
  ok(checkAt >= 0 && guardAt > checkAt && guardAt < fetchAt, 'checkUpdate 的商店短路不在请求之前');
  const applyAt = updateSrc.indexOf('async function applyUpdate');
  const applyGuardAt = updateSrc.indexOf('if (isStoreBuild())', applyAt);
  const spawnAt = updateSrc.indexOf('spawn(exePath', applyAt);
  ok(
    applyAt >= 0 && applyGuardAt > applyAt && applyGuardAt < spawnAt,
    'applyUpdate 的商店短路不在 spawn 之前',
  );
  const sourceAt = updateSrc.indexOf('function getSourceUrl()');
  const setSourceAt = updateSrc.indexOf('function setSourceUrl(');
  ok(
    updateSrc.slice(sourceAt, setSourceAt).includes('if (isStoreBuild()) return ""'),
    'getSourceUrl 未对商店版返回空源',
  );
  ok(
    updateSrc.slice(setSourceAt, setSourceAt + 500).includes('if (isStoreBuild()) return ""'),
    'setSourceUrl 未阻止商店版写 update.json',
  );
});

check('商店版设置面板隐藏更新入口并说明由商店管理', () => {
  ok(uiSrc.includes('m.storeBuild'), 'UI 未读取商店构建标记');
  ok(uiSrc.includes('store-managed-hide'), 'UI 没有商店版隐藏类');
  ok(uiSrc.includes('Microsoft Store 管理'), 'UI 缺商店管理文案');
  ok(/storeUpdateNote/.test(uiSrc), '缺商店版说明节点');
});

// ---- W5：协议注册（manifest 声明 + 运行时跳过注册表）----
const extensions = read('build/appx-extensions.xml');
const mainSrc = read('electron/main.mjs');
const protocolSrc = read('electron/grabber/protocol.mjs');

check('AppX manifest 声明抓包协议扩展', () => {
  const name = /CAPTURE_PROTOCOL\s*=\s*"([^"]+)"/.exec(protocolSrc);
  ok(name && name[1], '读不到 CAPTURE_PROTOCOL 常量');
  ok(
    storeCfg.includes('customExtensionsPath: build/appx-extensions.xml'),
    '商店配置未接线扩展文件',
  );
  ok(/Category="windows\.protocol"/.test(extensions), 'manifest 未声明 windows.protocol');
  ok(
    extensions.includes(`Name="${name[1]}"`),
    `manifest 协议名与 CAPTURE_PROTOCOL(${name[1]}) 不一致`,
  );
});

check('运行时仅在非商店版写协议注册表', () => {
  ok(
    mainSrc.includes('isStoreBuild() && !app.isDefaultProtocolClient'),
    'main.mjs 未跳过商店版协议注册',
  );
  ok(
    /!isStoreBuild\(\)[\s\S]{0,80}setAsDefaultProtocolClient/.test(mainSrc),
    'isStoreBuild 守卫与 setAsDefaultProtocolClient 不在同一调用链',
  );
  ok(!/\bnsis\b/.test(extensions), '扩展文件意外含 NSIS 内容');
});

// ---- W2：真实图标（不得回退到 electron-builder 的 SampleAppx 占位图）----
const REQUIRED_ICONS = {
  'build/icon.png': [256, 256],
  'build/appx/StoreLogo.png': [50, 50],
  'build/appx/Square44x44Logo.png': [44, 44],
  'build/appx/Square150x150Logo.png': [150, 150],
  'build/appx/Wide310x150Logo.png': [310, 150],
};
function pngSize(rel) {
  const p = join(ROOT, rel);
  ok(existsSync(p), `缺少图标 ${rel}`);
  const buf = readFileSync(p);
  ok(
    buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    `${rel} 不是合法 PNG`,
  );
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

check('商店与 NSIS 图标为真实素材且尺寸正确', () => {
  for (const [rel, [w, h]] of Object.entries(REQUIRED_ICONS)) {
    const [aw, ah] = pngSize(rel);
    ok(aw === w && ah === h, `${rel} 尺寸应为 ${w}×${h}，实际 ${aw}×${ah}`);
  }
  const icoPath = join(ROOT, 'build/icon.ico');
  ok(existsSync(icoPath), '缺少 build/icon.ico');
  const ico = readFileSync(icoPath);
  ok(ico.readUInt16LE(0) === 0 && ico.readUInt16LE(2) === 1, 'build/icon.ico 不是合法 ICON');
  ok(ico.readUInt16LE(4) >= 6, 'build/icon.ico 尺寸条目少于 6 个');
  // 校验图标可再生成：生成器存在且四个 appx 图标都由它声明
  const gen = read('scripts/build-icons.mjs');
  for (const name of Object.keys(REQUIRED_ICONS).filter((n) => n.includes('/appx/'))) {
    ok(gen.includes(name), `图标生成器未声明 ${name}`);
  }
  ok(/SampleAppx/.test(gen) === false, '生成器意外引用了 SampleAppx 占位图素材');
});

// ---- W6：外部依赖（CLI 三层禁用 + 披露文档）----
const adaptersSrc = read('electron/roundtable/adapters.mjs');
const engineSrc = read('electron/roundtable/engine.mjs');
const groupsSrc = read('electron/roundtable/groups.mjs');
const selftestSrc = read('electron/selftest/self-test.mjs');
const disclosure = read('docs/MSIX-外部依赖披露.md');

check('商店版运行时与配置层均拒绝外部 CLI', () => {
  const invokeAt = adaptersSrc.indexOf('export async function invokeAdapter');
  const guardAt = adaptersSrc.indexOf('ctx?.allowCli === false', invokeAt);
  const cliCaseAt = adaptersSrc.indexOf('case "cli":', invokeAt);
  ok(
    invokeAt >= 0 && guardAt > invokeAt && guardAt < cliCaseAt,
    'CLI 守卫未在分发到 cliAdapter 之前',
  );
  ok(adaptersSrc.includes('child = spawn(command, args'), 'CLI 适配器已无 spawn 路径');
  ok(engineSrc.includes('const allowCli = opts.allowCli !== false'), '引擎缺 allowCli 策略');
  ok(
    engineSrc.includes('sanitizeParticipant(input, {}, cliPolicy)'),
    'addParticipant 未带 CLI 策略',
  );
  ok(engineSrc.includes('sanitizeParticipant(p, old || {}, cliPolicy)'), 'setConfig 未带 CLI 策略');
  ok(
    /invokeWithFallback\(p, prompt, \{[\s\S]{0,120}allowCli/.test(engineSrc),
    '调度上下文未传递 allowCli',
  );
  ok(groupsSrc.includes('import { isStoreBuild } from "../store-mode.mjs"'), '分组层未读构建标记');
  ok(
    groupsSrc.includes('allowCli: opts.allowCli !== undefined ? opts.allowCli : !isStoreBuild()'),
    '分组层未把商店标记传给引擎',
  );
});

check('商店版 UI 隐藏 CLI 入口且自检有运行时反证', () => {
  ok(uiSrc.includes('let storeManagedUi = false'), 'UI 缺商店模式标记');
  ok(
    (uiSrc.match(/\.filter\(\(k\) => !\(storeManagedUi && k === 'cli'\)\)/g) || []).length >= 3,
    'UI 未同时过滤适配器下拉与两处预设按钮',
  );
  ok(uiSrc.includes('Microsoft Store 版不提供命令行智能体接入'), 'UI 缺商店版披露文案');
  ok(selftestSrc.includes('cliUiBlocked'), '自检未覆盖 CLI 入口隐藏');
  ok(selftestSrc.includes('__mb_store_guard_probe__'), '自检缺商店版 spawn 反证');
});

check('外部依赖披露文档覆盖全部非随包依赖', () => {
  for (const term of [
    '10.2.4',
    'REA',
    'ffmpeg',
    'Ollama',
    'PowerShell',
    'icacls',
    'notepad.exe',
    'Microsoft Store 版本不提供外部命令行智能体接入',
  ]) {
    ok(disclosure.includes(term), `披露文档缺 ${term}`);
  }
  ok(/English \(for Partner Center\)/.test(disclosure), '缺可直接粘贴的英文元数据');
  ok(!/先安装|必须安装/.test(disclosure.split('## 2.')[0]), '描述开头误称依赖为必需软件');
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
