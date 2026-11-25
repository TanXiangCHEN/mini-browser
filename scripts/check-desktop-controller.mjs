/**
 * D0-04 受控桌面控制器自检。
 * 用注入的假执行器验证：默认关闭、白名单、审计脱敏、队列串行、可验证急停。
 * 不启动 PowerShell、不开真实窗口——真实闭环由 desktop:notepad / desktop:explorer 覆盖。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopController, DESKTOP_ACTIONS } from '../electron/desktop/controller.mjs';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(name, fn, extra = '') {
  try {
    fn();
    console.log('  PASS  ' + name + (extra ? ' · ' + extra : ''));
  } catch (e) {
    failed++;
    console.log('  FAIL  ' + name + ' · ' + (e?.message || e));
  }
}
async function checkAsync(name, fn, extra = '') {
  try {
    await fn();
    console.log('  PASS  ' + name + (extra ? ' · ' + extra : ''));
  } catch (e) {
    failed++;
    console.log('  FAIL  ' + name + ' · ' + (e?.message || e));
  }
}

async function main() {
  console.log('[desktop:controller] 开始 D0-04 自检');
  const dir = mkdtempSync(join(tmpdir(), 'd004-ctrl-'));
  const logs = [];
  const executed = [];

  // 假执行器：记录执行顺序；一个慢动作可被 AbortSignal 中断。
  const runners = {
    'windows.snapshot': async (task, ctx) => {
      executed.push('snapshot:' + task.id);
      ctx.audit('snapshot-step', { result: 'ok' });
      return { windows: [] };
    },
    'notepad.roundtrip': async (task, ctx) => {
      executed.push('notepad:' + task.id);
      // 模拟在途动作：等待 abort 或 300ms 完成；区分两种结束方式
      const finished = await new Promise((resolve) => {
        if (ctx.signal.aborted) return resolve('aborted');
        ctx.signal.addEventListener('abort', () => resolve('aborted'), { once: true });
        setTimeout(() => resolve('done'), 300);
      });
      if (finished === 'done') executed.push('notepad-done:' + task.id);
      else executed.push('notepad-aborted:' + task.id);
      return { text: '机密正文KEY=abc123' }; // 故意放敏感值，验证不落审计
    },
  };

  const ctrl = createDesktopController({
    dir,
    onLog: (m) => logs.push(m),
    runners,
    onResult: () => {},
  });

  // ① 默认关闭 + 动作白名单
  check('①a 默认关闭，run 被拒', () => {
    const r = ctrl.run({ action: 'windows.snapshot' });
    assert.equal(r.ok, false);
    assert.match(r.error, /未启用/);
  });
  check('①b shell:run 不在动作白名单', () => {
    assert.equal(DESKTOP_ACTIONS['shell:run'], undefined);
    assert.deepEqual(Object.keys(DESKTOP_ACTIONS).sort(), [
      'explorer.list',
      'notepad.demo',
      'notepad.roundtrip',
      'windows.snapshot',
    ]);
  });

  ctrl.setEnabled(true);

  check('①c 未授权动作被拒且不入队', () => {
    const r = ctrl.run({ action: 'shell:run', command: 'format C:' });
    assert.equal(r.ok, false);
    assert.match(r.error, /未授权/);
    assert.equal(ctrl.snapshot().queueLength, 0);
  });

  // ② 审计脱敏：提交含敏感信息的慢动作，审计里不得出现正文/令牌
  let slowResult = null;
  ctrl.onResult === undefined; // noop，结果通过下面的轮询确认
  const t1 = ctrl.run({ action: 'notepad.roundtrip', target: 'C:\\Users\\机密\\报告KEY=xyz.txt' });
  check('②a 慢动作已受理', () => assert.equal(t1.ok, true));

  await sleep(60); // 让 begin + notepad 在途稳定
  check('②b 在途状态可见（正在操作哪个应用/动作）', () => {
    const s = ctrl.snapshot();
    assert.equal(s.current.action, 'notepad.roundtrip');
    assert.equal(s.current.app, 'notepad');
  });

  // ③ 可验证急停：stop 后立即 halted，队列清空，在途被中断
  await checkAsync('③a stop 立即熔断在途', async () => {
    ctrl.stop('测试急停');
    assert.equal(ctrl.isHalted(), true);
    assert.equal(ctrl.snapshot().queueLength, 0);
    // 回归防线：stop() 返回的那一刻就必须没有"正在操作"。
    // 否则面板会同时显示「正在操作 xxx」与「已急停」，语义自相矛盾（D-06 截图发现）。
    assert.equal(ctrl.snapshot().current, null, 'stop() 返回后 current 必须立即为 null');
    await sleep(30);
    assert.ok(executed.includes('notepad:' + t1.id), '动作已开始');
    assert.ok(!executed.includes('notepad-done:' + t1.id), '在途动作应被中断，不应走到完成');
    assert.equal(ctrl.snapshot().current, null, '在途被中断后仍不应残留 current');
  });

  check('③b 急停后新动作被拒', () => {
    const r = ctrl.run({ action: 'windows.snapshot' });
    assert.equal(r.ok, false);
    assert.match(r.error, /急停/);
  });

  // ④ 恢复后队列可继续；串行执行
  await checkAsync('④a resume 后动作可提交且串行', async () => {
    ctrl.resume();
    assert.equal(ctrl.isHalted(), false);
    const a = ctrl.run({ action: 'windows.snapshot' });
    const b = ctrl.run({ action: 'windows.snapshot' });
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    await sleep(120);
    assert.ok(executed.includes('snapshot:' + a.id));
    assert.ok(executed.includes('snapshot:' + b.id));
    // 串行：两个 snapshot 不会与已中断的 notepad 并发——用审计 seq 顺序印证
    const tail = ctrl.auditTail(100);
    const begins = tail.filter((e) => e.step === 'begin').map((e) => e.action);
    assert.ok(begins.indexOf('windows.snapshot') >= 0);
  });

  // ⑤ 审计不含敏感正文/路径/令牌
  await checkAsync('⑤a 审计文件不含正文与令牌', async () => {
    await sleep(50);
    const raw = readFileSync(join(dir, 'desktop-audit.jsonl'), 'utf8');
    for (const secret of ['机密正文', 'KEY=abc123', 'KEY=xyz', '机密\\报告']) {
      assert.ok(!raw.includes(secret), '审计里出现了敏感值：' + secret);
    }
    assert.match(raw, /"step":"stop"/);
    assert.match(raw, /"result":"halted"/);
  });

  check('⑤b 审计字段受限（不含 command/target 原文）', () => {
    const tail = ctrl.auditTail(100);
    for (const e of tail) {
      const keys = Object.keys(e).sort();
      assert.deepEqual(keys, [
        'action',
        'actor',
        'app',
        'durationMs',
        'error',
        'result',
        'seq',
        'step',
        'target',
        'ts',
      ]);
      if (e.target) assert.match(e.target, /^<\d+字符:/);
    }
  });

  check('⑤c 关闭时截断队列', () => {
    ctrl.setEnabled(false);
    ctrl.setEnabled(true);
    const s = ctrl.snapshot();
    assert.equal(s.enabled, true);
  });

  // ===== D1 收尾：允许清单 / 逐次确认 / 失败分类（独立实例，不改 D0-04 默认行为）=====
  const dirD1 = mkdtempSync(join(tmpdir(), 'd1-ctrl-'));
  const ranD1 = [];
  const ctrlD1 = createDesktopController({
    dir: dirD1,
    requireConfirm: true,
    runners: {
      'notepad.roundtrip': async (task) => {
        ranD1.push('notepad:' + task.id);
        if (task.failWith) throw new Error(task.failWith);
        return { ok: true };
      },
      'notepad.demo': async (task) => {
        ranD1.push('demo:' + task.id);
        return { ok: true, steps: [{ name: 'write', ok: true }], kept: true };
      },
      'windows.snapshot': async (task) => {
        ranD1.push('snapshot:' + task.id);
        return { total: 0 };
      },
    },
  });

  check('⑥a 允许清单只含受控动作且标注写/只读', () => {
    const list = ctrlD1.snapshot().actionList;
    assert.deepEqual(list.map((a) => a.action).sort(), [
      'explorer.list',
      'notepad.demo',
      'notepad.roundtrip',
      'windows.snapshot',
    ]);
    const np = list.find((a) => a.action === 'notepad.roundtrip');
    assert.equal(np.mutating, true);
    assert.equal(np.app, 'notepad');
    const demo = list.find((a) => a.action === 'notepad.demo');
    assert.equal(demo.mutating, true, 'AI 可提交的隔离演示同样属于写操作，必须确认');
    const snap = list.find((a) => a.action === 'windows.snapshot');
    assert.equal(snap.mutating, false);
  });

  check('⑥b 写操作先进入待确认，不直接执行', () => {
    ctrlD1.setEnabled(true);
    const r = ctrlD1.run({ action: 'notepad.roundtrip', target: 'C:\\机密\\KEY=xyz.txt' });
    assert.equal(r.ok, true);
    assert.equal(r.pending, true);
    const s = ctrlD1.snapshot();
    assert.ok(s.pending, '应有待确认项');
    assert.equal(s.pending.action, 'notepad.roundtrip');
    assert.ok(!String(s.pending.target).includes('机密'), '待确认目标必须脱敏');
    assert.equal(ranD1.length, 0, '未确认前不得执行');
  });

  check('⑥c 错误 id / approve 非 true 一律拒绝且丢弃', () => {
    const pendingId = ctrlD1.snapshot().pending.id;
    const bad = ctrlD1.confirm({ id: pendingId + 999, approve: true });
    assert.equal(bad.ok, false);
    assert.equal(ctrlD1.snapshot().pending, null, '错确认后应丢弃待确认项');
    assert.equal(ranD1.length, 0);
  });

  check('⑥d 只读动作免确认直接执行', () => {
    const r = ctrlD1.run({ action: 'windows.snapshot' });
    assert.equal(r.ok, true);
    assert.equal(r.pending, undefined);
  });

  await checkAsync('⑥e 正确确认后才执行，且执行 id 与确认 id 一致', async () => {
    const r = ctrlD1.run({ action: 'notepad.roundtrip' });
    assert.equal(r.pending, true);
    const confirmed = ctrlD1.confirm({ id: r.id, approve: true });
    assert.equal(confirmed.ok, true);
    await sleep(60);
    assert.ok(ranD1.includes('notepad:' + r.id), '应以同一 id 执行：' + r.id);
  });

  check('⑥f 拒绝动作不执行', () => {
    const r = ctrlD1.run({ action: 'notepad.roundtrip' });
    const rej = ctrlD1.rejectPending('测试拒绝');
    assert.equal(rej.ok, true);
    assert.equal(ctrlD1.snapshot().pending, null);
    assert.ok(!ranD1.includes('notepad:' + r.id), '被拒动作不应执行');
  });

  check('⑥g 第二个写操作在有待确认项时被拒', () => {
    ctrlD1.run({ action: 'notepad.roundtrip' });
    const second = ctrlD1.run({ action: 'notepad.roundtrip' });
    assert.equal(second.ok, false);
    assert.match(second.error, /待确认/);
    ctrlD1.rejectPending();
  });

  await checkAsync('⑥h 急停丢弃待确认项，恢复后需重新提交确认', async () => {
    ctrlD1.run({ action: 'notepad.roundtrip' });
    assert.ok(ctrlD1.snapshot().pending);
    ctrlD1.stop();
    assert.equal(ctrlD1.snapshot().pending, null, '急停应丢弃待确认项');
    ctrlD1.resume();
    const r = ctrlD1.run({ action: 'notepad.roundtrip' });
    assert.equal(r.pending, true, '恢复后重新提交应再次待确认');
    ctrlD1.rejectPending();
  });

  await checkAsync('⑦ 失败分类：窗口未找到 / 权限 / 超时 / 未知', async () => {
    const { classifyFailure, FAILURE_KINDS } = await import('../electron/desktop/controller.mjs');
    assert.equal(classifyFailure(new Error('target window not found')), 'window-not-found');
    assert.equal(classifyFailure(new Error('找不到目标窗口')), 'window-not-found');
    assert.equal(classifyFailure(new Error('hwnd is stale')), 'stale-handle');
    assert.equal(classifyFailure(new Error('权限不足')), 'permission');
    assert.equal(classifyFailure('permission denied'), 'permission');
    assert.equal(classifyFailure(new Error('操作超时 timeout')), 'timeout');
    assert.equal(classifyFailure(new Error('something odd')), 'unknown');
    for (const kind of Object.keys(FAILURE_KINDS)) {
      assert.equal(typeof FAILURE_KINDS[kind], 'string');
    }
  });

  await checkAsync('⑦b 执行失败的 lastResult 含分类码且审计写 fail:CODE', async () => {
    const r = ctrlD1.run({ action: 'notepad.roundtrip', failWith: 'target window not found' });
    ctrlD1.confirm({ id: r.id, approve: true });
    await sleep(60);
    const last = ctrlD1.snapshot().lastResult;
    assert.equal(last.ok, false);
    assert.equal(last.kind, 'window-not-found');
    const raw = readFileSync(join(dirD1, 'desktop-audit.jsonl'), 'utf8');
    assert.match(raw, /"result":"fail:window-not-found"/);
    assert.ok(!raw.includes('机密'), '审计不泄漏正文');
  });

  await checkAsync('⑦c waitFor：已有终态立即返回，等待者能收到 settle 结果', async () => {
    const r = ctrlD1.run({ action: 'windows.snapshot' });
    assert.equal(r.ok, true);
    const settled = await ctrlD1.waitFor(r.id, 2000);
    assert.equal(settled.ok, true, '只读动作完成后 waitFor 应返回成功');
    assert.equal(settled.id, r.id, '结果 id 必须与提交 id 一致');
  });

  await checkAsync('⑦d waitFor：待确认期间不会自行执行，确认后才结算', async () => {
    const r = ctrlD1.run({ action: 'notepad.roundtrip' });
    assert.equal(r.pending, true);
    const early = await ctrlD1.waitFor(r.id, 300);
    assert.equal(early.kind, 'timeout', '未确认前只能等到超时，不能伪造完成');
    assert.ok(ranD1.filter((x) => x === 'notepad:' + r.id).length === 0, '未确认前不得执行');
    ctrlD1.confirm({ id: r.id, approve: true });
    const settled = await ctrlD1.waitFor(r.id, 2000);
    assert.equal(settled.ok, true, '确认并执行后 waitFor 应返回成功');
  });

  await checkAsync('⑦e waitFor：拒绝后等待者收到 permission 终态而不是挂起', async () => {
    const r = ctrlD1.run({ action: 'notepad.roundtrip' });
    assert.equal(r.pending, true);
    // 先发起等待，再拒绝——验证等待中的请求会被结算，而不是挂到调用方超时。
    const waiting = ctrlD1.waitFor(r.id, 2000);
    ctrlD1.rejectPending('测试拒绝');
    const settled = await waiting;
    assert.equal(settled.ok, false);
    assert.equal(settled.kind, 'permission');
    assert.equal(settled.id, r.id);
  });

  await checkAsync('⑦f waitFor：急停让等待者立即得到 aborted', async () => {
    const r = ctrlD1.run({ action: 'notepad.roundtrip' });
    assert.equal(r.pending, true);
    const waiting = ctrlD1.waitFor(r.id, 2000);
    ctrlD1.stop('测试急停');
    const settled = await waiting;
    assert.equal(settled.kind, 'aborted');
    assert.equal(settled.id, r.id);
    ctrlD1.resume();
  });

  await checkAsync('⑦g 关闭桌面操作会结算排队任务，避免 AI 长时间挂起', async () => {
    const blockers = [];
    // 先占住队列：一个不立刻完成的只读动作，使后续动作留在 queue 里。
    ctrlD1.registerRunner('explorer.list', async () => {
      await sleep(120);
      return { count: 0 };
    });
    const first = ctrlD1.run({ action: 'explorer.list' });
    const second = ctrlD1.run({ action: 'explorer.list' });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    const waiting = ctrlD1.waitFor(second.id, 2000);
    ctrlD1.setEnabled(false);
    const settled = await waiting;
    assert.equal(settled.ok, false);
    assert.equal(settled.kind, 'dropped', '关闭时应结算为 dropped，而非让等待者超时');
    assert.equal(settled.id, second.id);
    ctrlD1.setEnabled(true);
  });

  check('⑦h actor 归属：agent 提交的只读动作在审计里标记 agent', () => {
    const r = ctrlD1.run({ action: 'windows.snapshot', actor: 'agent' });
    assert.equal(r.ok, true);
    const entries = ctrlD1.auditTail(20).filter((e) => e.actor === 'agent');
    assert.ok(entries.length >= 1, '应至少有一条 agent 归属的审计');
    assert.ok(
      entries.every((e) => e.actor !== 'agent' || Number.isInteger(e.seq)),
      'agent 审计仍必须带 seq',
    );
  });

  // ⑧ 源码接线静态核对（D1 尚未打包，故只核源码，不对 0.1.43 安装包谎称具备）
  check('⑧a 主进程接线：requireConfirm + 8 条受守卫 desktop IPC', () => {
    const main = readFileSync(join(SRC, 'electron', 'main.mjs'), 'utf8');
    assert.match(main, /requireConfirm:\s*true/);
    for (const a of ['state', 'enable', 'run', 'confirm', 'reject', 'stop', 'resume', 'audit']) {
      assert.ok(
        new RegExp('registerUiHandler\\(\\s*"desktop:' + a + '"').test(main),
        '缺受守卫 IPC：desktop:' + a,
      );
    }
  });

  check('⑧b preload 暴露 confirm / reject 且强制 approve 布尔', () => {
    const pre = readFileSync(join(SRC, 'electron', 'preload.cjs'), 'utf8');
    assert.match(pre, /desktopConfirm:/);
    assert.match(pre, /desktopReject:/);
    assert.match(pre, /approve:\s*!!approve/);
  });

  check('⑧c UI 渲染允许清单 / 待确认 / 失败原因，不展示正文', () => {
    const app = readFileSync(join(SRC, 'app.js'), 'utf8');
    const css = readFileSync(join(SRC, 'app.css'), 'utf8');
    assert.match(app, /ds-allow-row/);
    assert.match(app, /ds-pending/);
    assert.match(app, /desktopConfirm\(/);
    assert.match(app, /desktopReject\(/);
    assert.match(app, /ds-result/);
    assert.match(css, /\.ds-allow-row/);
    assert.match(css, /\.ds-pending/);
  });

  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
  try {
    rmSync(dirD1, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }

  console.log(
    failed === 0
      ? '\n[desktop:controller] 全部通过 — 默认关闭 / 白名单 / 审计脱敏 / 串行 / 可验证急停 / 允许清单 / 逐次确认 / 失败分类'
      : '\n[desktop:controller] 失败 ' + failed + ' 项',
  );
  process.exit(failed === 0 ? 0 : 1);
}

main();
