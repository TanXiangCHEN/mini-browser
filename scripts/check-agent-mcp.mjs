/**
 * AI 驾驶模式 · MCP 桌面工具服务自检
 *
 * 用一个**假 bridge**（本地 HTTP 服务）验证：
 *   1. MCP 握手与 tools/list 能直接发现三个桌面工具；
 *   2. inputSchema 与 annotations 正确（写工具 readOnlyHint=false）；
 *   3. desktop_status / desktop_notepad / desktop_result 都转发到 /act，路径与参数正确；
 *   4. 令牌只出现在请求头，**不出现在任何返回内容、错误正文或 serverInfo**；
 *   5. 未开启／连不上／参数非法时给出可操作提示，而不是静默成功；
 *   6. 本服务不提供 confirm / enable / stop 一类工具。
 *
 * 不起 Electron、不开窗口、不碰真实 UIA。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, '..', 'electron', 'agent', 'mcp-server.mjs');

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

/** 假 bridge：只实现 /act，记录收到的请求 */
function fakeBridge(token) {
  const seen = [];
  const states = {
    desktopEnabled: false,
    pendingId: 7,
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const auth = req.headers['x-mb-agent-token'] || '';
      if (auth !== token) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: '令牌不对或缺失' }));
      }
      if (req.method !== 'POST' || req.url.split('?')[0] !== '/act') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'not found' }));
      }
      let payload = {};
      try {
        payload = JSON.parse(body || '{}');
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'bad json' }));
      }
      seen.push(payload);
      const reply = (result, ok = true) =>
        JSON.stringify({
          ok,
          steps: [
            {
              ok,
              action: payload.action,
              seq: 1,
              status: ok ? 'done' : 'error',
              result,
              error: ok ? undefined : result?.error,
            },
          ],
        });
      if (payload.action === 'desktop.status') {
        return res.end(
          reply({
            ok: true,
            action: 'desktop.status',
            desktop: {
              enabled: states.desktopEnabled,
              halted: false,
              auditCount: 3,
              actionList: [],
            },
          }),
        );
      }
      if (payload.action === 'desktop.notepad') {
        states.desktopEnabled = true;
        return res.end(
          reply({
            ok: true,
            action: 'desktop.notepad',
            pending: true,
            id: states.pendingId,
            note: '已提交待用户确认',
            desktop: { enabled: true, pending: { id: states.pendingId } },
          }),
        );
      }
      if (payload.action === 'desktop.result') {
        return res.end(
          reply({ ok: true, action: 'desktop.result', id: payload.id, result: { ok: true } }),
        );
      }
      return res.end(reply({ error: '未授权的桌面动作——AI 不能确认或开启桌面模式' }, false));
    });
  });
  return { server, seen, states };
}

/** 起 MCP 子进程，往 stdin 写一行，读出一行 JSON */
function makeClient(env) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const lines = [];
  child.stdout.on('data', (d) => {
    buf += String(d);
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) lines.push(line);
    }
  });
  return {
    child,
    send(msg) {
      child.stdin.write(JSON.stringify(msg) + '\n');
    },
    async recv(timeoutMs = 8000) {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        const line = lines.shift();
        if (line) return JSON.parse(line);
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error('等待 MCP 响应超时');
    },
    close() {
      try {
        child.stdin.end();
      } catch {
        /* 忽略 */
      }
      child.kill();
    },
  };
}

