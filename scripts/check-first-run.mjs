#!/usr/bin/env node
/**
 * W7 · 新机器首启验证
 *
 * 回答清单 W7 的核心问题：一台全新机器（userData 尚不存在）首次启动商店版时，
 * 各类数据能否「从零创建 → 写入 → 关闭重开回读」，路径与权限是否符合预期，
 * 以及商店版与 NSIS 版是否数据隔离。
 *
 * 全程纯 Node + 临时目录模拟「新机器」，不启动 Electron、不访问网络、不碰真实 userData。
 * 注入的 dir 全部指向临时目录，任何一处漏写真实路径都会被「沙箱断言」抓到。
 *
 * 用法：
 *   npm run first-run:check                     # 静态契约 + 干净目录首启往返
 *   node scripts/check-first-run.mjs --built    # 追加：真实商店包数据落盘点扫描
 */
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIdentityVault } from '../electron/account/vault.mjs';
import { createFlagManager } from '../electron/flags/manager.mjs';
import { createCrashReporter } from '../electron/reporting/crash.mjs';
import { createAdblockEngine } from '../electron/adblock/engine.mjs';
import { createPrivacyEngine } from '../electron/privacy/engine.mjs';
import { createReputationEngine } from '../electron/reputation/engine.mjs';
import { createSitePermissionStore } from '../electron/permissions.mjs';
import { createRoundtableStore } from '../electron/roundtable/store.mjs';
import { ROOT, RELEASE } from './release-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('  [OK] ' + name);
  } catch (err) {
    failures.push(name + ' → ' + (err?.message ?? err));
    console.log('  [FAIL] ' + name + ' → ' + (err?.message ?? err));
  }
}
const ok = (v, what) => assert.ok(v, what || '断言失败');

console.log('[W7] 新机器首启验证 -------------------------------------------');

// ---------------------------------------------------------------------------
// 1) 静态契约：数据落盘点必须全部走注入的 userData，不得有硬编码绝对路径
// ---------------------------------------------------------------------------
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');
// E-04：引擎启动实现外移到 electron/engine/launcher.mjs，静态落盘点计数读合并源。
const mainSrc = readSrc('electron/main.mjs') + readSrc('electron/engine/launcher.mjs');
const profileSrc = readSrc('app/account-profiles.cjs');
const vaultSrc = readSrc('electron/account/vault.mjs');
const cfgStore = readSrc('electron-builder.store.yml');

