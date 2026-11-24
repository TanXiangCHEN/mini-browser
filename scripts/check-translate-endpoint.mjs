#!/usr/bin/env node
/**
 * 自建翻译端点自检（纯 Node + 真本机 HTTP，不触外网）。
 *
 * 覆盖：离线词典级翻译、上游协议适配与超时、端点鉴权 / Host / 限额 / 并发、
 * 引擎配置与隐私语义、真 HTTP 往返、以及源码接线静态检查。
 * --e2e-only 另起 headless Electron，验证 app 内端点真的启动且整页翻译闭环。
 */
import { strict as assert } from 'node:assert';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { glossText, dictionarySize } from '../electron/translate/dictionary.mjs';
import { createTranslateEngine, validateEndpoint } from '../electron/translate/engine.mjs';
import {
  createTranslator,
  callUpstream,
  parseUpstreamResponse,
  upstreamBody,
} from '../electron/translate/translator.mjs';
import { createTranslateServer } from '../electron/translate/server.mjs';
import { readUiSource } from '../scripts/ui-source.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('  ok  ' + name);
  } catch (err) {
    failures.push(name);
    console.log('  FAIL  ' + name + ' · ' + err.message);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log('  ok  ' + name);
  } catch (err) {
    failures.push(name);
    console.log('  FAIL  ' + name + ' · ' + err.message);
  }
}

/** 用 node:http 直接发请求，可伪造 Host（fetch 不允许改 Host）。 */
function req(port, { method = 'GET', path = '/health', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* 允许非 JSON */
        }
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on('error', reject);
    if (body !== null) r.write(body);
    r.end();
  });
}

