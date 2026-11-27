/**
 * AI 接线 · 动作层到桌面能力的贯通自检（假执行器，不开真实窗口）
 *
 * 验证的是真正会被外部 AI 调用的路径：
 *   bridge.dispatch({action:"desktop.xxx"}) → actions.run → 受控 controller → runner
 * 用假 controller 的 runner 代替 UIA，因此可在 CI 与本机快速跑；
 * 真实 UIA 行为由 desktop:uia / desktop:notepad / desktop:explorer 覆盖。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentActions } from '../electron/agent/actions.mjs';
import { createAgentBridge } from '../electron/agent/bridge.mjs';
import { createDesktopController } from '../electron/desktop/controller.mjs';
import { createDesktopAgent } from '../electron/desktop/agent-adapter.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));

async function main() {
  console.log('[agent:desktop] AI 动作层 → 受控桌面控制器');
  const dir = mkdtempSync(join(tmpdir(), 'agent-desktop-e2e-'));
  const ran = [];
  const controller = createDesktopController({
    dir,
    requireConfirm: true,
    runners: {
      'windows.snapshot': async () => {
        ran.push('windows');
        return { total: 1, byClass: { Notepad: 1 } };
      },
      'explorer.list': async () => {
        ran.push('explorer');
        return { count: 2, declaredCount: 2 };
      },
      'notepad.demo': async () => {
        ran.push('demo');
        return {
          ok: true,
          steps: [
            { name: 'write', ok: true },
            { name: 'disk-verify', ok: true },
          ],
          kept: false,
        };
      },
    },
  });
  const adapter = createDesktopAgent({ controller });
  const actions = createAgentActions({ desktopAgent: () => adapter });
  const bridge = createAgentBridge({
    userDataDir: () => dir,
    port: 0,
    runAction: (name, params, ctx) => actions.run(name, params, ctx),
  });

  // ① 未开启：AI 动作被拒，不落到 runner
  const off = await actions
    .run('desktop.windows', {}, {})
    .catch((e) => ({ ok: false, error: e.message }));
  assert.equal(off.ok, false);
  assert.match(off.error, /未启用/);
  assert.equal(ran.length, 0);

  controller.setEnabled(true);

  // ② 只读：真正拿到 runner 结果
  const win = await actions.run('desktop.windows', {}, {});
  assert.equal(win.ok, true);
  assert.equal(win.result.total, 1);
  assert.ok(ran.includes('windows'));

  const exp = await actions.run('desktop.explorer', { window: { className: 'CabinetWClass' } }, {});
  assert.equal(exp.ok, true);
  assert.equal(exp.result.count, 2);

  // ③ 写操作：动作层返回 pending，不执行；确认后才执行并可用 desktop.result 读回
  const np = await actions.run('desktop.notepad', { text: '项目：AI 接线\n内容：回读校验' }, {});
  assert.equal(np.ok, true);
  assert.equal(np.pending, true, '动作层必须把写操作标为 pending');
  assert.ok(!ran.includes('demo'), '未确认前不得执行');

  const confirmed = controller.confirm({ id: np.id, approve: true });
  assert.equal(confirmed.ok, true);
  await sleep(80);
  assert.ok(ran.includes('demo'), '确认后应真正执行');

  const res = await actions.run('desktop.result', { id: np.id, waitMs: 2000 }, {});
  assert.equal(res.ok, true);
  assert.equal(res.result.ok, true);
  assert.equal(res.result.kept, false);

  // ④ 模型不能借动作名越权：只暴露受控动作，不认 shell
  const shell = await actions
    .run('shell:run', { command: 'dir' }, {})
    .catch((e) => ({ ok: false, error: e.message }));
  assert.equal(shell.ok, false);
  assert.match(shell.error, /不认识的动作/);

  // ⑤ 通过 HTTP /act 走同一条路径（真实外部 AI 的入口）
  await bridge.setEnabled(true);
  const H = { 'X-MB-Agent-Token': bridge.publicState().token, 'Content-Type': 'application/json' };
  // 显式要 verbose：这里验的是「完整结果是否穿透到 HTTP 入口」，
  // 精简报文只回 r / d，拿不到 desktop.status 的完整对象。
  const http = async (body) => {
    const r = await fetch(bridge.baseUrl() + '/act?verbose=1', {
      method: 'POST',
      headers: H,
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  const httpStatus = await http({ action: 'desktop.status' });
  assert.equal(httpStatus.status, 200);
  assert.equal(httpStatus.body.steps[0].result.desktop.enabled, true);

  const httpWrite = await http({ action: 'desktop.notepad', text: 'HTTP 提交待确认' });
  assert.equal(httpWrite.status, 200);
  assert.equal(httpWrite.body.steps[0].result.pending, true, 'HTTP 入口同样只能进入待确认');
  controller.rejectPending('自检拒绝');

  // ⑥ 急停：HTTP 提交的等待结果被结算，AI 无法恢复
  controller.stop('自检急停');
  const halted = await actions
    .run('desktop.windows', {}, {})
    .catch((e) => ({ ok: false, error: e.message }));
  assert.equal(halted.ok, false);
  assert.match(halted.error, /急停/);

  // ⑦ /help 暴露桌面动作且标注需确认
  const help = bridge.help();
  assert.ok(help.actionNames.includes('desktop.notepad'));
  const spec = help.actions.find((a) => a.action === 'desktop.notepad');
  assert.match(spec.note, /必须由用户/i);

  controller.resume();
  controller.setEnabled(false);
  await bridge.setEnabled(false);
  await sleep(30);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 忽略句柄延迟 */
  }
  console.log(
    '\n[agent:desktop] 全部通过 — 未开启拒绝 / 只读直通 / 写操作待确认 / HTTP 同路径 / 急停不可自解',
  );
}

void main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('[agent:desktop] 失败：' + (e?.stack || e));
    process.exit(1);
  });
