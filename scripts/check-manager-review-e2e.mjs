/**
 * AI 项目群 · M4 审核回写闭环真机验证（驱动 + 判据，纯 Node 无需 Electron）
 *
 * 用真实 roundtable 内核（临时 userData，mock 嘉宾经 reportWork 回报），
 * 跑完整闭环：规划 → 派单(create) → 嘉宾回报(done) → 回收 → 模型审核
 *   → 内核 accept / reject → 驳回回炉 → 重派通过；
 * 另验证人工否决 origin:human 与内核动作失败 fail-closed。
 *
 * 全程不烧 token（reviewer 注入假模型）、不写真实配置、证据只记归因。
 * 用法：npm run manager:review:e2e [-- --keep]
 * 刻意不进 verify:all:fast：起真实内核 + 临时落盘，归 e2e 类。
 */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEEP = process.argv.includes('--keep');

async function main() {
  const { createRoundtableGroups } = await import('../electron/roundtable/groups.mjs');
  const { createExecutor } = await import('../electron/manager/executor.mjs');
  const { createOrchestrator } = await import('../electron/manager/orchestrator.mjs');
  const { createMemoryStore } = await import('../electron/manager/store.mjs');

  const ud = mkdtempSync(join(tmpdir(), 'manager-review-e2e-'));
  const checks = {};
  const meta = { actions: [], events: [] };
  let rt;
  try {
    rt = createRoundtableGroups({
      userDataDir: () => ud,
      emit: () => {},
      onLog: () => {},
      waitTimeoutMs: 2000,
    });

    let t = 1_000_000;
    let verdict = { verdict: 'fail', reasons: ['缺少验收要点'] };
    const executor = createExecutor({ roundtable: rt, onLog: () => {} });
    const orch = createOrchestrator({
      now: () => t,
      planner: {
        plan: async () => [
          {
            id: 'rev-1',
            title: '生成文献综述目录',
            channel: 'peer',
            project: 'M4审核回写',
            acceptance: '含至少两个小标题',
          },
        ],
      },
      executor,
      reviewer: { review: async () => verdict },
      store: createMemoryStore(),
      idGen: () => 'run-review-e2e',
      limits: {
        defaultDurationMs: 3_600_000,
        defaultConcurrency: 1,
        defaultMaxAttempts: 3,
      },
      onLog: (e) => {
        meta.events.push(e.event);
        if (e.action) meta.actions.push(e.action);
      },
    });

    orch.start({ goal: '真机审核回写闭环' });
    await orch.tick(); // planning → running，peer create
    const rtTask = rt.taskList().find((x) => x.title === '生成文献综述目录');
    checks.peerCreated = !!rtTask && rtTask.status === 'open';
    meta.firstRtId = rtTask?.id || '';

    // 模拟外部嘉宾带 taskId 回报，内核任务 → done
    const reported = rtTask
      ? rt.reportWork({
          name: '外部写作Agent',
          project: 'M4审核回写',
          content: '完成综述目录初稿。',
          taskId: rtTask.id,
          artifact: '## 一、基础\n（仅一个小标题）',
        })
      : { ok: false };
    checks.guestReported = reported.ok === true;
    await orch.tick(); // collect → reviewer(fail) → 内核 reject
    const afterReject = rt.taskList().find((x) => x.id === rtTask?.id);
    meta.afterReject = {
      status: afterReject?.status || '',
      note: String(afterReject?.note || '').slice(0, 60),
      taskStatus: orch.tasks()[0]?.status || '',
      attempts: orch.tasks()[0]?.attempts || 0,
    };
    checks.kernelRejected =
      afterReject?.status === 'open' &&
      String(afterReject?.note || '').includes('缺少验收要点') &&
      orch.tasks()[0]?.status === 'pending' &&
      orch.tasks()[0]?.attempts === 1;

    // 下一 tick 重派（复用被 reject 回 open 的内核任务）
    t += 1;
    await orch.tick();
    const retryTask = rt.taskList().find((x) => x.title === '生成文献综述目录');
    checks.retryReused =
      !!retryTask && retryTask.status === 'open' && orch.tasks()[0]?.status === 'inflight';
    meta.retryRtId = retryTask?.id || '';

    if (retryTask) {
      rt.reportWork({
        name: '外部写作Agent',
        project: 'M4审核回写',
        content: '按驳回理由补齐小标题。',
        taskId: retryTask.id,
        artifact: '## 一、基础\n## 二、进阶\n## 三、案例（共 9 条）',
      });
    }
    verdict = { verdict: 'pass', reasons: [] };
    await orch.tick(); // collect → reviewer(pass) → 内核 accept
    const accepted = rt.taskList().find((x) => x.id === retryTask?.id);
    checks.kernelAccepted =
      accepted?.status === 'accepted' &&
      orch.tasks()[0]?.status === 'accepted' &&
      meta.events.includes('task:accepted');
    meta.acceptedArtifact = String(accepted?.artifact || '').length;

    // 人工否决：先让编排器自己派单建内核任务，再让嘉宾回报使其 done，
    // 然后把编排任务置 review → rejectHuman 回写到同一个 done 任务。
    const hStore = createMemoryStore();
    const humanOrch = createOrchestrator({
      now: () => t,
      planner: { plan: async () => [{ id: 'rev-human', title: '人工否决任务', channel: 'peer' }] },
      executor: createExecutor({ roundtable: rt, onLog: () => {} }),
      reviewer: { review: async () => ({ verdict: 'pass', reasons: [] }) },
      store: hStore,
      idGen: () => 'run-human-e2e',
      limits: { defaultDurationMs: 3_600_000, defaultConcurrency: 1 },
    });
    humanOrch.start({ goal: '人工否决' });
    await humanOrch.tick(); // 派单 → 内核 create（唯一映射入口）
    const hRt = rt.taskList().find((x) => x.title === '人工否决任务');
    rt.reportWork({
      name: '外部写作Agent',
      project: 'M4审核回写',
      content: '待人工判定。',
      taskId: hRt?.id,
      artifact: '待判定成果',
    });
    const hList = hStore.getTasks('run-human-e2e');
    hList[0].status = 'review';
    hList[0].artifact = '待判定成果';
    hStore.saveTasks('run-human-e2e', hList);
    await humanOrch.rejectHuman('rev-human', '客户要求重做', 'alice');
    const hTask = humanOrch.tasks()[0];
    checks.humanVeto =
      hTask?.reviewOrigin === 'human' &&
      String(hTask?.note || '').includes('alice') &&
      humanOrch.audit().some((e) => e.event === 'task:rejected' && e.origin === 'human');
    meta.humanNote = String(hTask?.note || '').slice(0, 80);

    // 内核动作失败 fail-closed：独立 executor + 一个 accept 恒失败的内核门
    const failOrch = createOrchestrator({
      now: () => t,
      planner: { plan: async () => [{ id: 'rev-fail', title: '内核失败任务', channel: 'peer' }] },
      executor: createExecutor({
        roundtable: {
          taskAction: async (i) => {
            if (i.action === 'create')
              return { ok: true, task: { id: 'rt-fail', status: 'open', note: '', artifact: '' } };
            return { ok: false, error: '内核拒绝验收' };
          },
          taskList: () => [{ id: 'rt-fail', status: 'done', artifact: '成果' }],
        },
        onLog: () => {},
      }),
      reviewer: { review: async () => ({ verdict: 'pass', reasons: [] }) },
      store: createMemoryStore(),
      idGen: () => 'run-fail-e2e',
      limits: { defaultDurationMs: 3_600_000 },
    });
    failOrch.start({ goal: 'fail-closed' });
    await failOrch.tick();
    await failOrch.tick();
    checks.gateFailClosed =
      failOrch.tasks()[0]?.status === 'pending' &&
      failOrch.state().stats.accepted === 0 &&
      failOrch.audit().some((e) => e.event === 'task:gate-failed');

    // 证据自检：不得含 apiKey / token 明文（本脚本不读真实配置，这层是双保险）
    const ev = { checks, meta };
    const serialized = JSON.stringify(ev);
    checks.noSecretLeak = !/apiKey|Bearer |sk-[A-Za-z0-9]{16,}/i.test(serialized);
    writeFileSync(
      join(ud, 'manager-review-evidence.json'),
      JSON.stringify(ev, null, 2) + '\n',
      'utf8',
    );

    for (const [k, v] of Object.entries(checks)) console.log('[review] CHECK ' + k + ' = ' + v);
    console.log('[review] meta = ' + JSON.stringify(meta));
    const ok = Object.values(checks).every((v) => v === true);
    console.log(ok ? 'PASS M4 审核回写闭环真机验证' : 'FAIL M4 审核回写闭环真机验证');
    if (KEEP) console.log('[review] 临时目录保留：' + ud);
    process.exitCode = ok ? 0 : 1;
  } catch (e) {
    console.error('[review] 异常：' + (e && e.stack ? e.stack : e));
    process.exitCode = 1;
  } finally {
    if (rt && typeof rt.close === 'function') {
      try {
        rt.close();
      } catch {
        /* ignore */
      }
    }
    if (!KEEP) {
      try {
        rmSync(ud, { recursive: true, force: true });
      } catch {
        /* Win 句柄延迟 */
      }
    }
  }
}

await main();
