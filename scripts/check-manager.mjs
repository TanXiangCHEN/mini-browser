#!/usr/bin/env node
/**
 * AI 项目群 · 自动化任务管理编排器自检（npm run manager:check）
 *
 * M1 门禁只验纯逻辑与接线边界，不跑模型、不起 Electron：
 *   1) 模块与类型声明齐备；
 *   2) 不碰主进程（main.mjs 未接线 manager）；
 *   3) 状态机、启动校验、回炉、急停、总结在假依赖下可复现；
 *   4) 任务级失败分类与浏览器快照语义族互不混用。
 *
 * 真机 / 模型闭环属于 M2–M6，不在这里伪装验收。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const failures = [];

function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${err?.message ?? err}`);
  }
}
async function acheck(name, fn) {
  try {
    const r = await fn();
    if (r === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${err?.message ?? err}`);
  }
}
function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}
function relExists(rel) {
  return existsSync(join(ROOT, rel));
}

const { CHANNELS, DEFAULT_LIMITS, RUN_STATES, TASK_STATES, createOrchestrator, validateStart } =
  await import('../electron/manager/orchestrator.mjs');
const { createMemoryStore } = await import('../electron/manager/store.mjs');
const { TASK_FAIL_CODES, taskFail, recoverTask } = await import('../electron/manager/failures.mjs');
const { RESNAPSHOT_CODES } = await import('../electron/agent/failure.mjs');
const { parsePlan, createPlanner } = await import('../electron/manager/planner.mjs');
const { parseVerdict, createReviewer } = await import('../electron/manager/reviewer.mjs');
const { isLoopbackEndpoint, createExecutor } = await import('../electron/manager/executor.mjs');
const { TASK_FAIL_CODES: FAIL_CODES } = await import('../electron/manager/failures.mjs');
const { matchPeer, capabilityOfGuest } = await import('../electron/manager/matching.mjs');
const { isLoopbackUrl, createPeerBridge } = await import('../electron/manager/peer-bridge.mjs');
const { createRunRegistry, MAX_RUNS } = await import('../electron/manager/run-registry.mjs');

check('M1 模块与类型声明齐备', () =>
  [
    'orchestrator.mjs',
    'store.mjs',
    'failures.mjs',
    'orchestrator.d.mts',
    'store.d.mts',
    'failures.d.mts',
  ].every((f) => relExists('electron/manager/' + f)),
);

check('主进程仅薄接线：setupManager import + 一行调用，实现全在域模块', () => {
  const src = read('electron/main.mjs');
  return (
    src.includes('setupManager') &&
    (src.match(/setupManager\(\{/g) || []).length === 1 &&
    !src.includes('function doTick') && // tick / 审核 / 派单实现都不在主进程
    !src.includes('chatCompletionWithFailover(')
  );
});

check('M1 域模块零 Electron 依赖、零定时器', () => {
  const files = ['orchestrator.mjs', 'store.mjs', 'failures.mjs'].map((f) =>
    read('electron/manager/' + f),
  );
  return files.every(
    (s) =>
      !/from\s+["']electron["']/.test(s) &&
      !/require\(["']electron["']\)/.test(s) &&
      !/setInterval|setTimeout/.test(s),
  );
});

check(
  '状态机常量与通道白名单完整',
  () =>
    [...RUN_STATES].join(',') === 'idle,planning,running,draining,done,failed' &&
    [...CHANNELS].join(',') === 'local,peer' &&
    TASK_STATES.includes('inflight') &&
    TASK_STATES.includes('interrupted') &&
    DEFAULT_LIMITS.maxConcurrency >= 1,
);

check(
  'validateStart fail-closed：空目标 / 越界时长 / 非法通道全拒',
  () =>
    validateStart({ goal: '' }).ok === false &&
    validateStart({ goal: 'x', durationMs: 1000 }).ok === false &&
    validateStart({ goal: 'x', channels: ['bogus'] }).ok === false &&
    validateStart({ goal: 'x', durationMs: DEFAULT_LIMITS.minDurationMs }).ok === true,
);

await acheck('完整闭环：规划 → 派单 → 回收 → 验收 → 急停 → 总结', async () => {
  let t = 1_000_000;
  const completed = new Map();
  const executor = {
    dispatch: async () => ({ ok: true, owner: 'agent-a' }),
    collect: async ({ taskId }) => completed.get(taskId) ?? null,
  };
  const orch = createOrchestrator({
    now: () => t,
    planner: {
      plan: async () => [{ id: 'task-1', title: '任务A', channel: 'local', acceptance: '有成果' }],
    },
    executor,
    reviewer: { review: async () => ({ verdict: 'pass', reasons: [] }) },
    store: createMemoryStore(),
    idGen: () => 'run-check',
    limits: { defaultDurationMs: 3_600_000, defaultGraceMs: 0, defaultConcurrency: 1 },
  });
  orch.start({ goal: '门禁自检' });
  const afterStart = orch.state();
  if (afterStart.status !== 'planning') return false;
  await orch.tick();
  if (orch.state().status !== 'running') return false;
  completed.set('task-1', { artifact: '成果' });
  await orch.tick();
  if (orch.state().stats.accepted !== 1) return false;
  orch.stop('human');
  await orch.tick();
  const final = orch.state();
  return (
    final.status === 'done' &&
    final.summary?.runId === 'run-check' &&
    final.summary.tasks.length === 1 &&
    orch.audit().some((e) => e.event === 'run:done')
  );
});

check(
  '失败分类独立于浏览器快照语义族',
  () =>
    TASK_FAIL_CODES.TASK_TIMEOUT.retry === true &&
    TASK_FAIL_CODES.TASK_REJECTED.retry === true &&
    TASK_FAIL_CODES.MAX_ATTEMPTS.retry === false &&
    Object.keys(TASK_FAIL_CODES).every((code) => !RESNAPSHOT_CODES.includes(code)) &&
    taskFail('TASK_TIMEOUT').code === 'TASK_TIMEOUT' &&
    recoverTask(taskFail('TASK_TIMEOUT')).retryable === true,
);

check('store 返回深拷贝，外部改动不污染内部', () => {
  const store = createMemoryStore();
  store.createRun({ runId: 'r', status: 'planning' });
  store.saveTasks('r', [{ id: 't', status: 'pending' }]);
  const tasks = store.getTasks('r');
  tasks[0].status = 'hacked';
  return store.getTasks('r')[0].status === 'pending';
});

check('M2 模块与类型声明齐备', () =>
  ['planner.mjs', 'planner.d.mts', 'reviewer.mjs', 'reviewer.d.mts'].every((f) =>
    relExists('electron/manager/' + f),
  ),
);

check('M2 planner 结构化输出 fail-closed + 字段白名单', () => {
  const tasks = parsePlan(
    '[{"id":"t","title":"A","channel":"peer","apiKey":"LEAK","endpoint":"http://evil"}]',
  );
  return (
    !!tasks &&
    tasks.length === 1 &&
    tasks[0].channel === 'peer' &&
    !('apiKey' in tasks[0]) &&
    !('endpoint' in tasks[0]) &&
    parsePlan('不是 JSON') === null &&
    parsePlan('[]') === null
  );
});

check('M2 reviewer 空成果硬驳回 + verdict 枚举收敛', () => {
  const bad = parseVerdict('无法解析');
  return (
    bad.verdict === 'fail' &&
    bad.parsed === false &&
    parseVerdict('{"verdict":"pass","reasons":["ok"]}').verdict === 'pass' &&
    parseVerdict('{"verdict":"MAYBE"}').verdict === 'fail'
  );
});

await acheck('M2 注入 send 后拆解/验收闭环（假模型，不烧 token）', async () => {
  const planner = createPlanner({
    send: async () => ({ text: '[{"id":"t1","title":"扫描","channel":"local"}]' }),
  });
  const specs = await planner.plan({ goal: '测试目标' });
  let sendCalled = 0;
  const reviewer = createReviewer({
    send: async () => {
      sendCalled += 1;
      return { text: '{"verdict":"fail","reasons":["空"]}' };
    },
  });
  const empty = await reviewer.review({ artifact: '', title: 'T' });
  const ok = await reviewer.review({ artifact: '有内容', title: 'T' });
  return (
    specs.length === 1 &&
    empty.verdict === 'fail' &&
    sendCalled === 1 && // 空成果不调用模型
    ok.verdict === 'fail'
  );
});

check('M3 模块与类型声明齐备', () =>
  ['executor.mjs', 'executor.d.mts'].every((f) => relExists('electron/manager/' + f)),
);

check(
  'M3 端点白名单：回环放行 / 公网拒绝',
  () =>
    isLoopbackEndpoint('http://127.0.0.1:17861') &&
    isLoopbackEndpoint('localhost') &&
    !isLoopbackEndpoint('https://api.openai.com') &&
    !isLoopbackEndpoint('http://192.168.1.10'),
);

await acheck('M3 双通道派单-回读闭环 + peer 降级 + 公网硬拒', async () => {
  let rtTasks = [];
  const rt = {
    taskAction: async (i) => {
      const t = { id: 'rt-' + rtTasks.length, status: 'open', artifact: '' };
      rtTasks.push(t);
      return { ok: true, task: { ...t } };
    },
    taskList: () => rtTasks.map((t) => ({ ...t })),
  };
  const exec = createExecutor({
    roundtable: rt,
    send: async () => ({ text: '本地成果' }),
  });
  const peer = await exec.dispatch({ id: 'p', channel: 'peer', title: '嘉宾任务' });
  rtTasks[0].status = 'done';
  rtTasks[0].artifact = '嘉宾成果';
  const peerRead = await exec.collect({ taskId: 'p' });
  const local = await exec.dispatch({ id: 'l', channel: 'local', title: '本地任务' });
  const localRead = await exec.collect({ taskId: 'l' });
  let sendCalled = 0;
  const guarded = createExecutor({
    roundtable: rt,
    send: async () => {
      sendCalled += 1;
      return { text: 'x' };
    },
  });
  const blocked = await guarded.dispatch({
    id: 'e',
    channel: 'peer',
    title: 'x',
    endpoint: 'https://evil.io',
  });
  return (
    peer.channel === 'peer' &&
    peerRead?.artifact === '嘉宾成果' &&
    local.channel === 'local' &&
    localRead?.artifact === '本地成果' &&
    blocked.ok === false &&
    sendCalled === 0
  );
});

check(
  'M4 失败分类新增 GATE_FAILED / BAD_TASK 且可恢复性正确',
  () =>
    FAIL_CODES.GATE_FAILED?.retry === true &&
    FAIL_CODES.BAD_TASK?.retry === false &&
    Object.keys(FAIL_CODES).every((code) => !RESNAPSHOT_CODES.includes(code)),
);

await acheck(
  'M4 审核回写闭环：pass→内核accept / fail→内核reject 回 open / next tick 重派',
  async () => {
    let t = 2_000_000;
    const rtTasks = new Map();
    let seq = 0;
    const actions = [];
    const roundtable = {
      taskAction: async (i) => {
        const action = String(i.action ?? '');
        actions.push(action);
        if (action === 'create') {
          const id = 'rt-' + ++seq;
          const task = { id, status: 'open', note: String(i.note ?? ''), artifact: '' };
          rtTasks.set(id, task);
          return { ok: true, task: { ...task } };
        }
        const task = rtTasks.get(String(i.taskId));
        if (!task || task.status !== 'done') return { ok: false, error: '非 done 不可审核' };
        task.status = action === 'accept' ? 'accepted' : 'open';
        if (action === 'reject') {
          task.note = String(i.note ?? '');
          task.artifact = '';
        }
        return { ok: true, task: { ...task } };
      },
      taskList: () => [...rtTasks.values()].map((x) => ({ ...x })),
    };
    const executor = createExecutor({ roundtable, onLog: () => {} });
    let verdict = { verdict: 'fail', reasons: ['缺少要点'] };
    const orch = createOrchestrator({
      now: () => t,
      planner: {
        plan: async () => [{ id: 't1', title: '综述', channel: 'peer', acceptance: '有要点' }],
      },
      executor,
      reviewer: { review: async () => verdict },
      store: createMemoryStore(),
      idGen: () => 'run-m4',
      limits: {
        defaultDurationMs: 3_600_000,
        defaultConcurrency: 1,
        defaultMaxAttempts: 3,
      },
    });
    orch.start({ goal: '门禁 M4' });
    await orch.tick(); // 派单
    const first = [...rtTasks.values()][0];
    first.status = 'done';
    first.artifact = '初稿';
    await orch.tick(); // 审核 fail → 内核 reject
    if (orch.tasks()[0]?.status !== 'pending') return false;
    if (orch.tasks()[0]?.attempts !== 1) return false;
    if (first.status !== 'open' || !first.note.includes('缺少要点')) return false;
    if (!actions.includes('reject')) return false;
    t += 1;
    await orch.tick(); // 下一 tick 重派
    const latest = [...rtTasks.values()].pop();
    latest.status = 'done';
    latest.artifact = '补齐要点的完整稿';
    verdict = { verdict: 'pass', reasons: [] };
    await orch.tick(); // 审核 pass → 内核 accept
    return (
      orch.tasks()[0]?.status === 'accepted' &&
      latest.status === 'accepted' &&
      actions.filter((a) => a === 'accept').length === 1 &&
      orch.audit().some((e) => e.event === 'task:accepted' && e.synced === true)
    );
  },
);

await acheck('M4 人工否决与内核动作失败 fail-closed', async () => {
  const rtTasks = new Map();
  let seq = 0;
  const roundtable = {
    taskAction: async (i) => {
      const action = String(i.action ?? '');
      if (action === 'create') {
        const id = 'rt-' + ++seq;
        const task = { id, status: 'open', note: '', artifact: '' };
        rtTasks.set(id, task);
        return { ok: true, task: { ...task } };
      }
      const task = rtTasks.get(String(i.taskId));
      if (!task) return { ok: false, error: '任务不存在' };
      if (action === 'accept' || action === 'reject') {
        if (task.status !== 'done') return { ok: false, error: '非 done 不可审核' };
        task.status = action === 'accept' ? 'accepted' : 'open';
      }
      return { ok: true, task: { ...task } };
    },
    taskList: () => [...rtTasks.values()].map((x) => ({ ...x })),
  };
  // 人工否决：内核任务停在 done，编排任务停在 review
  const store = createMemoryStore();
  const orch = createOrchestrator({
    now: () => 3_000_000,
    planner: { plan: async () => [{ id: 't1', title: '待判定', channel: 'peer' }] },
    executor: createExecutor({ roundtable, onLog: () => {} }),
    reviewer: { review: async () => ({ verdict: 'pass', reasons: [] }) },
    store,
    idGen: () => 'run-human',
    limits: { defaultDurationMs: 3_600_000 },
  });
  orch.start({ goal: '人工否决门禁' });
  await orch.tick();
  const rt = [...rtTasks.values()][0];
  rt.status = 'done';
  rt.artifact = '成果';
  const list = store.getTasks('run-human');
  list[0].status = 'review';
  list[0].artifact = '成果';
  store.saveTasks('run-human', list);
  await orch.rejectHuman('t1', '客户要求重做', 'bob');
  const humanTask = orch.tasks().find((x) => x.id === 't1');
  if (
    humanTask?.reviewOrigin !== 'human' ||
    !humanTask.note.includes('bob') ||
    !orch.audit().some((e) => e.event === 'task:rejected' && e.origin === 'human')
  )
    return false;

  // 内核 accept 失败时 fail-closed
  const blocked = createOrchestrator({
    now: () => 4_000_000,
    planner: { plan: async () => [{ id: 't1', title: '失败验收', channel: 'peer' }] },
    executor: createExecutor({
      roundtable: {
        taskAction: async (i) => {
          if (i.action === 'create')
            return { ok: true, task: { id: 'rt-x', status: 'open', note: '', artifact: '' } };
          return { ok: false, error: '内核拒绝' };
        },
        taskList: () => [{ id: 'rt-x', status: 'done', artifact: '成果' }],
      },
      onLog: () => {},
    }),
    reviewer: { review: async () => ({ verdict: 'pass', reasons: [] }) },
    store: createMemoryStore(),
    idGen: () => 'run-gate-fail',
    limits: { defaultDurationMs: 3_600_000 },
  });
  blocked.start({ goal: 'fail-closed 门禁' });
  await blocked.tick();
  await blocked.tick();
  return (
    blocked.tasks()[0]?.status === 'pending' &&
    blocked.state().stats.accepted === 0 &&
    blocked.audit().some((e) => e.event === 'task:gate-failed')
  );
});

check('M5 模块与类型声明齐备', () =>
  [
    'summarizer.mjs',
    'summarizer.d.mts',
    'sqlite-store.mjs',
    'sqlite-store.d.mts',
    'wire.mjs',
    'wire.d.mts',
  ].every((f) => relExists('electron/manager/' + f)),
);

check('M5 main.mjs 薄接线：import + 一行 setupManager', () => {
  const src = read('electron/main.mjs');
  return (
    src.includes('import { setupManager } from "./manager/wire.mjs"') &&
    (src.match(/setupManager\(\{/g) || []).length === 1
  );
});

check('M5 wire 注册全部 manager IPC 且经 assertTrustedSender', () => {
  const src = read('electron/manager/wire.mjs');
  const channels = [
    'manager:start',
    'manager:stop',
    'manager:status',
    'manager:summary',
    'manager:approve',
    'manager:open-report',
    'manager:members',
    'manager:creed',
  ];
  return (
    channels.every((c) => src.includes('"' + c + '"')) &&
    src.includes('assertTrustedSender') &&
    src.includes('ipcMain.handle(name') &&
    !src.includes('shell.openPath(input') // 报告路径不接受渲染层传参
  );
});

check('M5 preload 暴露 manager API 白名单（无 key / 无令牌出参）', () => {
  const src = read('electron/preload.cjs');
  return (
    [
      'managerStart',
      'managerStatus',
      'managerSummary',
      'managerStop',
      'managerApprove',
      'managerOpenReport',
      'onManagerEvent',
    ].every((k) => src.includes(k + ':')) &&
    !/manager[A-Za-z]*:\s*\([^)]*\)\s*=>\s*ipcRenderer\.invoke\([^)]*key/i.test(src)
  );
});

check('M5 棘轮等式：上限 = 实测行数 + S 线预算，且预算只降不升', () => {
  const budget = read('scripts/main-line-budget.mjs');
  const limit = Number(budget.match(/MAIN_LINE_LIMIT\s*=\s*(\d+)/)?.[1] ?? 0);
  const spare = Number(budget.match(/S_LINE_WIRING_BUDGET\s*=\s*(\d+)/)?.[1] ?? 0);
  const mainLines = read('electron/main.mjs').replace(/\n$/, '').split('\n').length;
  return limit === mainLines + spare && spare < 100 && limit <= 6500;
});

check('M5 summarizer evidence 只记归因字段', () => {
  const src = read('electron/manager/summarizer.mjs');
  return (
    src.includes('artifactChars') &&
    src.includes('verdictOf') &&
    !src.includes('writeFileSync(evidencePath, JSON.stringify(tasks') &&
    /evidence\s*=\s*\{/.test(src)
  );
});

check('M7 模块与类型声明齐备', () =>
  [
    'matching.mjs',
    'matching.d.mts',
    'peer-bridge.mjs',
    'peer-bridge.d.mts',
    'run-registry.mjs',
    'run-registry.d.mts',
  ].every((f) => relExists('electron/manager/' + f)),
);

check('M7 域模块零 Electron 依赖、零网络、零定时器（除 peer-bridge 注入 fetch）', () => {
  const files = ['matching.mjs', 'run-registry.mjs'].map((f) => read('electron/manager/' + f));
  return files.every(
    (s) =>
      !/from\s+["']electron["']/.test(s) &&
      !/require\(["']electron["']\)/.test(s) &&
      !/\bfetch\s*\(/.test(s) &&
      !/setInterval|setTimeout/.test(s),
  );
});

check('M7 嘉宾匹配：按能力选中且有 token 优先、输出脱敏、无匹配返回 null', () => {
  const guests = [
    { id: 'g1', name: '检索员', role: '检索员', capability: 'general', hasToken: true },
    { id: 'g2', name: '验收员', role: '验收员', capability: 'fast', hasToken: true },
    { id: 'g3', name: '规划者', role: '规划者', capability: 'reasoning', hasToken: false },
  ];
  const picked = matchPeer({ label: '验收', title: '检查成果' }, guests);
  if (!picked || picked.id !== 'g2') throw new Error('验收任务应命中 fast 且有 token 的 g2');
  if (picked.owner !== '验收员' || JSON.stringify(picked).includes('joinToken'))
    throw new Error('匹配结果应脱敏且含 owner');
  if (capabilityOfGuest({ role: '规划', hint: '架构设计' }) !== 'reasoning')
    throw new Error('能力推断失败');
  if (matchPeer({ label: 'x' }, []) !== null) throw new Error('无嘉宾应返回 null');
});

check('M7 回报桥：公网硬拒 + token 只进 header + 失败分类', () => {
  if (isLoopbackUrl('https://evil.example.com')) throw new Error('公网地址不应视为回环');
  let threw = false;
  try {
    createPeerBridge({
      baseUrl: 'https://evil.example.com',
      fetchImpl: async () => ({ ok: true }),
    });
  } catch {
    threw = true;
  }
  if (!threw) throw new Error('公网桥地址应在构造期拒绝');
  const src = read('electron/manager/peer-bridge.mjs');
  if (!src.includes('"x-mb-roundtable-token"')) throw new Error('token 必须走 header');
  if (/searchParams|url.*token/.test(src)) throw new Error('token 不得进 URL');
  if (!FAIL_CODES.PEER_UNREACHABLE?.retry) throw new Error('PEER_UNREACHABLE 应可重试');
  if (FAIL_CODES.PEER_REJECTED?.retry !== false) throw new Error('PEER_REJECTED 应不可重试');
});

check('M7 并发隔离：上限 fail-closed + 不传 runId 取 active + 不同 run 不串', () => {
  const reg = createRunRegistry({ maxRuns: 2 });
  reg.add('r1', { groupId: 'A' });
  reg.add('r2', { groupId: 'B' });
  if (reg.add('r3', { groupId: 'C' }) !== null) throw new Error('超出上限应拒绝');
  if (reg.resolve(undefined)?.id !== 'r2') throw new Error('应取最近 active');
  if (reg.resolve('r1')?.ctx.groupId !== 'A') throw new Error('run 隔离失败');
  if (MAX_RUNS < 2) throw new Error('上限过小');
});

check(
  'M7 wire 按 runId 并发：注册 start/stop/status/summary/approve/open-report 且定时器按 run 隔离',
  () => {
    const src = read('electron/manager/wire.mjs');
    return (
      src.includes('import { MAX_RUNS } from "./run-registry.mjs"') &&
      src.includes('runs.set(id, ctx)') &&
      src.includes('resolveRun(runId)') &&
      src.includes('for (const ctx of runs.values()) stopTimer(ctx)') &&
      src.includes('autoMatch: input.autoMatch !== false')
    );
  },
);

check('项目群抽屉「自动化任务」Tab：四标签 + 专用宿主 + 复用 manager 面板 + 通用 run', () => {
  const app = read('app.js');
  const src = app.slice(app.indexOf('function renderRoundtablePanel('));
  return (
    src.includes('data-rt-tab="automation"') &&
    src.includes('data-rt-pane="automation"') &&
    src.includes('id="rtManagerHost"') &&
    src.includes('>自动化任务</button>') &&
    // rtSwitchTab 白名单纳入 automation，切标签时按需渲染进专用宿主
    /tab === 'settings' \|\| tab === 'tasks' \|\| tab === 'automation'/.test(app) &&
    src.includes("body.querySelector('#rtManagerHost')") &&
    app.includes('void renderManagerPanel(host)') &&
    // 通用 run：managerStart 调用不带 groupId（第一期字段扩展也不改变这一点）
    /managerStart\(\{/.test(app) &&
    !/managerStart\([^)]*groupId/.test(app)
  );
});

check('第一期·成员统一视图：两类来源脱敏 + 勾选解析 fail-closed', () => {
  const members = read('electron/manager/members.mjs');
  const wire = read('electron/manager/wire.mjs');
  return (
    members.includes('export function buildMembers(') &&
    members.includes('LOCAL_PREFIX') &&
    members.includes('PEER_PREFIX') &&
    /endpoint \/ apiKey \/ keyRef \/ joinToken \/ command \/ args \/ envAllowlist 一律不出现/.test(members) &&
    wire.includes('register("manager:members"') &&
    wire.includes('register("manager:member-add"') &&
    wire.includes('register("manager:member-remove"') &&
    // 只移除 mgr- 前缀成员，绝不碰用户在设置里建的连接
    wire.includes('id.startsWith("mgr-")') &&
    read('electron/preload.cjs').includes('managerMemberAdd:')
  );
});

check('第一期·管理员风格 / 用户指定任务：风格不改 fail-closed 闸门，用户任务优先', () => {
  const style = read('electron/manager/style.mjs');
  const manual = read('electron/manager/manual-tasks.mjs');
  const orch = read('electron/manager/orchestrator.mjs');
  return (
    style.includes('ADMIN_STYLES') &&
    style.includes('styleReviewInstruction') &&
    style.includes('不确定时倾向 fail') &&
    manual.includes('origin: "user"') &&
    manual.includes('origin: "admin"') &&
    manual.includes('export function mergeTasks(') &&
    orch.includes('normalizeManualTasks(input?.manualTasks, input?.members)') &&
    orch.includes('mergeTasks(current.manualTasks, adminSpecs') &&
    read('electron/manager/planner.mjs').includes('stylePlanInstruction') &&
    read('electron/manager/reviewer.mjs').includes('styleReviewInstruction')
  );
});

check('第一期·时长任选与立即终止：数字输入 5–480 分钟 + immediate 标 interrupted', () => {
  const app = read('app.js');
  const orch = read('electron/manager/orchestrator.mjs');
  const wire = read('electron/manager/wire.mjs');
  return (
    app.includes('id="mgrDuration"') &&
    /min="5" max="480"/.test(app) &&
    app.includes('id="mgrKill"') &&
    app.includes("managerStop('human', 'immediate')") &&
    orch.includes('task.status = "interrupted"') &&
    orch.includes('String(mode) === "immediate"') &&
    wire.includes('stopMode === "immediate"') &&
    read('electron/preload.cjs').includes('managerStop: (reason, mode)')
  );
});

check('第二期·对话进群：白名单转写 + 幂等 + group 路由 + 不穿透', () => {
  const chatter = read('electron/manager/chatter.mjs');
  const wire = read('electron/manager/wire.mjs');
  return (
    chatter.includes('const EVENTS = Object.freeze') &&
    chatter.includes('idempotencyKey: key') &&
    chatter.includes('if (!label) return') &&
    wire.includes('createChatter(') &&
    wire.includes('roundtable.reportWork') &&
    wire.includes('chatter.onEvent(e)')
  );
});

check('第二期·模型策略：省钱/效率重排 failover 链且不碰密钥', () => {
  const policy = read('electron/manager/model-policy.mjs');
  const wire = read('electron/manager/wire.mjs');
  const app = read('app.js');
  const preload = read('electron/preload.cjs');
  return (
    policy.includes('rankChain(') &&
    policy.includes('MODEL_POLICIES') &&
    policy.includes('CHEAP') &&
    policy.includes('FAST') &&
    wire.includes('buildSend(policy, "plan")') &&
    wire.includes('rankChain(rawChain, policy, role)') &&
    app.includes('id="mgrPolicy"') &&
    app.includes('policy: localPolicy') &&
    preload.includes('managerMembers')
  );
});

check('第二期·桌面 CLI 成员唤醒：白名单 spawn + 群回报 + 立即终止 killAll', () => {
  const cli = read('electron/manager/cli-agents.mjs');
  const wire = read('electron/manager/wire.mjs');
  const executor = read('electron/manager/executor.mjs');
  const members = read('electron/manager/members.mjs');
  return (
    cli.includes('shell: false') &&
    cli.includes('/[\\r\\n\\0]/.test(command)') &&
    cli.includes('childEnv(agent.envAllowlist)') &&
    cli.includes('killAll()') &&
    cli.includes('idempotencyKey') &&
    wire.includes('listCliAgents(') &&
    wire.includes('agentDispatch') &&
    wire.includes('ctx.cliRunner?.killAll()') &&
    executor.includes('agentDispatch(task)') &&
    members.includes('runner: String(p.adapter || "") === "cli"')
  );
});

check('npm script manager:check 已登记', () => {
  const pkg = JSON.parse(read('package.json'));
  return (
    pkg.scripts?.['manager:check'] === 'node scripts/check-manager.mjs' &&
    pkg.scripts?.['manager:model:e2e'] === 'node scripts/check-manager-model-e2e.mjs' &&
    pkg.scripts?.['manager:executor:e2e'] === 'node scripts/check-manager-executor-e2e.mjs' &&
    pkg.scripts?.['manager:review:e2e'] === 'node scripts/check-manager-review-e2e.mjs' &&
    pkg.scripts?.['manager:run:e2e'] === 'node scripts/check-manager-run-e2e.mjs' &&
    pkg.scripts?.['manager:peer:e2e'] === 'node scripts/check-manager-peer-e2e.mjs' &&
    pkg.scripts?.['manager:phase2:e2e'] === 'node scripts/check-manager-phase2-e2e.mjs'
  );
});

// ---- P2-A：manager 的受控编程 API（供 AI 工具循环使用，不暴露裸编排器）----
check('P2-A setupManager 返回 4 个 delegate 受控方法', () => {
  const src = read('electron/manager/wire.mjs');
  for (const key of ['delegateStart:', 'delegateStop:', 'delegateStatus:', 'delegateSummary:'])
    if (!src.includes(key)) throw new Error('缺少 ' + key);
});

check('P2-A 四个 IPC 行为抽函数后仍逐字转调', () => {
  const src = read('electron/manager/wire.mjs');
  for (const pair of [
    ['const doStart', 'register("manager:start", doStart)'],
    ['const doStatus', 'register("manager:status", doStatus)'],
    ['const doSummary', 'register("manager:summary", doSummary)'],
    ['const doStop', 'register("manager:stop", doStop)'],
  ]) {
    if (!src.includes(pair[0]) || !src.includes(pair[1])) throw new Error('抽函数未闭环：' + pair[0]);
  }
});

check('P2-A delegateStart 只收白名单字段，不透传 input', () => {
  const src = read('electron/manager/wire.mjs');
  const at = src.indexOf('delegateStart:');
  const block = src.slice(at, src.indexOf('delegateStop:', at));
  if (!block.includes('const clean = {}')) throw new Error('缺少白名单对象');
  if (/\.\.\.input/.test(block)) throw new Error('不应展开透传 input');
  for (const key of ['goal', 'groupId', 'memberIds', 'policy', 'manualTasks', 'maxTasks', 'durationMs'])
    if (!block.includes(key)) throw new Error('白名单缺字段：' + key);
  for (const key of ['argv', 'path', 'endpoint', 'apiKey', 'send', 'executor']) {
    if (block.includes('clean.' + key)) throw new Error('不应透传：' + key);
  }
});

check('P2-A delegateStop 仅 grace/immediate，原因固定为 aichat-delegate', () => {
  const src = read('electron/manager/wire.mjs');
  const at = src.indexOf('delegateStop:');
  const block = src.slice(at, src.indexOf('delegateStatus:', at));
  if (!block.includes('"aichat-delegate"')) throw new Error('停止原因未固定');
  if (!block.includes('"grace"') || !block.includes('"immediate"')) throw new Error('停止模式未收窄');
});

check('P2-A delegateSummary 只回摘要与报告 id，不回报告正文', () => {
  const src = read('electron/manager/wire.mjs');
  const at = src.indexOf('delegateSummary:');
  const block = src.slice(at, src.indexOf('state: () =>', at));
  if (!block.includes('reportId:') || !block.includes('r?.report?.runId'))
    throw new Error('报告 id 映射缺失');
  if (/report:\s*r\?\.report/.test(block)) throw new Error('报告正文被透传');
  if (!block.includes('summary: r?.summary')) throw new Error('摘要字段缺失');
});

check('P2-A 委派入口不暴露裸 orchestrator / run ctx', () => {
  const src = read('electron/manager/wire.mjs');
  const at = src.indexOf('delegateStart:');
  const block = src.slice(at, src.indexOf('state: () =>', at));
  if (/orch\b/.test(block) || /runs\.get/.test(block)) throw new Error('委派入口暴露了内部对象');
});

console.log('');
console.log(`[manager] ${pass} 项通过 · ${failures.length} 项失败`);
if (failures.length) {
  console.log('[manager] 失败项：' + failures.join('、'));
  process.exitCode = 1;
} else {
  console.log('[manager] ALL_GREEN');
}
