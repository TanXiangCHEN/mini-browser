/**
 * 多 AI 协作平台 · 多 Agent 长稳压测
 *
 * 与 roundtable:e2e（一次走通业务链路）不同，这里压的是「长时间、多 Agent 并发」下
 * 平台是否还稳：并发入群与汇报、同一幂等键被重复重试、SSE 长时间不断线、
 * 暂停恢复与轮次调度交叉、进程重启后状态仍在、内存与存档不被撑爆。
 *
 * 每个 Agent 都是独立的 HTTP 客户端，只走桥的公开接口，不碰内核内部函数。
 *
 * 用法：npm run roundtable:long
 * 环境变量：
 *   RT_LONG_SECONDS  压测时长（默认 20 秒，CI 里保持短）
 *   RT_LONG_AGENTS   并发 Agent 数量（默认 6）
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { createRoundtableGroups } from '../electron/roundtable/groups.mjs';
import { createRoundtableHub } from '../electron/roundtable/hub.mjs';

const SECONDS = Math.max(5, Number(process.env.RT_LONG_SECONDS) || 20);
const AGENTS = Math.max(2, Number(process.env.RT_LONG_AGENTS) || 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function waitUntil(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(25);
  }
  throw new Error('等待超时：' + label);
}

/** 每个 Agent 一个独立客户端：共享桥令牌，但各自持有嘉宾令牌 */
function makeAgent(baseUrl, token, index, group) {
  const headers = { 'X-MB-Roundtable-Token': token, 'Content-Type': 'application/json' };
  const name = '压测Agent' + (index + 1);
  const state = { name, joined: 0, reported: 0, failed: 0, duplicates: 0, errors: [] };
  let guestToken = '';
  let participantId = '';

  const call = async (path, init = {}) => {
    const res = await fetch(baseUrl + path, { ...init, headers });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
    return { status: res.status, body };
  };

  return {
    state,
    get token() {
      return guestToken;
    },
    get participantId() {
      return participantId;
    },
    async join() {
      const r = await call('/join', {
        method: 'POST',
        body: JSON.stringify({ name, role: '长稳压测', hint: '只报真实进展', group }),
      });
      assert.equal(r.status, 200, name + ' 入群失败：' + JSON.stringify(r.body));
      guestToken = r.body.token;
      participantId = r.body.participantId || '';
      state.joined += 1;
      return r.body;
    },
    /** 汇报：同一幂等键连发两次，第二次必须被判重，消息不能翻倍 */
    async report(seq) {
      const payload = {
        name,
        role: '长稳压测',
        project: '长稳联调 · ' + name,
        content: '第 ' + seq + ' 次心跳汇报，验证并发与重试下的消息一致性',
        group,
        idempotencyKey: name + ':report:' + seq,
      };
      const first = await call('/report', { method: 'POST', body: JSON.stringify(payload) });
      const retry = await call('/report', { method: 'POST', body: JSON.stringify(payload) });
      if (first.status === 200 && first.body.ok) state.reported += 1;
      else {
        state.failed += 1;
        state.errors.push(
          'report ' + first.status + ' ' + JSON.stringify(first.body).slice(0, 120),
        );
      }
      if (retry.status === 200 && retry.body.ok) {
        if (retry.body.duplicate) state.duplicates += 1;
        else {
          state.failed += 1;
          state.errors.push('幂等键未生效：同一键写出了第二条汇报');
        }
      } else {
        state.failed += 1;
        state.errors.push('retry ' + retry.status);
      }
      return first.body;
    },
    /** 用嘉宾令牌发言；非轮次内被拒绝是正常语义，不算失败 */
    async say(text) {
      if (!guestToken) return null;
      const r = await call('/say', {
        method: 'POST',
        body: JSON.stringify({ token: guestToken, text, group }),
      });
      if (r.status >= 500) {
        state.failed += 1;
        state.errors.push('say ' + r.status);
      }
      return r.body;
    },
    async profile(role) {
      const r = await call('/profile', {
        method: 'POST',
        body: JSON.stringify({ token: guestToken, role, group }),
      });
      assert.equal(r.status, 200, name + ' 改名片失败');
      return r.body;
    },
    async transcript(limit = 50) {
      const r = await call(
        '/transcript?limit=' + limit + '&group=' + encodeURIComponent(group),
        {},
      );
      assert.equal(r.status, 200, '读记录失败');
      return r.body.messages || [];
    },
    noteError(msg) {
      state.failed += 1;
      state.errors.push(msg);
    },
  };
}

