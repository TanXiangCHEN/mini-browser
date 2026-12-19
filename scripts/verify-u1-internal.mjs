/**
 * U1 内部补测（工作模式开启口径）· Task 8 Step 5 五项的逻辑层自检
 *
 * 作用：在真人/真实桌面 UI 测试之前，先用被测包里的真实模块做一轮可重复的预检，覆盖：
 *   任务1 首次启动与主题注册表 / 内部 flags 开启
 *   任务2 搜索本机资料（本地搜索索引）
 *   任务3 对当前网页提问（页面上下文开关与请求体）
 *   任务4 打开工作区找回上次任务（run-store 跨重启恢复）
 *   任务5 批准一次写操作（policy 决策 + cliGate 审批闸批准/拒绝）
 *
 * 注意：这不是 U1 真人验收，也不替代真实 GUI/模型回答的目视确认。
 * 运行：
 *   node --test scripts/verify-u1-internal.mjs
 *   npm run u1:internal:check
 *
 * 被测模块根目录解析顺序：
 *   1. 环境变量 MB_U1_APP（显式指向解压包 .../resources/app）
 *   2. release/win-unpacked/resources/app（本地打包产物）
 *   3. 仓库根（源码树兜底）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function resolveAppRoot() {
  const explicit = process.env.MB_U1_APP;
  if (explicit) return path.resolve(explicit);
  const unpacked = path.join(ROOT, 'release', 'win-unpacked', 'resources', 'app');
  if (fs.existsSync(path.join(unpacked, 'electron', 'flags', 'manager.mjs'))) return unpacked;
  return ROOT;
}

const APP = resolveAppRoot();
console.log(`[verify-u1-internal] app root: ${APP}`);
const imp = (rel) => import(pathToFileURL(path.join(APP, rel)).href);
const require = createRequire(import.meta.url);
const withTmp = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbx-u1-internal-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
};

test('任务1 逻辑预检：内部 flags 默认关闭，显式开启只开 workRuntimeV2', () =>
  withTmp(async (dir) => {
    const { createFlagManager, envKeyFor } = await imp('electron/flags/manager.mjs');
    const keys = [
      'agent.workRuntimeV2',
      'agent.desktopSemanticTools',
      'agent.nativeSandbox',
      'agent.reasoningControls',
    ];
    assert.equal(envKeyFor('agent.workRuntimeV2'), 'OMNIBOX_FLAG_AGENT_WORKRUNTIMEV2');

    const off = createFlagManager({ dir: path.join(dir, 'off'), env: {} });
    for (const key of keys) assert.equal(off.isEnabled(key), false, key + ' 默认应关闭');

    // 内部补测口径：只开工作模式控制面 V2；原生沙箱/语义桌面/推理档位保持关闭。
    const on = createFlagManager({
      dir: path.join(dir, 'on'),
      env: { OMNIBOX_FLAG_AGENT_WORKRUNTIMEV2: '1' },
    });
    assert.equal(on.isEnabled('agent.workRuntimeV2'), true);
    assert.equal(on.isEnabled('agent.nativeSandbox'), false);
    assert.equal(on.isEnabled('agent.desktopSemanticTools'), false);
    assert.equal(on.isEnabled('agent.reasoningControls'), false);

    // 同一 profile 重启后 installId 稳定（分桶不来回横跳）。
    const again = createFlagManager({ dir: path.join(dir, 'on'), env: {} });
    assert.equal(again.installId, on.installId);
    assert.equal(again.isEnabled('agent.workRuntimeV2'), false);
  }));

test('任务1 逻辑预检：29 套主题注册表可加载且含代表性主题', async () => {
  const registry = require(path.join(APP, 'app', 'skins', 'registry.cjs'));
  const explicit = Object.values(registry.GROUPS).reduce((n, g) => n + g.keys.length, 0);
  assert.equal(explicit, 28);
  // 原版 default 为隐式基线主题（不写入 GROUPS），28 + 1 = 29。
  assert.equal(explicit + 1, 29);
  for (const key of [
    'argentina',
    'aurora',
    'dusk',
    'aurora-page',
    'swiss',
    'pixel',
    'star',
    'magiclib',
    'bento',
    'glass',
    'neon',
    'motion',
  ]) {
    assert.equal(registry.isThemeKey(key), true, key);
  }
  assert.equal(registry.isThemeKey('definitely-not-a-theme'), false);
  const loader = fs.readFileSync(path.join(APP, 'app', 'skin-loader.cjs'), 'utf8');
  assert.match(loader, /default/);
});

test('任务2 逻辑预检：本地搜索索引命中、排序与高亮位置', async () => {
  const search = require(path.join(APP, 'app', 'search-model.cjs'));
  const index = search.buildLocalSearchIndex({
    bookmarks: [{ title: 'MiniBrowser 测试指南', url: 'https://local.test/guide', time: 100 }],
    history: [
      { title: '本机资料检索笔记', url: 'https://local.test/notes', time: 300 },
      { title: '无关页面', url: 'https://other.test/x', time: 200 },
    ],
  });
  assert.equal(index.entries.length, 3);
  const hit = search.searchLocalIndex(index, { query: '测试指南', limit: 8 });
  assert.equal(hit.total, 1);
  assert.equal(hit.items[0].url, 'https://local.test/guide');
  assert.equal(hit.items[0].kind, 'bookmark');
  assert.ok(hit.items[0].hitStart >= 0 && hit.items[0].hitEnd > hit.items[0].hitStart);

  const empty = search.searchLocalIndex(index, { query: '', limit: 8 });
  assert.equal(empty.items[0].kind, 'bookmark');
  assert.equal(empty.items.length, 3);
});

test('任务3 逻辑预检：页面上下文开关默认开、请求体透传页面上下文', async () => {
  const { createFlagManager } = await imp('electron/flags/manager.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mbx-u1-flags-'));
  try {
    const flags = createFlagManager({ dir: tmp, env: {} });
    assert.equal(flags.isEnabled('ai.pageContext'), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const { buildChatRequest } = await imp('electron/aichat/request-shape.mjs');
  const pageContext = '当前网页标题：示例页\nURL：https://example.test/a';
  const body = buildChatRequest({
    model: 'internal-test-model',
    messages: [
      { role: 'system', content: pageContext },
      { role: 'user', content: '这个页面的要点是什么？' },
    ],
    stream: true,
  });
  assert.equal(body.model, 'internal-test-model');
  assert.equal(body.stream, true);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].content, pageContext);
  assert.equal(body.messages[1].content, '这个页面的要点是什么？');
  assert.equal('tools' in body, false);
});

test('任务4 逻辑预检：上次任务跨重启可从 run-store 找回，活动任务标记为中断', () =>
  withTmp(async (dir) => {
    const { createRunStore, RUN_STATUS } = await imp('electron/work/run-store.mjs');
    const { normalizeWorkConfig } = await imp('electron/work/contracts.mjs');
    const model = require(path.join(APP, 'app', 'work-mode-model.cjs'));
    const cfg = normalizeWorkConfig({
      workspaceRoot: dir,
      sandbox: 'workspace-write',
      approval: 'always',
      network: 'off',
      desktop: 'off',
    });
    assert.equal(cfg.ok, true, cfg.error || '');
    const store = createRunStore({ dir: path.join(dir, 'runs') });
    const created = store.createRun({
      runId: 'run-internal-u1',
      convId: 'conv-internal-u1',
      turnId: 'turn-internal-u1',
      goalPreview: '打开工作区找回上次任务',
      config: cfg.value,
    });
    assert.equal(created.runId, 'run-internal-u1');
    assert.equal(created.status, RUN_STATUS.RUNNING);
    assert.equal(created.config.workspaceRoot, dir);

    // 模拟应用重启：新 store 从磁盘索引恢复，不依赖旧内存。
    const restarted = createRunStore({ dir: path.join(dir, 'runs') });
    const listed = restarted.list({ convId: 'conv-internal-u1', limit: 10 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].runId, 'run-internal-u1');
    assert.equal(listed[0].goalPreview, '打开工作区找回上次任务');
    const recovered = restarted.get('run-internal-u1');
    assert.equal(recovered.config.workspaceRoot, dir);
    assert.equal(recovered.goalPreview, '打开工作区找回上次任务');

    // 上次进程遗留的活动运行在重启时标记为 interrupted（PROCESS_RESTART），不继续静默执行。
    const marked = restarted.markInterrupted();
    assert.equal(marked.ok, true);
    assert.equal(marked.count, 1);
    const after = restarted.get('run-internal-u1');
    assert.equal(after.status, RUN_STATUS.INTERRUPTED);
    assert.equal(after.errorCode, 'PROCESS_RESTART');

    const view = model.projectWorkState({
      ...after,
      changedFiles: [],
      pending: [],
    });
    assert.equal(view.runId, 'run-internal-u1');
    assert.equal(view.goal, '打开工作区找回上次任务');
    assert.equal(view.statusLabel.length > 0, true);
    assert.equal(view.terminal, true);
    assert.equal(view.controls.canStop, false);
  }));

test('任务5 逻辑预检：只读任务写入被 deny，工作区写入进入 confirm', () =>
  withTmp(async (dir) => {
    const { normalizeWorkConfig } = await imp('electron/work/contracts.mjs');
    const { createWorkPolicy } = await imp('electron/work/policy.mjs');
    const tool = {
      name: 'workspace_write',
      description: '写入工作区文件',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      effects: ['fs.write'],
      risk: 'write',
    };
    const target = path.join(dir, 'note.md');
    const pathPolicy = { classify: () => ({ ok: true, scope: 'inside', path: target }) };
    const ro = normalizeWorkConfig({
      workspaceRoot: dir,
      sandbox: 'read-only',
      approval: 'always',
      network: 'off',
    });
    assert.equal(ro.ok, true, ro.error || '');
    const roDecision = createWorkPolicy({ config: ro.value, pathPolicy }).decide({
      tool,
      writePaths: [target],
    });
    assert.equal(roDecision.decision, 'deny');
    assert.equal(roDecision.code, 'READ_ONLY_WRITE');

    const ww = normalizeWorkConfig({
      workspaceRoot: dir,
      sandbox: 'workspace-write',
      approval: 'always',
      network: 'off',
    });
    assert.equal(ww.ok, true, ww.error || '');
    const decision = createWorkPolicy({ config: ww.value, pathPolicy }).decide({
      tool,
      writePaths: [target],
    });
    assert.equal(decision.decision, 'confirm');
    assert.equal(decision.code, 'WRITE_CONFIRM');
  }));

test('任务5 逻辑预检：确认闸 pending→批准执行一次；拒绝不执行；审批模块无自批入口', async () => {
  const { createCliGate } = await imp('electron/cli/gate.mjs');
  const { createWorkApproval } = await imp('electron/work/approval.mjs');
  const model = require(path.join(APP, 'app', 'work-mode-model.cjs'));

  let executed = 0;
  const events = [];
  const gate = createCliGate({
    run: async () => {
      executed += 1;
      return { ok: true, text: '写入完成' };
    },
    onEvent: (e) => events.push(e),
    now: () => 1_000_000,
  });
  const approval = createWorkApproval({ cliGate: gate });
  assert.equal(typeof approval.confirm, 'undefined');

  const baseTask = {
    app: 'workspace-patch',
    cmd: 'workspace_write note.md',
    cmdText: '写入 note.md',
    mutating: true,
    runId: 'run-internal-u1',
    source: 'local',
  };

  const waitApprove = approval.submitAwait({ ...baseTask, cleanup: () => {} }, { timeoutMs: 3000 });
  const pendingApprove = gate.state().pending;
  assert.ok(pendingApprove && pendingApprove.id, '应进入 pending');
  assert.equal(executed, 0, '确认前不得执行');
  const projected = model.projectApproval(pendingApprove);
  assert.equal(projected.risk, 'write');
  assert.equal(projected.id, pendingApprove.id);
  assert.match(projected.commandText, /写入 note\.md/);

  const confirmed = await gate.confirm({ id: pendingApprove.id, approve: true, origin: 'ui' });
  const awaited = await waitApprove;
  assert.equal(confirmed.ok, true);
  assert.equal(awaited.ok, true);
  assert.equal(awaited.confirmed, true);
  assert.equal(awaited.text, '写入完成');
  assert.equal(executed, 1);
  assert.ok(events.some((e) => e.type === 'cli-confirm' && e.phase === 'pending'));
  assert.ok(events.some((e) => e.type === 'cli-confirm' && e.phase === 'done' && e.ok === true));

  const waitReject = approval.submitAwait(
    { ...baseTask, cmd: 'workspace_write other.md', cleanup: () => {} },
    { timeoutMs: 3000 },
  );
  const pendingReject = gate.state().pending;
  assert.ok(pendingReject && pendingReject.id, '第二条应进入 pending');
  const rejected = gate.reject({ id: pendingReject.id, reason: '内部补测拒绝' });
  const awaitedReject = await waitReject;
  assert.equal(rejected.ok, true);
  assert.equal(awaitedReject.confirmed, false);
  assert.equal(awaitedReject.ok, false);
  assert.equal(awaitedReject.code, 'REJECTED');
  assert.equal(executed, 1, '拒绝后不得执行');
});
