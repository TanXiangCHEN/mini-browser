/**
 * D0-02 中文路径专项复核（2026-11-24）
 *
 * 现有 check-desktop-explorer.mjs 只覆盖 ASCII 路径，注释声称「中文需额外转义」。
 * 本脚本用中文临时目录 + 中文文件夹名跑完整八步闭环，验证规划 D0-02 的
 * 「中文用户名／路径用安全文本通道」是否真的成立。
 *
 * 用法：node scripts/check-desktop-explorer-cn.mjs
 * 只在系统临时目录建目录/复制文件，按标题精确关窗，不碰用户文件与窗口。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUiaClient } from '../electron/desktop/uia-client.mjs';
import { runExplorerRoundTrip } from '../electron/desktop/explorer.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SOURCE = '源文件.txt';
const BODY = '中文路径闭环 · 内容含中文与 English 123';

function openFolder(path) {
  const p = spawn('explorer.exe', [path], { detached: true, stdio: 'ignore' });
  p.unref();
  return p;
}

async function closeOurWindows(titlePart) {
  try {
    const c = createUiaClient();
    const { windows } = await c.windows();
    for (const w of windows) {
      const name = String(w.name || '');
      if (w.className === 'CabinetWClass' && name.includes(titlePart)) {
        try {
          await c.closeWindow({ className: 'CabinetWClass', name });
        } catch {}
      }
      if (w.className === 'Notepad' && name.includes('源文件')) {
        try {
          await c.closeWindow({ className: 'Notepad', name });
        } catch {}
      }
    }
    await c.close();
  } catch {}
}

async function main() {
  console.log('[explorer:cn] 中文路径闭环：导航 → 中文文件夹名 → 复制 → 磁盘双核');
  if (process.platform !== 'win32') {
    console.log('  跳过：仅 Windows');
    return;
  }
  const base = mkdtempSync(join(tmpdir(), 'mbexp-cn-'));
  // 中文用户名/路径形态：多级中文目录
  const root = join(base, '中文资料', '项目文档');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, SOURCE), BODY, 'utf8');
  const client = createUiaClient({ onLog: () => {} });
  try {
    const ping = await client.ping();
    assert.equal(ping.pong, true);
    console.log('  ✓ UIA 桥握手（PowerShell ' + ping.psVersion + '）');

    const report = await runExplorerRoundTrip({
      client,
      openFolder,
      root,
      folderName: '新建中文文件夹',
      sourceFileName: SOURCE,
    });
    assert.equal(report.ok !== false, true);
    for (const s of report.steps) console.log('  ✓ ' + s.name + '（' + s.ms + 'ms）');

    // 磁盘双核
    const target = join(root, '新建中文文件夹');
    assert.ok(existsSync(target), '中文文件夹应真实存在');
    const copied = join(target, SOURCE);
    assert.ok(existsSync(copied), '中文名源文件应已复制');
    assert.equal(readFileSync(copied, 'utf8'), BODY, '复制内容应逐字节一致');
    assert.ok(existsSync(join(root, SOURCE)), '复制后源文件应仍在');
    assert.deepEqual(readdirSync(target), [SOURCE], '目标目录应只有复制的文件');
    console.log('  ✓ 磁盘双核：中文路径/文件夹名/文件名全部正确，源文件保留');
    console.log('  ✓ 导航旁证：' + (report.steps[0]?.data?.navigated || root));
    console.log('\n[explorer:cn] 全部通过 — 中文路径完整八步闭环成立');
  } finally {
    await client.close();
    await closeOurWindows(String(root).split(/[\\/]/).filter(Boolean).pop());
    await sleep(300);
    try {
      rmSync(base, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((e) => {
  console.error('[explorer:cn] 失败：' + (e?.stack || e));
  if (e?.report) {
    console.error(
      '  已完成：' + e.report.steps.map((s) => s.name + (s.ok ? '✓' : '✗')).join(' → '),
    );
  }
  process.exitCode = 1;
});
