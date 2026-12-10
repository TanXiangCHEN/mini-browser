#!/usr/bin/env node
/**
 * S9 对话行为回归运行器（零模型、零网络出站）。
 * 用本地 mock SSE + 确定性工具 mock 跑 cases.jsonl，产出 report.json 供 gate.mjs 比对基线。
 *
 * 注意：这里验证的是「会话工程链路」（去重、预算、证据保留、脱敏、失败隔离），
 * 不是模型智能本身；模型回复由脚本给定，因此结果可重复、可回归。
 */
import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAiChatSession } from '../../electron/aichat/session.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CASES = join(HERE, 'cases.jsonl');
const REPORT = join(HERE, 'report.json');

function sse(res, chunks) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const ch of chunks) res.write('data: ' + JSON.stringify(ch) + '\n\n');
  res.write('data: [DONE]\n\n');
  res.end();
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

function toolMocks(c, counters) {
  const workspaceRead = async ({ path, offset = 0, limit = 3600 } = {}) => {
    counters.diskReads += 1;
    const f = c.files.find((x) => x.path === path);
    if (c.fail && c.fail.at === counters.diskReads && f) {
      if (c.fail.mode === 'throw') {
        const e = new Error('注入故障 ' + c.fail.code);
        e.code = c.fail.code;
        throw e;
      }
      return { ok: false, code: c.fail.code, error: '注入故障' };
    }
    if (!f) return { ok: false, code: 'NOT_FOUND', error: '虚拟文件不存在' };
    const total = f.chars;
    const head = `EVID:${path}@${offset}`;
    const room = Math.max(0, Math.min(limit, Math.max(0, total - offset)) - head.length);
    const text = head + '·'.repeat(room);
    return {
      ok: true,
      path,
      offset,
      text,
      chars: text.length,
      totalChars: total,
      hasMore: offset + limit < total,
      nextOffset: offset + limit,
    };
  };
  const workspaceSearch = async ({ query, limit = 20 } = {}) => {
    const q = String(query || '');
    const items = c.files
      .filter((f) => !q || q.includes('说明') || f.path.includes(q))
      .slice(0, limit)
      .map((f) => ({ path: f.path, type: 'file', size: f.chars }));
    return { ok: true, query: q, items, total: items.length, root: 'D:/virtual' };
  };
  const workspaceList = async ({ dir = '' } = {}) => ({
    ok: true,
    dir,
    root: 'D:/virtual',
    files: c.files.map((f) => ({ path: f.path, type: 'file', size: f.chars })),
  });
  const webSearch = async ({ query } = {}) => ({
    ok: true,
    query,
    items: [{ title: 'mock', url: 'https://example.test/', snippet: 'mock' }],
    total: 1,
  });
  const memorySearch = async ({ query } = {}) => ({
    ok: true,
    query,
    items: [{ id: 'm1', kind: 'note', source: 'test', text: 'mock', score: 1 }],
    total: 1,
  });
  return { workspaceRead, workspaceSearch, workspaceList, webSearch, memorySearch };
}