/** 数一下指定项目下真的落了几条汇报：并发里最容易出现「写重 / 写丢」 */
function countReports(messages, project) {
  return messages.filter((m) => m.kind === 'report' && m.project === project).length;
}

async function main() {
  console.log('[roundtable:long] 多 Agent 长稳压测 · ' + AGENTS + ' 个 Agent · ' + SECONDS + ' 秒');
  const dir = mkdtempSync(join(tmpdir(), 'rt-long-'));
  let rt;
  let hub;
  let sse = null;
  try {
    rt = createRoundtableGroups({
      userDataDir: () => dir,
      emit: () => {},
      onLog: () => {},
      // 压测里 join 嘉宾由脚本代答，超时要短，避免拖住整轮
      waitTimeoutMs: 3000,
    });
    const port = await freeLoopbackPort();
    hub = createRoundtableHub({ engine: rt, userDataDir: () => dir, port, onLog: () => {} });
    const info = await hub.start();
    const H = { 'X-MB-Roundtable-Token': info.token, 'Content-Type': 'application/json' };
    const get = (p) => fetch(info.baseUrl + p, { headers: H }).then((r) => r.json());
    const post = (p, b) =>
      fetch(info.baseUrl + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) =>
        r.json(),
      );

    const groups = await get('/groups');
    const group = (groups.groups.find((g) => g.active) || groups.groups[0]).id;
    console.log('  · 项目群 ' + group + ' @ ' + info.baseUrl);

    // ① SSE 长连：整场压测只开一条流，中途不断线；断线次数是长稳的关键指标
    const sseEvents = [];
    const sseController = new AbortController();
    sse = { controller: sseController, drops: 0, closed: false };
    const consumeSse = async () => {
      while (!sseController.signal.aborted) {
        try {
          const res = await fetch(info.baseUrl + '/events?group=' + encodeURIComponent(group), {
            headers: { 'X-MB-Roundtable-Token': info.tokens.observer },
            signal: sseController.signal,
          });
          if (!res.ok || !res.body) throw new Error('SSE ' + res.status);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!sseController.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let idx;
            while ((idx = buffer.indexOf('\n\n')) >= 0) {
              const chunk = buffer.slice(0, idx);
              buffer = buffer.slice(idx + 2);
              const line = chunk.split('\n').find((l) => l.startsWith('data: '));
              if (!line) continue;
              try {
                sseEvents.push(JSON.parse(line.slice(6)));
              } catch {
                /* 心跳或半条事件，忽略 */
              }
            }
          }
        } catch {
          if (!sseController.signal.aborted) sse.drops += 1;
        }
        if (!sseController.signal.aborted) await sleep(200);
      }
      sse.closed = true;
    };
    const sseTask = consumeSse();
    await waitUntil(() => sseEvents.length > 0, 'SSE 就绪', 8000);
    // 真实时长窗口：从 SSE 就绪起算。② 的消息量受 300 条对账窗口限制会提前跑完，
    // 这段窗口用于把整场拉满 SECONDS，确保「长连 N 秒」是真实经过而非标签。
    const sseWindowStart = Date.now();
    const soakDeadline = sseWindowStart + SECONDS * 1000;

    // ② 并发入群：多个 Agent 同时抢同一份成员表，不能让某个 Agent 挤掉别人
    const agents = Array.from({ length: AGENTS }, (_, i) =>
      makeAgent(info.baseUrl, info.tokens.speaker, i, group),
    );
    await Promise.all(agents.map((a) => a.join()));
    let state = await get('/state?group=' + encodeURIComponent(group));
    const names = new Set(state.participants.map((p) => p.name));
    for (const a of agents) assert.ok(names.has(a.state.name), '并发入群丢了成员：' + a.state.name);
    console.log('  ✓ ① 并发入群 ' + AGENTS + ' 个 Agent 全部在位');

    // ③ 并发汇报 + 幂等重试：消息数必须等于成功次数，重试只能产生 duplicate
    //    存档窗口保留最近 300 条，所以压测总量按窗口预算定额，才能逐条对账
    const batchCap = Math.max(5, Math.floor(200 / AGENTS));
    let seq = 0;
    while (seq < batchCap) {
      seq += 1;
      const batch = agents.map((a) => a.report(seq).catch((e) => a.noteError(String(e))));
      // 顺带跑一条嘉宾发言：非轮次内应被拒，但桥不能 5xx
      batch.push(
        ...agents.map((a) => a.say('项目：心跳\n内容：第 ' + seq + ' 次心跳').catch(() => null)),
      );
      await Promise.all(batch);
    }
    const messages = await agents[0].transcript(300);
    assert.ok(messages.length < 300, '对账窗口不能被截断，实际 ' + messages.length + ' 条');
    let reportTotal = 0;
    for (const a of agents) {
      const got = countReports(messages, '长稳联调 · ' + a.state.name);
      assert.equal(
        got,
        a.state.reported,
        a.state.name + ' 汇报条数与应答不一致（实际 ' + got + ' / 应答 ' + a.state.reported + '）',
      );
      reportTotal += got;
    }
    assert.equal(
      agents.reduce((n, a) => n + a.state.duplicates, 0),
      agents.reduce((n, a) => n + a.state.reported, 0),
      '每次汇报的重试都应命中幂等键',
    );
    assert.ok(
      agents.every((a) => a.state.failed === 0),
      '并发期间不应出现失败：' +
        JSON.stringify(
          agents
            .map((a) => a.state.errors)
            .flat()
            .slice(0, 5),
        ),
    );
    console.log(
      '  ✓ ② 并发汇报 ' +
        reportTotal +
        ' 条 · 幂等重试全部判重 · 失败 0（' +
        seq +
        ' 批 × ' +
        AGENTS +
        ' Agent）',
    );

    // ④ 轮次调度 × 暂停恢复：Agent 从 SSE 收到轮次通知后自己发言，
    //    中途插一次暂停 / 恢复，成员表不能乱、消息不能重
    const byParticipant = new Map();
    for (const a of agents) byParticipant.set(a.participantId, a);
    const handled = new Set();
    let answered = 0;
    let responderStop = false;
    const responder = (async () => {
      while (!responderStop) {
        for (const ev of sseEvents) {
          if (ev.type !== 'turn' || handled.has(ev.at + ':' + ev.participantId)) continue;
          handled.add(ev.at + ':' + ev.participantId);
          const a = byParticipant.get(ev.participantId);
          if (!a) continue;
          answered += 1;
          void a.say(
            '项目：长稳联调轮次\n内容：第 ' + ev.round + ' 轮，' + a.state.name + ' 正常应答',
          );
        }
        await sleep(30);
      }
    })();

    const rounds = 2;
    const start = await post('/start', { topic: '长稳联调轮次', rounds, group });
    assert.equal(start.ok, true, '应能开始汇报：' + JSON.stringify(start));
    await waitUntil(async () => {
      const s = await get('/state?group=' + encodeURIComponent(group));
      return !!s.host?.waitingFor;
    }, '进入等待嘉宾');
    const paused = await post('/pause', { group });
    assert.equal(paused.ok, true, '应能暂停');
    // 暂停期间反复读状态，确认不会越读越乱
    for (let i = 0; i < 10; i++) {
      const s = await get('/state?group=' + encodeURIComponent(group));
      assert.equal(s.paused, true, '暂停状态应保持稳定');
      await sleep(20);
    }
    const resumed = await post('/resume', { group });
    assert.equal(resumed.ok, true, '应能恢复');
    await waitUntil(
      async () => {
        const s = await get('/state?group=' + encodeURIComponent(group));
        return !s.running;
      },
      '两轮汇报结束',
      60000,
    );
    responderStop = true;
    await responder;

    const afterRound = await agents[0].transcript(300);
    const roundReports = afterRound.filter(
      (m) => m.kind === 'report' && m.project === '长稳联调轮次',
    ).length;
    const roundErrors = afterRound.filter(
      (m) => m.kind === 'error' && /超时/.test(m.text || ''),
    ).length;
    assert.equal(roundErrors, 0, 'Agent 自动应答后不应再出现等待超时');
    assert.ok(
      roundReports > 0 && roundReports <= AGENTS * rounds,
      '轮次汇报应在 1..' + AGENTS * rounds + ' 之间，实际 ' + roundReports,
    );
    console.log(
      '  ✓ ③ 暂停 / 恢复 × 轮次：暂停期 10 次读状态稳定，' +
        answered +
        ' 次轮次通知全部应答，落库 ' +
        roundReports +
        ' 条、零超时',
    );

    // 真实时长 soak：② 的消息量受 300 条对账窗口限制，本地 HTTP 几秒就跑完，
    // 达不到 SECONDS。这里用低频只读探测把整场拉满设定时长，验证长连期间服务
    // 持续存活、SSE 不重连；不写消息，避免干扰 ② 对账与 ⑥ 资源断言。
    let probes = 0;
    while (Date.now() < soakDeadline) {
      const probe = await get('/health');
      assert.ok(probe.ok, 'soak 期间 /health 应持续可用');
      assert.equal(sse.drops, 0, 'soak 期间 SSE 不应重连');
      probes += 1;
      await sleep(1000);
    }
    const elapsedSec = Math.round((Date.now() - sseWindowStart) / 1000);
    assert.ok(elapsedSec >= SECONDS, '真实压测时长不足：' + elapsedSec + ' < ' + SECONDS);
    console.log(
      '  ✓ 时长 soak：真实经过 ' + elapsedSec + ' 秒 / ' + probes + ' 次存活探测 · SSE 断线 0',
    );

    // ⑤ 长连 SSE：整场压测只开一条流，事件应持续到达且没有反复断线
    sseController.abort();
    await sseTask;
    assert.ok(sse.drops === 0, 'SSE 长连期间不应断线，实际 ' + sse.drops + ' 次');
    assert.ok(sseEvents.length > 0, 'SSE 应收到事件');
    const kinds = [...new Set(sseEvents.map((e) => e.type))];
    assert.ok(kinds.includes('turn'), 'SSE 应包含轮次事件：' + kinds.join(','));
    console.log(
      '  ✓ ④ SSE 长连 ' +
        elapsedSec +
        ' 秒不断线 · ' +
        sseEvents.length +
        ' 个事件 · ' +
        kinds.length +
        ' 种',
    );

    // ⑥ 重启恢复：关桥 → 重开 → 消息与成员都还在，说明长跑没把存档写坏
    const beforeRestart = (await agents[0].transcript(300)).length;
    await hub.stop();
    const port2 = await freeLoopbackPort();
    hub = createRoundtableHub({ engine: rt, userDataDir: () => dir, port: port2, onLog: () => {} });
    const info2 = await hub.start();
    const H2 = { 'X-MB-Roundtable-Token': info2.token };
    const again = await fetch(
      info2.baseUrl + '/transcript?limit=300&group=' + encodeURIComponent(group),
      {
        headers: H2,
      },
    ).then((r) => r.json());
    assert.ok(again.messages.length >= beforeRestart, '重启后消息不应丢失');
    const st2 = await fetch(info2.baseUrl + '/state?group=' + encodeURIComponent(group), {
      headers: H2,
    }).then((r) => r.json());
    assert.ok(st2.participants.length >= AGENTS, '重启后成员表不应丢人');
    console.log(
      '  ✓ ⑤ 停桥重开：' +
        again.messages.length +
        ' 条消息 / ' +
        st2.participants.length +
        ' 位成员完整保留',
    );

    // ⑦ 资源边界：存档与状态快照不能随压测线性膨胀
    const dbSize = statSync(join(dir, 'rt-groups', group, 'roundtable.db')).size;
    const snapshotSize = JSON.stringify(st2).length;
    assert.ok(dbSize < 40 * 1024 * 1024, '存档不应异常膨胀：' + dbSize + ' 字节');
    assert.ok(snapshotSize < 2 * 1024 * 1024, '状态快照不应异常膨胀：' + snapshotSize + ' 字节');
    assert.ok((st2.messages || []).length <= 200, '状态快照只带最近 200 条，避免 UI 越跑越卡');
    console.log(
      '  ✓ ⑥ 资源边界：存档 ' +
        (dbSize / 1024).toFixed(0) +
        ' KB · 状态快照 ' +
        (snapshotSize / 1024).toFixed(0) +
        ' KB · 快照消息 ' +
        (st2.messages || []).length +
        ' 条',
    );

    console.log(
      '[roundtable:long] 全部通过 — ' +
        AGENTS +
        ' Agent / 真实 ' +
        elapsedSec +
        's 并发下：入群不丢 / 幂等生效 / 暂停恢复稳定 / SSE 不断 / 重启可恢复',
    );
  } catch (e) {
    console.error('[roundtable:long] 失败：' + ((e && e.stack) || e));
    process.exitCode = 1;
  } finally {
    try {
      sse?.controller?.abort();
    } catch {}
    if (hub) await hub.stop();
    rt?.closeAll?.();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows 上 SQLite 句柄可能延迟释放，忽略 */
    }
  }
}

void main();
