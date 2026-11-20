import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PORT = 4399;
const BASE = `http://127.0.0.1:${PORT}`;
const PROFILE_DIR = join(ROOT, 'demo', '.data', 'dbg-profile');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const serverProc = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'demo', 'server.ts')], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), OMNIBOX_KERNEL_PROFILE_DIR: PROFILE_DIR },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
serverProc.stdout.on('data', (b) => process.stdout.write(`[server] ${b}`));
serverProc.stderr.on('data', (b) => process.stderr.write(`[server!] ${b}`));

async function waitServer() {
  for (let i = 0; i < 300; i++) {
    try {
      const r = await fetch(`${BASE}/api/status`);
      if (r.ok) return true;
    } catch {}
    await sleep(300);
  }
  return false;
}
const portFile = join(PROFILE_DIR, 'DevToolsActivePort');

async function main() {
  if (!(await waitServer())) {
    console.log('服务未就绪');
    process.exit(1);
  }
  await sleep(500);

  // /kernel 连接（触发内核懒启动）
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/kernel`);
  const kernelEvents = [];
  await new Promise((res) => ws.addEventListener('open', res, { once: true }));
  ws.send(JSON.stringify({ t: 'hello' }));
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    kernelEvents.push(m.t);
    if (m.t === 'ready') {
      ws.send(JSON.stringify({ t: 'attach', tabId: 'pp-main' }));
      ws.send(JSON.stringify({ t: 'activate', tabId: 'pp-main' }));
    }
    if (m.t === 'attached') {
      const popupUrl =
        'data:text/html,' + encodeURIComponent('<title>PopupChild</title><body>popup</body>');
      const parent =
        'data:text/html,' +
        encodeURIComponent(
          "<title>PopupParent</title><body><script>window.addEventListener('load',function(){try{var w=window.open('" +
            popupUrl +
            "','_blank');window.__w=w?1:0;}catch(e){window.__w='ERR:'+e.message;}});<\/script></body>",
        );
      setTimeout(() => {
        ws.send(JSON.stringify({ t: 'navigate', tabId: 'pp-main', url: parent }));
      }, 600);
    }
  });

  // 轮询等待内核端口文件出现
  let kport = 0;
  for (let i = 0; i < 100; i++) {
    if (existsSync(portFile)) {
      kport = Number(readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0]);
      if (kport) break;
    }
    await sleep(300);
  }
  console.log('kernel CDP port =', kport);
  if (!kport) {
    console.log('内核未启动');
    ws.close();
    serverProc.kill();
    process.exit(1);
  }

  // 用 /json/list 轮询，确认 window.open 是否真的创建了子 target（避免 WS 端点不稳定）
  let listDump = '（未取到）';
  for (let i = 0; i < 25; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${kport}/json/list`).then((r) => r.json());
      const pages = list
        .filter((t) => t.type === 'page')
        .map((t) => `${t.title || ''}|${t.url?.slice(0, 30)}`);
      if (pages.some((s) => /PopupChild/.test(s))) {
        listDump = pages.join('\n');
        break;
      }
      if (i === 24) listDump = pages.join('\n');
    } catch (e) {
      listDump = 'list 失败:' + e.message;
    }
    await sleep(300);
  }

  await sleep(4000);
  console.log('\n=== /kernel 收到事件 ===');
  console.log(kernelEvents.join(', '));
  console.log('\n=== /json/list 中的 page targets ===');
  console.log(listDump);
  ws.close();
  await sleep(200);
  serverProc.kill();
}
main();
