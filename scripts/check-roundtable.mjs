/**
 * 多 AI 圆桌自检：不依赖 Electron，直接起内核 + 回环桥跑真流程。
 * 用法：node scripts/check-roundtable.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { createRoundtable } from '../electron/roundtable/engine.mjs';
import { createRoundtableGroups } from '../electron/roundtable/groups.mjs';
import { createRoundtableHub } from '../electron/roundtable/hub.mjs';
import { invokeAdapter } from '../electron/roundtable/adapters.mjs';
import { readUiSource } from './ui-source.mjs';

const ROOT = join(process.cwd());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 向系统申请空闲回环端口：先 listen(0) 拿到端口再释放，交给桥使用 */
function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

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
  let rt;
  try {
    rt = makeEngine(dir);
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
    rt.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testSqlitePersistence() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-sqlite-'));
  const opened = [];
  try {
    const first = makeEngine(dir);
    opened.push(first);
    first.setConfig({
      topic: 'SQLite 持久化',
      rounds: 1,
      participants: [{ name: '记忆嘉宾', role: '验证', adapter: 'mock' }],
    });
    first.userSay('重开浏览器后还要看到这句话');
    const dbPath = first.storePath();
    assert.match(dbPath, /roundtable\.db$/, '存档应落在 SQLite 文件');
    first.close();

    const second = makeEngine(dir);
    const s = second.stateForUI();
    assert.equal(s.topic, 'SQLite 持久化');
    assert.equal(s.participants[0].name, '记忆嘉宾');
    assert.ok(
      s.messages.some((m) => m.text === '重开浏览器后还要看到这句话'),
      '重开后消息不应丢失',
    );
    opened.push(second);
    console.log('  ✓ SQLite + WAL 存档：配置 / 嘉宾 / 消息重开后可恢复');
  } finally {
    for (const e of opened) e.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testManualBridge() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-manual-'));
  let rt;
  try {
    rt = makeEngine(dir);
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
    // join 令牌只在可信接口/存档里出现，自检从 SQLite meta 取（UI 状态永远拿不到）
    const saved = rt.rawConfig();
    const bridgeToken = saved.participants.find((p) => p.id === bridge.id).joinToken;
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
    rt?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testStreamingOutput() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-stream-'));
  let rt;
  try {
    const seen = [];
    const chunks = [
      'data: {"choices":[{"delta":{"content":"项目：流式"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"\\n内容：边生成边看"}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    let i = 0;
    const encoder = new TextEncoder();
    const fakeFetch = async () => ({
      ok: true,
      headers: { get: () => 'text/event-stream' },
      body: {
        getReader: () => ({
          read: async () =>
            i < chunks.length
              ? { done: false, value: encoder.encode(chunks[i++]) }
              : { done: true, value: undefined },
        }),
      },
    });
    rt = makeEngine(dir, {
      fetchImpl: fakeFetch,
      emit: (s) => {
        if (s.host?.streaming?.text) seen.push(s.host.streaming.text);
      },
    });
    rt.setConfig({
      topic: '流式输出',
      rounds: 1,
      participants: [
        {
          name: '流式嘉宾',
          role: '推理',
          adapter: 'openai-http',
          endpoint: 'http://127.0.0.1:1234/v1',
        },
      ],
    });
    assert.equal(rt.start().ok, true);
    await waitUntil(() => !rt.isRunning(), '流式圆桌结束');
    const report = rt.stateForUI().messages.find((m) => m.kind === 'report');
    assert.ok(report && report.project === '流式', 'SSE 增量应拼成完整汇报');
    assert.ok(
      seen.some((t) => t.includes('项目：流式') && !t.includes('边生成边看')),
      'UI 状态应包含中间增量，而不是只在结束后出全文',
    );
    assert.ok(
      seen.some((t) => t.includes('边生成边看')),
      'UI 状态应包含完整增量',
    );
    console.log('  ✓ SSE 流式增量 → UI 打字机状态 → 最终一条汇报落盘');
  } finally {
    rt?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testPauseResume() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-pause-'));
  let rt;
  try {
    rt = makeEngine(dir);
    rt.setConfig({
      topic: '断点续跑',
      rounds: 1,
      participants: [
        { name: '甲', adapter: 'manual' },
        { name: '乙', adapter: 'manual' },
      ],
    });
    assert.equal(rt.start().ok, true);
    await waitUntil(() => rt.stateForUI().host.waitingFor, '等待甲');
    assert.equal(rt.pause().ok, true);
    await waitUntil(() => rt.stateForUI().paused, '进入暂停');
    const pausedState = rt.stateForUI();
    assert.equal(pausedState.running, true, '暂停不是停止');
    assert.equal(pausedState.checkpoint.index, 0, '断点应停在甲');

    assert.equal(rt.resume().ok, true);
    await waitUntil(() => rt.stateForUI().host.waitingFor, '恢复后重新等待甲');
    const firstId = rt.stateForUI().host.waitingFor;
    assert.equal(rt.answer(firstId, '第一位发言').ok, true);
    await waitUntil(
      () => rt.stateForUI().host.waitingFor && rt.stateForUI().host.waitingFor !== firstId,
      '等待乙',
    );

    assert.equal(rt.pause().ok, true);
    await waitUntil(() => rt.stateForUI().paused, '再次暂停');
    assert.equal(rt.stateForUI().checkpoint.index, 1, '断点应推进到乙');
    rt.close();

    // 模拟进程重启：断点从 SQLite 恢复，继续后不重复甲的发言
    rt = makeEngine(dir);
    assert.equal(rt.stateForUI().resumable, true, '重开后应发现未完成断点');
    assert.equal(rt.resume().ok, true);
    await waitUntil(() => rt.stateForUI().host.waitingFor, '重启后等待乙');
    const secondId = rt.stateForUI().host.waitingFor;
    assert.equal(rt.answer(secondId, '第二位发言').ok, true);
    await waitUntil(() => !rt.isRunning(), '断点续跑结束');
    const texts = rt.stateForUI().messages.map((m) => m.text);
    assert.equal(texts.filter((t) => t === '第一位发言').length, 1, '甲的发言不应重复');
    assert.equal(texts.filter((t) => t === '第二位发言').length, 1);
    console.log('  ✓ 暂停 / 恢复 / 重启后按断点续跑（不重复已完成的发言）');
  } finally {
    rt?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testRedactionAndValidation() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-safe-'));
  let rt;
  try {
    rt = makeEngine(dir);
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
    const stored = rt.storedConfig();
    assert.ok(stored.participants[0].apiKey.startsWith('vault:'), '落盘配置只能存密钥引用');
    assert.ok(
      JSON.stringify(stored).includes('SECRET_KEY_123') === false,
      '落盘配置不得含明文 API Key',
    );
    const vaultRaw = JSON.parse(readFileSync(rt.vaultPath(), 'utf8'));
    assert.ok(!JSON.stringify(vaultRaw).includes('SECRET_KEY_123'), '保险库不得存明文');
    assert.ok(
      rt.rawConfig().participants[0].apiKey === 'SECRET_KEY_123',
      '可信自检接口应能解析密钥',
    );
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
    rt?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testCliEnvWhitelist() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-cli-env-'));
  const marker = 'MB_RT_TEST_SECRET';
  const previous = process.env[marker];
  let rt;
  process.env[marker] = 'SHOULD_NOT_LEAK';
  try {
    const guest = {
      adapter: 'cli',
      command: process.execPath,
      args: ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env).sort()))'],
    };
    const keysOf = async (envAllowlist) => {
      const text = await invokeAdapter({ ...guest, envAllowlist }, 'prompt', {
        fetch,
        root: dir,
        turn: 0,
      });
      return JSON.parse(text);
    };
    const keys = await keysOf([]);
    assert.ok(!keys.includes(marker), 'CLI 子进程不应继承主进程的全部环境变量');
    assert.ok(
      keys.some((k) => k.toUpperCase() === 'PATH'),
      'PATH 应保留，否则命令找不到',
    );
    const allowedKeys = await keysOf([marker]);
    assert.ok(allowedKeys.includes(marker), '显式声明的变量才允许传递');

    rt = makeEngine(dir);
    rt.setConfig({ participants: [{ name: '命令嘉宾', ...guest, envAllowlist: [marker] }] });
    assert.deepEqual(rt.stateForUI().participants[0].envAllowlist, [marker], '白名单配置应可往返');
    console.log('  ✓ CLI 环境变量白名单 / 显式放行 / 配置往返');
  } finally {
    rt?.close();
    if (previous === undefined) delete process.env[marker];
    else process.env[marker] = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testMultiProjectGroups() {
  // 旧单群存档必须先迁移成一个默认群，不能丢历史消息与令牌
  const legacyDir = mkdtempSync(join(tmpdir(), 'rt-legacy-'));
  let legacy;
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
    legacy = createRoundtableGroups({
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
    assert.ok(existsSync(join(legacyDir, 'roundtable.db')), '旧存档应迁移到 SQLite');
  } finally {
    legacy?.closeAll();
    rmSync(legacyDir, { recursive: true, force: true });
  }

  const dir = mkdtempSync(join(tmpdir(), 'rt-groups-'));
  let mgr;
  try {
    mgr = createRoundtableGroups({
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
    mgr?.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testModelRouting() {
  const encoder = new TextEncoder();
  const sseChunks = (text) => [
    'data: {"choices":[{"delta":{"content":' + JSON.stringify('项目：路由') + '}}]}\n\n',
    'data: {"choices":[{"delta":{"content":' + JSON.stringify('\n内容：' + text) + '}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const streamed = (chunks) => {
    let i = 0;
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: async () =>
            i < chunks.length
              ? { done: false, value: encoder.encode(chunks[i++]) }
              : { done: true, value: undefined },
        }),
      },
    };
  };
  const probeFetch = async (url) => ({
    ok: true,
    json: async () => ({ data: [{ id: 'deepseek-r1:7b' }, { id: 'qwen2.5:0.5b' }] }),
  });

  // ① 角色是「审查」，即使推理模型列在前面，也应优先走标注 fast 的备用端点
  const dirA = mkdtempSync(join(tmpdir(), 'rt-route-a-'));
  let rt;
  try {
    const urls = [];
    const fakeFetch = async (url, init) => {
      if (String(url).includes('/models')) return probeFetch(url);
      urls.push(String(url));
      return streamed(sseChunks('走了备用端点'));
    };
    rt = makeEngine(dirA, { fetchImpl: fakeFetch, probeFetch });
    rt.setConfig({
      topic: '模型路由',
      rounds: 1,
      participants: [
        {
          name: '审查员',
          role: '代码审查',
          adapter: 'openai-http',
          endpoint: 'http://127.0.0.1:1240/v1',
          model: 'deepseek-r1:7b',
          routes: [
            {
              adapter: 'openai-http',
              endpoint: 'http://127.0.0.1:1241/v1',
              model: 'qwen2.5:0.5b',
              capability: 'fast',
              label: '审阅快线',
            },
          ],
        },
      ],
    });
    const s0 = rt.stateForUI().participants[0];
    assert.equal(s0.capability, 'reasoning', '主模型应识别出推理能力');
    assert.equal(s0.routing.length, 2, 'UI 应能看到主端点与备用路由');
    assert.equal(rt.start().ok, true);
    await waitUntil(() => !rt.isRunning(), '能力路由圆桌结束');
    const msg = rt.stateForUI().messages.find((m) => m.kind === 'report');
    assert.ok(msg && msg.route === '审阅快线', '汇报应记录实际使用的路由');
    assert.ok(urls.length === 1 && urls[0].includes('1241'), '审查角色应优先选小模型端点');
    console.log('  ✓ 能力探测 + 按角色优先选择小模型端点');
  } finally {
    rt?.close();
    rmSync(dirA, { recursive: true, force: true });
  }

  // ② 主端点报 500，冷却后自动改用备用端点
  const dirB = mkdtempSync(join(tmpdir(), 'rt-route-b-'));
  try {
    const attempted = [];
    const fakeFetch = async (url) => {
      if (String(url).includes('/models')) return probeFetch(url);
      attempted.push(String(url));
      if (String(url).includes('1242')) return { ok: false, status: 500, text: async () => 'boom' };
      return streamed(sseChunks('降级成功'));
    };
    rt = makeEngine(dirB, { fetchImpl: fakeFetch, probeFetch });
    rt.setConfig({
      topic: '失败降级',
      rounds: 1,
      participants: [
        {
          name: '架构师',
          role: '架构推理',
          adapter: 'openai-http',
          endpoint: 'http://127.0.0.1:1242/v1',
          model: 'deepseek-r1:7b',
          routes: [
            {
              adapter: 'openai-http',
              endpoint: 'http://127.0.0.1:1243/v1',
              model: 'qwen2.5:7b',
              label: '备用A',
            },
          ],
        },
      ],
    });
    assert.equal(rt.start().ok, true);
    await waitUntil(() => !rt.isRunning(), '降级圆桌结束');
    assert.equal(attempted.length, 2, '主端点失败后应尝试备用端点');
    assert.ok(attempted[0].includes('1242') && attempted[1].includes('1243'));
    const msg = rt.stateForUI().messages.find((m) => m.kind === 'report');
    assert.ok(msg && msg.text.includes('降级成功'), '备用端点结果应正常入群');
    assert.equal(rt.stateForUI().participants[0].routing[0].healthy, false, '失败端点应进入冷却');
    console.log('  ✓ 端点失败冷却 + 自动降级，不中断圆桌');
  } finally {
    rt?.close();
    rmSync(dirB, { recursive: true, force: true });
  }
}

async function testHistoryRetrieval() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-history-'));
  let rt;
  try {
    let prompt = '';
    const encoder = new TextEncoder();
    const chunks = [
      'data: {"choices":[{"delta":{"content":"项目：检索"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"\\n内容：按早期结论完成"}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    let i = 0;
    const fakeFetch = async (_url, init) => {
      prompt = String(JSON.parse(init.body).messages[1].content);
      return {
        ok: true,
        body: {
          getReader: () => ({
            read: async () =>
              i < chunks.length
                ? { done: false, value: encoder.encode(chunks[i++]) }
                : { done: true, value: undefined },
          }),
        },
      };
    };
    rt = makeEngine(dir, { fetchImpl: fakeFetch });
    rt.setConfig({
      topic: '对称轴早期结论的历史检索',
      rounds: 2,
      participants: [
        { name: '记录员', adapter: 'manual' },
        {
          name: '检索员',
          role: '验证',
          adapter: 'openai-http',
          endpoint: 'http://127.0.0.1:1234/v1',
        },
      ],
    });
    assert.equal(rt.start().ok, true);
    // start() 会清空消息：在第 1 轮人工等待期间写入历史，第 2 轮再验证能否召回
    await waitUntil(() => !!rt.stateForUI().host.waitingFor, '等待记录员');
    const recorder = rt.stateForUI().host.waitingFor;
    rt.userSay('早期结论：对称轴必须按 512 像素校验，不能改动。');
    for (let n = 0; n < 20; n++) rt.userSay('第 ' + n + ' 条无关闲聊');
    assert.equal(rt.answer(recorder, '记录完毕').ok, true);
    // 第 2 轮很快就会重新等待同一位嘉宾，短暂等待后再答，避免漏掉空窗
    await sleep(80);
    assert.equal(rt.answer(recorder, '继续').ok, true, '第 2 轮应重新等待记录员');
    await waitUntil(() => !rt.isRunning(), '历史检索圆桌结束', 10000);
    assert.ok(prompt.includes('按主题检索到的早期记录'), '提示词应带检索到的历史段落');
    assert.ok(prompt.includes('对称轴必须按 512 像素校验'), '20 条闲聊后的早期结论仍应被召回');
    assert.ok(!prompt.includes('第 0 条无关闲聊'), '无关消息不应灌满提示词');
    console.log('  ✓ 群历史按主题召回：早期结论不被 6 条截断窗口丢弃');
  } finally {
    rt?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testTaskWorkflow() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-task-'));
  let rt;
  try {
    rt = makeEngine(dir);
    const created = rt.taskAction({
      action: 'create',
      title: '修复静默安装参数',
      project: '安装包',
      name: '主持人',
    });
    assert.equal(created.ok, true);
    const id = created.task.id;
    assert.equal(created.task.status, 'open');
    const dup = rt.taskAction({ action: 'create', title: '修复静默安装参数', project: '安装包' });
    assert.equal(dup.duplicate, true, '重复建同一任务不应产生两条');

    assert.equal(rt.taskAction({ action: 'claim', taskId: id, name: '甲' }).ok, true);
    const conflict = rt.taskAction({ action: 'claim', taskId: id, name: '乙' });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.conflict, true, '任务被他人认领应判冲突');

    const reported = rt.reportWork({
      name: '甲',
      project: '安装包',
      content: '改好了 NSIS 静默参数',
      taskId: id,
      artifact: 'D:/work/nsis.conf',
    });
    assert.equal(reported.ok, true);
    const done = rt.taskList().find((t) => t.id === id);
    assert.equal(done.status, 'done');
    assert.equal(done.owner, '甲');
    assert.equal(done.artifact, 'D:/work/nsis.conf');
    const reportMsg = rt
      .stateForUI()
      .messages.find((m) => m.messageId === reported.messageId || m.id === reported.messageId);
    assert.ok(
      reportMsg && reportMsg.taskId === id && reportMsg.taskStatus === 'done',
      '汇报应带任务卡字段',
    );

    const late = rt.reportWork({
      name: '乙',
      project: '安装包',
      content: '又改了一次',
      taskId: id,
    });
    assert.equal(late.ok, true, '冲突汇报本身仍应进群');
    assert.ok(
      rt.stateForUI().messages.some((m) => m.text.includes('【任务冲突】')),
      '主持人应播报冲突',
    );
    assert.equal(rt.taskList().find((t) => t.id === id).owner, '甲', '冲突不能改任务归属');

    assert.equal(rt.taskAction({ action: 'accept', taskId: id, name: '主持人' }).ok, true);
    assert.equal(rt.taskList().find((t) => t.id === id).status, 'accepted');
    assert.equal(rt.taskAction({ action: 'accept', taskId: id, name: '主持人' }).ok, false);

    rt.close();
    rt = makeEngine(dir);
    assert.equal(rt.taskList().find((t) => t.id === id).status, 'accepted', '任务状态应可重开恢复');
    console.log('  ✓ 任务创建 / 认领冲突 / 汇报自动完工 / 验收 / 重开恢复');
  } finally {
    rt?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testHubAndMcp() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-hub-'));
  let hub;
  let rt;
  try {
    rt = makeEngine(dir);
    hub = createRoundtableHub({ engine: rt, userDataDir: () => dir, port: 17869, onLog: () => {} });
    const info = await hub.start();
    assert.ok(info.token && info.baseUrl.includes('127.0.0.1'));
    const infoStat = statSync(hub.infoPath());
    if (process.platform === 'win32') {
      assert.equal(infoStat.isFile(), true, '连接信息文件应落盘');
    } else {
      assert.equal(infoStat.mode & 0o077, 0, '连接信息文件不应给组/其他用户权限');
    }
    const infoRaw = readFileSync(hub.infoPath(), 'utf8');
    assert.ok(!infoRaw.includes(info.token), '连接信息文件不得写明文管理令牌');
    assert.match(JSON.parse(infoRaw).token, /^vault:/, '连接信息文件应只存保险库引用');
    const headers = { 'X-MB-Roundtable-Token': info.token, 'Content-Type': 'application/json' };

    const health = await fetch(info.baseUrl + '/health');
    assert.equal(health.status, 200);
    const denied = await fetch(info.baseUrl + '/state');
    assert.equal(denied.status, 401, '无令牌必须被拒绝');
    const queryToken = await fetch(info.baseUrl + '/state?token=' + info.token);
    assert.equal(queryToken.status, 401, 'URL 查询参数不得作为令牌通道');
    assert.match((await queryToken.json()).error, /查询参数/, '查询参数传令牌应给出明确的迁移提示');
    const state = await (await fetch(info.baseUrl + '/state', { headers })).json();
    assert.equal(state.version, 1);

    // 令牌分级：管理令牌全权；发言令牌不能改结构；只读令牌不能写
    assert.ok(info.tokens && info.tokens.speaker && info.tokens.observer, '应签发分级令牌');
    const speakerH = {
      'X-MB-Roundtable-Token': info.tokens.speaker,
      'Content-Type': 'application/json',
    };
    const observerH = {
      'X-MB-Roundtable-Token': info.tokens.observer,
      'Content-Type': 'application/json',
    };
    const observerRead = await fetch(info.baseUrl + '/state', { headers: observerH });
    assert.equal(observerRead.status, 200, '只读令牌应能读状态');
    const observerWrite = await fetch(info.baseUrl + '/report', {
      method: 'POST',
      headers: observerH,
      body: JSON.stringify({ project: '越权', content: '只读令牌尝试汇报' }),
    });
    assert.equal(observerWrite.status, 403, '只读令牌不能写');
    const speakerAdmin = await fetch(info.baseUrl + '/groups', {
      method: 'POST',
      headers: speakerH,
      body: JSON.stringify({ name: '越权建群' }),
    });
    assert.equal(speakerAdmin.status, 403, '发言令牌不能建群');
    const speakerReport = await fetch(info.baseUrl + '/report', {
      method: 'POST',
      headers: speakerH,
      body: JSON.stringify({ project: '权限探针', content: '发言令牌应能汇报' }),
    });
    assert.equal(speakerReport.status, 200, '发言令牌应能汇报');
    const taskRead = await fetch(info.baseUrl + '/tasks', { headers: speakerH });
    assert.equal(taskRead.status, 200, '发言令牌应能读任务看板');
    const taskCreate = await fetch(info.baseUrl + '/task', {
      method: 'POST',
      headers: speakerH,
      body: JSON.stringify({ action: 'create', title: '桥接任务', name: '汇报者' }),
    });
    assert.equal(taskCreate.status, 200, '发言令牌应能建任务');
    const createdTask = (await taskCreate.json()).task;
    const speakerAccept = await fetch(info.baseUrl + '/task', {
      method: 'POST',
      headers: speakerH,
      body: JSON.stringify({ action: 'accept', taskId: createdTask.id }),
    });
    assert.equal(speakerAccept.status, 403, '验收必须管理令牌');
    const minted = await (
      await fetch(info.baseUrl + '/token', {
        method: 'POST',
        headers,
        body: JSON.stringify({ scope: 'observer' }),
      })
    ).json();
    assert.ok(minted.ok && minted.scope === 'observer', '管理令牌应能签发只读令牌');
    const mintedRead = await fetch(info.baseUrl + '/state', {
      headers: { 'X-MB-Roundtable-Token': minted.token },
    });
    assert.equal(mintedRead.status, 200, '签发的令牌应立即生效');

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
    const paused = await (
      await fetch(info.baseUrl + '/pause', {
        method: 'POST',
        headers,
        body: '{}',
      })
    ).json();
    assert.equal(paused.ok, true, '桥应支持暂停');
    await waitUntil(() => rt.stateForUI().paused, '桥暂停生效');
    const resumed = await (
      await fetch(info.baseUrl + '/resume', {
        method: 'POST',
        headers,
        body: '{}',
      })
    ).json();
    assert.equal(resumed.ok, true, '桥应支持恢复');
    await waitUntil(
      () => rt.stateForUI().host.waitingFor === joined.participantId,
      '恢复后重新等待嘉宾',
    );
    const sayBody = {
      token: joined.token,
      text: '通过 HTTP 发言',
      idempotencyKey: 'say-key-1',
    };
    const said2 = await (
      await fetch(info.baseUrl + '/say', {
        method: 'POST',
        headers,
        body: JSON.stringify(sayBody),
      })
    ).json();
    assert.equal(said2.ok, true);
    const saidAgain = await (
      await fetch(info.baseUrl + '/say', {
        method: 'POST',
        headers,
        body: JSON.stringify(sayBody),
      })
    ).json();
    assert.equal(saidAgain.ok, true, '重复 say 应返回成功而非轮次错误');
    assert.equal(saidAgain.duplicate, true, '重复 say 应标记为重复');

    // 干完活主动汇报：不占用轮次，结构进群；无进展被拒
    const reportBody = {
      name: '构建助手',
      project: '打包脚本',
      content: '修好了 NSIS 静默安装参数',
      idempotencyKey: 'report-key-1',
    };
    const reported = await (
      await fetch(info.baseUrl + '/report', {
        method: 'POST',
        headers,
        body: JSON.stringify(reportBody),
      })
    ).json();
    assert.equal(reported.ok, true, '/report 应接受外部工作汇报');
    const reportedAgain = await (
      await fetch(info.baseUrl + '/report', {
        method: 'POST',
        headers,
        body: JSON.stringify(reportBody),
      })
    ).json();
    assert.equal(reportedAgain.ok, true);
    assert.equal(reportedAgain.duplicate, true, '重复 report 应标记为重复');
    assert.equal(reportedAgain.messageId, reported.messageId, '重复请求应返回同一条消息');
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
    const allMessages = rt.stateForUI().messages;
    assert.equal(
      allMessages.filter((m) => m.text === '通过 HTTP 发言').length,
      1,
      '重复 say 不应写入第二条消息',
    );
    assert.equal(
      allMessages.filter((m) => m.project === '打包脚本').length,
      1,
      '重复 report 不应写入第二条汇报',
    );

    // MCP stdio 协议握手
    const child = spawn(
      process.execPath,
      [join(ROOT, 'electron', 'roundtable', 'mcp-server.mjs')],
      {
        env: {
          ...process.env,
          MB_RT_URL: info.baseUrl,
          MB_RT_TOKEN: info.tokens.speaker,
          MB_RT_ADMIN_TOKEN: info.token,
        },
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
    assert.ok(out.includes('roundtable_pause'), 'MCP 应暴露暂停工具');
    assert.ok(out.includes('roundtable_resume'), 'MCP 应暴露恢复工具');
    assert.ok(out.includes('roundtable_task'), 'MCP 应暴露任务协作工具');
    assert.ok(out.includes('roundtable_tasks'), 'MCP 应暴露任务看板工具');
    assert.ok(out.includes('idempotencyKey'), 'MCP say/report 工具应暴露幂等键参数');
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
    rt?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testMcpNotifications() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-notify-'));
  let rt;
  let hub;
  let child;
  try {
    rt = makeEngine(dir);
    rt.setConfig({
      topic: '推送验收',
      rounds: 1,
      participants: [{ name: '通知嘉宾', adapter: 'manual' }],
    });
    hub = createRoundtableHub({ engine: rt, userDataDir: () => dir, port: 17892, onLog: () => {} });
    const info = await hub.start();
    child = spawn(process.execPath, [join(ROOT, 'electron', 'roundtable', 'mcp-server.mjs')], {
      env: {
        ...process.env,
        MB_RT_URL: info.baseUrl,
        MB_RT_TOKEN: info.tokens.speaker,
        MB_RT_ADMIN_TOKEN: info.token,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
    );
    await waitUntil(() => out.includes('"id":1'), 'MCP 握手');
    await waitUntil(() => out.includes('"event":"ready"'), 'MCP 事件订阅', 8000);

    rt.start();
    await waitUntil(
      () => out.includes('"method":"notifications/message"') && out.includes('"event":"turn"'),
      'MCP 轮次通知',
      8000,
    );
    const line = out
      .split('\n')
      .find((l) => l.includes('notifications/message') && l.includes('"event":"turn"'));
    const note = JSON.parse(line);
    assert.equal(note.params.data.event, 'turn');
    assert.equal(note.params.data.adapter, 'manual');
    console.log('  ✓ MCP logging 通知：SSE 就绪 → 轮次就绪推送（无需轮询 /state）');
  } finally {
    child?.kill();
    if (hub) await hub.stop();
    rt?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testP4AccessExperience() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-p4-'));
  const cleanups = [];
  try {
    // ① 端口自动发现：默认端口被占时退回临时端口，连接信息文件写实际端口
    const blocker = net.createServer();
    const blockerPort = await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(0, '127.0.0.1', () => resolve(blocker.address().port));
    });
    cleanups.push(() => new Promise((r) => blocker.close(r)));

    const rt = makeEngine(dir);
    cleanups.push(() => rt.close());
    const fallbackHub = createRoundtableHub({
      engine: rt,
      userDataDir: () => dir,
      port: blockerPort,
      onLog: () => {},
    });
    cleanups.push(() => fallbackHub.stop());
    const fb = await fallbackHub.start();
    assert.equal(fb.enabled, true, '默认端口被占时应仍能启动');
    assert.equal(fb.portFallback, true, '应标记为端口回退');
    assert.equal(fb.defaultPort, blockerPort, '应记录原始默认端口');
    assert.notEqual(fb.port, blockerPort, '实际端口不能等于被占用端口');
    assert.ok(fb.baseUrl.endsWith(':' + fb.port), 'baseUrl 必须带实际端口');
    const fbInfo = JSON.parse(readFileSync(fallbackHub.infoPath(), 'utf8'));
    assert.equal(fbInfo.port, fb.port, '连接信息文件应写实际端口');
    assert.equal(fbInfo.portFallback, true, '连接信息文件应标明发生了端口回退');
    const fbHealth = await fetch(fb.baseUrl + '/health');
    assert.equal(fbHealth.status, 200, '回退端口上的桥应真的可用');

    // ② 端口自动发现：连接信息文件是本机唯一的「地址真相」，外部 Agent 每次连接前重读
    const { discoverUrl, readHubInfo, DEFAULT_URL } =
      await import('../electron/roundtable/discovery.mjs');
    const probeEnv = { OMNIBOX_RT_USERDATA: dir };
    assert.equal(
      readHubInfo(probeEnv)?.baseUrl,
      fb.baseUrl,
      '连接信息文件应是发现流程读到的实际地址',
    );
    assert.equal(discoverUrl(probeEnv), fb.baseUrl, '已开启时应发现实际地址而非默认端口');

    // 写完连接信息到读回之间可能有毫秒级同值写入；用递增 updatedAt 明确模拟两次会话
    const infoFile = join(dir, 'roundtable-hub.json');
    const infoNow = JSON.parse(readFileSync(infoFile, 'utf8'));
    writeFileSync(
      infoFile,
      JSON.stringify({ ...infoNow, baseUrl: 'http://127.0.0.1:1', updatedAt: Date.now() + 1000 }),
    );
    assert.equal(
      discoverUrl(probeEnv),
      'http://127.0.0.1:1',
      '连接信息文件换了端口后应立即发现新地址',
    );
    writeFileSync(infoFile, JSON.stringify({ ...infoNow, enabled: false }));
    assert.equal(discoverUrl(probeEnv), DEFAULT_URL, '协作关闭时应退回默认端口，而不是旧地址');
    writeFileSync(infoFile, JSON.stringify(infoNow));

    // 显式禁用回退时仍应报错，避免自动化环境悄悄换端口
    const strictHub = createRoundtableHub({
      engine: rt,
      userDataDir: () => join(dir, 'strict'),
      port: blockerPort,
      fallbackPort: false,
      onLog: () => {},
    });
    await assert.rejects(() => strictHub.start(), /启动失败/, '关闭回退时端口冲突应报错');

    // ③ MCP 端到端：连接信息文件先是旧地址（端口已失效），MCP 首次调用失败后
    //    自行重读文件、改连新端口并成功——令牌全程不变，验证的是地址重新发现。
    await fallbackHub.stop();
    const livePort = await freeLoopbackPort();
    const liveHub = createRoundtableHub({
      engine: rt,
      userDataDir: () => dir,
      port: livePort,
      onLog: () => {},
    });
    cleanups.push(() => liveHub.stop());
    const live = await liveHub.start();
    const infoFile2 = liveHub.infoPath();
    const liveInfo = JSON.parse(readFileSync(infoFile2, 'utf8'));
    // 模拟上一次会话残留：指向一个已经没人监听的端口
    const stalePort = await freeLoopbackPort();
    writeFileSync(
      infoFile2,
      JSON.stringify({
        ...liveInfo,
        baseUrl: 'http://127.0.0.1:' + stalePort,
        port: stalePort,
        updatedAt: Date.now() + 2000,
      }),
    );

    const child = spawn(
      process.execPath,
      [join(ROOT, 'electron', 'roundtable', 'mcp-server.mjs')],
      {
        env: {
          ...process.env,
          OMNIBOX_RT_USERDATA: dir,
          MB_RT_URL: '',
          MB_RT_TOKEN: live.tokens.speaker,
          MB_RT_ADMIN_TOKEN: live.token,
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
    assert.equal(
      discoverUrl(probeEnv),
      'http://127.0.0.1:' + stalePort,
      'MCP 启动时应先看到残留的旧地址',
    );

    // 浏览器重新开启协作：连接信息文件改回活着的端口，MCP 进程不动
    writeFileSync(infoFile2, JSON.stringify({ ...liveInfo, updatedAt: Date.now() + 3000 }));
    assert.equal(discoverUrl(probeEnv), live.baseUrl, '连接信息文件应回到活地址');

    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'roundtable_groups', arguments: {} },
      }) + '\n',
    );
    await waitUntil(() => out.includes('"id":2'), 'MCP 重新发现后列群', 10000);
    const callLine = out.split('\n').find((l) => l.includes('"id":2'));
    assert.ok(
      callLine && !callLine.includes('isError'),
      '连不上旧地址时 MCP 应重读连接信息并改连实际端口：' + String(callLine).slice(0, 200),
    );

    // ③ envAllowlist UI 入口：输入框存在、分词写回、内核清洗危险键
    const ui = readUiSource(ROOT);
    assert.match(ui, /data-field="envAllowlist"/, 'CLI 嘉宾卡应有环境变量白名单输入框');
    assert.match(ui, /envAllowlist:\s*input\.value/, 'UI 应把输入框内容转成 envAllowlist');
    // 项目群输入区复用首页 AI 输入条设计：同一套胶囊 / 工具行 / 橙色发送键
    assert.match(ui, /class="rt-composer ai-inputbar"/, '项目群输入条应复用 ai-inputbar 视觉');
    assert.match(
      ui,
      /id="rtComposeSend"[^>]*class="ai-send"|class="ai-send"[^>]*id="rtComposeSend"/,
      '项目群发送键应使用 ai-send',
    );
    assert.match(ui, /\.rt-composer\.ai-inputbar/, '项目群输入条应有独立覆盖样式');
    assert.match(ui, /id="rtWorkToggle"/, '项目群输入条应有工作模式胶囊');
    assert.match(
      ui,
      /closest\('#rtWorkToggle'\)\)\s*\{\s*void toggleAiWorkMode\(\)/,
      '项目群工作模式胶囊应接真实开关，不是跳设置页',
    );
    assert.match(
      ui,
      /\.rt-composer\.ai-inputbar[\s\S]{0,300}align-items:\s*stretch/,
      '项目群输入条应铺满宽度',
    );
    // 侧栏展示所有已创建的项目群：列表容器 + 渲染函数 + 切群调用 + 新建入口
    assert.match(ui, /id="aiGroupList"/, '左侧栏应有项目群列表容器');
    assert.match(ui, /function renderAiGroupList\(\)/, '应有项目群列表渲染函数');
    assert.match(ui, /data-ai-group="|dataset\.aiGroup = g\.id/, '群项应带群 id 供切换');
    assert.match(
      ui,
      /closest\('\[data-ai-group\]'\)[\s\S]{0,160}rtSidebarSwitchGroup\(item\.dataset\.aiGroup\)/,
      '侧栏群项应接真实切群调用',
    );
    assert.match(ui, /roundtableGroupSwitch\(\{ groupId: id \}\)/, '侧栏切群应走内核');
    assert.match(ui, /id="aiGroupAdd"/, '侧栏应有新建项目群入口');
    // 全屏项目群收起重复栏：右侧群切换 chips 与「群消息 N 条」标题不再占用消息区高度
    assert.match(
      ui,
      /ai-groups-host__body \.rt-groups[\s\S]{0,120}display:\s*none/,
      '全屏项目群应隐藏重复的群切换栏',
    );
    assert.match(
      ui,
      /ai-groups-host__body \.rt-chat-sec h3[\s\S]{0,120}display:\s*none/,
      '全屏项目群应隐藏重复的群消息标题',
    );
    // 直接走内核：合法键保留、小写归一、重复去重、危险键与非法形状剔除
    rt.setConfig({
      participants: [
        {
          name: '命令嘉宾',
          adapter: 'cli',
          command: process.execPath,
          envAllowlist: ['my_key', 'MY_KEY', ' node_options ', 'ANTHROPIC_API_KEY', 'bad-key', ''],
        },
      ],
    });
    const cleaned = rt.stateForUI().participants[0].envAllowlist;
    assert.deepEqual(
      cleaned,
      ['MY_KEY', 'ANTHROPIC_API_KEY'],
      '白名单应大写归一 / 去重 / 剔除 NODE_OPTIONS 与非法形状',
    );
    // 打包不含 node_modules：存档后端必须是运行时自带能力，不能依赖 npm 原生模块
    const statSrc = readFileSync(join(ROOT, 'electron', 'roundtable', 'store.mjs'), 'utf8');
    assert.doesNotMatch(
      statSrc,
      /from\s+["']better-sqlite3["']/,
      '存档模块不应静态 import better-sqlite3（安装包不含 node_modules）',
    );
    assert.match(statSrc, /openDatabase/, '存档应通过 sqlite 适配层打开数据库');
    const { sqliteBackendKind } = await import('../electron/roundtable/sqlite.mjs');
    assert.ok(
      ['node:sqlite', 'better-sqlite3'].includes(sqliteBackendKind()),
      '应有可用的 SQLite 后端',
    );
    console.log('  ✓ P4：端口回退与落盘 / MCP 换端口自动重连 / envAllowlist UI 入口与清洗');
    console.log('  ✓ P4：存档后端 ' + sqliteBackendKind() + '（不依赖打包外 npm 模块）');
  } finally {
    for (const fn of cleanups.reverse()) {
      try {
        await fn();
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testP3Persistence() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-p3-'));
  const opened = [];
  try {
    // ① 幂等键跨重启：report 重放返回同一 messageId 且不重复落消息
    const first = makeEngine(dir);
    opened.push(first);
    first.setConfig({ topic: 'P3 持久化', rounds: 1, participants: [] });
    const r1 = first.reportWork({
      name: '验收Agent',
      content: '第一次汇报内容',
      idempotencyKey: 'report-key-1',
    });
    assert.equal(r1.ok, true);
    const dup1 = first.reportWork({
      name: '验收Agent',
      content: '第一次汇报内容',
      idempotencyKey: 'report-key-1',
    });
    assert.equal(dup1.duplicate, true, '同进程重复汇报应命中幂等');
    assert.equal(dup1.messageId, r1.messageId, '幂等应返回同一消息 ID');
    first.close();

    const second = makeEngine(dir);
    opened.push(second);
    const dup2 = second.reportWork({
      name: '验收Agent',
      content: '第一次汇报内容',
      idempotencyKey: 'report-key-1',
    });
    assert.equal(dup2.duplicate, true, '重启后重复汇报仍应命中幂等');
    assert.equal(dup2.messageId, r1.messageId, '重启后幂等应返回原消息 ID');
    const reports = second.stateForUI().messages.filter((m) => m.kind === 'report');
    assert.equal(reports.length, 1, '重启后重复汇报不应再落一条消息');

    // ② 路由冷却跨重启：新引擎注入同一持久化适配器后，未过期冷却仍生效
    const c = { adapter: 'openai-http', endpoint: 'http://127.0.0.1:15999/v1', model: 'bad' };
    {
      const { createModelRouter } = await import('../electron/roundtable/router.mjs');
      let saved = null;
      const persistence = {
        load: () => saved,
        save: (v) => {
          saved = v;
        },
      };
      const rA = createModelRouter(
        async () => {},
        () => {},
        persistence,
      );
      assert.equal(rA.health(c), true);
      rA.markFailure(c);
      assert.equal(rA.health(c), false, '失败端点应进入冷却');
      assert.ok(saved && Object.keys(saved).length === 1, '冷却应写入持久化适配器');
      const rB = createModelRouter(
        async () => {},
        () => {},
        persistence,
      );
      assert.equal(rB.health(c), false, '重启后未过期冷却仍应生效');
    }

    // ③ 投影一致性自检 + 崩溃修复：正常库一致；注入损坏事件后重开应自动剔除
    const check = second.verifyStore();
    assert.equal(check.ok, true, '正常存档投影应一致');
    assert.ok(check.eventCount >= 1 && check.viewCount >= 1, '事件与视图都应有多条记录');
    assert.equal(check.eventCount, check.viewCount, '事件数应等于投影视图数');
    second.close();

    const Database = (await import('better-sqlite3')).default;
    const db = new Database(join(dir, 'roundtable.db'));
    db.prepare('INSERT INTO events(id, at, payload) VALUES(?, ?, ?)').run(
      'corrupt-' + Date.now(),
      Date.now(),
      '{not-json',
    );
    db.close();
    const third = makeEngine(dir);
    opened.push(third);
    const after = third.verifyStore();
    assert.equal(after.ok, true, '重开后自检应已剔除损坏事件');
    assert.equal(after.eventCount, after.viewCount, '修复后事件数应等于视图数');
    assert.equal(after.eventCount, check.eventCount, '损坏事件应被删除，有效消息不受影响');

    console.log('  ✓ P3：幂等键跨重启 / 路由冷却持久化 / 投影自检与崩溃修复');
  } finally {
    for (const e of opened) e.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  console.log('[roundtable] 开始自检');
  await testMockRound();
  await testSqlitePersistence();
  await testP3Persistence();
  await testManualBridge();
  await testStreamingOutput();
  await testPauseResume();
  await testModelRouting();
  await testHistoryRetrieval();
  await testTaskWorkflow();
  await testRedactionAndValidation();
  await testCliEnvWhitelist();
  await testP4AccessExperience();
  await testMultiProjectGroups();
  await testHubAndMcp();
  await testMcpNotifications();
  console.log('[roundtable] 全部通过');
}

void main().catch((e) => {
  console.error('[roundtable] 失败：' + (e?.stack || e));
  process.exitCode = 1;
});
