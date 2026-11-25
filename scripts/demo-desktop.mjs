/**
 * D-07 · 演示脚本封装
 *
 * 把两个桌面闭环各封成一条命令，输出「可读摘要 + 磁盘核对结果」，用于答辩现场。
 * 与自检脚本的区别：自检给工程师看断言，这里给观众看结论。
 *
 *   node scripts/demo-desktop.mjs notepad
 *   node scripts/demo-desktop.mjs explorer
 *   node scripts/demo-desktop.mjs all
 *
 * 安全：记事本用隔离临时文件；资源管理器只在自己的临时目录里建/拷，不触碰用户目录。
 * 只在 Windows 上运行；失败时保留证据目录并打印位置，不静默清理。
 */
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUiaClient } from '../electron/desktop/uia-client.mjs';
import { compareWritten, runNotepadRoundTrip } from '../electron/desktop/notepad.mjs';
import { runExplorerRoundTrip } from '../electron/desktop/explorer.mjs';

const KEEP = process.argv.includes('--keep');
const KEEP_MAX = Number(process.env.DEMO_KEEP_MAX || 3);

/**
 * 演示会新建临时目录并保留供复查；连跑几次就会堆积。
 * 这里只保留最近 N 个"我们自己的"目录（按名字前缀识别），不碰其它临时文件。
 */
function pruneDemoDirs(prefix, keep = KEEP_MAX) {
  if (!Number.isFinite(keep) || keep <= 0) return;
  try {
    const root = tmpdir();
    const dirs = readdirSync(root)
      .filter((n) => n.startsWith(prefix))
      .map((n) => ({ n, at: statMtime(join(root, n)) }))
      .sort((a, b) => b.at - a.at);
    for (const d of dirs.slice(keep)) {
      try {
        rmSync(join(root, d.n), { recursive: true, force: true });
      } catch {
        /* 窗口句柄可能延迟释放，下次再清 */
      }
    }
  } catch {
    /* 清理失败不影响演示 */
  }
}
function statMtime(p) {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}
const target = (process.argv[2] || 'all').toLowerCase();

const line = (s = '') => console.log(s);
const rule = () => console.log('─'.repeat(62));
function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
}

function openWithNotepad(path) {
  const p = spawn('notepad.exe', [path], { detached: true, stdio: 'ignore', windowsHide: false });
  p.unref();
  return p;
}
function openFolder(path) {
  const p = spawn('explorer.exe', [path], { detached: true, stdio: 'ignore' });
  p.unref();
  return p;
}

/** 演示 1：记事本 —— 写入 → 回读 → 保存 → 重开 → 再读 → 磁盘核对 */
async function demoNotepad() {
  rule();
  line('演示 1 · 记事本闭环：写入 → 回读 → 保存 → 重开 → 再读');
  rule();
  const dir = mkdtempSync(join(tmpdir(), 'demo-notepad-'));
  pruneDemoDirs('demo-notepad-');
  const file = join(dir, 'demo-note.txt');
  writeFileSync(file, 'SEED-CONTENT-DO-NOT-KEEP', 'utf8');

  const text = [
    '项目：桌面执行层',
    '内容：AI 写入记事本，保存后重开再校验',
    '第三行：换行必须保留',
  ].join('\n');

  const client = createUiaClient({ onLog: () => {} });
  try {
    const ping = await client.ping();
    line('· UIA 桥：' + ping.psVersion);

    const t0 = Date.now();
    openWithNotepad(file);
    const report = await runNotepadRoundTrip({
      client,
      text,
      titlePart: 'demo-note',
      openFileForReopen: () => openWithNotepad(file),
      settleMs: 600,
      reopenDelayMs: 900,
    });
    const ms = Date.now() - t0;

    for (const s of report.steps) line(`  ${s.ok ? '✓' : '✗'} ${s.name}（${s.ms}ms）`);

    // 磁盘核对：证明 Ctrl+S 真的落盘，而不是只有控件值变了
    await sleep(400);
    const onDisk = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const cmp = compareWritten(text, onDisk);
    line('');
    line(
      '磁盘核对：' +
        (cmp.ok
          ? '内容与写入一致（逐字符比对通过）'
          : '不一致，首处差异第 ' + cmp.firstDiff + ' 字符'),
    );
    line('预置内容已被覆盖：' + (!onDisk.includes('SEED-CONTENT-DO-NOT-KEEP') ? '是' : '否'));
    line('');
    line(
      `结论：记事本闭环 ${report.steps.filter((s) => s.ok).length}/${report.steps.length} 步通过，总耗时 ${ms}ms`,
    );
    if (!KEEP) line(`（临时目录已保留供复查：${dir}）`);
    return report.ok && cmp.ok;
  } finally {
    await client.close();
  }
}