async function main() {
  console.log('[agent:mcp] MCP 桌面工具服务自检');
  const token = 'test-token-' + Math.random().toString(16).slice(2);
  const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-'));
  const fb = fakeBridge(token);
  await new Promise((r) => fb.server.listen(0, '127.0.0.1', r));
  const port = fb.server.address().port;

  // 写一份连接信息，走真实发现路径（不直接给 MB_AGENT_URL）
  const infoFile = join(dir, 'agent-bridge.json');
  const fs = await import('node:fs');
  fs.writeFileSync(
    infoFile,
    JSON.stringify({
      enabled: true,
      baseUrl: 'http://127.0.0.1:' + port,
      port,
      token,
      updatedAt: Date.now(),
    }),
    'utf8',
  );

  const client = makeClient({ OMNIBOX_AGENT_USERDATA: dir });

  try {
    // ① 握手
    await checkAsync('① initialize 握手返回 serverInfo 且不含令牌', async () => {
      client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      const r = await client.recv();
      assert.equal(r.id, 1);
      assert.equal(r.result.serverInfo.name, 'mini-browser-desktop');
      const raw = JSON.stringify(r);
      assert.ok(!raw.includes(token), '握手响应不得包含令牌');
    });

    // ② 工具发现
    const tools = await (async () => {
      client.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const r = await client.recv();
      return r.result.tools;
    })();

    check('②a tools/list 恰好暴露三个桌面工具', () => {
      assert.deepEqual(tools.map((t) => t.name).sort(), [
        'desktop_notepad',
        'desktop_result',
        'desktop_status',
      ]);
    });

    check('②b 工具没有确认 / 开启 / 急停能力', () => {
      for (const forbidden of [
        'desktop_confirm',
        'desktop_enable',
        'desktop_stop',
        'desktop_resume',
        'shell_run',
      ]) {
        assert.ok(!tools.some((t) => t.name === forbidden), '不应暴露 ' + forbidden);
      }
    });

    check('②c inputSchema 与 annotations 正确', () => {
      const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
      assert.deepEqual(byName.desktop_status.inputSchema.properties, {});
      assert.deepEqual(byName.desktop_notepad.inputSchema.required, ['text']);
      assert.deepEqual(byName.desktop_result.inputSchema.required, ['id']);
      assert.equal(byName.desktop_status.annotations.readOnlyHint, true);
      assert.equal(byName.desktop_notepad.annotations.readOnlyHint, false, '写工具必须标为非只读');
      assert.equal(byName.desktop_result.annotations.readOnlyHint, true);
      for (const t of tools)
        assert.ok(t.description && t.description.length > 20, t.name + ' 缺说明');
    });

    // ③ 实际调用
    await checkAsync('③a desktop_status 转发到 /act 并回传状态', async () => {
      client.send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'desktop_status', arguments: {} },
      });
      const r = await client.recv();
      assert.ok(!r.result.isError, 'status 不应报错');
      const payload = JSON.parse(r.result.content[0].text);
      assert.equal(payload.action, 'desktop.status');
      assert.equal(typeof payload.desktop.enabled, 'boolean');
      assert.ok(
        fb.seen.some((s) => s.action === 'desktop.status'),
        '应真的打到 bridge',
      );
    });

    await checkAsync('③b desktop_notepad 只返回 pending，不冒充已执行', async () => {
      client.send({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'desktop_notepad', arguments: { text: '项目：MCP\n内容：回读校验' } },
      });
      const r = await client.recv();
      const payload = JSON.parse(r.result.content[0].text);
      assert.equal(payload.pending, true, '写操作必须返回 pending');
      assert.equal(payload.id, fb.states.pendingId);
      assert.ok(Number.isSafeInteger(payload.id));
      assert.ok(
        fb.seen.some((s) => s.action === 'desktop.notepad' && s.text.includes('MCP')),
        '正文应转发到 bridge',
      );
    });

    await checkAsync('③c desktop_result 按 id 读取终态', async () => {
      client.send({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'desktop_result', arguments: { id: fb.states.pendingId, waitMs: 500 } },
      });
      const r = await client.recv();
      const payload = JSON.parse(r.result.content[0].text);
      assert.equal(payload.id, fb.states.pendingId);
      assert.ok(fb.seen.some((s) => s.action === 'desktop.result' && s.id === fb.states.pendingId));
    });

    // ④ 参数边界（MCP 客户端不一定校验 schema，服务端必须自己拦）
    await checkAsync('④a desktop_notepad 空正文被拒且不打到 bridge', async () => {
      const before = fb.seen.length;
      client.send({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'desktop_notepad', arguments: { text: '   ' } },
      });
      const r = await client.recv();
      assert.equal(r.result.isError, true);
      assert.match(r.result.content[0].text, /非空/);
      assert.equal(fb.seen.length, before, '非法参数不应发出请求');
    });

    await checkAsync('④b desktop_notepad 超长正文被拒', async () => {
      client.send({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'desktop_notepad', arguments: { text: 'x'.repeat(2001) } },
      });
      const r = await client.recv();
      assert.equal(r.result.isError, true);
      assert.match(r.result.content[0].text, /过长/);
    });

    await checkAsync('④c desktop_result 非法 id 被拒', async () => {
      client.send({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'desktop_result', arguments: { id: 0 } },
      });
      const r = await client.recv();
      assert.equal(r.result.isError, true);
      assert.match(r.result.content[0].text, /正整数 id/);
    });

    await checkAsync('④d 未知工具被拒', async () => {
      client.send({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'desktop_confirm', arguments: { id: 7, approve: true } },
      });
      const r = await client.recv();
      assert.equal(r.result.isError, true);
      assert.match(r.result.content[0].text, /未知工具/);
      assert.ok(!fb.seen.some((s) => String(s.action).includes('confirm')), '明确不存在确认通道');
    });

    // ⑤ 令牌不外泄：校验真实发出的请求体与全部响应文本
    await checkAsync('⑤a 请求体与桥收到的参数都不含令牌', async () => {
      // bridge 收到的是动作参数，令牌只应在请求头里；这里从服务端视角核对
      for (const s of fb.seen) {
        assert.ok(!JSON.stringify(s).includes(token), '动作参数不得夹带令牌');
      }
      // 再用一个会失败的调用，确认错误正文里也没有令牌
      client.send({
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: { name: 'desktop_result', arguments: { id: 'abc' } },
      });
      const r = await client.recv();
      assert.equal(r.result.isError, true);
      assert.ok(!JSON.stringify(r).includes(token), '错误响应不得包含令牌');
      assert.ok(!JSON.stringify(tools).includes(token), '工具清单不得包含令牌');
    });

    // ⑥ 未开启 / 无令牌时的提示
    await checkAsync('⑥a 无连接信息时给出可操作提示，而不是静默成功', async () => {
      const c2 = makeClient({
        OMNIBOX_AGENT_USERDATA: join(dir, 'empty'),
        MB_AGENT_URL: 'http://127.0.0.1:1',
      });
      try {
        c2.send({ jsonrpc: '2.0', id: 10, method: 'initialize', params: {} });
        await c2.recv();
        c2.send({
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'desktop_status', arguments: {} },
        });
        const r = await c2.recv();
        assert.equal(r.result.isError, true);
        assert.match(r.result.content[0].text, /令牌|连不上/);
      } finally {
        c2.close();
      }
    });

    // ⑦ 错误响应里也不回显令牌
    await checkAsync('⑦ bridge 401 时不把令牌写进错误正文', async () => {
      const c3 = makeClient({
        OMNIBOX_AGENT_USERDATA: join(dir, 'bad'),
        MB_AGENT_URL: 'http://127.0.0.1:' + port,
        MB_AGENT_TOKEN: token + '-wrong',
      });
      try {
        c3.send({ jsonrpc: '2.0', id: 12, method: 'initialize', params: {} });
        await c3.recv();
        c3.send({
          jsonrpc: '2.0',
          id: 13,
          method: 'tools/call',
          params: { name: 'desktop_status', arguments: {} },
        });
        const r = await c3.recv();
        assert.equal(r.result.isError, true);
        assert.ok(!JSON.stringify(r).includes(token + '-wrong'), '错误正文不得回显令牌');
      } finally {
        c3.close();
      }
    });
  } finally {
    client.close();
    await new Promise((r) => fb.server.close(r));
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows 句柄可能延迟释放 */
    }
  }

  console.log(
    failed === 0
      ? '\n[agent:mcp] 全部通过 — 三工具可发现 / 写操作只 pending / 无确认通道 / 令牌不外泄 / 参数自校验'
      : '\n[agent:mcp] 失败 ' + failed + ' 项',
  );
  process.exit(failed === 0 ? 0 : 1);
}

void main().catch((e) => {
  console.error('[agent:mcp] 失败：' + (e?.stack || e));
  process.exit(1);
});
