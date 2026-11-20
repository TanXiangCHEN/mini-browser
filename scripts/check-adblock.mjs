/**
 * 端到端去广告自检启动器（npm run adblock:check）。
 *
 * 起一个只监听 127.0.0.1 的临时样本站，再以 headless 模式启动真实 Electron，
 * 让 main.mjs 的 adblockSelfTest() 在真 Chromium 视图里验证拦截与注入。
 * 不访问外网、不启动检索引擎、不改动用户 userData（主进程会切隔离目录）。
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const FIXTURE = readFileSync(join(ROOT, 'electron', 'adblock', 'fixtures.html'), 'utf8');

const server = createServer((req, res) => {
  const path = (req.url || '/').split('?')[0];
  if (path === '/ad/banner.js') {
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
    res.end('window.__AD_LOADED__ = true;');
    return;
  }
  if (path === '/ad/frame.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end("<!doctype html><meta charset='utf-8'><title>ad</title><body>广告 iframe</body>");
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(FIXTURE);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
console.log(`[adblock-check] 本地样本站：${url}`);

// 默认验证源码 dist；加 --exe <路径> 可直接验证打包产物
const argv = process.argv.slice(2);
const exeIdx = argv.indexOf('--exe');
const packaged = exeIdx !== -1 && !!argv[exeIdx + 1];
const electronPath = packaged ? resolve(ROOT, argv[exeIdx + 1]) : require('electron');
if (!existsSync(electronPath)) {
  console.error(`[adblock-check] 找不到可执行文件：${electronPath}`);
  process.exit(1);
}
console.log(
  `[adblock-check] 可执行文件：${electronPath}${packaged ? '（打包产物）' : '（源码 dist）'}`,
);
const env = {
  ...process.env,
  OMNIBOX_ADBLOCK_TEST: '1',
  OMNIBOX_ADBLOCK_TEST_URL: url,
  OMNIBOX_HEADLESS: '1',
  // 打包版故意不设 NO_ENGINE，以便验证 app.isPackaged 分支会自动跳过引擎
  ...(packaged ? {} : { OMNIBOX_NO_ENGINE: '1' }),
};
// 宿主环境残留的这两个变量会让 electron.exe 以纯 Node 身份运行，必须清掉
delete env.OMNIBOX_SELFTEST;
delete env.ELECTRON_RUN_AS_NODE;
// 宿主注入的证书路径 / NODE_OPTIONS 在打包 app 里不受支持，清掉无关警告
delete env.NODE_EXTRA_CA_CERTS;
delete env.NODE_OPTIONS;

const child = spawn(electronPath, packaged ? [] : ['.'], {
  cwd: ROOT,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (d) => process.stdout.write(d));
child.stderr.on('data', (d) => process.stderr.write(d));

const timer = setTimeout(() => {
  console.error('[adblock-check] 超时 90s，已终止 Electron');
  child.kill();
}, 90000);

child.on('exit', (code) => {
  clearTimeout(timer);
  server.close();
  console.log(`[adblock-check] Electron 退出码：${code}`);
  process.exit(code ?? 1);
});
