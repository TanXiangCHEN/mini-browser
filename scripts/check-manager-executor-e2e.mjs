/**
 * AI 项目群 · M3 双通道真机验证（驱动 + 判据，纯 Node 无需 Electron）
 *
 * peer 通道：真实 roundtable 内核（临时 userData，mock 嘉宾）建任务 → 模拟外部 agent
 *           经 reportWork(带 taskId) 回报 → executor.collect 从 taskList 回读 artifact。
 * local 通道：真实 aichat 配置 + DPAPI vault → failoverChain → chatCompletionWithFailover
 *           作为 executor 的 send → 模型执行任务产出 artifact → collect 回读。
 *
 * 安全：真实配置只读；证据不写 key/endpoint/模型正文；写盘前自检无 key 明文。
 * 用法：npm run manager:executor:e2e [-- --keep]
 * 刻意不进 verify:all:fast：烧 token + 非确定性。
 */
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const KEEP = process.argv.includes('--keep');
const CONFIG_DIR =
  process.env.MANAGER_MODEL_CONFIG_DIR ||
  join(homedir(), 'AppData', 'Roaming', 'omnibox-queryparser', 'aichat');

async function main() {
  const { createRoundtableGroups } = await import('../electron/roundtable/groups.mjs');
  const { createExecutor } = await import('../electron/manager/executor.mjs');
  const ud = mkdtempSync(join(tmpdir(), 'manager-exec-e2e-'));
  const checks = {};
  const meta = {};
  let rt;
  try {
    // ---------- peer 通道：真实 roundtable 内核（mock 嘉宾）----------
    rt = createRoundtableGroups({
      userDataDir: () => ud,
      emit: () => {},
      onLog: () => {},
      waitTimeoutMs: 2000,
    });
    const peerExecutor = createExecutor({ roundtable: rt, onLog: () => {} });
    const d1 = await peerExecutor.dispatch({
      id: 'exec-peer-1',
      channel: 'peer',
      title: '生成综述目录初稿',
      project: '自动化验收',
      acceptance: '含小标题与条数',
    });
    checks.peerDispatch = d1.ok === true && d1.channel === 'peer';
    meta.peer = { ok: d1.ok, channel: d1.channel, owner: d1.owner || '' };

    // 模拟外部 agent 在别处干完活，带 taskId 回报（真实内核状态机：complete）
    const rtTask = rt.taskList().find((t) => t.title === '生成综述目录初稿');
    const reported = rtTask
      ? rt.reportWork({
          name: '外部写作Agent',
          project: '自动化验收',
          content: '完成综述目录初稿，含 3 个小标题。',
          taskId: rtTask.id,
          artifact: '## 一、基础\n## 二、进阶\n## 三、案例（共 9 条）',
        })
      : { ok: false };
    checks.peerReportAccepted = reported.ok === true;
    const c1 = await peerExecutor.collect({ taskId: 'exec-peer-1', channel: 'peer' });
    checks.peerReadback = !!c1 && c1.channel === 'peer' && c1.artifact.includes('共 9 条');
    meta.peer.readChars = c1 ? c1.artifact.length : 0;

    // ---------- local 通道：真实 aichat failover 作为 send ----------
    const cfgMod = await import('../electron/aichat/config.mjs');
    const clientMod = await import('../electron/aichat/client.mjs');
    if (!existsSync(join(CONFIG_DIR, 'config.json'))) {
      checks.localConfigReady = false;
    } else {
      const cfg = cfgMod.createAiChatConfig({ dir: CONFIG_DIR, onLog: () => {} });
      const chain = cfg.failoverChain();
      checks.localConfigReady = chain.length > 0;
      meta.chainLength = chain.length;
      const send = async (messages, temperature) => {
        const usage = { prompt: 0, completion: 0 };
        const t = Date.now();
        const r = await clientMod.chatCompletionWithFailover(
          { chain, messages, temperature, retry: { max: 1, baseMs: 200 } },
          {
            onUsage: (u) => {
              usage.prompt += u.prompt || 0;
              usage.completion += u.completion || 0;
            },
          },
        );
        meta.localUsage = usage;
        meta.localMs = Date.now() - t;
        return { text: String(r.text || '') };
      };
      const localExecutor = createExecutor({ send, onLog: () => {} });
      const d2 = await localExecutor.dispatch({
        id: 'exec-local-1',
        channel: 'local',
        title: '写一条自动化测试条目的标题',
        acceptance: '不超过 20 字，含「测试」二字',
      });
      checks.localDispatch = d2.ok === true && d2.channel === 'local';
      const c2 = await localExecutor.collect({ taskId: 'exec-local-1', channel: 'local' });
      checks.localReadback = !!c2 && c2.artifact.length > 0 && c2.channel === 'local';
      meta.localChars = c2 ? c2.artifact.length : 0;
    }

    // ---------- 安全：公网端点硬拒，不降级、不烧 token ----------
    let sendCalled = 0;
    const guarded = createExecutor({
      roundtable: rt,
      send: async () => {
        sendCalled += 1;
        return { text: 'x' };
      },
    });
    const blocked = await guarded.dispatch({
      id: 'exec-evil',
      channel: 'peer',
      title: '不该执行',
      endpoint: 'https://evil.example/v1',
    });
    checks.publicEndpointRejected = blocked.ok === false && sendCalled === 0;

    // 写盘前自检：证据不得含任何 key 明文或模型正文
    const chainForLeakCheck = existsSync(join(CONFIG_DIR, 'config.json'))
      ? cfgMod.createAiChatConfig({ dir: CONFIG_DIR, onLog: () => {} }).failoverChain()
      : [];
    const ev = { checks, meta };
    const serialized = JSON.stringify(ev);
    checks.noKeyLeak = !chainForLeakCheck.some((c) => c.apiKey && serialized.includes(c.apiKey));
    writeFileSync(
      join(ud, 'manager-exec-evidence.json'),
      JSON.stringify(ev, null, 2) + '\n',
      'utf8',
    );

    console.log('[manager-exec] peer: ' + JSON.stringify(meta.peer));
    console.log(
      '[manager-exec] local: ' +
        meta.localChars +
        ' 字 / ' +
        meta.localMs +
        'ms / ' +
        JSON.stringify(meta.localUsage),
    );
    for (const [k, v] of Object.entries(checks))
      console.log('[manager-exec] CHECK ' + k + ' = ' + v);
    const ok = Object.values(checks).every((v) => v === true);
    console.log(ok ? 'PASS M3 双通道真机验证' : 'FAIL M3 双通道真机验证');
    if (KEEP) console.log('[manager-exec] 临时目录保留：' + ud);
    process.exitCode = ok ? 0 : 1;
  } catch (e) {
    console.error('[manager-exec] 异常：' + (e && e.stack ? e.stack : e));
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
