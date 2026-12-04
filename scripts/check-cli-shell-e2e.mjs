#!/usr/bin/env node
/**
 * P3 受控只读命令 · 真机验证（npm run cli:shell:e2e）
 *
 * 用真实 execFile 调 PowerShell，验证 runner.mjs 里三条固定只读模板：
 *   shell.version / shell.info / shell.list(@白名单路径)
 * 并核对：越权 @ 引用被拒、未知命令被拒、全部只读不进确认闸。
 *
 * 不加载 main.mjs、不开启 agent bridge、不触碰用户文件；@ 白名单由本脚本注入，
 * 指向临时目录。仅在 Windows（有 powershell.exe）运行，非 Windows 明确跳过。
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platform } from 'node:os';

import { createLocalRunner } from '../electron/cli/runner.mjs';
import { createCliGate } from '../electron/cli/gate.mjs';

const log = (m) => console.log('[cli-shell-e2e] ' + m);

async function main() {
  if (platform() !== 'win32') {
    log('SKIP · 非 Windows，无 powershell.exe');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'mb-cli-shell-'));
  try {
    writeFileSync(join(dir, 'alpha.txt'), 'hello', 'utf8');
    writeFileSync(join(dir, 'beta.txt'), 'world', 'utf8');
    const allow = new Map([['data', dir]]);
    const runner = createLocalRunner({
      resolveRef: (t) => allow.get(String(t)) || null,
      execFile,
      log: (m) => log('runner: ' + m),
    });

    const ver = await runner.run({ app: 'shell', cmd: 'version', argv: [] });
    assert.equal(ver.ok, true, 'shell.version 应成功：' + JSON.stringify(ver));
    assert.match(ver.text, /^\d+\.\d+\.\d+/, '应回读 PowerShell 版本号');
    log('shell.version → ' + ver.text.trim());

    const info = await runner.run({ app: 'shell', cmd: 'info', argv: [] });
    assert.equal(info.ok, true, 'shell.info 应成功：' + JSON.stringify(info));
    assert.ok(info.text.trim().length > 4, '应回读系统信息');
    assert.ok(!info.text.includes('\ufffd'), '中文系统标题不应出现替换字符（ANSI→GBK 解码）');
    log('shell.info → ' + info.text.trim().replace(/\n/g, ' | '));

    const list = await runner.run({ app: 'shell', cmd: 'list', argv: ['@data'] });
    assert.equal(list.ok, true, 'shell.list 应成功：' + JSON.stringify(list));
    assert.match(list.text, /alpha\.txt/, '应列出白名单目录内的文件');
    assert.match(list.text, /beta\.txt/, '应列出白名单目录内的文件');
    log('shell.list → ' + list.text.trim().replace(/\n/g, ' | '));

    const bad = await runner.run({ app: 'shell', cmd: 'list', argv: ['@evil'] });
    assert.equal(bad.code, 'REF_NOT_ALLOWED', '越权 @ 引用应拒');
    log('越权 @evil → REF_NOT_ALLOWED');

    const unknown = await runner.run({ app: 'shell', cmd: 'delete', argv: [] });
    assert.equal(unknown.code, 'UNKNOWN_LOCAL_COMMAND', '未知命令应拒');
    log('shell delete → UNKNOWN_LOCAL_COMMAND');

    // 三条命令全部只读：进 gate 直接执行，不产生 pending
    const gate = createCliGate({ run: (t) => runner.run(t) });
    for (const cmd of ['version', 'info']) {
      const r = await gate.submit({
        app: 'shell',
        cmd,
        source: 'local',
        capability: 'read',
        task: { app: 'shell', cmd },
      });
      assert.equal(r.pending, undefined, cmd + ' 不应进确认闸');
      assert.equal(r.ok, true, cmd + ' 应直跑成功');
    }
    log('确认闸：只读命令直跑，无 pending');

    console.log('\n[cli-shell-e2e] PASS · 真实 PowerShell 三条只读命令与越权拒绝全部通过');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error('[cli-shell-e2e] FAIL · ' + (e?.stack || e));
  process.exitCode = 1;
});
