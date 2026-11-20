/**
 * 多 AI 圆桌自检：不依赖 Electron，直接起内核 + 回环桥跑真流程。
 * 用法：node scripts/check-roundtable.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createRoundtable } from '../electron/roundtable/engine.mjs';
import { createRoundtableGroups } from '../electron/roundtable/groups.mjs';
import { createRoundtableHub } from '../electron/roundtable/hub.mjs';

const ROOT = join(process.cwd());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, label, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(20);
  }
  throw new Error('等待超时：' + label);
}

function makeEngine(dir, extra = {}) {
  return createRoundtable({
    userDataDir: () => dir,
    root: ROOT,
    emit: () => {},
    onLog: () => {},
    waitTimeoutMs: 1200,
    ...extra,
  });
}

async function testMockRound() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-mock-'));
  try {
    const rt = makeEngine(dir);
    rt.setConfig({
      topic: '本地多 AI 如何协作',
      rounds: 2,
      participants: [
        { name: '规划者', role: '拆任务', adapter: 'mock' },
        { name: '质疑者', role: '找漏洞', adapter: 'mock', hint: '先反问再下结论' },
        { name: '执行者', role: '给方案', adapter: 'mock' },
      ],
    });
    assert.equal(rt.start().ok, true);
    await waitUntil(() => !rt.isRunning(), 'mock 圆桌结束');
    const s = rt.stateForUI();
    const reports = s.messages.filter((m) => m.kind === 'report');
    const errors = s.messages.filter((m) => m.kind === 'error');
    assert.equal(reports.length, 6, '三轮嘉宾应各汇报一次');
    assert.equal(errors.length, 0, 'mock 不应有错误');
    assert.ok(
      reports.every((m) => m.project && m.content),
      '每条汇报都应有项目与内容',
    );
    assert.ok(
      s.messages.some((m) => m.text.includes('第 1 轮结束')),
      '主持人应串场',
    );
    assert.ok(
      s.messages.some((m) => m.text.includes('群汇报结束')),
      '主持人应总结',
    );
    console.log('  ✓ mock 两轮六次工作汇报 + 项目/内容结构 + 主持人串场/总结');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testManualBridge() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-manual-'));
  try {
    const rt = makeEngine(dir);
    rt.setConfig({
      topic: '人工中转测试',
      rounds: 1,
      participants: [
        { name: '人工嘉宾', adapter: 'manual' },
        { name: '桥接嘉宾', adapter: 'join' },
      ],
    });
    const joined = rt.addParticipant({ name: '临时嘉宾', adapter: 'join' });
    assert.ok(joined.token, 'join 嘉宾应拿到令牌');
    rt.start();
    await waitUntil(() => rt.stateForUI().host.waitingFor, '等待人工嘉宾');
    const people = rt.stateForUI().participants;
    const manual = people.find((p) => p.name === '人工嘉宾');
    const bridge = people.find((p) => p.name === '桥接嘉宾');
    assert.equal(rt.answer('不存在的嘉宾', 'x').ok, false);
    assert.equal(rt.answerByToken('bad-token', 'x').ok, false);
    assert.equal(rt.answer(manual.id, '人工回复').ok, true);
    await waitUntil(() => rt.stateForUI().host.waitingFor === bridge.id, '等待桥接嘉宾');
    assert.equal(
      rt.answerByToken(joined.token, '串用令牌').ok === false,
      true,
      '不能用别人的令牌发言',
    );
    // join 令牌只在可信接口/存档里出现，自检从存档取（UI 状态永远拿不到）
    const { readFileSync } = await import('node:fs');
    const saved = JSON.parse(readFileSync(join(dir, 'roundtable.json'), 'utf8'));
    const bridgeToken = saved.config.participants.find((p) => p.id === bridge.id).joinToken;
    assert.equal(rt.answerByToken(bridgeToken, '桥接回复').ok, true);
    await waitUntil(
      () => rt.stateForUI().host.waitingFor === joined.participantId,
      '等待第三位嘉宾',
    );
    assert.equal(rt.answerByToken(joined.token, '临时回复').ok, true);
    await waitUntil(() => !rt.isRunning(), '人工圆桌结束');
    const texts = rt.stateForUI().messages.map((m) => m.text);
    assert.ok(texts.includes('人工回复'));
    assert.ok(texts.includes('桥接回复'));
    console.log('  ✓ 人工中转 + join 令牌发言 + 令牌隔离');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testRedactionAndValidation() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-safe-'));
  try {
    const rt = makeEngine(dir);
    rt.setConfig({
      participants: [
        {
          name: '本地模型',
          adapter: 'openai-http',
          endpoint: 'http://127.0.0.1:1234/v1',
          model: 'qwen',
          apiKey: 'SECRET_KEY_123',
        },
      ],
    });
    rt.addParticipant({ name: '远端嘉宾', adapter: 'join' });
    const s = rt.stateForUI();
    const dump = JSON.stringify(s);
    assert.ok(!dump.includes('SECRET_KEY_123'), 'API Key 不得进入 UI 状态');
    assert.ok(!dump.includes('joinToken'), '嘉宾令牌不得进入 UI 状态');
    assert.equal(s.participants[0].hasKey, true);
    assert.throws(
      () =>
        rt.setConfig({
          participants: [
            { name: '越界', adapter: 'openai-http', endpoint: 'https://api.openai.com/v1' },
          ],
        }),
      /回环地址/,
    );
    console.log('  ✓ 密钥/令牌脱敏 + 远端端点拦截');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testMultiProjectGroups() {
  // 旧单群存档必须先迁移成一个默认群，不能丢历史消息与令牌
  const legacyDir = mkdtempSync(join(tmpdir(), 'rt-legacy-'));
  try {
    writeFileSync(
      join(legacyDir, 'roundtable.json'),
      JSON.stringify({
        version: 1,
        config: {
          topic: '历史话题',
          rounds: 2,
          participants: [{ id: 'old-1', name: '老嘉宾', role: '历史职务', adapter: 'mock' }],
        },
        messages: [{ id: 'old-msg', text: '历史消息', kind: 'agent', at: 1 }],
        stats: {},
      }),
    );
    const legacy = createRoundtableGroups({
      userDataDir: () => legacyDir,
      emit: () => {},
      onLog: () => {},
    });
    const ls = legacy.stateForUI();
    assert.equal(ls.groups.length, 1, '旧存档应迁移成 1 个默认群');
    assert.equal(ls.groupName, '默认项目群');
    assert.ok(
      ls.messages.some((m) => m.text === '历史消息'),
      '历史消息不能丢',
    );
    assert.equal(ls.participants[0].role, '历史职务');
  } finally {
    rmSync(legacyDir, { recursive: true, force: true });
  }

  const dir = mkdtempSync(join(tmpdir(), 'rt-groups-'));
  try {
    const mgr = createRoundtableGroups({
      userDataDir: () => dir,
      emit: () => {},
      onLog: () => {},
      waitTimeoutMs: 800,
    });
    const a = mgr.createGroup({ name: '论文协作群', topic: '论文主题' });
    const b = mgr.createGroup({ name: '安装包回归群', topic: '打包主题' });
    assert.ok(a.ok && b.ok && a.groupId !== b.groupId);

    const jia = mgr.addParticipant({
      group: a.groupId,
      name: '甲Agent',
      role: '开发',
      adapter: 'join',
    });
    mgr.addParticipant({ group: b.groupId, name: '乙Agent', role: '测试', adapter: 'join' });
    assert.ok(jia.token, '入群应拿到独立令牌');
    mgr.reportWork({
      group: a.groupId,
      name: '外部A',
      project: 'A项目',
      content: 'A 群完成的工作',
    });
    mgr.userSay({ group: b.groupId, text: 'B 群消息' });

    const sa = mgr.resolveGroup(a.groupId).stateForUI();
    const sb = mgr.resolveGroup(b.groupId).stateForUI();
    assert.deepEqual(
      sa.participants.map((p) => p.name),
      ['甲Agent'],
    );
    assert.deepEqual(
      sb.participants.map((p) => p.name),
      ['乙Agent'],
    );
    assert.ok(
      sa.messages.some((m) => m.project === 'A项目'),
      'A 群应有自己的汇报',
    );
    assert.ok(!sa.messages.some((m) => m.text === 'B 群消息'), 'A 群不应看到 B 群消息');
    assert.ok(
      sb.messages.some((m) => m.text === 'B 群消息'),
      'B 群应有自己的消息',
    );
    assert.ok(!sb.messages.some((m) => m.project === 'A项目'), 'B 群不应看到 A 群汇报');

    // 群名片：Agent 用 join 令牌改自己的名称与职务
    const prof = mgr.updateParticipantByToken({
      group: a.groupId,
      token: jia.token,
      name: '甲改',
      role: '主程',
    });
    assert.equal(prof.ok, true);
    assert.equal(mgr.resolveGroup(a.groupId).stateForUI().participants[0].role, '主程');
    assert.equal(
      mgr.updateParticipantByToken({ group: a.groupId, token: 'bad', role: '冒名' }).ok,
      false,
    );

    mgr.switchGroup(b.groupId);
    assert.equal(mgr.stateForUI().activeGroupId, b.groupId, '切换后当前群应变化');
    mgr.renameGroup({ groupId: a.groupId, name: '论文协作群（终稿）' });
    assert.ok(mgr.groupList().groups.some((g) => g.name === '论文协作群（终稿）'));
    mgr.removeGroup({ groupId: b.groupId });
    assert.equal(mgr.groupList().groups.length, 2, '删掉 B 群后只剩默认群与 A 群');
    console.log('  ✓ 多项目群隔离 / 旧存档迁移 / 入群名片编辑 / 切换·改名·删除');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testHubAndMcp() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-hub-'));
  let hub;
  try {
    const rt = makeEngine(dir);
    hub = createRoundtableHub({ engine: rt, userDataDir: () => dir, port: 17869, onLog: () => {} });
    const info = await hub.start();
    assert.ok(info.token && info.baseUrl.includes('127.0.0.1'));
    const headers = { 'X-MB-Roundtable-Token': info.token, 'Content-Type': 'application/json' };

    const health = await fetch(info.baseUrl + '/health');
    assert.equal(health.status, 200);
    const denied = await fetch(info.baseUrl + '/state');
    assert.equal(denied.status, 401, '无令牌必须被拒绝');
    const state = await (await fetch(info.baseUrl + '/state', { headers })).json();
    assert.equal(state.version, 1);

    const noRole = await fetch(info.baseUrl + '/join', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '没有职务的Agent' }),
    });
    assert.equal(noRole.status, 400, '入群缺职务必须被拒绝');
    const groupList = await (await fetch(info.baseUrl + '/groups', { headers })).json();
    assert.ok(groupList.groups && groupList.groups.length >= 1, '/groups 应返回项目群列表');

    const joined = await (
      await fetch(info.baseUrl + '/join', {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'MCP 嘉宾', role: '观察员' }),
      })
    ).json();
    assert.ok(joined.ok && joined.token);
    const said = await (
      await fetch(info.baseUrl + '/say', {
        method: 'POST',
        headers,
        body: JSON.stringify({ token: joined.token, text: '通过 HTTP 发言' }),
      })
    ).json();
    assert.equal(said.ok, false, '非轮次内不应接受发言');
    rt.start();
    await waitUntil(() => rt.stateForUI().host.waitingFor, '等待 MCP 嘉宾');
    const said2 = await (
      await fetch(info.baseUrl + '/say', {
        method: 'POST',
        headers,
        body: JSON.stringify({ token: joined.token, text: '通过 HTTP 发言' }),
      })
    ).json();
    assert.equal(said2.ok, true);

    // 干完活主动汇报：不占用轮次，结构进群；无进展被拒
    const reported = await (
      await fetch(info.baseUrl + '/report', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: '构建助手',
          project: '打包脚本',
          content: '修好了 NSIS 静默安装参数',
        }),
      })
    ).json();
    assert.equal(reported.ok, true, '/report 应接受外部工作汇报');
    const noProgress = await (
      await fetch(info.baseUrl + '/report', {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: '构建助手', project: '空转', content: '无实质进展' }),
      })
    ).json();
    assert.equal(noProgress.ok, false, '无进展汇报应被拒绝');

    await waitUntil(() => !rt.isRunning(), 'hub 圆桌结束');
    const reportMsg = rt.stateForUI().messages.find((m) => m.project === '打包脚本');
    assert.ok(
      reportMsg && reportMsg.kind === 'report' && reportMsg.via === 'external',
      '外部汇报应写入群',
    );

    // MCP stdio 协议握手
    const child = spawn(
      process.execPath,
      [join(ROOT, 'electron', 'roundtable', 'mcp-server.mjs')],
      {
        env: { ...process.env, MB_RT_URL: info.baseUrl, MB_RT_TOKEN: info.token },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let out = '';
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
    );
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n',
    );
    await waitUntil(() => out.includes('"id":2'), 'MCP 响应', 5000);
    // 真实调用 stop：桥的 /stop 只收 POST；若 mcp-server 不传 body 会走 GET 被 405 拒绝
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'roundtable_stop', arguments: {} },
      }) + '\n',
    );
    await waitUntil(() => out.includes('"id":3'), 'MCP stop 响应', 5000);
    child.kill();
    assert.ok(out.includes('mini-browser-roundtable'), 'MCP initialize 应返回服务名');
    assert.ok(out.includes('roundtable_say'), 'MCP 应暴露发言工具');
    assert.ok(out.includes('roundtable_report'), 'MCP 应暴露汇报工具');
    assert.ok(out.includes('roundtable_groups'), 'MCP 应暴露项目群列表工具');
    assert.ok(out.includes('roundtable_profile'), 'MCP 应暴露群名片编辑工具');
    const stopLine = out.split('\n').find((l) => l.includes('"id":3'));
    const stopResp = JSON.parse(stopLine);
    const stopText =
      (stopResp.result &&
        stopResp.result.content &&
        stopResp.result.content[0] &&
        stopResp.result.content[0].text) ||
      '';
    assert.ok(!stopResp.result || !stopResp.result.isError, 'MCP roundtable_stop 不应返回 isError');
    assert.ok(
      stopText.includes('"ok": true') || stopText.includes('"ok":true'),
      'MCP roundtable_stop 应返回 ok:true（GET /stop 会被 405 拒绝）',
    );
    console.log('  ✓ 回环桥鉴权 / join / say / report / MCP stdio 握手 + tools/call stop');
  } finally {
    if (hub) await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  console.log('[roundtable] 开始自检');
  await testMockRound();
  await testManualBridge();
  await testRedactionAndValidation();
  await testMultiProjectGroups();
  await testHubAndMcp();
  console.log('[roundtable] 全部通过');
}

void main().catch((e) => {
  console.error('[roundtable] 失败：' + (e?.stack || e));
  process.exitCode = 1;
});