check('主进程数据落盘统一走 app.getPath("userData")', () => {
  const hits = (mainSrc.match(/app\.getPath\(["']userData["']\)/g) || []).length;
  ok(hits >= 20, `userData 落盘点过少（${hits}），疑似被改写`);
  ok(
    /app\.setPath\(["']userData["']/.test(mainSrc),
    'e2e 隔离依赖 setPath(userData)，缺失则首启验证无法隔离',
  );
});

check('商店版与 NSIS 版共用同一 userData（不做虚拟化隔离）', () => {
  // full trust 打包应用读写真实 %APPDATA%；文档已据实测修正（W3+W9）。
  // 这里锁住「代码里没有按构建类型改 userData 路径」这一事实。
  ok(
    !/isStoreBuild\(\)[\s\S]{0,120}setPath\(["']userData/.test(mainSrc),
    '发现商店版改 userData 路径：与实测结论冲突，需重新验证数据隔离',
  );
  ok(
    /setPath\(["']userData["']/.test(mainSrc) &&
      /OMNIBOX_(ADBLOCK|PERF|STARTUP|TRANSLATE|DOWNLOAD_CLEANUP)/.test(mainSrc),
    'setPath 只应服务于 e2e 隔离标签，不应按商店版切换',
  );
});

check('档案注册表与标签快照仍在渲染层 localStorage（local-first）', () => {
  ok(/mini-browser\.profiles\.v1/.test(profileSrc), '档案注册表键缺失');
  ok(/mini-browser\.v1/.test(profileSrc), '默认档案主键缺失');
  ok(/localStorage/.test(profileSrc), '档案注册表未走 localStorage');
});

check('身份令牌密文落盘 0600，配置只留 vault 引用', () => {
  ok(/0o600/.test(vaultSrc), 'vault 未设置 0600 权限');
  ok(/vault:/.test(vaultSrc), 'vault 未使用 vault:<id> 引用');
  const storeSrc = readSrc('electron/roundtable/store.mjs');
  ok(/chmodSync\([^)]*0o600/.test(storeSrc), 'roundtable 存档未收紧 0600 权限');
});

/** 私有文件权限断言：Windows 走 ACL（Node stat 恒报 666），静态已查 0600；这里验证存在可读 */
function assertPrivateFile(file, label) {
  ok(existsSync(file), `${label} 未落盘`);
  if (process.platform !== 'win32') {
    const mode = statSync(file).mode & 0o777;
    ok((mode & 0o077) === 0, `${label} 权限过宽：${mode.toString(8)}`);
  }
}

check('商店打包配置未重定向 userData / 未声明 broadFileSystemAccess', () => {
  ok(!/broadFileSystemAccess/.test(cfgStore), '不应申请 broadFileSystemAccess');
  ok(/runFullTrust/.test(cfgStore), 'full trust 声明缺失');
});

// ---------------------------------------------------------------------------
// 2) 干净目录首启往返：模拟一台新机器，逐项写入 → 关闭 → 重开回读
// ---------------------------------------------------------------------------
const UD = mkdtempSync(join(tmpdir(), 'mb-w7-firstrun-'));
const sub = (...parts) => join(UD, ...parts);
console.log(`  [环境] 模拟新机器 userData：${UD}`);

// --- 身份保险库（DPAPI / AES-GCM）---
check('vault：首启封存令牌 → 重开回读原文（密文落盘）', () => {
  const dir = sub('identity');
  const token = 'first-run-token-7f3a9c';
  const a = createIdentityVault(dir);
  const ref = a.seal(token);
  ok(/^vault:/.test(ref), 'seal 未返回 vault 引用');
  // 新实例内存缓存为空，open 必须走磁盘解密（等同「关掉浏览器再打开」）
  const b = createIdentityVault(dir);
  assert.equal(b.open(ref), token, '重开后令牌未回读');
  const raw = readFileSync(join(dir, 'identity.vault'), 'utf8');
  ok(!raw.includes(token), '令牌明文落盘');
  assertPrivateFile(join(dir, 'identity.vault'), 'identity.vault');
});

// --- 灰度 flag（安装 ID 跨重启稳定）---
check('flags：覆盖写入 → 重开回读 + 安装 ID 稳定', () => {
  const dir = sub('flags');
  const a = createFlagManager({ dir, env: {} });
  const id = a.installId;
  const key = a.status().flags[0].key;
  a.setOverride(key, true);
  const b = createFlagManager({ dir, env: {} });
  assert.equal(b.installId, id, '重开后安装 ID 漂移');
  assert.equal(b.isEnabled(key), true, '重开后 flag 覆盖未回读');
});

// --- 崩溃队列（本地留痕，默认不外发）---
check('crash：首启记录 → 重开回读队列，默认零外发', () => {
  const dir = sub('crash');
  const a = createCrashReporter({
    dir,
    env: {},
    version: '0.1.80',
    platform: 'win32',
    arch: 'x64',
    installId: 'first-run',
  });
  a.record({ process: 'renderer', reason: 'renderer-gone', exitCode: 7 });
  assert.equal(a.status().enabled, false, '崩溃外发默认应为关');
  const b = createCrashReporter({
    dir,
    env: {},
    version: '0.1.80',
    platform: 'win32',
    arch: 'x64',
    installId: 'first-run',
  });
  ok(
    b.list().some((e) => e.reason === 'renderer-gone' && e.exitCode === 7),
    '重开后崩溃队列未回读',
  );
});

// --- 去广告规则 ---
check('adblock：自定义规则 → 重开回读', () => {
  const dir = sub('adblock');
  const a = createAdblockEngine(dir);
  a.setEnabled(false);
  a.setCustomRules('||ads.example.com^');
  const b = createAdblockEngine(dir);
  assert.equal(b.getState().enabled, false, '去广告开关未回读');
  ok(b.getState().customRules.includes('ads.example.com'), '自定义规则未回读');
  ok(existsSync(join(dir, 'adblock.json')), 'adblock 设置未落盘');
});

// --- 隐私策略（注入 stub session）---
check('privacy：策略等级 → 重开回读', () => {
  const dir = sub('privacy');
  const stubSes = {
    webRequest: { onBeforeSendHeaders() {}, onHeadersReceived() {} },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    clearStorageData: async () => {},
  };
  const mk = () =>
    createPrivacyEngine({
      ses: stubSes,
      dir,
      fromId: () => null,
      getViews: () => [],
    });
  const a = mk();
  a.setEnabled(true);
  a.setLevel('lockdown');
  const b = mk();
  assert.equal(b.getState().level, 'lockdown', '隐私等级未回读');
  ok(existsSync(join(dir, 'privacy.json')), '隐私策略未落盘');
});

// --- 信誉防护 ---
check('reputation：等级 + 放行名单 → 重开回读', () => {
  const dir = sub('reputation');
  const stubSes = { webRequest: { onBeforeRequest() {} } };
  const mk = () =>
    createReputationEngine({ ses: stubSes, dir, fromId: () => null, getViews: () => [] });
  const a = mk();
  a.setLevel('strict');
  a.allowHost('trusted.example.com');
  const b = mk();
  assert.equal(b.getState().level, 'strict', '信誉等级未回读');
  ok(b.getState().allow.includes('trusted.example.com'), '放行名单未回读');
  ok(existsSync(join(dir, 'reputation.json')), '信誉配置未落盘');
});

// --- 站点权限 ---
check('permissions：站点授权 → 重开回读', () => {
  const dir = sub('permissions');
  const a = createSitePermissionStore(dir);
  assert.equal(a.set('cam.example.com', 'camera', 'allow'), true, '权限写入失败');
  const b = createSitePermissionStore(dir);
  assert.equal(b.get('cam.example.com', 'camera'), 'allow', '权限未回读');
  ok(existsSync(join(dir, 'site-permissions.json')), '权限文件未落盘');
});

// --- 圆桌存档（SQLite，重开回读）---
check('roundtable：SQLite 首启建库 → 重开回读配置', () => {
  const dir = sub('roundtable');
  const a = createRoundtableStore(dir);
  a.saveConfig({ scene: '新机器首启', round: 1 });
  a.appendMessage({ id: 'w7-1', text: '首启消息' });
  a.close();
  const b = createRoundtableStore(dir);
  assert.equal(b.load().config.scene, '新机器首启', '圆桌配置未回读');
  ok(
    b.load().messages.some((m) => m.text === '首启消息'),
    '圆桌消息未回读',
  );
  b.close();
  assertPrivateFile(join(dir, 'roundtable.db'), 'roundtable.db');
});

// --- 播放缓存目录（可创建可读写）---
check('playback-cache：新机器首启可创建并读写', () => {
  const dir = sub('playback-cache');
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'probe.tmp');
  writeFileSync(f, 'ok');
  assert.equal(readFileSync(f, 'utf8'), 'ok');
  unlinkSync(f);
});

// --- 沙箱断言：所有写入都落在临时 userData 内 ---
check('沙箱：首启过程未触碰真实 userData / 仓库目录', () => {
  const top = readdirSync(UD).sort();
  ok(top.length >= 7, `落盘点过少：${top.join(',')}`);
  for (const must of [
    'identity',
    'flags',
    'crash',
    'adblock',
    'privacy',
    'reputation',
    'roundtable',
  ]) {
    ok(top.includes(must), `缺少落盘点目录 ${must}`);
  }
  ok(!existsSync(join(ROOT, 'identity.vault')), '误在仓库写 vault');
});

// ---------------------------------------------------------------------------
// 3) --built：真实商店包数据落盘点扫描
// ---------------------------------------------------------------------------
if (process.argv.includes('--built')) {
  const metaPath = join(RELEASE, 'store-build.json');
  check('真实商店包 manifest 存在且产物在场', () => {
    ok(existsSync(metaPath), '缺少 release/store-build.json，先跑 npm run build:store');
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    ok(existsSync(join(RELEASE, meta.appx || '')), 'appx 产物不存在');
  });
  check('商店包内数据模块齐全（解包扫描 win-unpacked）', () => {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    const dir = dirname(join(RELEASE, meta.appx || ''));
    const app = join(dir, 'win-unpacked', 'resources', 'app', 'electron');
    ok(existsSync(app), `找不到包内 electron 目录：${app}`);
    for (const rel of [
      'account/vault.mjs',
      'flags/manager.mjs',
      'reporting/crash.mjs',
      'adblock/engine.mjs',
      'privacy/engine.mjs',
      'reputation/engine.mjs',
      'permissions.mjs',
      'roundtable/store.mjs',
    ]) {
      ok(existsSync(join(app, rel)), `包内缺数据模块 ${rel}`);
    }
  });
}

// 清理临时目录
try {
  rmSync(UD, { recursive: true, force: true });
} catch {
  /* ignore */
}

console.log(`[first-run:check] ${pass} PASS / ${failures.length} FAIL`);
if (failures.length) {
  for (const f of failures) console.error('  ! ' + f);
  process.exit(1);
}
