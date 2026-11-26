/**
 * P4-04 · 安装包内运行依赖与首启/重开回读验收
 *
 * 目标：在「无 node_modules 的安装产物」环境里，用安装版自带的 Electron 运行时
 * （ELECTRON_RUN_AS_NODE=1，node:sqlite 来自 Electron 内置）加载项目群模块，
 * 走一遍 首启（建群→加嘉宾→用户发言→写消息→启桥）→ 关闭 → 重开回读，
 * 核对存档与令牌封存一致，确认无运行期缺模块。
 *
 * 用法（由 node scripts/check-installed-package.mjs 调用，内部用安装版 Electron 跑子进程）：
 *   CHECK_INSTALL_APP_DIR=<安装产物 resources/app 目录>
 *   CHECK_INSTALL_ELECTRON=<安装版 exe 路径>
 * 输出 PASS/FAIL 与逐项证据。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireArtifacts } from './installed-guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

/** 在主进程（系统 node）里准备安装目录与 electron 路径参数 */
function locate() {
  const appDir =
    process.env.CHECK_INSTALL_APP_DIR || join(ROOT, 'release', 'win-unpacked', 'resources', 'app');
  const electron =
    process.env.CHECK_INSTALL_ELECTRON ||
    join(ROOT, 'release', 'win-unpacked', 'omnibox-queryparser.exe');
  return { appDir, electron };
}

/** 子进程内部：在安装版 Electron（RUN_AS_NODE）里执行，动态 import 安装产物的模块 */
const CHILD_SCRIPT = String.raw`
(async () => {
  const assert = (await import('node:assert/strict')).default;
  const fs = await import('node:fs');
  const path = await import('node:path');
  const APP = process.env.CIP_APP_DIR;
  const UD = process.env.CIP_USERDATA;
  const log = (m) => console.log('  ' + m);

  // ① 主进程零 node_modules；引擎自带 engine/node_modules 是合法例外
  //    （build-engine.mjs 预编译产物，原生模块 N-API 已在 Electron 下实测可用）
  const nodeMods = [];
  const walk = (d, inEngine) => { for (const e of fs.readdirSync(d, {withFileTypes:true})) {
    const childInEngine = inEngine || e.name === 'engine';
    if (e.isDirectory() && e.name === 'node_modules') {
      if (!childInEngine) nodeMods.push(path.join(d,e.name));
    } else if (e.isDirectory() && e.name !== '.git') walk(path.join(d,e.name), childInEngine);
  }};
  walk(APP, false);
  assert.equal(nodeMods.length, 0, '主进程目录不应含 node_modules（engine/ 除外）');
  const rtFiles = fs.readdirSync(path.join(APP,'electron','roundtable')).filter(f=>f.endsWith('.mjs'));
  for (const need of ['groups.mjs','hub.mjs','engine.mjs','store.mjs','sqlite.mjs','secrets.mjs']) {
    assert.ok(rtFiles.includes(need), '缺模块: ' + need);
  }
  log('① 主进程零 node_modules（引擎自带依赖除外）· roundtable ' + rtFiles.length + ' 个模块齐全');

  // ② 后端必须是 Electron 内置 node:sqlite（无 better-sqlite3 兜底）
  const { openDatabase } = await import('file:///' + path.join(APP,'electron','roundtable','sqlite.mjs').replace(/\\\\/g,'/'));
  const probeDb = openDatabase(path.join(UD,'_probe.db'));
  assert.equal(probeDb.kind, 'node:sqlite', '安装版应走 node:sqlite，实际=' + probeDb.kind);
  probeDb.close();
  log('② SQLite 后端 = node:sqlite（Electron 内置，无原生模块兜底）');

  // ③ 动态 import 安装产物的模块（等价安装版主进程加载路径）
  const groupsUrl = 'file:///' + path.join(APP,'electron','roundtable','groups.mjs').replace(/\\\\/g,'/');
  const hubUrl = 'file:///' + path.join(APP,'electron','roundtable','hub.mjs').replace(/\\\\/g,'/');
  const { createRoundtableGroups } = await import(groupsUrl);
  const { createRoundtableHub } = await import(hubUrl);

  const make = () => createRoundtableGroups({ userDataDir: () => UD, emit: () => {}, onLog: () => {} });
  const net = await import('node:net');
  const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error',rej); s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p));}); });

  // ---- 首启：建群 / 加嘉宾 / 用户发言 / 启桥 ----
  let rt = make();
  const g0 = rt.groupList ? rt.groupList() : rt.stateForUI();
  const added = rt.addParticipant({ name: '安装版嘉宾', role: '工程师', adapter: 'none', endpoint: '', model: '' });
  assert.ok(added && (added.participant || added.id || added.ok !== false), '加嘉宾应成功');
  const guest = added.participant || added;
  rt.userSay({ text: 'P4-04 首启写入的消息' });
  const port = await freePort();
  let hub = createRoundtableHub({ engine: rt, userDataDir: () => UD, port, onLog: () => {} });
  const info1 = await hub.start();
  assert.ok(info1.token && info1.token.length >= 32, '应签出管理令牌');
  const hubFile = path.join(UD, 'roundtable-hub.json');
  assert.ok(fs.existsSync(hubFile), '应写出连接信息文件');
  const infoJson = JSON.parse(fs.readFileSync(hubFile,'utf8'));
  assert.ok(String(infoJson.token).startsWith('vault:'), '连接文件令牌应为 vault 引用而非明文');
  const before = rt.stateForUI();
  const beforeMsgs = before.messages.map(m => m.text);
  assert.ok(beforeMsgs.includes('P4-04 首启写入的消息'), '首启消息应落库');
  assert.ok(before.participants.some(p => p.name === '安装版嘉宾'), '嘉宾应落库');
  const guestToken = guest.joinToken || guest.token || '';
  log('③ 首启：嘉宾/消息落库，管理令牌 ' + info1.token.length + ' 位，连接文件为 vault 引用');

  const groupsBefore = JSON.parse(fs.readFileSync(path.join(UD,'roundtable-groups.json'),'utf8'));
  await hub.stop();
  rt.closeAll && rt.closeAll();
  log('④ 已关闭桥与引擎（模拟退出）');

  // ---- 重开：重新创建实例，回读存档 ----
  rt = make();
  const after = rt.stateForUI();
  const afterMsgs = after.messages.map(m => m.text);
  assert.ok(afterMsgs.includes('P4-04 首启写入的消息'), '重开后消息应可回读');
  assert.ok(after.participants.some(p => p.name === '安装版嘉宾'), '重开后嘉宾应可回读');
  const groupsAfter = JSON.parse(fs.readFileSync(path.join(UD,'roundtable-groups.json'),'utf8'));
  assert.deepEqual(groupsAfter, groupsBefore, '重开后项目群注册表应与关闭前一致');
  hub = createRoundtableHub({ engine: rt, userDataDir: () => UD, port: await freePort(), onLog: () => {} });
  const info2 = await hub.start();
  assert.ok(info2.token && info2.token.length >= 32, '重开后应重新签出令牌');
  assert.notEqual(info2.token, info1.token, '令牌应每轮会话重新随机（不复用旧值）');
  const infoJson2 = JSON.parse(fs.readFileSync(hubFile,'utf8'));
  assert.ok(String(infoJson2.token).startsWith('vault:'), '重开后连接文件令牌仍为 vault 引用');
  await hub.stop();
  rt.closeAll && rt.closeAll();
  log('⑤ 重开：成员/消息/注册表达到回读一致，令牌按会话重签且仍封存');
  console.log('PASS 安装包内运行依赖与首启/重开回读');
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
`;

