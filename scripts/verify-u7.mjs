/**
 * U7 自检：① 网络 allowlist 回落语义  ② 依赖镜像硬链接/增量缓存
 * 纯 Node 22 运行，不 import electron，不触碰注册表/真实用户数据。
 * 运行：node --test verify-u7.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
function resolveAppRoot() {
  const explicit = process.env.MB_U7_APP;
  if (explicit) return path.resolve(explicit);
  const unpacked = path.join(REPO, 'release', 'win-unpacked', 'resources', 'app');
  if (fs.existsSync(path.join(unpacked, 'electron/work/process/dependency-mirror.mjs')))
    return unpacked;
  return REPO;
}
const APP = resolveAppRoot();
console.log(`[verify-u7] app root: ${APP}`);
const mod = (rel) => pathToFileURL(`${APP}/${rel}`).href;

// ---- ① 网络契约 ----
const contracts = await import(mod('electron/work/contracts.mjs'));
test('① effectiveNetworkMode: allowlist 回落 off', () => {
  assert.equal(contracts.effectiveNetworkMode('allowlist'), 'off');
  assert.equal(contracts.effectiveNetworkMode('off'), 'off');
  assert.equal(contracts.effectiveNetworkMode('on'), 'on');
  assert.equal(contracts.effectiveNetworkMode(undefined), 'off');
  assert.equal(contracts.effectiveNetworkMode('unknown'), 'off');
});
test('① isNetworkModeSupported: 仅 allowlist 不支持', () => {
  assert.equal(contracts.isNetworkModeSupported('allowlist'), false);
  assert.equal(contracts.isNetworkModeSupported('off'), true);
  assert.equal(contracts.isNetworkModeSupported('on'), true);
});
test('① normalizeWorkConfig 仍接受 allowlist（协议兼容）', () => {
  const r = contracts.normalizeWorkConfig({
    workspaceRoot: 'C:\\work',
    network: 'allowlist',
  });
  assert.equal(r.ok, true);
  assert.equal(r.value.network, 'allowlist');
});

// ---- ① 沙箱 plan 实际下发的网络为 off ----
test('① win-host 校验接受 off/on，拒绝非法值', async () => {
  const { validateSandboxPlan } = await import(mod('electron/work/sandbox/win-host.mjs'));
  const base = {
    cwd: 'C:\\work',
    command: 'C:\\node.exe',
    args: [],
    readRoots: ['C:\\work'],
    writeRoots: ['C:\\work'],
    network: 'off',
  };
  assert.equal(validateSandboxPlan(base, { platform: 'win32' }).ok, true);
  assert.equal(
    validateSandboxPlan({ ...base, network: 'allowlist' }, { platform: 'win32' }).ok,
    true,
  );
  assert.equal(validateSandboxPlan({ ...base, network: 'bogus' }, { platform: 'win32' }).ok, false);
});

// ---- ① UI 模型提示 ----
test('① 工作模式 UI: allowlist 标注回落并给出 warning', async () => {
  const model = await import(mod('app/work-mode-model.cjs'));
  const api = model.default || model;
  const choice = api.projectConfigChoices({ network: 'allowlist' });
  assert.equal(choice.config.network, 'allowlist');
  assert.equal(choice.config.networkEffective, 'off');
  assert.ok(
    choice.warnings.some((w) => w.code === 'NETWORK_ALLOWLIST_FALLBACK'),
    '应包含回落警告',
  );
  const group = choice.groups.find((g) => g.key === 'network');
  const opt = group.options.find((o) => o.value === 'allowlist');
  assert.match(opt.label, /暂不支持/);
});

// ---- ② 依赖镜像 ----
const dm = await import(mod('electron/work/process/dependency-mirror.mjs'));

function makeSource() {
  const root = fs.mkdtempSync(join(os.tmpdir(), 'u7-src-'));
  fs.mkdirSync(join(root, 'bin'), { recursive: true });
  fs.mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '10.0.0' }));
  fs.writeFileSync(join(root, 'bin', 'npm-cli.js'), "console.log('npm');\n");
  for (let i = 0; i < 50; i += 1) {
    fs.writeFileSync(join(root, 'node_modules', 'x', `f${i}.js`), `module.exports=${i};\n`);
  }
  return root;
}

test('② mirrorTree: 建树并覆盖全部文件', () => {
  const src = makeSource();
  const dst = join(fs.mkdtempSync(join(os.tmpdir(), 'u7-dst-')), 'npm');
  const stats = dm.mirrorTree({ source: src, destination: dst, fs });
  assert.equal(stats.files, 52); // package.json + npm-cli.js + 50
  assert.equal(fs.existsSync(join(dst, 'bin', 'npm-cli.js')), true);
  assert.equal(
    fs.readFileSync(join(dst, 'node_modules', 'x', 'f49.js'), 'utf8'),
    'module.exports=49;\n',
  );
});

test('② ensure: 首次构建 + 二次复用（零复制）', () => {
  const src = makeSource();
  const target = join(fs.mkdtempSync(join(os.tmpdir(), 'u7-tgt-')), 'npm');
  const mirror = dm.createDependencyMirror({ fs, randomId: () => 'a1' });
  const first = mirror.ensure({ source: src, target, entry: 'bin/npm-cli.js' });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.reused, false);
  assert.equal(fs.existsSync(join(target, dm.MANIFEST_NAME)), true);
  const second = mirror.ensure({ source: src, target, entry: 'bin/npm-cli.js' });
  assert.equal(second.ok, true);
  assert.equal(second.reused, true, '未变化时必须复用');
});

test('② ensure: 源变化触发重建，不沿用陈旧镜像', () => {
  const src = makeSource();
  const target = join(fs.mkdtempSync(join(os.tmpdir(), 'u7-tgt-')), 'npm');
  const mirror = dm.createDependencyMirror({ fs, randomId: () => 'b2' });
  assert.equal(mirror.ensure({ source: src, target, entry: 'bin/npm-cli.js' }).reused, false);
  // 改动锚点文件（mtime + size 变化）
  fs.writeFileSync(join(src, 'package.json'), JSON.stringify({ version: '11.0.0-patched-longer' }));
  const again = mirror.ensure({ source: src, target, entry: 'bin/npm-cli.js' });
  assert.equal(again.ok, true, again.error);
  assert.equal(again.reused, false, '源指纹变化必须重建');
  const manifest = JSON.parse(fs.readFileSync(join(target, dm.MANIFEST_NAME), 'utf8'));
  assert.equal(manifest.fingerprint.anchors[0].size, fs.statSync(join(src, 'package.json')).size);
});

test('② ensure: 硬链接回退到字节复制（注入 linkSync 抛 EXDEV）', () => {
  const src = makeSource();
  const dst = join(fs.mkdtempSync(join(os.tmpdir(), 'u7-dst-')), 'npm');
  const fakeFs = Object.create(fs);
  let copies = 0;
  fakeFs.linkSync = () => {
    const e = new Error('cross-device');
    e.code = 'EXDEV';
    throw e;
  };
  fakeFs.copyFileSync = (...args) => {
    copies += 1;
    return fs.copyFileSync(...args);
  };
  const stats = dm.mirrorTree({ source: src, destination: dst, fs: fakeFs });
  assert.equal(stats.copied, 52);
  assert.equal(stats.linked, 0);
  assert.equal(copies, 52);
});

test('② ensure: 锚点缺失时指纹不可信，每次都重建（不缓存）', () => {
  const src = makeSource();
  fs.rmSync(join(src, 'bin', 'npm-cli.js'));
  const target = join(fs.mkdtempSync(join(os.tmpdir(), 'u7-tgt-')), 'npm');
  const mirror = dm.createDependencyMirror({ fs, randomId: () => 'c3' });
  assert.equal(mirror.fingerprint(src), null, '锚点缺失时指纹应为 null');
  const first = mirror.ensure({ source: src, target, entry: 'bin/npm-cli.js' });
  assert.equal(first.ok, true, '镜像本身仍会建立');
  assert.equal(first.fingerprint, null);
  const second = mirror.ensure({ source: src, target, entry: 'bin/npm-cli.js' });
  assert.equal(second.reused, false, '指纹不可信时不得复用缓存');
  // 上层 ensureNpmRuntime 会检查 cli 是否存在并返回 SANDBOX_NPM_UNAVAILABLE。
  assert.equal(fs.existsSync(join(target, 'bin', 'npm-cli.js')), false);
});
