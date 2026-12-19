/**
 * AI 接线 · 桌面适配器自检（不需要真实窗口、不启动 PowerShell）
 *
 * 用一个假 controller 验证：AI 能提交只读动作并拿到结果、写操作只能进入 pending、
 * 不能开启/确认/急停、status 不泄漏路径与审计文件、文本与目标参数受约束。
 * 真实 UIA 行为仍由 desktop:uia / desktop:notepad / desktop:explorer 覆盖。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopAgent, AGENT_DESKTOP_ACTIONS } from '../electron/desktop/agent-adapter.mjs';
import { createDesktopController } from '../electron/desktop/controller.mjs';
import { ACTION_NAMES, describe } from '../electron/agent/language.mjs';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log('  PASS  ' + name);
  } catch (e) {
    failed += 1;
    console.log('  FAIL  ' + name + ' · ' + (e?.message || e));
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    console.log('  PASS  ' + name);
  } catch (e) {
    failed += 1;
    console.log('  FAIL  ' + name + ' · ' + (e?.message || e));
  }
}

async function main() {
  console.log('[desktop:agent] AI 桌面适配器自检');
  const dir = mkdtempSync(join(tmpdir(), 'ai-desktop-adapter-'));
  const executed = [];
  const controller = createDesktopController({
    dir,
    requireConfirm: true,
    runners: {
      'windows.snapshot': async () => {
        executed.push('windows');
        return { total: 2, byClass: { Notepad: 1, CabinetWClass: 1 } };
      },
      'explorer.list': async () => {
        executed.push('explorer');
        return { count: 3, declaredCount: 3 };
      },
      'notepad.demo': async () => {
        executed.push('demo');
        return { ok: true, steps: [{ name: 'write', ok: true }], kept: false };
      },
    },
  });
  const agent = createDesktopAgent({ controller });

  // ① 适配器表面：没有权限动作
  check('①a 适配器不暴露 enable / confirm / stop / resume', () => {
    for (const forbidden of ['enable', 'setEnabled', 'confirm', 'stop', 'resume', 'run']) {
      assert.equal(agent[forbidden], undefined, '适配器不应暴露 ' + forbidden);
    }
    assert.deepEqual(Object.keys(agent).sort(), [
      'explorer',
      'notepad',
      'result',
      'semantic',
      'status',
      'windows',
    ]);
  });
  check('①b AI 动作只映射到受控动作，且没有 shell / 任意应用', () => {
    assert.deepEqual(Object.keys(AGENT_DESKTOP_ACTIONS).sort(), [
      'desktop.explorer',
      'desktop.notepad',
      'desktop.windows',
    ]);
    for (const v of Object.values(AGENT_DESKTOP_ACTIONS)) {
      assert.ok(
        v.controllerAction.startsWith('notepad.') ||
          v.controllerAction.startsWith('explorer.') ||
          v.controllerAction === 'windows.snapshot',
      );
      assert.equal(v.controllerAction.includes('shell'), false);
    }
  });

  // ② 默认关闭：拒绝且不执行
  await checkAsync('②a 桌面未开启时，只读动作被拒且不执行', async () => {
    const r = await agent.windows();
    assert.equal(r.ok, false);
    assert.match(r.error, /未启用/);
    assert.equal(executed.length, 0);
  });

  controller.setEnabled(true);

  // ③ 只读：可提交并等待结果；状态不含路径/审计文件
  await checkAsync('③a 只读动作可提交并回传结果', async () => {
    const r = await agent.windows();
    assert.equal(r.ok, true);
    assert.equal(r.result.total, 2);
    assert.ok(executed.includes('windows'));
  });
  check('③b status 不含 auditFile / 绝对路径 / 目标正文', () => {
    const s = agent.status().desktop;
    const raw = JSON.stringify(s);
    assert.equal(s.auditFile, undefined);
    assert.ok(!raw.includes(dir), 'status 不应泄漏审计目录');
    assert.ok(!/\\Users\\|C:\\/.test(raw), 'status 不应含绝对路径');
    for (const k of ['enabled', 'halted', 'requireConfirm', 'actionList', 'auditCount']) {
      assert.ok(k in s, 'status 缺字段 ' + k);
    }
  });

  // ④ 写操作：只进入 pending，不能自己确认
  await checkAsync('④a notepad 提交后是 pending，未确认不执行', async () => {
    const r = await agent.notepad({ text: '项目：演示\n内容：回读校验' });
    assert.equal(r.ok, true);
    assert.equal(r.pending, true);
    assert.ok(Number.isSafeInteger(r.id) && r.id > 0);
    assert.ok(!executed.includes('demo'), '未确认前不得执行');
    // 适配器没有 confirm；直接调用应不存在
    assert.equal(agent.confirm, undefined);
    assert.ok(controller.snapshot().pending, '控制器里应有待确认项');
    // 清理：交给用户拒绝路径
    controller.rejectPending('自检拒绝');
  });

  await checkAsync('④b 只读动作不会进入 pending，可直接拿到终态', async () => {
    const r = await agent.explorer();
    assert.equal(r.ok, true);
    assert.equal(r.pending, undefined);
    assert.equal(r.result.count, 3);
  });

  // ⑤ 参数约束
  check('⑤a notepad 空正文被拒', () => {
    assert.throws(() => agent.notepad({ text: '   ' }), /需要 text/);
  });
  check('⑤b notepad 超长正文被拒', () => {
    assert.throws(() => agent.notepad({ text: 'x'.repeat(2001) }), /过长/);
  });
  check('⑤c explorer 只接受资源管理器类名', () => {
    assert.throws(() => agent.explorer({ window: { className: 'Notepad' } }), /只接受资源管理器/);
    assert.throws(
      () => agent.explorer({ window: { className: 'CabinetWClass', hwnd: 0 } }),
      /hwnd 非法/,
    );
  });
  await checkAsync('⑤d desktop.result 需要合法 id', async () => {
    await assert.rejects(() => agent.result({ id: 0 }), /正整数 id/);
    await assert.rejects(() => agent.result({ id: '12abc' }), /正整数 id/);
    await assert.rejects(() => agent.result({}), /正整数 id/);
  });

  // ⑥ 急停：AI 得到的等待结果是 aborted，且不能自行恢复
  await checkAsync('⑥a 急停中断等待，适配器不能 resume', async () => {
    const r = await agent.notepad({ text: '待急停的内容' });
    assert.equal(r.pending, true);
    const waiting = agent.result({ id: r.id, waitMs: 2000 });
    controller.stop('自检急停');
    const settled = await waiting;
    assert.equal(settled.ok, false);
    assert.equal(settled.kind, 'aborted');
    assert.equal(agent.resume, undefined);
  });

  check('⑥b 急停后只读动作也被拒，提示需人工恢复', async () => {
    const r = await agent.windows();
    assert.equal(r.ok, false);
    assert.match(r.error, /急停/);
    assert.match(r.error, /AI 不能自行解封/);
  });

  // ⑦ 人话层：桌面动作有可读中文，不暴露内部实现细节
  check('⑦a 桌面动作全部有中文说明', () => {
    for (const a of [
      'desktop.status',
      'desktop.windows',
      'desktop.explorer',
      'desktop.notepad',
      'desktop.result',
    ]) {
      assert.ok(ACTION_NAMES.includes(a), '动作字典缺 ' + a);
      const d = describe(a, { id: 12, text: '一段' });
      assert.ok(d.title && d.icon, a + ' 缺人话');
    }
  });
  check('⑦b pending 的人话明确「等确认」而不是「已完成」', () => {
    assert.match(describe('desktop.notepad', {}).detail, /待确认/);
  });

  // ⑧ 主进程接线静态断言：AI 路径来自受控适配器，且没有新的 IPC 绕过确认
  check('⑧a main.mjs 注入 desktopAgent 且使用受控 adapter', () => {
    const main = readMain();
    assert.match(main, /createDesktopAgent/);
    assert.match(main, /desktopAgent:\s*\(\)\s*=>\s*desktopAgentAdapter/);
    assert.match(main, /requireConfirm:\s*true/);
  });
  check('⑧b main.mjs 仍不提供 shell:run 类桌面 IPC', () => {
    const main = readMain();
    assert.ok(!/desktop:shell|desktop:run-shell/.test(main), '不应新增 shell 类桌面 IPC');
  });
  // ⑧d 契约回归防线：被 UI 用 setDesktopState 渲染的通道必须回「状态快照」。
  // 起因：D-06 真实 UI 实录发现 desktop:confirm / run / reject 曾返回「操作结果」，
  // app.js 把它当状态渲染 → 点确认后开关变灰、允许清单变「未加载到允许清单」。
  // 这条断言让契约漂移在 fast 门禁就被拦住，不必等 GUI 实录。
  check('⑧d desktop:confirm/run/reject 回状态快照而非操作结果', () => {
    const main = readMain();
    const body = (channel) => {
      const re = new RegExp(
        'registerUiHandler\\(\\s*"desktop:' +
          channel +
          '"[^)]*\\),?\\s*[\\s\\S]*?\\n\\s*\\{ deny: DENY_OBJ \\}',
        'm',
      );
      const m = re.exec(main);
      return m ? m[0] : '';
    };
    for (const ch of ['confirm', 'run', 'reject']) {
      const seg = body(ch);
      assert.ok(
        seg.includes('desktopController.snapshot()'),
        'desktop:' + ch + ' 必须返回 snapshot()',
      );
    }
    // stop / resume 直接回 controller 自带快照，语义一致
    for (const ch of ['stop', 'resume']) {
      assert.ok(
        new RegExp('registerUiHandler\\(\\s*"desktop:' + ch + '"').test(main),
        '缺 IPC：' + ch,
      );
    }
  });
  check('⑧c actions.mjs 未直连 uia-client', () => {
    const actions = readSrc('electron/agent/actions.mjs');
    assert.ok(!/uia-client/.test(actions), 'AI 动作层不得直连 UIA 客户端');
    assert.ok(!/createUiaClient/.test(actions), 'AI 动作层不得自建 UIA 客户端');
  });

  // 收尾：恢复并清理
  controller.resume();
  controller.setEnabled(false);
  await sleep(30);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows 上审计文件句柄可能延迟释放 */
  }

  console.log(
    failed === 0
      ? '\n[desktop:agent] 全部通过 — 只读可提交 / 写需人工确认 / 不可开启急停 / 状态脱敏 / 参数受限'
      : '\n[desktop:agent] 失败 ' + failed + ' 项',
  );
  process.exit(failed === 0 ? 0 : 1);
}

import { readFileSync } from 'node:fs';
function readSrc(rel) {
  return readFileSync(join(SRC, rel), 'utf8');
}
function readMain() {
  return readSrc('electron/main.mjs');
}

void main();
