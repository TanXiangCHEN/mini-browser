/**
 * R-02 · 升级 / 冷启动 / 项目群数据库迁移校验
 *
 * 做法：只读取本机真实 userData 里的 roundtable 存档（只读复制，绝不写回），
 * 在隔离临时目录里用**新安装包自带的 Electron**加载安装产物的 groups.mjs / hub.mjs，
 * 验证项目群清单、成员/消息、群数据库与令牌封存在新版本下可回读，
 * 关闭再重开（冷启动）结果一致。
 *
 * 源文件复制前后各算一次 sha256，证明真实用户数据未被本脚本修改。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const appDir =
  process.env.CHECK_INSTALL_APP_DIR || join(ROOT, 'release', 'win-unpacked', 'resources', 'app');
const electron =
  process.env.CHECK_INSTALL_ELECTRON ||
  join(ROOT, 'release', 'win-unpacked', 'omnibox-queryparser.exe');
const source =
  process.env.R02_USERDATA ||
  (process.env.APPDATA && join(process.env.APPDATA, 'omnibox-queryparser'));

function hashFile(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function snapshotHashes(dir) {
  const out = {};
  for (const name of ['roundtable-groups.json', 'roundtable.json', 'roundtable-hub.json']) {
    const file = join(dir, name);
    if (existsSync(file)) out[name] = hashFile(file);
  }
  for (const sub of ['rt-groups', 'vault']) {
    const root = join(dir, sub);
    if (!existsSync(root)) continue;
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) out[p.slice(dir.length + 1).replace(/\\/g, '/')] = hashFile(p);
      }
    };
    walk(root);
  }
  return out;
}

/** 安装版 Electron 子进程：加载新包模块，回读迁移后的项目群存档 */
const CHILD_SCRIPT = String.raw`
(async () => {
  const assert = (await import('node:assert/strict')).default;
  const fs = await import('node:fs');
  const path = await import('node:path');
  const APP = process.env.CID_APP_DIR;
  const UD = process.env.CID_USERDATA;
  const expected = JSON.parse(process.env.CID_EXPECTED);
  const url = (f) => 'file:///' + path.join(APP, 'electron', 'roundtable', f).replace(/\\/g, '/');
  const log = (m) => console.log('  ' + m);

  const { createRoundtableGroups } = await import(url('groups.mjs'));
  const { createRoundtableHub } = await import(url('hub.mjs'));
  const make = () => createRoundtableGroups({ userDataDir: () => UD, emit: () => {}, onLog: () => {} });

  // ① 冷启动读取（进程刚起，尚无内存状态）
  let rt = make();
  const s = rt.stateForUI();
  assert.equal(s.groups.length, expected.groups, '项目群数量应迁移');
  assert.equal(s.activeGroupId, expected.activeGroupId, '活动群应迁移');
  assert.ok(s.messages.length > 0, '历史消息应可回读');
  assert.ok(s.participants.length > 0, '嘉宾名单应可回读');
  assert.ok(fs.existsSync(path.join(UD, 'rt-groups', expected.activeGroupId)), '群数据库目录应存在');
  log('① 新包读回 ' + s.groups.length + ' 个项目群 / 活动群 ' + expected.activeGroupId +
      ' / 消息 ' + s.messages.length + ' 条 / 嘉宾 ' + s.participants.length + ' 位');

  const registryBefore = JSON.parse(fs.readFileSync(path.join(UD, 'roundtable-groups.json'), 'utf8'));
  rt.closeAll && rt.closeAll();
  log('② 模拟退出：关闭全部引擎与桥');

  // ③ 冷启动重开：注册表 / 成员 / 消息一致
  rt = make();
  const s2 = rt.stateForUI();
  assert.deepEqual(s2.groups, s.groups, '冷启动后群摘要应一致');
  assert.equal(s2.activeGroupId, s.activeGroupId);
  assert.equal(s2.messages.length, s.messages.length, '冷启动后消息数应一致');
  assert.equal(s2.participants.length, s.participants.length, '冷启动后嘉宾数应一致');
  const registryAfter = JSON.parse(fs.readFileSync(path.join(UD, 'roundtable-groups.json'), 'utf8'));
  assert.deepEqual(registryAfter, registryBefore, '冷启动后注册表应一致');
  log('③ 冷启动重开：摘要 / 消息 / 嘉宾 / 注册表均一致');

  // ④ 令牌仍走封存引用（不落明文），且按会话重签
  const net = await import('node:net');
  const freePort = () => new Promise((res, rej) => {
    const sock = net.createServer();
    sock.once('error', rej);
    sock.listen(0, '127.0.0.1', () => { const p = sock.address().port; sock.close(() => res(p)); });
  });
  const hub = createRoundtableHub({ engine: rt, userDataDir: () => UD, port: await freePort(), onLog: () => {} });
  const info = await hub.start();
  assert.ok(info.token && info.token.length >= 32, '应签出管理令牌');
  const hubFile = JSON.parse(fs.readFileSync(path.join(UD, 'roundtable-hub.json'), 'utf8'));
  assert.ok(String(hubFile.token).startsWith('vault:'), '连接文件令牌应为 vault 引用');
  await hub.stop();
  rt.closeAll && rt.closeAll();
  log('④ 升级后令牌按会话重签，连接文件仍为 vault 引用');
  console.log('PASS R-02 升级 / 冷启动 / 项目群数据库迁移校验');
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
`;

