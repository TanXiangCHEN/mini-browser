/**
 * P4-01/02/03 验收复核专项脚本（2026-11-24）
 *
 * 定位：验收口径比 check-roundtable.mjs 的 P4 组更细。本脚本只复核那些
 * 「源码具备但现有测试没有明确行为断言」的点，不重复已有门禁：
 *   P4-01  双实例隔离 / MB_RT_URL 明配不改 / 换令牌 401 不猜测新令牌
 *   P4-02  envAllowlist 只在 CLI 卡 / 保存后重开仍在 / 哨兵值不写日志或返回
 *
 * 用法：node scripts/check-p4-review.mjs
 * 不依赖 Electron，不打包、不安装、不改用户数据。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { createRoundtable } from '../electron/roundtable/engine.mjs';
import { createRoundtableHub } from '../electron/roundtable/hub.mjs';
import { invokeAdapter } from '../electron/roundtable/adapters.mjs';
import { readUiSource } from './ui-source.mjs';

const ROOT = join(process.cwd());

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function makeEngine(dir) {
  return createRoundtable({
    userDataDir: () => dir,
    root: ROOT,
    emit: () => {},
    onLog: () => {},
    waitTimeoutMs: 1200,
  });
}

async function waitUntil(fn, label, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error('等待超时：' + label);
}

async function review() {
  const dirs = [];
  const cleanups = [];
  const tmp = (tag) => {
    const d = mkdtempSync(join(tmpdir(), tag));
    dirs.push(d);
    return d;
  };
  try {
    const { discoverUrl, readHubInfo } = await import('../electron/roundtable/discovery.mjs');

    // ---------- P4-01 ① 双实例不误连 ----------
    const dirA = tmp('rt-p4rev-a-');
    const dirB = tmp('rt-p4rev-b-');
    const rtA = makeEngine(dirA);
    const rtB = makeEngine(dirB);
    cleanups.push(
      () => rtA.close(),
      () => rtB.close(),
    );
    const hubA = createRoundtableHub({ engine: rtA, userDataDir: () => dirA, onLog: () => {} });
    const hubB = createRoundtableHub({ engine: rtB, userDataDir: () => dirB, onLog: () => {} });
    cleanups.push(
      () => hubA.stop(),
      () => hubB.stop(),
    );
    const a = await hubA.start();
    const b = await hubB.start();
    assert.notEqual(a.baseUrl, b.baseUrl, '两个实例不应拿到同一地址');
    const urlA = discoverUrl({ OMNIBOX_RT_USERDATA: dirA });
    const urlB = discoverUrl({ OMNIBOX_RT_USERDATA: dirB });
    assert.equal(urlA, a.baseUrl, '实例 A 应发现自己的地址');
    assert.equal(urlB, b.baseUrl, '实例 B 应发现自己的地址');
    assert.equal(readHubInfo({ OMNIBOX_RT_USERDATA: dirA }).file, hubA.infoPath());
    assert.equal(readHubInfo({ OMNIBOX_RT_USERDATA: dirB }).file, hubB.infoPath());
    console.log('  ✓ P4-01 双实例隔离：' + urlA + ' / ' + urlB + ' 各自独立发现');

    // ---------- P4-01 ② 换令牌后 401 不猜测新令牌 ----------
    const oldToken = a.tokens.speaker;
    await hubA.stop();
    const a2 = await hubA.start(); // 重新开启 → 换签发令牌
    assert.notEqual(a2.tokens.speaker, oldToken, '重新开启应签发新令牌');
    const resOld = await fetch(a2.baseUrl + '/state', {
      headers: { 'X-MB-Roundtable-Token': oldToken },
    });
    assert.equal(resOld.status, 401, '旧令牌必须被拒绝');
    const bodyOld = await resOld.text();
    assert.ok(!bodyOld.includes(a2.token), '401 响应不得泄露新管理令牌');
    assert.ok(!bodyOld.includes(a2.tokens.speaker), '401 响应不得泄露新发言令牌');
    assert.match(bodyOld, /令牌/, '401 应有清楚的中文提示');
    console.log('  ✓ P4-01 换令牌：旧令牌 401，响应不含新令牌，提示清楚');

    // ---------- P4-01 ③ MB_RT_URL 明配时不擅自改连 ----------
    const mcpSrc = readFileSync(join(ROOT, 'electron', 'roundtable', 'mcp-server.mjs'), 'utf8');
    assert.match(mcpSrc, /const ENV_URL = String\(process\.env\.MB_RT_URL/, '应读取显式 URL');
    assert.match(mcpSrc, /if \(ENV_URL\) return false;/, 'relocate 遇到显式 URL 必须不改连');
    // 行为验证：显式 URL 指向死端口，连接文件指向活端口，MCP 应如实报失败而非偷偷改连
    const deadPort = await freePort();
    const child = spawn(
      process.execPath,
      [join(ROOT, 'electron', 'roundtable', 'mcp-server.mjs')],
      {
        env: {
          ...process.env,
          OMNIBOX_RT_USERDATA: dirA,
          MB_RT_URL: 'http://127.0.0.1:' + deadPort,
          MB_RT_TOKEN: a2.tokens.speaker,
          MB_RT_ADMIN_TOKEN: a2.token,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    cleanups.push(() => child.kill());
    let out = '';
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
    );
    await waitUntil(() => out.includes('"id":1'), 'MCP 握手');
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'roundtable_groups', arguments: {} },
      }) + '\n',
    );
    await waitUntil(() => out.includes('"id":2'), 'MCP 明配 URL 调用', 10000);
    const callLine = out.split('\n').find((l) => l.includes('"id":2'));
    assert.ok(
      callLine && callLine.includes('isError'),
      '显式 URL 连不上时应报错，不得自动改连活端口',
    );
    console.log('  ✓ P4-01 MB_RT_URL 明配：死地址如实报错，不改连');

    // ---------- P4-02 ① envAllowlist 只在 CLI 卡 ----------
    const ui = readUiSource(ROOT);
    const cliStart = ui.indexOf("a === 'cli'");
    const joinStart = ui.indexOf("a === 'join'", cliStart);
    const cliBlock = ui.slice(cliStart, joinStart > cliStart ? joinStart : cliStart + 1500);
    assert.match(cliBlock, /data-field="envAllowlist"/, 'CLI 卡应含 envAllowlist 输入框');
    const beforeCli = ui.slice(0, cliStart);
    assert.doesNotMatch(
      beforeCli,
      /data-field="envAllowlist"/,
      '非 CLI 卡不应出现 envAllowlist 输入框',
    );
    console.log('  ✓ P4-02 envAllowlist 只出现在 CLI 嘉宾卡');

    // ---------- P4-02 ② 保存后重开仍在 ----------
    const dirC = tmp('rt-p4rev-c-');
    const key = 'MB_RT_REVIEW_SENTINEL';
    const rtC = makeEngine(dirC);
    rtC.setConfig({
      participants: [
        {
          name: '哨兵嘉宾',
          adapter: 'cli',
          command: process.execPath,
          args: ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env).sort()))'],
          envAllowlist: [key],
        },
      ],
    });
    rtC.close();
    const rtC2 = makeEngine(dirC);
    cleanups.push(() => rtC2.close());
    const restored = rtC2.stateForUI().participants[0].envAllowlist;
    assert.deepEqual(restored, [key], 'envAllowlist 保存后重开应仍在');
    console.log('  ✓ P4-02 变量名保存后重开仍在：' + restored.join(','));

    // ---------- P4-02 ③ 哨兵值不写日志、不回显 ----------
    const secret = 'SHOULD_NOT_APPEAR_9f3a';
    const prev = process.env[key];
    process.env[key] = secret;
    const logs = [];
    const rtD = makeEngine(tmp('rt-p4rev-d-'));
    cleanups.push(() => rtD.close());
    const seen = await invokeAdapter(
      {
        adapter: 'cli',
        command: process.execPath,
        args: ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env).sort()))'],
        envAllowlist: [key],
      },
      'prompt',
      { fetch, root: tmp('rt-p4rev-e-'), turn: 0, onLog: (m) => logs.push(String(m)) },
    );
    assert.ok(seen.includes(key), '哨兵变量名应可见');
    assert.ok(!seen.includes(secret), '哨兵变量值不得回显到模型');
    const allLogs = logs.join('\n');
    assert.ok(!allLogs.includes(secret), '哨兵变量值不得写进日志');
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
    console.log('  ✓ P4-02 哨兵：变量名可见 / 变量值不回显、不写日志');

    console.log(
      '[p4:review] 全部通过 — 双实例隔离 / MB_RT_URL 明配 / 换令牌401 / CLI卡限定 / 重开持久化 / 哨兵脱敏',
    );
  } finally {
    for (const fn of cleanups.reverse()) {
      try {
        await fn();
      } catch {}
    }
    for (const d of dirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }
}

review().catch((err) => {
  console.error('[p4:review] 失败：' + (err?.stack || err));
  process.exitCode = 1;
});