function evidenceFrom(messages) {
  const blob = JSON.stringify(messages || []);
  const found = [...blob.matchAll(/EVID:([^"\\]+)/g)].map((m) => m[1]);
  return [...new Set(found)];
}

async function runCase(c) {
  const counters = { diskReads: 0, gates: 0, modelIndexReads: 0, modelUses: [] };
  const traces = [];
  const events = [];
  const systems = [];
  const requestLog = [];
  let taskStats = null;
  let requestCount = 0;
  let lastEvidence = 0;
  let handlerError = null;
  let session = null;

  const server = http.createServer(async (req, res) => {
    try {
      const body = await readBody(req);
      requestCount += 1;
      const sys = String(body.messages?.find((m) => m.role === 'system')?.content || '');
      systems.push(sys);
      lastEvidence = evidenceFrom(body.messages).length;
      if (c.rejectTools && Array.isArray(body.tools) && body.tools.length) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'tools are not supported by this endpoint' } }));
        return;
      }
      const step = c.script[Math.min(requestCount - 1, c.script.length - 1)];
      const withTools = Array.isArray(body.tools) && body.tools.length > 0;
      const promptTokens = Math.ceil(JSON.stringify(body.messages || []).length / 4);
      requestLog.push({ n: requestCount, kind: step.kind, withTools });
      if (step.kind === 'text' || !withTools) {
        // 强制总结请求没带 tools：即使脚本此刻指向工具轮，也按「基于已有证据回答」处理
        let text = step.kind === 'text' ? String(step.text || '') : '答案:${evidence}';
        if (text.includes('${evidence}')) {
          const ev = evidenceFrom(body.messages);
          text = text.replace('${evidence}', ev.length ? ev.join(', ') : '无证据');
        }
        sse(res, [
          { choices: [{ delta: { content: text } }] },
          {
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: promptTokens, completion_tokens: text.length },
          },
        ]);
      } else {
        const toolCalls = step.calls.map((call, i) => ({
          index: i,
          id: `tc${requestCount}_${i}`,
          function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
        }));
        sse(res, [
          { choices: [{ delta: { tool_calls: toolCalls } }] },
          {
            choices: [{ delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: promptTokens, completion_tokens: 0 },
          },
        ]);
      }
      if (c.abortAt === requestCount) setTimeout(() => session?.stop(), 0);
      // P1-C：到点暂停，短暂延迟后恢复；断言任务能正确续跑而不是卡死或丢轮次。
      if (c.pauseAt === requestCount) {
        setTimeout(() => session?.pause(), 0);
        setTimeout(() => session?.resume(), 20);
      }
    } catch (e) {
      handlerError = e;
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(e?.message || e) } }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    session = createAiChatSession({
      config: () => ({
        endpoint: base,
        model: 'mock',
        apiKey: '',
        maxToolRounds: c.config.maxToolRounds,
      }),
      activeWc: () => null,
      runAction: async (action) => ({ ok: true, action }),
      // P1-B：风险闸 mock——命中风险词时只记一次投递，返回 pending（不执行动作）
      browserActionGate: async ({ name, action, word }) => {
        counters.gates += 1;
        return { ok: true, pending: true, id: 'gate' + counters.gates, name, action, word };
      },
      // P2-A：档位起点与回写钩子
      getModelIndex: () => {
        counters.modelIndexReads += 1;
        return Number(c.config.modelIndex) || 0;
      },
      onModelUsed: ({ index }) => counters.modelUses.push(index),
      workspaceInfo: () =>
        c.config.workspace
          ? {
              workspace: {
                path: 'D:/virtual',
                files: c.files.length,
                bytes: c.files.reduce((sum, f) => sum + f.chars, 0),
                truncated: false,
                indexedAt: 1,
              },
            }
          : null,
      workspacePrompt: () =>
        '【本机工作空间】先 workspace_search / workspace_list 定位，再 workspace_read 指定文件与区间，不要逐个读完整个文件夹。',
      ...toolMocks(c, counters),
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'tool_trace') traces.push(ev);
        if (ev.type === 'task_stats') taskStats = ev;
      },
    });
    if (c.config.work) session.setWorkEnabled(true);
    const result = await session.send({ text: c.prompt, withPage: false });

    const failures = [];
    const eq = (key, got) => {
      const want = c.expect[key];
      if (want == null) return;
      if (got !== want) failures.push(`${key}: want ${want}, got ${got}`);
    };
    const st = taskStats || { tools: 0, cacheHits: 0, repeatSkips: 0, rounds: 0, endReason: '?' };
    const toolCalls = traces.length;
    const callFailures = traces.filter((t) => t.source === 'call' && !t.ok).length;
    eq('tools', toolCalls);
    eq('diskReads', counters.diskReads);
    eq('cacheHits', st.cacheHits);
    eq('repeatSkips', st.repeatSkips);
    eq('failed', callFailures);
    eq('endReason', st.endReason);
    if (c.expect.rounds != null) eq('rounds', st.rounds);
    for (const token of c.expect.answerHas || []) {
      if (!String(result.text || '').includes(token)) failures.push(`answer missing ${token}`);
    }
    const traceBlob = JSON.stringify(traces);
    for (const bad of c.expect.noTextInTrace || []) {
      if (traceBlob.includes(bad)) failures.push(`trace leaked body ${bad}`);
    }
    for (const bad of c.expect.noQueryInTrace || []) {
      if (traceBlob.includes(bad)) failures.push(`trace leaked query ${bad}`);
    }
    if (c.expect.budgetInSystem === true) {
      const toolRequests = systems.filter((_, i) => i < Math.max(1, traces.length));
      if (!toolRequests.length || toolRequests.some((s) => !s.includes('【操作预算】')))
        failures.push('system 缺每轮预算提示');
    }
    // P1-A：plan 事件是否带着步骤清单（步骤数、上限）
    if (c.expect.planSteps != null) {
      const planEv = events.filter((e) => e.type === 'plan').at(-1);
      const got = Array.isArray(planEv?.steps) ? planEv.steps.length : -1;
      if (got !== c.expect.planSteps) failures.push(`planSteps: want ${c.expect.planSteps}, got ${got}`);
      if (Array.isArray(planEv?.steps) && planEv.steps.some((s) => String(s).length > 60))
        failures.push('plan 步骤超 60 字');
    }
    // P4-C：plan-progress 的 stepIndex 必须递增且不越界
    if (c.expect.planProgress != null) {
      const prog = events.filter((e) => e.type === 'plan-progress');
      if (prog.length !== c.expect.planProgress)
        failures.push(`planProgress count: want ${c.expect.planProgress}, got ${prog.length}`);
      const idxs = prog.map((e) => Number(e.stepIndex));
      for (let k = 1; k < idxs.length; k++) {
        if (idxs[k] < idxs[k - 1]) failures.push(`planProgress stepIndex 回退: ${idxs.join(',')}`);
      }
      if (prog.some((e) => !Number.isInteger(e.stepIndex) || e.stepIndex < 0))
        failures.push('planProgress stepIndex 非法');
    }
    // P1-B：风险动作投递闸的次数
    if (c.expect.gates != null && counters.gates !== c.expect.gates)
      failures.push(`gates: want ${c.expect.gates}, got ${c.expect.gates}`);
    // P2-A：档位起点读取与回写
    if (c.expect.modelIndexReads != null && counters.modelIndexReads !== c.expect.modelIndexReads)
      failures.push(`modelIndexReads: want ${c.expect.modelIndexReads}, got ${counters.modelIndexReads}`);
    // P3：终检事件的状态
    if (c.expect.delivery != null) {
      const dEv = events.filter((e) => e.type === 'delivery').at(-1);
      if (!dEv || dEv.status !== c.expect.delivery)
        failures.push(`delivery: want ${c.expect.delivery}, got ${dEv?.status}`);
    }
    if (handlerError) failures.push('handler: ' + (handlerError?.message || handlerError));

    const usageEvents = events.filter((e) => e.type === 'usage');
    const lastUsage = usageEvents.at(-1)?.total || { prompt: 0, completion: 0, calls: 0 };
    return {
      id: c.id,
      group: c.group,
      ok: failures.length === 0,
      failures,
      stats: {
        tools: toolCalls,
        diskReads: counters.diskReads,
        cacheHits: st.cacheHits,
        repeatSkips: st.repeatSkips,
        failed: callFailures,
        rounds: st.rounds,
        budget: st.budget,
        endReason: st.endReason,
        chars: st.chars,
        gates: counters.gates,
        modelIndexReads: counters.modelIndexReads,
        planProgress: events.filter((e) => e.type === 'plan-progress').length,
      },
      requests: requestCount,
      lastEvidence,
      requestLog,
      answer: String(result.text || '').slice(0, 180),
      tokens: {
        prompt: Number(lastUsage.prompt) || 0,
        completion: Number(lastUsage.completion) || 0,
      },
      traceSample: traces[0] || null,
    };
  } finally {
    server.close();
  }
}

