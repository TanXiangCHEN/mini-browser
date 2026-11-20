/**
 * 指纹对照：真实 Chrome vs 迷你浏览器（Electron + 项目注入脚本）
 *
 * 两边都用「同一个 URL + 同一份采集代码」：
 *   Chrome  : 通过 --remote-debugging-port + CDP Runtime.evaluate 采集
 *   Electron: 通过 webContents.executeJavaScript 采集
 *
 * 用法：node scripts/fingerprint-compare.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, '.tmp', 'fplab');
fs.mkdirSync(OUT_DIR, { recursive: true });

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const CHROME_PORT = 9322; // 探针页 HTTP 服务端口
const CDP_PORT = 9323; // Chrome 远程调试端口（必须与上面错开，否则端口占用冲突）

/** 采集代码：与 Electron 侧共用同一份文件，保证口径一致。
 *  采集脚本是立即调用的 IIFE，末尾分号必须去掉才能后接 .then；
 *  也不能用模板字面量（内部含 ${...}）。 */
const COLLECT = fs
  .readFileSync(path.join(ROOT, 'scripts', 'fingerprint-collect.js'), 'utf8')
  .replace(/^\/\*[\s\S]*?\*\/\s*/, '')
  .trim()
  .replace(/;\s*$/, '');

/** 探针页：只做承载，采集统一在外部执行，避免 fetch 被包装后回传失败 */
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>fplab</title></head>
<body><h1>fingerprint lab</h1><p>collector</p></body></html>`;

function startServer(port) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    });
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

async function collectChrome() {
  const server = await startServer(CHROME_PORT);
  const profile = path.join(os.tmpdir(), 'fplab-chrome-' + Date.now());
  const child = spawn(
    CHROME,
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${CDP_PORT}`,
      '--no-first-run',
      '--no-default-browser-check',
      `--app=http://127.0.0.1:${CHROME_PORT}/`,
    ],
    { stdio: 'ignore' },
  );

  // 找到页面 target
  let target = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const list = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
      target = list.find(
        (t) => t.type === 'page' && String(t.url || '').startsWith('http://127.0.0.1'),
      );
      if (target) break;
    } catch {
      /* 还没起来 */
    }
  }
  if (!target) {
    try {
      child.kill();
    } catch {}
    server.close();
    return { error: '未找到 Chrome page target' };
  }

  // 用 CDP Runtime.evaluate 采集（Node 22+ 自带全局 WebSocket，无需 ws 依赖）
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const out = await new Promise((resolve) => {
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => {
      const rid = ++id;
      pending.set(rid, resolve);
      ws.send(
        JSON.stringify({
          id: rid,
          method: 'Runtime.evaluate',
          // 与 Electron 侧保持同一份代码路径：COLLECT 已是一个表达式，
          // 这里再包一层 .then 以便外部解析 JSON。
          params: {
            expression: `${COLLECT}.then(v => JSON.stringify(v))`,
            awaitPromise: true,
            returnByValue: true,
          },
        }),
      );
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const r = pending.get(msg.id);
        pending.delete(msg.id);
        const val = msg.result?.result?.value;
        if (typeof val === 'string') {
          try {
            r(JSON.parse(val));
          } catch {
            r({ raw: val });
          }
        } else {
          r(val ?? { error: msg.result?.exceptionDetails?.text || '无返回值' });
        }
      }
    });
    ws.addEventListener('error', () => resolve({ error: 'ws 错误' }));
    setTimeout(() => resolve({ error: 'CDP 采集超时' }), 60000);
  });
  try {
    ws.close();
  } catch {}
  try {
    child.kill();
  } catch {}
  server.close();
  return out;
}

function collectElectron(mode = 'injected') {
  return new Promise((resolve) => {
    const bin = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(bin, [path.join(ROOT, 'scripts', 'probe-electron.cjs'), mode], {
      cwd: ROOT,
      env,
      stdio: 'inherit',
    });
    const killer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
    }, 120000);
    child.on('exit', () => {
      clearTimeout(killer);
      const f = path.join(OUT_DIR, `electron-${mode}.json`);
      resolve(
        fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { error: 'electron 无输出' },
      );
    });
  });
}

const chrome = await collectChrome();
fs.writeFileSync(path.join(OUT_DIR, 'chrome.json'), JSON.stringify(chrome, null, 2), 'utf8');
console.log('Chrome 采集完成');

// 三组 Electron：raw（裸） / nofp（关反指纹） / injected（完整注入）
const variants = {};
for (const mode of ['raw', 'nofp', 'injected']) {
  const data = await collectElectron(mode);
  variants[mode] = data;
  fs.writeFileSync(
    path.join(OUT_DIR, `electron-${mode}.json`),
    JSON.stringify(data, null, 2),
    'utf8',
  );
  console.log(`Electron(${mode}) 采集完成`);
}

// 逐项对比：Chrome vs 各 Electron 变体
const keys = Array.from(
  new Set([...Object.keys(chrome), ...Object.keys(variants.injected)]),
).sort();
const report = {};
for (const mode of ['raw', 'nofp', 'injected']) {
  const diff = [];
  for (const k of keys) {
    const a = JSON.stringify(chrome[k]);
    const b = JSON.stringify(variants[mode][k]);
    if (a !== b) diff.push({ k, chrome: a, electron: b });
  }
  report[mode] = diff;
}
fs.writeFileSync(path.join(OUT_DIR, 'compare.json'), JSON.stringify(report, null, 2), 'utf8');

console.log(`\n共 ${keys.length} 项：`);
for (const mode of ['raw', 'nofp', 'injected']) {
  console.log(`\n===== Chrome vs Electron(${mode})：差异 ${report[mode].length} 项 =====`);
  for (const d of report[mode]) {
    console.log(`● ${d.k}`);
    console.log(`   Chrome  : ${String(d.chrome).slice(0, 130)}`);
    console.log(`   Electron: ${String(d.electron).slice(0, 130)}`);
  }
}
