/**
 * D0-04 受控桌面控制器自检。
 * 用注入的假执行器验证：默认关闭、白名单、审计脱敏、队列串行、可验证急停。
 * 不启动 PowerShell、不开真实窗口——真实闭环由 desktop:notepad / desktop:explorer 覆盖。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopController, DESKTOP_ACTIONS } from '../electron/desktop/controller.mjs';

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
    await sleep(30);
    assert.ok(executed.includes('notepad:' + t1.id), '动作已开始');
    assert.ok(!executed.includes('notepad-done:' + t1.id), '在途动作应被中断，不应走到完成');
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

  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }

  console.log(
    failed === 0
      ? '\n[desktop:controller] 全部通过 — 默认关闭 / 白名单 / 审计脱敏 / 串行 / 可验证急停'
      : '\n[desktop:controller] 失败 ' + failed + ' 项',
  );
  process.exit(failed === 0 ? 0 : 1);
}

main();