function main() {
  assert.ok(existsSync(appDir), '安装产物目录不存在：' + appDir);
  assert.ok(existsSync(electron), '安装版 Electron 不存在：' + electron);
  assert.ok(source && existsSync(source), '找不到本机 userData：' + source);
  const registryFile = join(source, 'roundtable-groups.json');
  assert.ok(existsSync(registryFile), '缺少项目群注册表：' + registryFile);
  const registry = JSON.parse(readFileSync(registryFile, 'utf8'));
  assert.ok(Array.isArray(registry.groups) && registry.groups.length, '注册表无项目群');

  const before = snapshotHashes(source);
  const UD = mkdtempSync(join(tmpdir(), 'r02-migration-'));
  try {
    // 手动递归复制：cpSync 在本机中文长路径 + WAL 存档上曾报 EIO，copyFileSync 更稳。
    const copyTree = (src, dst) => {
      mkdirSync(dst, { recursive: true });
      for (const e of readdirSync(src, { withFileTypes: true })) {
        const s = join(src, e.name);
        const d = join(dst, e.name);
        if (e.isDirectory()) copyTree(s, d);
        else if (e.isFile()) {
          try {
            copyFileSync(s, d);
          } catch (err) {
            if (err.code !== 'EBUSY' && err.code !== 'EPERM' && err.code !== 'EACCES') throw err;
            console.log('[r02:migration] 跳过占用中的文件：' + s + '（' + err.code + '）');
          }
        }
      }
    };
    for (const name of ['roundtable-groups.json', 'roundtable.json', 'roundtable-hub.json']) {
      const src = join(source, name);
      if (existsSync(src)) copyFileSync(src, join(UD, name));
    }
    for (const name of ['rt-groups', 'vault']) {
      const src = join(source, name);
      if (existsSync(src)) copyTree(src, join(UD, name));
    }
    console.log('[r02:migration] 真实 userData：' + source);
    console.log('[r02:migration] 隔离副本：' + UD);
    console.log('[r02:migration] 安装版运行时：' + electron);

    const child = join(UD, '_child.mjs');
    writeFileSync(child, CHILD_SCRIPT, 'utf8');
    const r = spawnSync(electron, [child], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        CID_APP_DIR: appDir,
        CID_USERDATA: UD,
        CID_EXPECTED: JSON.stringify({
          groups: registry.groups.length,
          activeGroupId: registry.activeGroupId,
        }),
      },
      encoding: 'utf8',
      timeout: 90000,
    });
    process.stdout.write(r.stdout || '');
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.status !== 0) throw new Error('安装版 Electron 子进程退出码 ' + r.status);
  } finally {
    try {
      rmSync(UD, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  const after = snapshotHashes(source);
  assert.deepEqual(after, before, '真实 userData 在校验过程中被改动（必须停下来人工检查）');
  console.log(
    '[r02:migration] 真实 userData 源文件哈希前后一致（' + Object.keys(before).length + ' 项）',
  );
  console.log('[r02:migration] 全部通过');
}

main();
