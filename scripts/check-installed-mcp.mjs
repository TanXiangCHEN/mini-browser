/**
 * 安装版 MCP 服务可发现性验证
 *
 * 目的：证明安装产物里的 `electron/agent/mcp-server.mjs` 能被真实 MCP 客户端
 * 拉起并 `tools/list`，而不是"文件在包里但跑不起来"。
 *
 * 做法：把安装产物当成独立目录，用系统 node 直接拉起包内脚本（不依赖源码树），
 * 用一个假 bridge 提供 /act，只调只读工具；不开窗口、不写文件。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireArtifacts } from './installed-guard.mjs';

const APP =
  process.env.CHECK_INSTALL_APP_DIR ||
  join(process.cwd(), 'release', 'win-unpacked', 'resources', 'app');
const SERVER = join(APP, 'electron', 'agent', 'mcp-server.mjs');

function main() {
  // 缺产物 → SKIP（退出码 78）：干净 clone / CI 上没有打包产物，不该判失败
  requireArtifacts('installed:mcp', [[SERVER, '包内 MCP 服务']]);
  assert.ok(existsSync(SERVER), '安装产物缺 MCP 服务：' + SERVER);
  console.log('[installed:mcp] 包内 MCP 服务：' + SERVER);

  const dir = mkdtempSync(join(tmpdir(), 'installed-mcp-'));
  const token = 'installed-test-' + Math.random().toString(16).slice(2);

  // 假 bridge：只实现 /act，返回固定只读结果
  const server = http.createServer((req, res) => {
    if (req.headers['x-mb-agent-token'] !== token) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: '令牌不对或缺失' }));
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let payload = {};
      try {
        payload = JSON.parse(body || '{}');
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          steps: [
            {
              ok: true,
              action: payload.action,
              result: {
                action: payload.action,
                desktop: { enabled: false, actionList: [], auditCount: 2 },
              },
            },
          ],
        }),
      );
    });
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const infoFile = join(dir, 'agent-bridge.json');
      writeFileSync(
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
      child.stderr.on('data', (d) => {
        const t = String(d).trim();
        if (t) console.error('[installed:mcp] stderr: ' + t.slice(0, 300));
      });

      const send = (m) => child.stdin.write(JSON.stringify(m) + '\n');
      const recv = async (ms = 8000) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          const l = lines.shift();
          if (l) return JSON.parse(l);
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('等待 MCP 响应超时');
      };

      (async () => {
        try {
          send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
          const init = await recv();
          assert.equal(init.result.serverInfo.name, 'mini-browser-desktop', '包内服务名不符');

          send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
          const tl = await recv();
          const names = tl.result.tools.map((t) => t.name).sort();
          assert.deepEqual(
            names,
            ['desktop_notepad', 'desktop_result', 'desktop_status'],
            '包内工具清单不符：' + names.join(','),
          );
          console.log('  ✓ 包内 MCP 服务可发现三工具：' + names.join(', '));

          send({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'desktop_status', arguments: {} },
          });
          const st = await recv();
          assert.ok(!st.result.isError, '只读调用不应报错：' + st.result.content[0].text);
          const payload = JSON.parse(st.result.content[0].text);
          assert.equal(payload.action, 'desktop.status');
          assert.equal(typeof payload.desktop.enabled, 'boolean');
          assert.ok(!JSON.stringify(payload).includes(token), '返回内容不得含令牌');
          console.log('  ✓ 包内只读调用成功，且不含令牌');

          console.log('PASS 安装版 MCP 桌面工具可被发现并调用');
          resolve();
        } catch (e) {
          reject(e);
        } finally {
          try {
            child.stdin.end();
          } catch {}
          child.kill();
          server.close();
          try {
            rmSync(dir, { recursive: true, force: true });
          } catch {}
        }
      })();
    });
  });
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('FAIL ' + (e?.stack || e));
    process.exit(1);
  });
