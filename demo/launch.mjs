// 地址栏 Demo 启动器。由 demo/start.cmd 转发调用。
//
// 为什么要有这一层：cmd.exe 解析 .cmd 批处理时按「当前代码页 + 字节偏移」读取，
// 中文 Windows 默认是 936(GBK)。原脚本存成 UTF-8 无 BOM 却在开头 chcp 65001，
// 切换后多字节字符会被吞字节 / 断行，导致 echo 行和 start 行被拆成命令执行
// （典型报错：'址栏' is not recognized…），服务起不来、端口等待超时。
// 这里把所有中文提示放进 UTF-8 的 JS 源码，由 Node 经 Unicode API 输出到控制台，
// 与系统代码页完全无关。start.cmd 因此保持纯 ASCII。

import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectWindowsSystemProxy } from './systemProxy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const PORT = Number(process.env.PORT ?? 4321);
const HOME_URL = `http://localhost:${PORT}/app`; // 迷你浏览器（项目根 index.html），与引擎同源
const WAIT_MS = 60_000;
const NO_OPEN = process.env.OMNIBOX_NO_OPEN === '1';

try {
  if (process.platform === 'win32') process.title = '地址栏 Demo';
} catch {}

function probe() {
  return new Promise((done) => {
    const sock = createConnection({ host: '127.0.0.1', port: PORT });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      done(ok);
    };
    sock.setTimeout(400);
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
    sock.once('timeout', () => finish(false));
  });
}

function openBrowser() {
  if (NO_OPEN) return;
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd.exe', ['/c', 'start', '', HOME_URL]]
      : process.platform === 'darwin'
        ? ['open', [HOME_URL]]
        : ['xdg-open', [HOME_URL]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
  } catch (err) {
    console.log(`[提示] 自动打开浏览器失败，请手动访问 ${HOME_URL}（${err.message}）`);
  }
}

async function waitReady(state) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (await probe()) return true;
    if (state.exited) return false;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function main() {
  if (!existsSync(join(ROOT, 'demo', 'server.ts'))) {
    console.log(`[错误] 无法定位项目根目录：${ROOT}`);
    console.log('请确认 demo/start.cmd 仍在项目内，且项目结构未被移动。');
    return 1;
  }

  console.log(`项目根目录：${ROOT}`);
  console.log(`检查 ${PORT} 端口是否已有实例在运行……`);

  if (await probe()) {
    console.log(`端口 ${PORT} 已有实例在运行，不再重复启动，直接打开浏览器。`);
    openBrowser();
    return 0;
  }

  console.log('服务未运行，正在启动……');

  // 服务端抓取（/proxy 的「内部打开」）跟随代理：显式环境变量优先，否则读
  // Windows 系统代理。NODE_USE_ENV_PROXY 是 Node ≥24.5 的内置开关（旧版忽略，无害），
  // 让内置 fetch 认 HTTPS_PROXY/HTTP_PROXY/NO_PROXY；本机地址恒直连。
  const childEnv = { ...process.env, PORT: String(PORT) };
  const explicitProxy =
    childEnv.HTTPS_PROXY || childEnv.https_proxy || childEnv.HTTP_PROXY || childEnv.http_proxy;
  if (explicitProxy) {
    childEnv.NODE_USE_ENV_PROXY = '1';
    childEnv.NO_PROXY = childEnv.NO_PROXY || 'localhost,127.0.0.1,::1';
    console.log(`检测到代理环境变量（${explicitProxy}）：服务端抓取将经由它。`);
  } else {
    const sysProxy = detectWindowsSystemProxy();
    if (sysProxy) {
      childEnv.HTTPS_PROXY = sysProxy;
      childEnv.HTTP_PROXY = sysProxy;
      childEnv.NO_PROXY = 'localhost,127.0.0.1,::1';
      childEnv.NODE_USE_ENV_PROXY = '1';
      console.log(`已检测到系统代理 ${sysProxy}：服务端抓取（内部打开）将经由它。`);
    } else {
      console.log('未检测到系统代理：服务端抓取直连目标站点。');
    }
  }

  const state = { exited: false, code: null, error: null };
  const child = spawn('npm', ['run', 'demo'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: true,
    env: childEnv,
  });
  child.on('exit', (code) => {
    state.exited = true;
    state.code = code;
  });
  child.on('error', (err) => {
    state.exited = true;
    state.error = err;
  });

  console.log(`等待服务就绪（最多 ${WAIT_MS / 1000} 秒）……`);
  if (!(await waitReady(state))) {
    console.log('');
    console.log(`[错误] 服务未能在 ${WAIT_MS / 1000} 秒内就绪（端口 ${PORT}）。`);
    if (state.error) console.log(`启动 npm 失败：${state.error.message}`);
    else if (state.exited) console.log(`服务进程已退出（code ${state.code}），请查看上方输出。`);
    else console.log('服务进程仍在运行但未监听端口，请查看上方输出。');
    console.log('修复后重新双击本快捷方式。');
    return 1;
  }

  console.log('服务已就绪。');
  openBrowser();
  console.log('');
  console.log('服务日志会持续显示在本窗口，按 Ctrl+C 或关闭窗口即可停止服务。');

  // 保持窗口存活；服务日志通过 stdio: inherit 直接打在当前窗口
  await new Promise((r) => child.once('exit', r));
  return 0;
}

process.exitCode = await main();