const raw = readFileSync(CASES, 'utf8').trim();
const cases = raw ? raw.split('\n').map((line) => JSON.parse(line)) : [];
const rows = [];
for (const c of cases) {
  try {
    rows.push(await runCase(c));
  } catch (e) {
    rows.push({
      id: c.id,
      group: c.group,
      ok: false,
      failures: ['runner: ' + String(e?.message || e)],
      stats: {},
      requests: 0,
      tokens: { prompt: 0, completion: 0 },
      traceSample: null,
    });
  }
}

const byGroup = {};
for (const r of rows) {
  const g = (byGroup[r.group] ||= { pass: 0, total: 0 });
  g.total += 1;
  if (r.ok) g.pass += 1;
}
// pause-resume 组刻意制造重复读来验证暂停后续跑仍能命中缓存，不计入常规重复率
const excludedForRate = new Set(['repeat-read', 'budget', 'user-abort', 'pause-resume']);
const rateRows = rows.filter((r) => !excludedForRate.has(r.group));
const rateTools = rateRows.reduce((sum, r) => sum + (r.stats.tools || 0), 0);
const rateHits = rateRows.reduce((sum, r) => sum + (r.stats.cacheHits || 0), 0);
const budgetRows = rows.filter((r) => r.group !== 'budget' && r.group !== 'user-abort');
const answerRows = rows.filter((r) => r.group !== 'user-abort' && r.group !== 'no-tools');
const report = {
  generatedAt: new Date().toISOString(),
  casesSha256: createHash('sha256').update(raw).digest('hex'),
  total: rows.length,
  pass: rows.filter((r) => r.ok).length,
  byGroup,
  metrics: {
    duplicateRate: rateTools ? rateHits / rateTools : 0,
    budgetHitRate: budgetRows.length
      ? budgetRows.filter((r) => r.stats.endReason === 'budget').length / budgetRows.length
      : 0,
    accuracy: answerRows.length ? answerRows.filter((r) => r.ok).length / answerRows.length : 0,
    totalTokens: rows.reduce((sum, r) => sum + r.tokens.prompt + r.tokens.completion, 0),
    avgRounds: rows.length
      ? rows.reduce((sum, r) => sum + (r.stats.rounds || 0), 0) / rows.length
      : 0,
  },
  rows,
};

writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(
  `[chat-eval] ${report.pass}/${report.total} PASS · 重复率 ${(report.metrics.duplicateRate * 100).toFixed(2)}%` +
    ` · 触顶率 ${(report.metrics.budgetHitRate * 100).toFixed(2)}%` +
    ` · 正确率 ${(report.metrics.accuracy * 100).toFixed(2)}%` +
    ` · tokens ${report.metrics.totalTokens}`,
);
for (const r of rows.filter((x) => !x.ok).slice(0, 15)) {
  console.log(`  FAIL ${r.id} ${r.failures.join(' | ')}`);
}