function main() {
  const { appDir, electron } = locate();
  // 缺产物 → SKIP（退出码 78），不是 FAIL：干净 clone / CI 上本来就没有打包产物。
  // 设 CHECK_INSTALL_REQUIRE=1 可强制要求产物在场（发版档用）。
  requireArtifacts('installed:check', [
    [appDir, '安装产物目录'],
    [electron, '安装版 Electron'],
  ]);
  console.log('[installed:check] 安装产物目录：' + appDir);
  console.log('[installed:check] 安装版运行时：' + electron);
  assert.ok(existsSync(appDir), '安装产物目录不存在：' + appDir);
  assert.ok(existsSync(electron), '安装版 Electron 不存在：' + electron);
  const UD = mkdtempSync(join(tmpdir(), 'p404-installed-ud-'));
  const childFile = join(UD, '_child.mjs');
  writeFileSync(childFile, CHILD_SCRIPT, 'utf8');
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    CIP_APP_DIR: appDir,
    CIP_USERDATA: UD,
    OMNIBOX_RT_USERDATA: UD,
  };
  const r = spawnSync(electron, [childFile], { env, encoding: 'utf8', timeout: 60000 });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr);
  try {
    rmSync(UD, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  if (r.status !== 0) {
    console.error('[installed:check] 子进程退出码 ' + r.status);
    process.exit(1);
  }
  console.log('[installed:check] 全部通过');
}

main();
