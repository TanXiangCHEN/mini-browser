/**
 * AI 项目群 · M6 完整 run 真机验收（Electron 子进程）
 *
 * 在真实 Electron 主进程里装配完整链路（不加载项目 main.mjs、不开 bridge）：
 *   真实 userData/aichat/config.json → DPAPI vault 解 key → failoverChain
 *   → 真实 chatCompletionWithFailover 驱动 planner / reviewer
 *   → 真实 roundtable 内核建单 / mock 嘉宾 reportWork 回报
 *   → orchestrator tick 推进到 done → summarizer 落盘 summary.md + evidence.json
 *   → 群内 /report 汇报
 *
 * 安全边界（不可放宽）：
 *   1. apiKey 只在内存，证据只记 id/host/model/token/耗时，写盘前自检无 key 明文；
 *   2. 配置目录只读，证据写临时目录；不改任何用户配置文件；
 *   3. 倒计时用注入的假 clock 加速，不真的等 5 分钟，但 tick 语义与生产一致；
 *   4. 无 BrowserWindow，末尾 process.exit(0) 避免 Electron 常驻。
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.MANAGER_RUN_E2E_ROOT;
const CONFIG_DIR = process.env.MANAGER_RUN_E2E_CONFIG_DIR;
const UD = process.env.MANAGER_RUN_E2E_UD;
const log = (m) => console.log('[manager-run] ' + m);
const mod = (rel) => pathToFileURL(join(ROOT, rel)).href;

function hostOf(endpoint) {
  try {
    return new URL(endpoint).host;
  } catch {
    return '(invalid)';
  }
}

async function main() {
  const cfgMod = await import(mod('electron/aichat/config.mjs'));
  const clientMod = await import(mod('electron/aichat/client.mjs'));
  const orchMod = await import(mod('electron/manager/orchestrator.mjs'));
  const plannerMod = await import(mod('electron/manager/planner.mjs'));
  const reviewerMod = await import(mod('electron/manager/reviewer.mjs'));
  const executorMod = await import(mod('electron/manager/executor.mjs'));
  const storeMod = await import(mod('electron/manager/store.mjs'));
  const summarizerMod = await import(mod('electron/manager/summarizer.mjs'));
  const groupsMod = await import(mod('electron/roundtable/groups.mjs'));

  const cfg = cfgMod.createAiChatConfig({ dir: CONFIG_DIR, onLog: () => {} });
  const chain = cfg.failoverChain();
  const ev = {
    node: process.version,
    electron: process.versions.electron || '(node)',
    chainLength: chain.length,
    chainMeta: chain.map((c) => ({
      id: c.id,
      host: hostOf(c.endpoint),
      model: c.model,
      hasKey: !!c.apiKey,
    })),
    checks: {},
    meta: {},
    error: '',
  };

  try {
    if (!chain.length) throw new Error('failoverChain 为空：真实配置没有可用连接');
    ev.checks.chainReady = true;

    // 真实模型 send（failover），带 token 归因
    const usage = { prompt: 0, completion: 0 };
    const send = async (messages, temperature) => {
      const r = await clientMod.chatCompletionWithFailover(
        { chain, messages, temperature, retry: { max: 1, baseMs: 200 } },
        {
          onUsage: (u) => {
            usage.prompt += u.prompt || 0;
            usage.completion += u.completion || 0;
          },
        },
      );
      return { text: String(r.text || '') };
    };

    // 真实 roundtable 内核（临时 userData）+ mock 嘉宾回报
    // 包装 taskAction 记录审核动作：真机要证明 accept/reject 真的回写了内核，
    // 而不是只看模型恰好判了 pass（模型误判是已知边界，不宣称准确率）。
    const gateActions = [];
    const rtRaw = groupsMod.createRoundtableGroups({
      userDataDir: () => UD,
      emit: () => {},
      onLog: () => {},
      waitTimeoutMs: 2000,
    });
    const rt = {
      ...rtRaw,
      taskAction: async (input) => {
        const r = await rtRaw.taskAction(input);
        if (input.action === 'accept' || input.action === 'reject')
          gateActions.push({ action: input.action, taskId: input.taskId, ok: r?.ok === true });
        return r;
      },
    };

    // 假 clock 加速倒计时
    let t = 1_000_000;
    const now = () => t;
    const events = [];
    const plannedArtifacts = [];

    const planner = plannerMod.createPlanner({ send, onLog: () => {} });
    const reviewer = reviewerMod.createReviewer({ send, onLog: () => {} });
    const executor = executorMod.createExecutor({ send, roundtable: rt, onLog: () => {} });
    const store = storeMod.createMemoryStore();
    const summarizer = summarizerMod.createSummarizer({
      dir: join(UD, 'runs'),
      report: (input) => rt.reportWork(input),
      now,
    });
    const orch = orchMod.createOrchestrator({
      now,
      planner,
      executor,
      reviewer,
      store,
      idGen: () => 'run-e2e-6',
      onLog: (e) => events.push(e.event),
      limits: {
        defaultDurationMs: 5 * 60 * 1000, // 最小合法窗口，用假 clock 加速
        defaultConcurrency: 1,
        defaultGraceMs: 120 * 1000,
        defaultMaxAttempts: 3,
      },
    });

    const goal = '写一段 30 字以内的自动化验收演示说明，直接给出正文';
    orch.start({ goal, channels: ['peer'], durationMs: 5 * 60 * 1000 });
    await orch.tick(); // planning → running，planner 真实拆任务 + peer create
    ev.meta.afterPlan = { status: orch.state().status, planned: orch.state().stats.planned };
    ev.checks.planned = orch.state().stats.planned >= 1;

    // mock 嘉宾：roundtable 里已建的任务，带 taskId 回报一个明确的成果
    const rtTask = rt.taskList().find((x) => x.project === 'general' || !!x.title);
    if (rtTask) {
      rt.reportWork({
        name: '外部写作Agent',
        project: rtTask.project || '自动化验收',
        content: '按任务要求给出验收演示说明正文。',
        taskId: rtTask.id,
        artifact: '这是一段用于自动化验收的演示说明正文，包含可核对的具体内容。',
      });
      plannedArtifacts.push(rtTask.id);
    }
    await orch.tick(); // collect → reviewer（真实模型验收）→ 内核 accept/reject
    ev.meta.afterReview = {
      status: orch.tasks()[0]?.status,
      attempts: orch.tasks()[0]?.attempts || 0,
      reviewOrigin: orch.tasks()[0]?.reviewOrigin || '',
    };

    // 真机判据是「审核闭环真实发生并回写内核」，不是「模型恰好判 pass」——
    // 模型可能基于验收标准驳回，那是合理行为（规划已声明不宣称准确率）。
    ev.checks.reviewed =
      gateActions.some((a) => a.action === 'accept' || a.action === 'reject') &&
      (events.includes('task:accepted') || events.includes('task:rejected'));
    ev.meta.gateActions = gateActions;
    ev.meta.reviewEvents = events.filter(
      (e) => e.startsWith('task:accepted') || e.startsWith('task:rejected'),
    );
    ev.meta.finalTaskStatus = orch.tasks()[0]?.status;

    // 倒计时到点 → draining → done（假 clock 加速）
    t += 5 * 60 * 1000;
    await orch.tick();
    ev.meta.afterDeadline = orch.state().status;
    t += 120 * 1000;
    await orch.tick();
    const state = orch.state();
    ev.checks.runDone = state.status === 'done' && !!state.summary;
    ev.meta.endReason = state.endReason;
    ev.meta.stats = state.stats;

    // summarizer 落盘 + 群汇报
    const report = summarizer.writeReport(state.summary, orch.audit());
    ev.checks.reportWritten = report.ok === true;
    ev.meta.reportPaths = report.ok
      ? {
          summary: report.summaryPath.replace(/\\/g, '/').split('/').slice(-2).join('/'),
          evidence: report.evidencePath.replace(/\\/g, '/').split('/').slice(-2).join('/'),
        }
      : null;
    const announced = await summarizer.announce(state.summary);
    ev.checks.announced = announced.ok === true;
    ev.meta.usage = usage;

    try {
      rt.close();
    } catch {
      /* ignore */
    }
  } catch (e) {
    ev.error = String(e?.stack || e).slice(0, 800);
  }

  // 脱敏自检：证据不得含任何 key 明文
  const serialized = JSON.stringify(ev, null, 2);
  const leaked = chain.some((c) => c.apiKey && serialized.includes(c.apiKey));
  if (leaked) {
    console.error('[manager-run] FATAL 证据含 key 明文，拒绝写盘');
    process.exit(2);
  }
  ev.checks.noKeyLeak = !leaked;
  writeFileSync(join(UD, 'manager-run-evidence.json'), JSON.stringify(ev, null, 2) + '\n', 'utf8');
  log('证据已写盘（脱敏，0 key 明文）');
}

await main();
process.exit(0);
