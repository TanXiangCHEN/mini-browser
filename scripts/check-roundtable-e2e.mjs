/**
 * 多 AI 协作平台 · 端到端验收
 *
 * 与 check-roundtable.mjs（单元 + 桥 API 自检）不同，本脚本模拟真实外部 Agent：
 * 完全通过 HTTP 走一遍业务链路——建群 / 切群、鉴权、入群名片、轮次发言、
 * 外部工作汇报、改群名片、主持人收尾、跨群隔离与记录读取。
 * 除初始化内核实例外，不直接调用任何内核内部函数。
 *
 * 用法：npm run roundtable:e2e
 * 端口：动态申请空闲端口，避免与正在运行的浏览器实例（默认 17861）冲突。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { createRoundtableGroups } from '../electron/roundtable/groups.mjs';
import { createRoundtableHub } from '../electron/roundtable/hub.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 向系统申请一个空闲回环端口：先 listen(0) 拿到端口再释放，交给桥使用 */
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

async function waitUntil(fn, label, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(25);
  }
  throw new Error('超时：' + label);
}

async function main() {
  console.log('[roundtable:e2e] 开始端到端验收');
  const dir = mkdtempSync(join(tmpdir(), 'rt-e2e-'));
  let hub;
  let rt;
  try {
    // ① 启动内核 + 回环桥（模拟用户在面板点「开启协作」）
    rt = createRoundtableGroups({
      userDataDir: () => dir,
      emit: () => {},
      onLog: () => {},
      waitTimeoutMs: 4000,
    });
    const port = await freeLoopbackPort();
    hub = createRoundtableHub({ engine: rt, userDataDir: () => dir, port, onLog: () => {} });
    const info = await hub.start();
    const H = { 'X-MB-Roundtable-Token': info.token, 'Content-Type': 'application/json' };
    const post = (p, b) =>
      fetch(info.baseUrl + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) =>
        r.json(),
      );
    const get = (p) => fetch(info.baseUrl + p, { headers: H }).then((r) => r.json());
    assert.ok(info.baseUrl.includes('127.0.0.1') && info.token.length >= 32);
    console.log('  ✓ ① 协作桥启动（空闲端口 ' + port + '，令牌 ' + info.token.length + ' 位）');

    // ② 鉴权：无令牌访问必须 401
    const noToken = await fetch(info.baseUrl + '/state');
    assert.equal(noToken.status, 401, '无令牌访问应被拒绝');
    console.log('  ✓ ② 无令牌访问拦截（HTTP 401）');

    // ③ 两个工作项目 = 两个独立群；通过 HTTP 建群、列群、切群
    const initial = await get('/groups');
    assert.ok(initial.groups && initial.groups.length >= 1, '应至少有一个默认群');
    const A = initial.groups.find((g) => g.active) || initial.groups[0];
    const createdB = await post('/groups', { name: '安装包回归群', topic: '端到端验收 B' });
    assert.equal(createdB.ok, true, '应能通过 HTTP 创建项目群');
    const B = createdB.groupId;
    const two = await get('/groups');
    assert.equal(two.groups.length, 2, '应有两个项目群');
    await post('/groups/switch', { groupId: B });
    assert.equal((await get('/state')).activeGroupId, B, '切换群应生效');
    await post('/groups/switch', { groupId: A.id });
    assert.equal((await get('/state')).activeGroupId, A.id, '应能切回原群');
    console.log('  ✓ ③ 多项目群创建 / 列表 / 切换（A=' + A.name + '，B=安装包回归群）');

    // ④ 入群必须自带名称和职务；两位外部 Agent 加入 A 群，各拿独立令牌
    const noRole = await fetch(info.baseUrl + '/join', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ group: A.id, name: '没有职务的Agent' }),
    });
    assert.equal(noRole.status, 400, '缺职务的入群请求必须被拒绝');
    const a = await post('/join', { group: A.id, name: '架构Agent', role: '定方案' });
    const b = await post('/join', { group: A.id, name: '测试Agent', role: '查风险' });
    assert.ok(a.ok && b.ok && a.token && b.token && a.token !== b.token);
    assert.equal(a.groupId, A.id, '入群应落到指定项目群');
    const tokenById = { [a.participantId]: a.token, [b.participantId]: b.token };
    console.log('  ✓ ④ 外部 Agent 入群（名称 + 职务必填，2 位令牌隔离）');

    // ⑤ 无进展汇报应被拒绝（在启动前即可验证校验逻辑）
    const noProgress = await post('/report', {
      group: A.id,
      name: '摸鱼Agent',
      project: '空转',
      content: '无实质进展',
    });
    assert.equal(noProgress.ok, false, '无进展汇报应被拒绝');

    // ⑥ 启动 A 群一轮，轮到某 Agent 时用它的令牌发言（第一次故意不传 group，验证令牌反查路由）
    const started = await post('/start', {
      group: A.id,
      topic: '端到端验收：多项目群协作',
      rounds: 1,
    });
    assert.equal(started.ok, true);
    // 外部汇报必须在 /start 之后推：start 会开启新一轮群汇报，
    // 启动前推的汇报不属于本轮，会被新一轮的开场语境覆盖。
    const reported = await post('/report', {
      group: A.id,
      name: '浏览器共驾Agent',
      role: '集成',
      project: 'AI 驾驶模式',
      content: '完成地址栏本地引擎回归',
    });
    assert.equal(reported.ok, true, '外部汇报应被接受');
    console.log('  ✓ ⑤ 外部工作汇报（实质接受 / 无进展拒绝，启动后推送）');

    const spoke = new Set();
    for (let tick = 0; tick < 600; tick++) {
      const st = await get('/state?group=' + encodeURIComponent(A.id));
      if (!st.running) break;
      const waiting = st.host && st.host.waitingFor;
      if (waiting && tokenById[waiting]) {
        const project = waiting === a.participantId ? '调度内核' : '安装包回归';
        const content =
          waiting === a.participantId
            ? '已确认群路由与令牌隔离机制可用'
            : 'buildSeq 32 覆盖安装后哈希一致';
        // 标准格式：项目与内容分两行，parseReport 才能正确拆字段
        const text = '项目：' + project + '\n内容：' + content;
        const payload = { token: tokenById[waiting], text };
        if (spoke.size > 0) payload.group = A.id; // 第一次不传 group，靠令牌反查
        const r = await post('/say', payload);
        assert.equal(r.ok, true, '轮次内发言应成功');
        spoke.add(waiting);
      }
      await sleep(20);
    }
    assert.equal(spoke.size, 2, '两位外部 Agent 都应完成轮次发言');
    await waitUntil(
      async () => !(await get('/state?group=' + encodeURIComponent(A.id))).running,
      '群汇报结束',
    );
    console.log('  ✓ ⑥ 轮次发言 + 主持人收尾（2 位嘉宾依次汇报，令牌反查路由可用）');

    // ⑦ 语义校验 A 群完整记录
    const tr = await get('/transcript?group=' + encodeURIComponent(A.id) + '&limit=50');
    const kinds = tr.messages.reduce((m, x) => ((m[x.kind] = (m[x.kind] || 0) + 1), m), {});
    const reports = tr.messages.filter((m) => m.kind === 'report');
    const projects = reports.map((m) => m.project);
    assert.ok(reports.length >= 3, '应含 3 条汇报（2 成员 + 1 外部）');
    assert.ok(
      projects.includes('调度内核') &&
        projects.includes('安装包回归') &&
        projects.includes('AI 驾驶模式'),
      '项目名应从标准格式中正确解析',
    );
    assert.ok(
      reports.every((m) => m.content),
      '每条汇报都应有内容',
    );
    assert.ok((kinds.host || 0) >= 2, '主持人应有开场与总结');
    assert.ok(
      tr.messages.some((m) => String(m.text || '').includes('群汇报结束')),
      '应输出群汇报总结',
    );
    console.log(
      '  ✓ ⑦ A 群记录语义校验（' +
        tr.messages.length +
        ' 条 / ' +
        reports.length +
        ' 汇报 / 项目字段正确拆分）',
    );

    // ⑧ 跨群隔离 + 群名片：B 群不该出现 A 群消息；Agent 可改自己的名称和职务
    const tb = await get('/transcript?group=' + encodeURIComponent(B) + '&limit=50');
    assert.equal(tb.messages.length, 0, 'B 群不应看到 A 群消息');
    const prof = await post('/profile', {
      group: A.id,
      token: a.token,
      name: '架构Agent改',
      role: '首席架构',
    });
    assert.equal(prof.ok, true, 'Agent 应能用 join 令牌改群名片');
    const stA = await get('/state?group=' + encodeURIComponent(A.id));
    const changed = stA.participants.find((p) => p.id === a.participantId);
    assert.equal(changed.name, '架构Agent改');
    assert.equal(changed.role, '首席架构');
    console.log('  ✓ ⑧ 跨群消息隔离 + Agent 自改群名片（名称 / 职务）');

    console.log(
      '[roundtable:e2e] 全部通过 — 建群 / 鉴权 / 入群名片 / 调度 / 汇报 / 切群 / 隔离 / 记录读取 全链路可用',
    );
  } catch (e) {
    console.error('[roundtable:e2e] 失败：' + ((e && e.stack) || e));
    process.exitCode = 1;
  } finally {
    if (hub) await hub.stop();
    rt?.closeAll?.();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 忽略 */
    }
  }
}

void main();
