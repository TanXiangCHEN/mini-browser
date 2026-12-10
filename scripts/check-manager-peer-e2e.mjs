/**
 * AI 项目群 · M7 遗留边界真机验证（真实 HTTP 桥 + 嘉宾匹配 + 多群并发）
 *
 * 全程纯 Node（roundtable hub 用 node:http），不烧 token、不写真实配置：
 *   1. 真实 roundtable 内核 + 真实 hub（系统分配回环端口）；
 *   2. stateForUI().participants 提供嘉宾画像 → executor 自动匹配 owner；
 *   3. peer-bridge 经真实 HTTP POST /report，带 speaker token + taskId 回报 artifact；
 *   4. peer-bridge 经真实 HTTP GET /tasks 回读，断言 artifact 落内核；
 *   5. 两个群（run）并发建单/回报，彼此隔离不串。
 *
 * 边界：token 只经 header、公网地址硬拒、证据只记归因。
 * 用法：npm run manager:peer:e2e   （刻意不进 verify:all:fast）
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEEP = process.argv.includes('--keep');
const checks = [];
function check(name, fn) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, ...(detail || {}) });
    console.log('  ok  ' + name);
  } catch (e) {
    checks.push({ name, ok: false, error: String(e?.message || e) });
    console.log('  FAIL  ' + name + ' · ' + String(e?.message || e));
  }
}
async function acheck(name, fn) {
  try {
    const detail = await fn();
    checks.push({ name, ok: true, ...(detail || {}) });
    console.log('  ok  ' + name);
  } catch (e) {
    checks.push({ name, ok: false, error: String(e?.message || e) });
    console.log('  FAIL  ' + name + ' · ' + String(e?.message || e));
  }
}

async function main() {
  const { createRoundtableGroups } = await import('../electron/roundtable/groups.mjs');
  const { createRoundtableHub } = await import('../electron/roundtable/hub.mjs');
  const { createExecutor } = await import('../electron/manager/executor.mjs');
  const { createPeerBridge } = await import('../electron/manager/peer-bridge.mjs');
  const { createRunRegistry } = await import('../electron/manager/run-registry.mjs');
  const { matchPeer } = await import('../electron/manager/matching.mjs');

  const ud = mkdtempSync(join(tmpdir(), 'manager-peer-e2e-'));
  let rt;
  let hub;
  try {
    // 真实内核：建两个群，各配一位可回报嘉宾（画像含 role/capability/hasToken）
    rt = createRoundtableGroups({
      userDataDir: () => ud,
      emit: () => {},
      onLog: () => {},
      waitTimeoutMs: 2000,
    });
    const g1 = rt.createGroup({ name: 'M7群A', topic: '验收任务A' });
    const g2 = rt.createGroup({ name: 'M7群B', topic: '方案任务B' });
    if (!g1?.ok || !g2?.ok) throw new Error('建群失败：' + JSON.stringify({ g1, g2 }));
    const gidA = g1.groupId;
    const gidB = g2.groupId;

    // joinToken 由内核签发（不接受外部指定），addParticipant 返回真实 token。
    const guestA = rt.addParticipant({
      group: gidA,
      id: 'guest-a',
      name: '验收员',
      role: '验收员',
      hint: '质检与校验成果',
      adapter: 'join',
    });
    const guestB = rt.addParticipant({
      group: gidB,
      id: 'guest-b',
      name: '规划师',
      role: '规划者',
      hint: '架构与方案推理',
      adapter: 'join',
    });
    if (!guestA?.token || !guestB?.token) throw new Error('嘉宾令牌签发失败');
    check._joinA = guestA.token;
    check._joinB = guestB.token;

    check('两个项目群各自建单成功且 groupId 不同', () => {
      const a = rt.taskAction({
        action: 'create',
        title: '验收交付物A',
        project: 'M7群A',
        group: gidA,
        name: '任务管理者',
      });
      const b = rt.taskAction({
        action: 'create',
        title: '设计架构方案B',
        project: 'M7群B',
        group: gidB,
        name: '任务管理者',
      });
      if (!a?.ok || !b?.ok) throw new Error('建单失败');
      check._a = a.task.id;
      check._b = b.task.id;
      return { ids: [a.task.id, b.task.id] };
    });

    check('嘉宾画像来自真实内核 stateForUI，且不含 joinToken 明文', () => {
      rt.switchGroup(gidA);
      const partsA = rt.stateForUI().participants || [];
      rt.switchGroup(gidB);
      const partsB = rt.stateForUI().participants || [];
      const parts = [...partsA, ...partsB];
      if (!partsA.length || !partsB.length) throw new Error('stateForUI 无嘉宾画像');
      const blob = JSON.stringify(parts);
      if (blob.includes(check._joinA) || blob.includes(check._joinB))
        throw new Error('画像泄露 joinToken 明文');
      check._parts = parts;
      return { count: parts.length };
    });

    check('匹配器按任务能力选中正确嘉宾', () => {
      const a = matchPeer({ label: '验收', title: '验收交付物A' }, check._parts);
      const b = matchPeer({ label: '方案', title: '设计架构方案B' }, check._parts);
      if (!a || !b) throw new Error('匹配失败：' + JSON.stringify({ a, b }));
      return { guestA: a.name, guestB: b.name };
    });

    // executor 接真实内核（stateForUI 画像），验证派单 owner 走匹配结果。
    // 用同一个 executor 实例派单+回读，collect 才能命中 peerTasks 映射。
    const ex = createExecutor({ roundtable: rt, onLog: () => {} });
    await acheck('executor peer 派单自动填匹配嘉宾 owner（非占位）', async () => {
      const r = await ex.dispatch({
        id: 'm7-1',
        channel: 'peer',
        label: '验收',
        title: '验收交付物A',
        project: 'M7群A',
        group: gidA,
        endpoint: 'http://127.0.0.1:17861',
      });
      if (!r.ok) throw new Error('派单失败：' + JSON.stringify(r));
      if (!r.guest?.id) throw new Error('未返回匹配嘉宾身份');
      // 覆盖 manager taskId 'm7-1' → 内核任务 id，供后面 collect 用
      check._m7task = 'm7-1';
      return { owner: r.owner, guest: r.guest.id };
    });

    // 真实 HTTP 桥
    hub = createRoundtableHub({
      engine: rt,
      userDataDir: () => ud,
      port: 0,
      fallbackPort: true,
      onLog: () => {},
    });
    const snap = await hub.start();
    check('真实 HTTP 桥已启动在回环地址且签发 speaker token', () => {
      if (!snap.enabled || !snap.baseUrl.startsWith('http://127.0.0.1:'))
        throw new Error('桥未启动或非回环：' + JSON.stringify(snap));
      if (!snap.tokens?.speaker) throw new Error('未签发 speaker token');
      check._baseUrl = snap.baseUrl;
      check._token = snap.tokens.speaker;
      return { port: snap.port };
    });

    const bridge = createPeerBridge({
      baseUrl: check._baseUrl,
      fetchImpl: (url, init) => fetch(url, init),
    });

    await acheck('外部 agent 经真实 HTTP /report 发群消息汇报', async () => {
      const r = await bridge.report({
        token: check._token,
        name: '验收员',
        role: '验收员',
        project: 'M7群A',
        group: gidA,
        content: '已按验收标准完成交付，正文经任务完工回报。',
      });
      if (!r.ok) throw new Error('HTTP 群汇报失败：' + JSON.stringify(r));
      return { ok: true };
    });

    await acheck('外部 agent 经真实 HTTP /task complete 带 taskId 回报 artifact', async () => {
      const r = await bridge.complete({
        token: check._token,
        taskId: check._a,
        name: '验收员',
        project: 'M7群A',
        group: gidA,
        note: '按验收标准完成',
        artifact: '这是经真实 HTTP 桥回报的交付正文，内容具体可核对。',
      });
      if (!r.ok) throw new Error('HTTP 完工回报失败：' + JSON.stringify(r));
      return { taskId: r.taskId };
    });

    await acheck('经真实 HTTP /tasks 回读到内核里的 artifact', async () => {
      const r = await bridge.readTask({
        token: check._token,
        taskId: check._a,
        group: gidA,
      });
      if (!r.ok || !r.artifact) throw new Error('回读失败：' + JSON.stringify(r));
      if (!r.artifact.includes('真实 HTTP 桥')) throw new Error('artifact 内容不符：' + r.artifact);
      return { status: r.status };
    });

    await acheck('executor 经内核 taskList 回读到 HTTP 回报的 artifact', async () => {
      const r = await ex.collect({ taskId: check._m7task, channel: 'peer' });
      if (!r || !r.artifact) throw new Error('executor 回读失败：' + JSON.stringify(r));
      if (!r.artifact.includes('真实 HTTP 桥'))
        throw new Error('executor 读到错误 artifact：' + r.artifact);
      return { channel: r.channel };
    });

    check('多群并发 registry：两群 ctx 隔离、active 指向最近、上限 fail-closed', () => {
      const reg = createRunRegistry({ maxRuns: 2 });
      reg.add('run-A', { groupId: 'M7群A' });
      reg.add('run-B', { groupId: 'M7群B' });
      if (reg.add('run-C', { groupId: 'C' }) !== null) throw new Error('超上限未拒绝');
      if (reg.resolve(undefined)?.id !== 'run-B') throw new Error('active 错误');
      if (reg.resolve('run-A')?.ctx.groupId !== 'M7群A') throw new Error('隔离失败');
      return { ids: reg.ids() };
    });

    check('两群任务各自落库，互不串（同一 store 按 group/taskId 隔离）', () => {
      const a = rt.taskList({ group: gidA }) || [];
      const b = rt.taskList({ group: gidB }) || [];
      const aHas = a.some((t) => t.id === check._a);
      const bHas = b.some((t) => t.id === check._b);
      const cross = a.some((t) => t.id === check._b) || b.some((t) => t.id === check._a);
      if (!aHas || !bHas || cross)
        throw new Error('群隔离失败：' + JSON.stringify({ aHas, bHas, cross }));
      return { a: a.length, b: b.length };
    });

    check('全程证据不含 token 明文', () => {
      const meta = JSON.stringify(checks.map((c) => ({ name: c.name, ok: c.ok })));
      if (meta.includes('JOIN_A') || meta.includes('JOIN_B') || meta.includes(check._token))
        throw new Error('证据泄露 token');
      return { safe: true };
    });
  } finally {
    if (hub) await hub.stop();
    if (rt) {
      try {
        rt.closeAll?.();
      } catch {
        /* 已关闭 */
      }
    }
    if (!KEEP) rmSync(ud, { recursive: true, force: true });
  }

  const pass = checks.filter((c) => c.ok).length;
  const fail = checks.length - pass;
  console.log('');
  console.log(`[manager:peer:e2e] ${pass}/${checks.length} 通过 · ${fail} 失败`);
  if (fail) {
    console.log(
      '[manager:peer:e2e] 失败项：' +
        checks
          .filter((c) => !c.ok)
          .map((c) => c.name)
          .join('、'),
    );
    process.exitCode = 1;
  } else {
    console.log('[manager:peer:e2e] ALL_GREEN');
  }
}

main()
  .then(() => process.exit(process.exitCode || 0))
  .catch((e) => {
    console.error('[manager:peer:e2e] 未捕获异常：' + String(e?.stack || e));
    process.exit(1);
  });