/** 真 Chromium 端到端：由 main.mjs 的 OMNIBOX_TRANSLATE_E2E=1 独立入口驱动。 */
async function runE2E() {
  const tmp = mkdtempSync(join(tmpdir(), 'omnibox-translate-e2e-'));
  const installedExe = process.env.OMNIBOX_TRANSLATE_EXE || '';
  const appArgs = installedExe ? [] : [join(ROOT, 'electron', 'main.mjs')];
  let electronBin = installedExe;
  if (!electronBin) {
    try {
      electronBin = (await import('electron')).default;
    } catch {
      electronBin = null;
    }
  }
  if (!electronBin || !existsSync(electronBin)) {
    console.error('[translate] 找不到 Electron 可执行文件');
    rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  }
  const env = {
    ...process.env,
    OMNIBOX_TRANSLATE_E2E: '1',
    OMNIBOX_HEADLESS: '1',
    OMNIBOX_NO_ENGINE: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const cwd = installedExe ? join(dirname(installedExe), 'resources', 'app') : ROOT;
  const child = spawn(electronBin, appArgs, {
    cwd: existsSync(cwd) ? cwd : ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  child.stdout.on('data', (b) => {
    out += b.toString();
  });
  child.stderr.on('data', (b) => {
    out += b.toString();
  });
  const killer = setTimeout(() => {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }, 120000);
  const status = await new Promise((r) => {
    child.on('error', () => r(-1));
    child.on('exit', (code) => r(code));
  });
  clearTimeout(killer);
  for (const line of out.split(/\r?\n/).filter((l) => l.includes('[translate-e2e]'))) {
    console.log('  | ' + line.trim());
  }
  const ok = status === 0 && /\[translate-e2e\] 结论：PASS/.test(out);
  if (ok) console.log('  ok  真浏览器：端点就绪 · IPC 测试 · 整页翻译 · 还原 · 切回离线');
  else {
    console.log('  FAIL  真浏览器端到端 · exit=' + status);
    console.log(out.trim().split(/\r?\n/).slice(-25).join('\n').replace(/^/gm, '  | '));
  }
  rmSync(tmp, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}

if (process.argv.includes('--e2e-only')) await runE2E();

console.log('[translate] 自建翻译端点自检');

// ---------------------------------------------------------------------------
console.log('\n[translate] 离线词典级翻译 ---------------------------------');
check('词典规模与 glossText 基础替换', () => {
  assert.ok(dictionarySize() > 200);
  const r = glossText('Open settings');
  assert.ok(r.text.includes('打开') && r.text.includes('设置'), r.text);
  assert.equal(r.offline, true);
  assert.ok(r.hits >= 2, JSON.stringify(r));
});
check('短语优先于逐词（不被拆开）', () => {
  const r = glossText('Sign in to continue');
  assert.ok(r.text.includes('登录以继续'), r.text);
});
check('词形回落：复数 / 过去式 / 进行时', () => {
  assert.ok(glossText('Hello browsers').text.includes('浏览器'));
  assert.ok(glossText('saved files').text.includes('已保存'));
});
check('URL / 邮箱 / 数字 / 代码不被翻译', () => {
  const t = 'Visit https://example.com/a?b=1 or mail a@b.com at 12345, run `npm test`';
  const r = glossText(t);
  assert.ok(r.text.includes('https://example.com/a?b=1'), r.text);
  assert.ok(r.text.includes('a@b.com'), r.text);
  assert.ok(r.text.includes('12345'), r.text);
  assert.ok(r.text.includes('`npm test`'), r.text);
});
check('无英文 / 空文本原样返回且不假装翻译', () => {
  const a = glossText('中文页面');
  assert.equal(a.text, '中文页面');
  assert.equal(a.partial, false);
  assert.equal(glossText('').text, '');
});
check('未收录词保留并标记 partial', () => {
  const r = glossText('Xylophone quantum browser');
  assert.ok(r.text.includes('Xylophone'), r.text);
  assert.ok(r.text.includes('浏览器'), r.text);
  assert.equal(r.partial, true);
});

// ---------------------------------------------------------------------------
console.log('\n[translate] 上游协议与鉴权 ---------------------------------');
check('upstreamBody：libre 与 openai 形状', () => {
  const l = upstreamBody('libre', 'Hello', 'auto', 'zh', '');
  assert.equal(l.q, 'Hello');
  assert.equal(l.target, 'zh');
  assert.equal(l.format, 'text');
  const o = upstreamBody('openai', 'Hello', 'auto', 'zh', 'my-model');
  assert.equal(o.model, 'my-model');
  assert.equal(o.messages.length, 2);
  assert.ok(o.messages[0].content.includes('zh'));
  assert.equal(o.messages[1].content, 'Hello');
});
check('parseUpstreamResponse：OpenAI / Libre / 纯文本', () => {
  assert.equal(
    parseUpstreamResponse({ choices: [{ message: { content: '你好' } }] }, 'openai'),
    '你好',
  );
  assert.equal(parseUpstreamResponse({ output_text: '译文' }, 'openai'), '译文');
  assert.equal(parseUpstreamResponse({ translatedText: '甲' }, 'libre'), '甲');
  assert.equal(parseUpstreamResponse('纯文本', 'libre'), '纯文本');
});
await checkAsync('callUpstream：libre 请求形状 + Bearer + signal', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { ok: true, text: async () => JSON.stringify({ translatedText: '【译】' }) };
  };
  const r = await callUpstream(
    'Hello',
    {
      url: 'http://127.0.0.1:5000/translate',
      protocol: 'libre',
      apiKey: 'sk-test',
      timeoutMs: 3000,
    },
    { source: 'auto', target: 'zh' },
    fetchImpl,
  );
  assert.equal(r.text, '【译】');
  assert.equal(r.external, false);
  assert.equal(seen.init.headers.Authorization, 'Bearer sk-test');
  assert.equal(JSON.parse(seen.init.body).q, 'Hello');
  assert.ok(seen.init.signal instanceof AbortSignal);
});
await checkAsync('callUpstream：openai 响应解析 + 自定义 Header', async () => {
  const fetchImpl = async (_u, init) => {
    assert.equal(init.headers['X-Custom'], 'v1');
    assert.equal(JSON.parse(init.body).model, 'qwen');
    return {
      ok: true,
      text: async () => JSON.stringify({ choices: [{ message: { content: '设置' } }] }),
    };
  };
  const r = await callUpstream(
    'settings',
    {
      url: 'https://my.example.org/v1/chat/completions',
      protocol: 'openai',
      model: 'qwen',
      headerName: 'X-Custom',
      headerValue: 'v1',
    },
    {},
    fetchImpl,
  );
  assert.equal(r.text, '设置');
  assert.equal(r.external, true);
});
await checkAsync('callUpstream：非法 http 上游拒绝 / 上游 HTTP 错误 / 空译文', async () => {
  await assert.rejects(
    () =>
      callUpstream('x', { url: 'http://evil.example.org/t' }, {}, async () => ({
        ok: true,
        text: async () => '{}',
      })),
    /http:\/\/ 端点只能是本机回环/,
  );
  await assert.rejects(
    () =>
      callUpstream('x', { url: 'https://x.example.org/t' }, {}, async () => ({
        ok: false,
        status: 503,
        text: async () => '',
      })),
    /上游 HTTP 503/,
  );
  await assert.rejects(
    () =>
      callUpstream('x', { url: 'https://x.example.org/t' }, {}, async () => ({
        ok: true,
        text: async () => '{}',
      })),
    /上游未返回译文/,
  );
});
await checkAsync('callUpstream：超时会 abort', async () => {
  const slow = (_u, init) =>
    new Promise((_res, rej) => {
      init.signal.addEventListener('abort', () => rej(new Error('aborted')));
    });
  await assert.rejects(
    () => callUpstream('x', { url: 'http://127.0.0.1:59999/t', timeoutMs: 600 }, {}, slow),
    /aborted/,
  );
});

// ---------------------------------------------------------------------------
let endpoint = null;
let engine = null;
const tmp = mkdtempSync(join(tmpdir(), 'omnibox-translate-check-'));

console.log('\n[translate] 真本机 HTTP 端点 -------------------------------');
await checkAsync('端点启动：只听 127.0.0.1、动态端口、token 不出现在 health', async () => {
  engine = createTranslateEngine({ dir: join(tmp, 'translate') });
  const translator = createTranslator({ getConfig: () => engine.getPrivateConfig() });
  endpoint = await createTranslateServer({ translator, token: 'unit-test-token' });
  assert.ok(endpoint.port > 0);
  assert.ok(endpoint.url.startsWith('http://127.0.0.1:'));
  assert.ok(endpoint.urlWithToken.includes('unit-test-token'));
  const h = await req(endpoint.port, { path: '/health' });
  assert.equal(h.status, 200);
  assert.equal(h.json.ok, true);
  assert.equal(h.json.engine, 'local-dictionary');
  assert.equal(h.json.external, false);
  assert.ok(!h.text.includes('unit-test-token'), 'health 不应回显 token');
});
await checkAsync('GET /help 中文协议说明齐全', async () => {
  const r = await req(endpoint.port, { path: '/help' });
  assert.equal(r.status, 200);
  assert.ok(r.json.endpoints['POST /translate']);
  assert.ok(r.json.privacy.includes('离线'));
  assert.ok(r.json.example.includes('token='));
});
await checkAsync('POST 无 token / 错 token 一律 401', async () => {
  const body = JSON.stringify({ q: 'Open settings' });
  const a = await req(endpoint.port, {
    method: 'POST',
    path: '/translate',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  assert.equal(a.status, 401);
  const b = await req(endpoint.port, {
    method: 'POST',
    path: '/translate?token=wrong',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  assert.equal(b.status, 401);
});
await checkAsync('POST query token 与 X-MB-Token 头都能翻译', async () => {
  const body = JSON.stringify({ q: 'Open settings', source: 'auto', target: 'zh' });
  const a = await req(endpoint.port, {
    method: 'POST',
    path: '/translate?token=unit-test-token',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  assert.equal(a.status, 200, a.text);
  assert.ok(a.json.translatedText.includes('打开'), a.text);
  assert.equal(a.json.engine, 'local-dictionary');
  assert.equal(a.json.external, false);
  const b = await req(endpoint.port, {
    method: 'POST',
    path: '/translate',
    headers: { 'Content-Type': 'application/json', 'X-MB-Token': 'unit-test-token' },
    body,
  });
  assert.equal(b.status, 200, b.text);
});
await checkAsync('伪造 Host / 未知路径 / 空 q / 非法 JSON 均被拒', async () => {
  const body = JSON.stringify({ q: 'Open settings' });
  const a = await req(endpoint.port, {
    method: 'POST',
    path: '/translate?token=unit-test-token',
    headers: { Host: 'evil.example.org', 'Content-Type': 'application/json' },
    body,
  });
  assert.equal(a.status, 403);
  const b = await req(endpoint.port, { path: '/nope' });
  assert.equal(b.status, 404);
  const c = await req(endpoint.port, {
    method: 'POST',
    path: '/translate?token=unit-test-token',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: '' }),
  });
  assert.equal(c.status, 400);
  const d = await req(endpoint.port, {
    method: 'POST',
    path: '/translate?token=unit-test-token',
    headers: { 'Content-Type': 'application/json' },
    body: 'not-json',
  });
  assert.equal(d.status, 400);
});
await checkAsync('请求体 64KB / 单条 8000 字上限返回 413', async () => {
  const a = await req(endpoint.port, {
    method: 'POST',
    path: '/translate?token=unit-test-token',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: 'x'.repeat(70000) }),
  });
  assert.equal(a.status, 413, a.text);
  const b = await req(endpoint.port, {
    method: 'POST',
    path: '/translate?token=unit-test-token',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: 'a'.repeat(9000) }),
  });
  assert.equal(b.status, 413, b.text);
});
await checkAsync('上游转发模式：OpenAI 响应经端点返回，且标注外发', async () => {
  const translator = createTranslator({
    getConfig: () => ({
      target: 'zh',
      upstream: {
        enabled: true,
        protocol: 'openai',
        url: 'https://up.example.org/v1/chat/completions',
        apiKey: 'k',
        model: 'm',
      },
    }),
    fetchImpl: async () => ({
      ok: true,
      text: async () => JSON.stringify({ choices: [{ message: { content: '上游译文' } }] }),
    }),
  });
  const ep2 = await createTranslateServer({ translator, token: 't2' });
  try {
    const r = await req(ep2.port, {
      method: 'POST',
      path: '/translate?token=t2',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'Hello' }),
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.translatedText, '上游译文');
    assert.equal(r.json.engine, 'openai');
    assert.equal(r.json.external, true);
    const h = await req(ep2.port, { path: '/health' });
    assert.equal(h.json.upstream, true);
    assert.equal(h.json.external, true);
  } finally {
    await ep2.close();
  }
});
await checkAsync('上游异常时端点返回 502 且不崩', async () => {
  const translator = createTranslator({
    getConfig: () => ({
      upstream: { enabled: true, protocol: 'libre', url: 'https://up.example.org/t' },
    }),
    fetchImpl: async () => {
      throw new Error('上游连接失败');
    },
  });
  const ep3 = await createTranslateServer({ translator, token: 't3' });
  try {
    const r = await req(ep3.port, {
      method: 'POST',
      path: '/translate?token=t3',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'Hello' }),
    });
    assert.equal(r.status, 502);
    assert.ok(r.json.error.includes('上游连接失败'));
  } finally {
    await ep3.close();
  }
});
await checkAsync('并发上限返回 429，释放后恢复', async () => {
  let release = null;
  const blocker = {
    mode: () => ({ engine: 'test' }),
    translate: () =>
      new Promise((r) => {
        release = () => r({ text: 'ok', engine: 'test' });
      }),
  };
  const ep4 = await createTranslateServer({ translator: blocker, token: 't4', maxInflight: 1 });
  try {
    const body = JSON.stringify({ q: 'x' });
    const first = req(ep4.port, {
      method: 'POST',
      path: '/translate?token=t4',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    await new Promise((r) => setTimeout(r, 80));
    const second = await req(ep4.port, {
      method: 'POST',
      path: '/translate?token=t4',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(second.status, 429);
    release();
    const done = await first;
    assert.equal(done.status, 200);
  } finally {
    await ep4.close();
  }
});

// ---------------------------------------------------------------------------
console.log('\n[translate] 引擎配置与隐私语义 -----------------------------');
await checkAsync('默认完全离线：mode=off / offlineOnly / 端点未就绪拒绝启用', async () => {
  const e = createTranslateEngine({ dir: join(tmp, 'engine-default') });
  const c = e.getConfig();
  assert.equal(c.mode, 'off');
  assert.equal(c.offlineOnly, true);
  assert.equal(c.pageTranslateEnabled, false);
  assert.equal(c.builtin, false);
  const r = e.setConfig({ mode: 'builtin' });
  assert.equal(r.ok, false, '没有注入端点 URL 时必须拒绝');
  assert.equal(e.getConfig().offlineOnly, true, '拒绝后仍保持离线');
});
await checkAsync('注入内置端点后可一键启用，testEndpoint 真往返', async () => {
  const e = createTranslateEngine({ dir: join(tmp, 'engine-builtin') });
  e.setBuiltinUrl(endpoint.urlWithToken);
  const r = e.setConfig({ mode: 'builtin' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const c = e.getConfig();
  assert.equal(c.mode, 'builtin');
  assert.equal(c.pageTranslateEnabled, true);
  assert.equal(c.offlineOnly, false);
  assert.equal(c.effectiveEndpoint, endpoint.urlWithToken);
  assert.equal(c.external, false, '内置端点不配置上游时不算外发');
  const t = await e.testEndpoint();
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.ok(t.sample.includes('打开'), JSON.stringify(t));
  assert.equal(t.mode, 'builtin');
  assert.equal(t.upstream, false);
});
check('上游密钥不回显给渲染进程，仅主进程可读取', () => {
  const e = createTranslateEngine({ dir: join(tmp, 'engine-key') });
  e.setBuiltinUrl('http://127.0.0.1:12345/translate?token=x');
  e.setConfig({
    upstream: {
      enabled: true,
      url: 'https://up.example.org/v1/chat/completions',
      protocol: 'openai',
      apiKey: 'sk-secret',
      model: 'm',
    },
  });
  assert.equal(e.getConfig().external, false, '完全离线时没有任何文本外发，不该标 external');
  e.setConfig({ mode: 'builtin' }); // 启用内置端点后，文本才会经上游外发
  const pub = e.getConfig();
  assert.equal(pub.upstream.hasApiKey, true);
  assert.ok(!('apiKey' in pub.upstream), 'getConfig 不得暴露 apiKey');
  assert.ok(!JSON.stringify(pub).includes('sk-secret'), '任何字段都不得带出密钥');
  assert.equal(e.getPrivateConfig().upstream.apiKey, 'sk-secret');
  assert.equal(pub.upstreamExternal, true);
  assert.equal(pub.external, true, '启用内置端点 + 外部上游时必须如实标注外发');
});
check('密钥语义：空值保留 / clearApiKey 才清除', () => {
  const e = createTranslateEngine({ dir: join(tmp, 'engine-key2') });
  e.setBuiltinUrl('http://127.0.0.1:12345/translate?token=x');
  e.setConfig({ upstream: { url: 'https://up.example.org/t', apiKey: 'sk-1' } });
  e.setConfig({ upstream: { model: 'm2', apiKey: '' } });
  assert.equal(e.getPrivateConfig().upstream.apiKey, 'sk-1');
  e.setConfig({ upstream: { clearApiKey: true } });
  assert.equal(e.getPrivateConfig().upstream.apiKey, '');
  assert.equal(e.getConfig().upstream.hasApiKey, false);
});
check('非法上游地址拒绝且不落盘；无地址时 enabled 自动归零', () => {
  const e = createTranslateEngine({ dir: join(tmp, 'engine-up-invalid') });
  e.setBuiltinUrl('http://127.0.0.1:12345/translate?token=x');
  const bad = e.setConfig({ upstream: { enabled: true, url: 'http://evil.example.org/t' } });
  assert.equal(bad.ok, false);
  assert.equal(e.getConfig().upstream.url, '');
  assert.equal(e.getConfig().upstream.enabled, false);
  const ok = e.setConfig({ upstream: { enabled: true, url: '' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.config.upstream.enabled, false, '没有上游地址就不允许开启转发');
});
check('配置被手改成非法上游时启动清洗回离线', () => {
  const dir = join(tmp, 'engine-tampered');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'translate.json'),
    JSON.stringify({
      builtin: true,
      upstream: { enabled: true, url: 'http://evil.example.org/t', protocol: 'bad' },
    }),
    'utf8',
  );
  const e = createTranslateEngine({ dir });
  assert.equal(e.getPrivateConfig().upstream.url, '');
  assert.equal(e.getPrivateConfig().upstream.enabled, false);
  assert.equal(e.getConfig().upstream.protocol, 'libre');
  assert.equal(e.getConfig().mode, 'builtin');
  assert.equal(e.getConfig().pageTranslateEnabled, false, '内置端点未注入时不可翻译');
});
check('来源切换：off 清空自定义端点，custom 关闭 builtin', () => {
  const e = createTranslateEngine({ dir: join(tmp, 'engine-mode') });
  e.setBuiltinUrl('http://127.0.0.1:12345/translate?token=x');
  e.setConfig({ endpoint: 'http://127.0.0.1:5000/translate' });
  assert.equal(e.getConfig().mode, 'custom');
  e.setConfig({ mode: 'builtin' });
  assert.equal(e.getConfig().mode, 'builtin');
  assert.equal(
    e.getConfig().endpoint,
    'http://127.0.0.1:5000/translate',
    '切换来源不丢用户填的地址',
  );
  e.setConfig({ mode: 'off' });
  assert.equal(e.getConfig().mode, 'off');
  assert.equal(e.getConfig().endpoint, '');
  assert.equal(e.getConfig().offlineOnly, true);
});
check('带 token query 的回环端点仍是合法端点', () => {
  const v = validateEndpoint('http://127.0.0.1:17861/translate?token=abc');
  assert.equal(v.ok, true);
  assert.ok(v.url.includes('token=abc'));
  assert.equal(v.external, false);
});

// ---------------------------------------------------------------------------
console.log('\n[translate] 接线静态检查 -----------------------------------');
check('主进程：启动端点 / 注入 URL / 退出关服', () => {
  const s = read('electron/main.mjs');
  for (const k of [
    'createTranslateServer',
    'newEndpointToken',
    'createTranslator',
    'setBuiltinUrl',
    'translateEndpoint.close',
    'getPrivateConfig',
  ]) {
    assert.ok(s.includes(k), '缺少 ' + k);
  }
});
check('服务端：只听回环、token 校验、不记录正文', () => {
  const s = read('electron/translate/server.mjs');
  assert.ok(s.includes('const HOST = "127.0.0.1"'));
  assert.ok(s.includes('server.listen(port, HOST'));
  assert.ok(!/server\.listen\([^)]*["']0\.0\.0\.0["']/.test(s), '不得监听任意网卡');
  assert.ok(s.includes('timingSafeEqual'));
  assert.ok(s.includes('tokenEquals(supplied, token)'));
});
check('IPC / preload / UI 三处接线齐全', () => {
  // translate:test 是换行/列表式注册，按「通道名确实注册成 ipcMain handler」断言，兼容单双引号
  assert.ok(
    /ipcMain\.handle\(\s*(['"])translate:test\1/.test(read('electron/p1/register.mjs')),
    'translate:test 未注册为 IPC handler',
  );
  assert.ok(read('electron/preload.cjs').includes('translateTest:'));
  const ui = readUiSource(ROOT); // 拆分后 = index.html + app.css + app.js
  for (const k of [
    'translateTestBtn',
    'transModeBuiltin',
    'transUpstreamSave',
    'translateBuiltinCopy',
    'translateUpstreamState',
    'collectUpstreamForm',
    'translateEndpoint',
  ]) {
    assert.ok(ui.includes(k), '缺少 ' + k);
  }
});
check('自检纳入 verify:all 且 package.json 有脚本', () => {
  assert.ok(read('scripts/verify-all.mjs').includes('translate:check'));
  assert.ok(read('package.json').includes('"translate:check"'));
});

await checkAsync('端点关闭后端口不再可访问', async () => {
  await endpoint.close();
  let refused = false;
  try {
    await req(endpoint.port, { path: '/health' });
  } catch {
    refused = true;
  }
  assert.equal(refused, true);
});

rmSync(tmp, { recursive: true, force: true });
console.log('');
console.log(`[translate] ${pass} 项通过 · ${failures.length} 项失败`);
if (failures.length) {
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('[translate] ALL_GREEN');
