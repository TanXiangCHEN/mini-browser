/**
 * R-02 · 安装版桌面控制面复验
 *
 * 目标：证明 D0-04 桌面能力确实进入了安装包，而不是只存在于源码工作树。
 *  - 静态：安装产物的 6 个 desktop 文件 / 主进程 6 条受守卫 IPC / preload 暴露 /
 *          UI 面板与急停按钮 / 无 shell:run 动作。
 *  - 动态：用安装版自带 Electron（ELECTRON_RUN_AS_NODE=1）加载安装产物里的
 *          controller.mjs，用假执行器验证默认关闭、白名单、在途可见、
 *          可验证急停、审计脱敏、恢复后再提交。
 *
 * 真实 GUI 级的记事本/资源管理器闭环由 desktop:notepad / desktop:explorer 在源码模式覆盖；
 * 本脚本不启动 PowerShell、不打开用户窗口。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const appDir =
  process.env.CHECK_INSTALL_APP_DIR || join(ROOT, 'release', 'win-unpacked', 'resources', 'app');
const electron =
  process.env.CHECK_INSTALL_ELECTRON ||
  join(ROOT, 'release', 'win-unpacked', 'omnibox-queryparser.exe');

function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

function staticChecks() {
  console.log('[installed:desktop] 安装产物静态接线核对');
  const desktopDir = join(appDir, 'electron', 'desktop');
  for (const f of [
    'uia-bridge.ps1',
    'uia-client.mjs',
    'notepad.mjs',
    'explorer.mjs',
    'controller.mjs',
    'runners.mjs',
  ]) {
    must(existsSync(join(desktopDir, f)), '安装产物缺桌面模块：' + f);
  }
  console.log('  ① 六个桌面模块齐全（含 D0-04 的 controller / runners）');

  const main = readFileSync(join(appDir, 'electron', 'main.mjs'), 'utf8');
  must(main.includes('from "./desktop/controller.mjs"'), '主进程未 import 控制器');
  must(main.includes('from "./desktop/runners.mjs"'), '主进程未 import 真实执行器');
  for (const a of ['state', 'enable', 'run', 'stop', 'resume', 'audit']) {
    must(
      new RegExp('registerUiHandler\\(\\s*"desktop:' + a + '"').test(main),
      '主进程缺受守卫 IPC：desktop:' + a,
    );
  }
  console.log('  ② 主进程 6 条 desktop:* IPC 全部走 registerUiHandler（可信帧守卫）');

  const preload = readFileSync(join(appDir, 'electron', 'preload.cjs'), 'utf8');
  for (const m of [
    'desktopState',
    'desktopEnable',
    'desktopRun',
    'desktopStop',
    'desktopResume',
    'desktopAudit',
    'onDesktopState',
  ]) {
    must(preload.includes(m), 'preload 白名单缺：' + m);
  }
  console.log('  ③ preload 暴露 6 个方法与状态订阅');

  const html = readFileSync(join(appDir, 'index.html'), 'utf8');
  const app = readFileSync(join(appDir, 'app.js'), 'utf8');
  const css = readFileSync(join(appDir, 'app.css'), 'utf8');
  must(html.includes('desktopBadge'), 'UI 缺桌面入口徽标');
  must(app.includes('renderDesktopPanel'), 'app.js 缺桌面面板渲染');
  must(app.includes('面板急停'), 'UI 缺急停按钮接线');
  must(app.includes('ds-audit'), 'UI 缺审计列表');
  must(css.includes('ds-current') && css.includes('ds-audit'), 'app.css 缺桌面面板样式');
  console.log('  ④ UI 面板 / 急停按钮 / 审计列表 / 样式均在包内');
}

/** 安装版 Electron 子进程：动态加载安装产物模块，跑真实控制器逻辑 */
const CHILD_SCRIPT = String.raw`
(async () => {
  const assert = (await import('node:assert/strict')).default;
  const fs = await import('node:fs');
  const path = await import('node:path');
  const APP = process.env.CID_APP_DIR;
  const UD = process.env.CID_USERDATA;
  const url = (f) => 'file:///' + path.join(APP, 'electron', 'desktop', f).replace(/\\/g, '/');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const { createDesktopController, DESKTOP_ACTIONS } = await import(url('controller.mjs'));
  assert.deepEqual(Object.keys(DESKTOP_ACTIONS).sort(), [
    'explorer.list', 'notepad.roundtrip', 'windows.snapshot'
  ], '安装版动作白名单不应含 shell:run');
  const executed = [];
  const ctrl = createDesktopController({
    dir: UD,
    runners: {
      'windows.snapshot': async () => ({ byClass: {}, total: 0 }),
      'notepad.roundtrip': async (task, ctx) => {
        executed.push('begin:' + task.id);
        const ended = await new Promise((resolve) => {
          if (ctx.signal.aborted) return resolve('aborted');
          ctx.signal.addEventListener('abort', () => resolve('aborted'), { once: true });
          setTimeout(() => resolve('done'), 300);
        });
        if (ended === 'done') executed.push('done:' + task.id);
        return { text: '机密正文KEY=abc123' };
      },
    },
  });

  assert.equal(ctrl.run({ action: 'windows.snapshot' }).ok, false, '默认应关闭');
  ctrl.setEnabled(true);
  assert.equal(ctrl.run({ action: 'shell:run', command: 'format C:' }).ok, false, 'shell:run 必须被拒');
  const t = ctrl.run({ action: 'notepad.roundtrip', target: 'C:\\机密\\KEY=xyz.txt' });
  assert.equal(t.ok, true, '白名单动作应受理');
  await sleep(60);
  assert.equal(ctrl.snapshot().current.action, 'notepad.roundtrip', '在途目标应可见');
  assert.equal(ctrl.snapshot().current.app, 'notepad');

  ctrl.stop('安装版复验急停');
  await sleep(30);
  assert.ok(executed.includes('begin:' + t.id), '动作应已开始');
  assert.ok(!executed.includes('done:' + t.id), '在途动作必须被中断');
  assert.equal(ctrl.run({ action: 'windows.snapshot' }).ok, false, '急停后新动作必须被拒');
  ctrl.resume();
  assert.equal(ctrl.run({ action: 'windows.snapshot' }).ok, true, '恢复后应可提交');

  await sleep(40);
  const raw = fs.readFileSync(path.join(UD, 'desktop-audit.jsonl'), 'utf8');
  for (const secret of ['机密正文', 'KEY=abc123', 'KEY=xyz', '机密\\']) {
    assert.ok(!raw.includes(secret), '审计泄漏敏感值：' + secret);
  }
  assert.match(raw, /"step":"stop"/);
  assert.match(raw, /"result":"halted"/);

  // 真实 runner 模块必须能在无 node_modules 的安装产物中加载（不执行动作）
  const runners = await import(url('runners.mjs'));
  assert.equal(typeof runners.registerRealRunners, 'function', '真实执行器不可加载');

  console.log('  PASS 安装版运行时：默认关闭 / 白名单 / 在途可见 / 可验证急停 / 审计脱敏 / 恢复 / 真实 runner 可加载');
  console.log('PASS 安装版桌面控制面复验');
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
`;

function dynamicChecks() {
  const UD = mkdtempSync(join(tmpdir(), 'r02-installed-desktop-'));
  try {
    const child = join(UD, '_child.mjs');
    writeFileSync(child, CHILD_SCRIPT, 'utf8');
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      CID_APP_DIR: appDir,
      CID_USERDATA: UD,
    };
    const r = spawnSync(electron, [child], { env, encoding: 'utf8', timeout: 60000 });
    process.stdout.write(r.stdout || '');
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.status !== 0) throw new Error('安装版 Electron 子进程退出码 ' + r.status);
  } finally {
    try {
      rmSync(UD, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function main() {
  assert.ok(existsSync(appDir), '安装产物目录不存在：' + appDir);
  assert.ok(existsSync(electron), '安装版 Electron 不存在：' + electron);
  console.log('[installed:desktop] 产物目录：' + appDir);
  console.log('[installed:desktop] 安装版运行时：' + electron);
  staticChecks();
  dynamicChecks();
  console.log('[installed:desktop] 全部通过');
}

main();
