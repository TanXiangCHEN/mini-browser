/**
 * 验证「复制接入信息」里的 MCP 配置片段可直接用于真实 MCP 客户端。
 *
 * 做法：启动真实受控控制器 + 真实 AI 驾驶桥，按接入信息同样的 env 拉起
 * mcp-server.mjs，只调用只读工具；不提交写操作、不开窗口。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createAgentBridge } from '../electron/agent/bridge.mjs';
import { createDesktopController } from '../electron/desktop/controller.mjs';
import { createDesktopAgent } from '../electron/desktop/agent-adapter.mjs';
import { createAgentActions } from '../electron/agent/actions.mjs';

const SERVER = join(process.cwd(), 'electron', 'agent', 'mcp-server.mjs');

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'snippet-'));
  const controller = createDesktopController({
    dir: join(dir, 'audit'),
    requireConfirm: true,
    onLog: () => {},
  });
  const adapter = createDesktopAgent({ controller });
  const actions = createAgentActions({ desktopAgent: () => adapter });
  const bridge = createAgentBridge({
    userDataDir: () => dir,
    port: 0,
    runAction: (n, p, c) => actions.run(n, p, c),
    onLog: () => {},
  });
  await bridge.setEnabled(true);
  const s = bridge.publicState();

  // 与 agentConnectText 里生成的片段保持同一结构
  const cfg = {
    mcpServers: {
      'mini-browser-desktop': {
        command: process.execPath,
        args: [SERVER],
        env: { MB_AGENT_URL: s.baseUrl, MB_AGENT_TOKEN: s.token },
      },
    },
  };
  const child = spawn(
    cfg.mcpServers['mini-browser-desktop'].command,
    cfg.mcpServers['mini-browser-desktop'].args,
    {
      env: { ...process.env, ...cfg.mcpServers['mini-browser-desktop'].env },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );

  let buf = '',
    lines = [];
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
  const recv = async (ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const l = lines.shift();
      if (l) return JSON.parse(l);
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('timeout');
  };

  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const init = await recv();
    assert.equal(init.result.serverInfo.name, 'mini-browser-desktop');

    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tl = await recv();
    assert.deepEqual(tl.result.tools.map((t) => t.name).sort(), [
      'desktop_notepad',
      'desktop_result',
      'desktop_status',
    ]);
    console.log('✓ 按片段拉起服务，tools/list 正常');

    send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'desktop_status', arguments: {} },
    });
    const st = await recv();
    const p = JSON.parse(st.result.content[0].text);
    assert.equal(p.desktop.enabled, false);
    console.log('✓ 片段带的是真实令牌，只读调用成功（桌面未开启时如实报 false）');

    assert.ok(!JSON.stringify(p).includes(s.token), '返回中不得含令牌');
    console.log('✓ 返回内容不含令牌');
    console.log('\n[snippet] 通过：接入信息中的 MCP 片段可直接使用');
  } finally {
    try {
      child.stdin.end();
    } catch {}
    child.kill();
    await bridge.setEnabled(false);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}
void main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('[snippet] 失败：' + (e?.stack || e));
    process.exit(1);
  });