/** 演示 2：资源管理器 —— 导航 → 新建 → 复制 → 重新枚举 → 磁盘核对 */
async function demoExplorer() {
  rule();
  line('演示 2 · 资源管理器闭环：新建 → 复制 → 重新枚举 → 磁盘核对');
  rule();
  const root = mkdtempSync(join(tmpdir(), 'demo-explorer-'));
  pruneDemoDirs('demo-explorer-');
  const source = 'demo-source.txt';
  const body = 'DEMO PAYLOAD';
  writeFileSync(join(root, source), body, 'utf8');
  const folder = 'demo-created';

  const client = createUiaClient({ onLog: () => {} });
  try {
    const ping = await client.ping();
    line('· UIA 桥：' + ping.psVersion);
    line('· 演示目录：' + root);

    const t0 = Date.now();
    const report = await runExplorerRoundTrip({
      client,
      openFolder,
      root,
      folderName: folder,
      sourceFileName: source,
    });
    const ms = Date.now() - t0;

    for (const s of report.steps) line(`  ${s.ok ? '✓' : '✗'} ${s.name}（${s.ms}ms）`);

    const copied = join(root, folder, source);
    const diskOk =
      existsSync(copied) && readFileSync(copied, 'utf8') === body && existsSync(join(root, source));
    line('');
    line('磁盘核对：');
    line('  新文件夹存在：' + (existsSync(join(root, folder)) ? '是' : '否'));
    line('  文件已复制：' + (existsSync(copied) ? '是' : '否'));
    line(
      '  内容一致：' + (existsSync(copied) && readFileSync(copied, 'utf8') === body ? '是' : '否'),
    );
    line('  源文件仍在（是复制不是移动）：' + (existsSync(join(root, source)) ? '是' : '否'));
    line('');
    line(
      `结论：资源管理器闭环 ${report.steps.filter((s) => s.ok).length}/${report.steps.length} 步通过，总耗时 ${ms}ms`,
    );
    line(`（临时目录已保留供复查：${root}）`);
    return report.ok && diskOk;
  } finally {
    await client.close();
    // 收尾：只关掉演示自己开的窗口（按标题片段），不误伤用户窗口
    try {
      const c2 = createUiaClient();
      const { windows } = await c2.windows();
      for (const w of windows) {
        const name = String(w.name || '');
        if (w.className === 'CabinetWClass' && name.includes('demo-explorer')) {
          await c2.closeWindow({ className: 'CabinetWClass', name: w.name }).catch(() => {});
        }
        if (w.className === 'Notepad' && /demo-note|demo-source/.test(name)) {
          await c2.closeWindow({ className: 'Notepad', name: w.name }).catch(() => {});
        }
      }
      await c2.close();
    } catch {
      /* 收尾失败不影响结论 */
    }
  }
}

async function main() {
  if (process.platform !== 'win32') {
    line('跳过：桌面执行层仅支持 Windows');
    return;
  }
  const results = [];
  if (target === 'notepad' || target === 'all') results.push(['记事本', await demoNotepad()]);
  if (target === 'explorer' || target === 'all') results.push(['资源管理器', await demoExplorer()]);

  rule();
  line('汇总');
  for (const [name, ok] of results) line(`  ${ok ? '✓ 通过' : '✗ 未通过'} · ${name}`);
  rule();
  const ok = results.every(([, v]) => v);
  line(ok ? 'PASS 演示闭环全部通过' : 'FAIL 有闭环未通过');
  process.exitCode = ok ? 0 : 1;
}

void main().catch((e) => {
  console.error('FAIL ' + (e?.stack || e));
  process.exitCode = 1;
});
