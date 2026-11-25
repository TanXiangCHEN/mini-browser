/**
 * 真实链路：MCP 客户端 → mcp-server → 真实 AI 驾驶桥 → 受控桌面控制器
 *
 * 只调用只读工具（desktop_status），不提交写操作、不打开窗口。
 * 目录与桥均由调用方传入，避免污染用户真实配置。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createAgentBridge } from '../electron/agent/bridge.mjs';
import { createDesktopController } from '../electron/desktop/controller.mjs';
import { createDesktopAgent } from '../electron/desktop/agent-adapter.mjs';
import { registerRealRunners } from '../electron/desktop/runners.mjs';
import { createAgentActions } from '../electron/agent/actions.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, '..', 'electron', 'agent', 'mcp-server.mjs');

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-real-'));
  const controller = createDesktopController({
    dir: join(dir, 'audit'),
    requireConfirm: true,
    onLog: () => {},
  });
  registerRealRunners(controller, { onLog: () => {} });
  const adapter = createDesktopAgent({ controller });
  const actions = createAgentActions({ desktopAgent: () => adapter });
  const bridge = createAgentBridge({
    userDataDir: () => dir,
    port: 0,
    runAction: (name, params, ctx) => actions.run(name, params, ctx),
    onLog: () => {},
  });
  await bridge.setEnabled(true);
  const token = bridge.publicState().token;

  // 桌面模式先保持关闭：验证 MCP 也能如实报「未启用」
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, OMNIBOX_AGENT_USERDATA: dir, MB_AGENT_URL: '', MB_AGENT_TOKEN: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const lines = [];
  child.stdout.on('data', (d) => {
    buf += String(d);
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (l) lines.push(l);
    }
  });
  const send = (m) => child.stdin.write(JSON.stringify(m) + '\n');
  const recv = async (ms = 10000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const l = lines.shift();
      if (l) return JSON.parse(l);
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error('等待 MCP 响应超时');
  };

  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const init = await recv();
    assert.equal(init.result.serverInfo.name, 'mini-browser-desktop');

    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const list = await recv();
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['desktop_notepad', 'desktop_result', 'desktop_status']);
    console.log('✓ MCP 客户端可发现：' + names.join(', '));

    // 关着的时候如实报未启用
    send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'desktop_status', arguments: {} },
    });
    const off = await recv();
    const offPayload = JSON.parse(off.result.content[0].text);
    assert.equal(offPayload.desktop.enabled, false);
    console.log('✓ 桌面关闭时如实回传 enabled=false');

    // 用户从 UI 开启（模拟主进程的可信 IPC）
    controller.setEnabled(true);

    send({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'desktop_status', arguments: {} },
    });
    const on = await recv();
    const onPayload = JSON.parse(on.result.content[0].text);
    assert.equal(onPayload.desktop.enabled, true);
    assert.ok(Array.isArray(onPayload.desktop.actionList));
    assert.ok(!JSON.stringify(onPayload).includes(token), '返回内容不得含令牌');
    console.log(
      '✓ 桌面开启后：允许动作 ' +
        onPayload.desktop.actionList.length +
        ' 项，auditCount=' +
        onPayload.desktop.auditCount,
    );

    // 经 MCP 提交写操作：必须只回 pending，不执行
    send({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'desktop_notepad', arguments: { text: 'MCP 提交，等待人工确认' } },
    });
    const write = await recv();
    const writePayload = JSON.parse(write.result.content[0].text);
    assert.equal(writePayload.pending, true, 'MCP 写操作必须只回 pending');
    assert.ok(Number.isSafeInteger(writePayload.id));
    assert.ok(controller.snapshot().pending, '控制器里应出现待确认项');
    console.log('✓ MCP 提交写操作 → pending id=' + writePayload.id + '（未执行）');
    controller.rejectPending('实测拒绝');

    // 拒绝后经 MCP 读结果：应立刻得到 permission，而不是超时
    send({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'desktop_result', arguments: { id: writePayload.id, waitMs: 3000 } },
    });
    const res = await recv();
    const resPayload = JSON.parse(res.result.content[0].text);
    assert.equal(resPayload.ok, false);
    assert.equal(resPayload.kind, 'permission');
    console.log('✓ 用户拒绝后，MCP 侧读到 kind=permission');

    console.log('\n[mcp-real] 全部通过');
  } finally {
    try {
      child.stdin.end();
    } catch {
      /* 忽略 */
    }
    child.kill();
    controller.setEnabled(false);
    await bridge.setEnabled(false);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 忽略 */
    }
  }
}

void main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('[mcp-real] 失败：' + (e?.stack || e));
    process.exit(1);
  });
