/**
 * U6 自检：Task 14 多智能体委派五条硬规则
 * 纯 Node 22 运行，不 import electron。运行：node --test verify-u6.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
function resolveAppRoot() {
  const explicit = process.env.MB_U6_APP;
  if (explicit) return path.resolve(explicit);
  const unpacked = path.join(REPO, 'release', 'win-unpacked', 'resources', 'app');
  if (fs.existsSync(path.join(unpacked, 'electron/work/delegation.mjs'))) return unpacked;
  return REPO;
}
const APP = resolveAppRoot();
console.log(`[verify-u6] app root: ${APP}`);
const mod = (rel) => pathToFileURL(`${APP}/${rel}`).href;
const D = await import(mod('electron/work/delegation.mjs'));

const PARENT = {
  workspaceRoot: 'C:\\work',
  sandbox: 'full-access',
  approval: 'always',
  network: 'on',
  desktop: 'write-approved',
};
const childCfg = (over = {}) => ({ ...PARENT, ...over });

function mkDelegation(extra = {}) {
  return D.createDelegation({
    platform: 'win32',
    root: 'C:\\work',
    now: (() => {
      let t = 1000;
      return () => (t += 1);
    })(),
    idGen: (() => {
      let n = 0;
      return (kind) => `${kind}-${++n}`;
    })(),
    ...extra,
  });
}

// ---- 规则 1：权限不升级 ----
test('① 权限不升级：更宽松的子配置被拒绝', () => {
  const d = mkDelegation();
  const cases = [
    childCfg({ sandbox: 'read-only', approval: 'never' }), // approval 升级
    childCfg({ network: 'on' }), // 父若 off 则升级（见下单独测）
  ];
  const r = d.start({ parentRunId: 'P', goal: '做点事', parentConfig: PARENT, config: cases[0] });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'PERMISSION_ESCALATION');
  assert.equal(r.escalated[0].dimension, 'approval');
});
test('① 权限不升级：父 off 网络，子 on 被拒；子 off 放行', () => {
  const parent = childCfg({ network: 'off' });
  const d = mkDelegation();
  assert.equal(
    d.start({
      parentRunId: 'P',
      goal: 'a',
      parentConfig: parent,
      config: childCfg({ network: 'on' }),
    }).code,
    'PERMISSION_ESCALATION',
  );
  const ok = d.start({
    parentRunId: 'P',
    goal: 'b',
    parentConfig: parent,
    config: childCfg({ network: 'off' }),
  });
  assert.equal(ok.ok, true);
});
test('① 权限不升级：未知枚举值 fail-closed', () => {
  const d = mkDelegation();
  const r = d.start({
    parentRunId: 'P',
    goal: 'x',
    parentConfig: PARENT,
    config: childCfg({ sandbox: 'god-mode' }),
  });
  assert.equal(r.code, 'PERMISSION_ESCALATION');
});
test('① 等权与更严子配置放行', () => {
  const d = mkDelegation();
  assert.equal(
    d.start({ parentRunId: 'P', goal: 'equal', parentConfig: PARENT, config: childCfg() }).ok,
    true,
  );
  assert.equal(
    d.start({
      parentRunId: 'P',
      goal: 'stricter',
      parentConfig: PARENT,
      config: childCfg({ sandbox: 'read-only', approval: 'always' }),
    }).ok,
    true,
  );
});

// ---- 规则 2：可写文件所有权冲突 ----
test('② 同工作区写路径重叠 → FILE_CLAIM_CONFLICT', () => {
  const d = mkDelegation();
  assert.equal(
    d.start({
      parentRunId: 'P',
      goal: '1',
      parentConfig: PARENT,
      config: childCfg(),
      writePaths: ['C:\\work\\a.js'],
    }).ok,
    true,
  );
  const conflict = d.start({
    parentRunId: 'P',
    goal: '2',
    parentConfig: PARENT,
    config: childCfg(),
    writePaths: ['C:\\work\\a.js'],
  });
  assert.equal(conflict.code, 'FILE_CLAIM_CONFLICT');
});
test('② 目录/文件前缀重叠也判冲突', () => {
  const d = mkDelegation();
  d.start({
    parentRunId: 'P',
    goal: '1',
    parentConfig: PARENT,
    config: childCfg(),
    writePaths: ['C:\\work\\src'],
  });
  const c = d.start({
    parentRunId: 'P',
    goal: '2',
    parentConfig: PARENT,
    config: childCfg(),
    writePaths: ['C:\\work\\src\\index.js'],
  });
  assert.equal(c.code, 'FILE_CLAIM_CONFLICT');
});
test('② 独立 worktree 消除冲突', () => {
  const d = mkDelegation();
  d.start({
    parentRunId: 'P',
    goal: '1',
    parentConfig: PARENT,
    config: childCfg(),
    writePaths: ['C:\\work\\a.js'],
  });
  const c = d.start({
    parentRunId: 'P',
    goal: '2',
    parentConfig: PARENT,
    config: childCfg(),
    worktree: 'C:\\work\\.worktrees\\child2',
    writePaths: ['C:\\work\\a.js'],
  });
  assert.equal(c.ok, true);
  assert.equal(D.allocateWorktree('C:\\work', 'child2'), 'c:/work\\.worktrees\\child2');
});
test('② 不重叠的写路径放行', () => {
  const d = mkDelegation();
  d.start({
    parentRunId: 'P',
    goal: '1',
    parentConfig: PARENT,
    config: childCfg(),
    writePaths: ['C:\\work\\a.js'],
  });
  assert.equal(
    d.start({
      parentRunId: 'P',
      goal: '2',
      parentConfig: PARENT,
      config: childCfg(),
      writePaths: ['C:\\work\\b.js'],
    }).ok,
    true,
  );
});

// ---- 规则 3：父停止级联取消 ----
test('③ cancelParent 级联取消全部后代的模型/审批/进程 handle', () => {
  const d = mkDelegation();
  const fired = [];
  const handles = {
    model: [({ phase }) => fired.push('model:' + phase)],
    approval: [({ phase }) => fired.push('approval:' + phase)],
    process: [({ phase }) => fired.push('process:' + phase)],
  };
  d.start({ parentRunId: 'P', goal: 'c1', parentConfig: PARENT, config: childCfg(), handles });
  d.start({ parentRunId: 'P', goal: 'c2', parentConfig: PARENT, config: childCfg(), handles });
  const r = d.cancelParent('P', 'user-stop');
  assert.equal(r.ok, true);
  assert.equal(r.cancelled.length, 2);
  assert.equal(fired.filter((x) => x === 'model:model').length, 2);
  assert.equal(fired.filter((x) => x === 'approval:approval').length, 2);
  assert.equal(fired.filter((x) => x === 'process:process').length, 2);
  assert.equal(d.snapshot().runs.filter((x) => x.status === 'interrupted').length, 2);
});
test('③ 多级嵌套后代也被级联取消', () => {
  const d = mkDelegation();
  let fires = 0;
  const handles = {
    process: [
      () => {
        fires += 1;
      },
    ],
  };
  d.start({
    parentRunId: 'P',
    goal: 'c1',
    parentConfig: PARENT,
    config: childCfg(),
    handles,
    runId: 'c1',
  });
  d.start({ parentRunId: 'c1', goal: 'grand', parentConfig: PARENT, config: childCfg(), handles });
  const r = d.cancelParent('P');
  assert.equal(r.cancelled.length, 2);
  assert.equal(fires, 2);
});

// ---- 规则 4：并发上限（含父 4 → 子 3） ----
test('④ 子运行并发上限为 3（含父 4）', () => {
  const d = mkDelegation({ maxConcurrentIncludingParent: 4 });
  assert.deepEqual(d.limits(), { maxConcurrent: 4, childSlots: 3 });
  for (let i = 0; i < 3; i += 1)
    assert.equal(
      d.start({
        parentRunId: 'P',
        goal: 'g' + i,
        parentConfig: PARENT,
        config: childCfg(),
        writePaths: [`C:\\work\\f${i}.js`],
      }).ok,
      true,
    );
  const fourth = d.start({
    parentRunId: 'P',
    goal: 'g4',
    parentConfig: PARENT,
    config: childCfg(),
    writePaths: ['C:\\work\\f4.js'],
  });
  assert.equal(fourth.code, 'CONCURRENCY_LIMIT');
});
test('④ 子运行结束后释放并发名额', () => {
  const d = mkDelegation({ maxConcurrentIncludingParent: 4 });
  const r = d.start({ parentRunId: 'P', goal: 'g', parentConfig: PARENT, config: childCfg() });
  d.finish(r.runId, { ok: true });
  assert.equal(d.snapshot().active, 0);
  assert.equal(
    d.start({ parentRunId: 'P', goal: 'g2', parentConfig: PARENT, config: childCfg() }).ok,
    true,
  );
});

// ---- 规则 5：reviewer 不得自批敏感动作 ----
test('⑤ 敏感动作 reviewer===author → REVIEWER_SELF_APPROVAL', () => {
  const d = mkDelegation();
  const r = d.start({
    parentRunId: 'P',
    goal: 'g',
    parentConfig: PARENT,
    config: childCfg(),
    authorId: 'alice',
    reviewerId: 'alice',
  });
  const review = d.submitReview({
    runId: r.runId,
    reviewerId: 'alice',
    sensitive: true,
    verdict: 'approve',
  });
  assert.equal(review.code, 'REVIEWER_SELF_APPROVAL');
  assert.equal(d.status(r.runId).review, null);
});
test('⑤ 非敏感动作自审允许；不同 reviewer 敏感动作允许', () => {
  const d = mkDelegation();
  const r1 = d.start({
    parentRunId: 'P',
    goal: 'g1',
    parentConfig: PARENT,
    config: childCfg(),
    authorId: 'alice',
    reviewerId: 'alice',
  });
  assert.equal(
    d.submitReview({ runId: r1.runId, reviewerId: 'alice', sensitive: false, verdict: 'approve' })
      .ok,
    true,
  );
  const r2 = d.start({
    parentRunId: 'P',
    goal: 'g2',
    parentConfig: PARENT,
    config: childCfg(),
    authorId: 'alice',
    reviewerId: 'bob',
  });
  assert.equal(
    d.submitReview({ runId: r2.runId, reviewerId: 'bob', sensitive: true, verdict: 'approve' }).ok,
    true,
  );
});

// ---- 通用 ----
test('路径正规化：win32 盘符大小写与分隔符统一', () => {
  assert.equal(D.canonicalPath('c:\\WORK\\a/b\\', { platform: 'win32' }), 'c:/work/a/b');
  assert.equal(D.pathsOverlap('C:\\WORK\\A', 'c:\\work\\a', { platform: 'win32' }), true);
  assert.equal(D.pathsOverlap('c:\\work\\a', 'C:/WORK/a/b', { platform: 'win32' }), true);
  assert.equal(D.pathsOverlap('c:\\work\\a', 'c:\\work\\ab', { platform: 'win32' }), false);
});
test('非法参数 fail-closed', () => {
  const d = mkDelegation();
  assert.equal(d.start(null).code, 'BAD_DELEGATION_ARGS');
  assert.equal(d.start({ goal: '' }).code, 'BAD_GOAL');
  assert.equal(d.start({ goal: 'x', writePaths: 'not-array' }).code, 'BAD_WRITE_PATHS');
  assert.equal(d.cancelChild('nope').code, 'NO_SUCH_RUN');
  assert.equal(d.submitReview({ runId: 'nope', reviewerId: 'x' }).code, 'NO_SUCH_RUN');
});

// ---- 集成：orchestrator 父停止级联 ----
test('集成 orchestrator.stop → delegation.cancelParent', async () => {
  const O = await import(mod('electron/manager/orchestrator.mjs'));
  let cancelled = null;
  const delegation = {
    cancelParent: (id, reason) => {
      cancelled = { id, reason };
    },
  };
  const orch = O.createOrchestrator({ delegation, now: () => Date.now() });
  orch.start({ goal: '父任务', durationMs: 5 * 60 * 1000 });
  orch.stop('human', 'immediate');
  assert.ok(cancelled, '应触发级联取消');
  assert.match(cancelled.reason, /parent-stop/);
});
test('集成 orchestrator 未注入 delegation 时行为不变', async () => {
  const O = await import(mod('electron/manager/orchestrator.mjs'));
  const orch = O.createOrchestrator({ now: () => Date.now() });
  const snap = orch.start({ goal: '父任务', durationMs: 5 * 60 * 1000 });
  assert.equal(snap.status, 'planning');
  assert.equal(orch.stop('human', 'immediate').status, 'done');
});
