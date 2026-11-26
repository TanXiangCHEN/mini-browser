#!/usr/bin/env node
/**
 * 隐私优化 P0+P1 门禁：本地引擎服务的「本机真库 / 对外诱饵库」分流。
 *
 * 验证点：
 *  1) 服务只监听 127.0.0.1（公网无法直连）；
 *  2) /api/session 回环返回真 token；
 *  3) 带真 token 查询命中真实种子（技术站），不带/错 token 查不到真实种子；
 *  4) 无 token 查询能命中诱饵站（天气/新闻），且响应结构与真实一致（静默降级）；
 *  5) 外部 /api/visit 写入不污染真实库；
 *  6) CORS 不再是 `*`，且有 X-Frame-Options；
 *  7) /proxy 对无 token 请求返回 404。
 *
 * 运行：npm run privacy:decoy:check（由 verify:all 统一调度）
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));

const ROOT = process.cwd();
const PORT = 4487; // 固定端口，避免与开发中的 4321 冲突
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = mkdtempSync(join(tmpdir(), 'omni-privacy-'));

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  [OK] ${name}`);
  } else {
    failed += 1;
    console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`);
  }
}

async function http(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (token) headers['x-omni-token'] = token;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON 响应 */
  }
  return { status: res.status, headers: res.headers, json, text };
}

function urlsOf(resp) {
  return (resp.json?.candidates ?? []).map((c) => c.url).filter(Boolean);
}

const env = { ...process.env, OMNIBOX_DATA_DIR: DATA_DIR, PORT: String(PORT) };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'demo', 'server.ts')], {
  cwd: ROOT,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let serverLog = '';
child.stdout?.on('data', (b) => (serverLog += b.toString()));
child.stderr?.on('data', (b) => (serverLog += b.toString()));

try {
  // 等待服务就绪
  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null) break;
    try {
      const r = await http('/api/session');
      if (r.status === 200) {
        ready = true;
        break;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(500);
  }
  check('引擎服务可启动', ready, serverLog.slice(-300));

  if (ready) {
    // --- 1. session 握手 ---
    const session = await http('/api/session');
    const token = session.json?.token ?? '';
    check('/api/session 返回真 token（64 位 hex）', /^[0-9a-f]{64}$/.test(token));

    // --- 2. CORS 与点击劫持头 ---
    check(
      'CORS 不再对任意站点开放',
      session.headers.get('access-control-allow-origin') !== '*',
      `实际=${session.headers.get('access-control-allow-origin')}`,
    );
    check('带 X-Frame-Options 防点击劫持', session.headers.get('x-frame-options') === 'DENY');

    // --- 3. 真/假库分流 ---
    const realQ = await http('/api/query', {
      method: 'POST',
      token,
      body: { input: 'typescript' },
    });
    const realUrls = urlsOf(realQ);
    check(
      '本机真 token 命中真实技术站',
      realUrls.some((u) => /github\.com|npmjs\.com|typescriptlang/.test(u)),
      `urls=${realUrls.slice(0, 3).join(', ')}`,
    );

    const noTokenQ = await http('/api/query', {
      method: 'POST',
      body: { input: 'typescript' },
    });
    const noTokenUrls = urlsOf(noTokenQ);
    check(
      '无 token 查不到任何真实种子',
      !noTokenUrls.some((u) => /github\.com|npmjs\.com|typescriptlang/.test(u)),
      `urls=${noTokenUrls.slice(0, 3).join(', ')}`,
    );

    // 用域名查询（hot/trie 通道稳定命中），而非中文词——中文 FTS 分词在不同库状态下波动
    const decoyQ = await http('/api/query', {
      method: 'POST',
      body: { input: 'weather.com.cn' },
    });
    const decoyUrls = urlsOf(decoyQ);
    check(
      '无 token 命中诱饵浏览记录',
      decoyUrls.some((u) => /weather\.com\.cn/.test(u)),
      `urls=${decoyUrls.slice(0, 3).join(', ')}`,
    );

    const badTokenQ = await http('/api/query', {
      method: 'POST',
      token: '0'.repeat(64),
      body: { input: 'typescript' },
    });
    check(
      '错误 token 与无 token 等价（静默降级）',
      !urlsOf(badTokenQ).some((u) => /github\.com|npmjs\.com/.test(u)),
    );

    // 响应结构一致性：外部看到的字段与本机完全一样（不暴露"被降级"）
    const shapeReal = Object.keys(realQ.json ?? {})
      .sort()
      .join(',');
    const shapeDecoy = Object.keys(decoyQ.json ?? {})
      .sort()
      .join(',');
    check('诱饵响应结构与真实一致', shapeReal === shapeDecoy, `${shapeReal} vs ${shapeDecoy}`);

    // --- 4. 外部写入不污染真实库 ---
    const secretUrl = 'https://secret.internal.example/private-path-8f3a';
    await http('/api/visit', {
      method: 'POST',
      body: { url: secretUrl, title: 'SECRET_SHOULD_NOT_APPEAR' },
    });
    const afterWrite = await http('/api/query', {
      method: 'POST',
      token,
      body: { input: 'private-path-8f3a' },
    });
    check(
      '外部写入不污染真实库',
      !urlsOf(afterWrite).some((u) => u.includes('secret.internal.example')),
      `urls=${urlsOf(afterWrite).slice(0, 3).join(', ')}`,
    );

    // --- 5. /proxy 鉴权 ---
    const proxy = await http('/proxy?url=https%3A%2F%2Fexample.com');
    check('外部 /proxy 请求被拒（404 伪装）', proxy.status === 404, `status=${proxy.status}`);

    // --- 6. 监听地址为回环 ---
    const listenLog = serverLog.match(/已启动[^\n]*/)?.[0] ?? '';
    check('日志声明仅回环监听', /仅回环/.test(listenLog), `log=${listenLog}`);
  }
} finally {
  try {
    child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  try {
    rmSync(DATA_DIR, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

console.log(`\n隐私诱饵分流：${passed} 通过 / ${failed} 失败`);
process.exitCode = failed === 0 ? 0 : 1;
