/**
 * 桌面执行层 · 资源管理器闭环端到端自检
 *
 * 真的开一个资源管理器窗口，在临时目录里：导航 → 新建文件夹 → 进入 → 返回 →
 * 选中文件 → 复制 → 进入新文件夹 → 粘贴 → 重新枚举验证，最后用磁盘核对。
 *
 * 用法：npm run desktop:explorer
 *       npm run desktop:explorer -- --keep
 *
 * 为什么用临时目录：会在里面建文件夹、复制文件，绝不能碰仓库。
 * （实现时踩过：第一次验证把「新建文件夹」建到了仓库根目录，已清理。）
 *
 * 中文路径：已由 scripts/check-desktop-explorer-cn.mjs 专项覆盖（中文目录/文件夹名/
 * 文件名完整八步闭环通过）。新建文件夹名走剪贴板通道，不受输入法影响；导航经地址栏
 * 键入，实测中文路径可通。仍受限的是 SendKeys 控制字符（+ ^ % ~ ( ) { } [ ]）——
 * 路径含这些符号会被 uia-client.type 拒绝，属于已知支持边界。
 */
import assert from 'node:assert/strict';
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
import { listItems, runExplorerRoundTrip } from '../electron/desktop/explorer.mjs';

const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));

const FOLDER = 'd1-verified';
const SOURCE = 'source.txt';
const SOURCE_BODY = 'D1 explorer roundtrip source payload';

function openFolder(path) {
  const p = spawn('explorer.exe', [path], { detached: true, stdio: 'ignore' });
  p.unref();
  return p;
}

/** 关掉标题里带目标目录名的资源管理器窗口，避免留下悬挂窗口 */
async function closeExplorerWindows(titlePart) {
  try {
    const c = createUiaClient();
    const { windows } = await c.windows();
    for (const w of windows) {
      if (w.className === 'CabinetWClass' && String(w.name || '').includes(titlePart)) {
        try {
          await c.closeWindow({ className: 'CabinetWClass', name: w.name });
        } catch {
          /* 窗口可能已关 */
        }
      }
      // 在文件条目上按 Enter 时，Explorer 会用默认程序打开它。
      // 本自检复制的源文件是 .txt，所以会顺带开出一个记事本窗口——
      // 不关掉就会在测试机上留一个「source.txt - Notepad」。
      if (w.className === 'Notepad' && /source\.txt/.test(String(w.name || ''))) {
        try {
          await c.closeWindow({ className: 'Notepad', name: w.name });
        } catch {
          /* 窗口可能已关 */
        }
      }
    }
    await c.close();
  } catch {
    /* 收尾失败不影响结论 */
  }
}

async function main() {
  console.log('[desktop:explorer] 资源管理器 导航 → 新建文件夹 → 复制 → 重新枚举验证');
  if (process.platform !== 'win32') {
    console.log('  跳过：桌面执行层仅支持 Windows');
    return;
  }

  const root = mkdtempSync(join(tmpdir(), 'mbexp-'));
  writeFileSync(join(root, SOURCE), SOURCE_BODY, 'utf8');
  const client = createUiaClient({ onLog: (m) => console.log('    [uia] ' + m) });

  try {
    // 前置：确认 UIA 桥可用
    const ping = await client.ping();
    assert.equal(ping.pong, true);
    console.log('  ✓ UIA 桥握手（PowerShell ' + ping.psVersion + '）');

    const t0 = Date.now();
    const report = await runExplorerRoundTrip({
      client,
      openFolder,
      root,
      folderName: FOLDER,
      sourceFileName: SOURCE,
    });
    const ms = Date.now() - t0;

    for (const s of report.steps) {
      console.log('  ✓ ' + s.name + '（' + s.ms + 'ms）');
    }
    console.log('  ✓ 八步闭环完成，总耗时 ' + ms + 'ms');

    // 界面层已断言过；这里再用磁盘核对，证明「不是界面显示对了而已」
    const targetDir = join(root, FOLDER);
    assert.ok(existsSync(targetDir), '新文件夹应真实存在于磁盘');
    assert.ok(statSync(targetDir).isDirectory(), '目标应是目录');
    const copied = join(targetDir, SOURCE);
    assert.ok(existsSync(copied), '源文件应已复制进新文件夹');
    assert.equal(readFileSync(copied, 'utf8'), SOURCE_BODY, '复制内容应与源文件一致');
    console.log('  ✓ 磁盘核对：文件夹存在、文件已复制、内容逐字节一致');

    // 反向验证：源目录里的文件必须还在（复制不是移动）
    assert.ok(existsSync(join(root, SOURCE)), '复制后源文件应仍在原处');
    console.log('  ✓ 反向验证：源文件仍在原处（是复制不是移动）');

    // 新文件夹里应只有这一个文件
    const inside = readdirSync(targetDir);
    assert.deepEqual(
      inside,
      [SOURCE],
      '新文件夹内容应只有复制过去的源文件，实得：' + inside.join(','),
    );
    console.log('  ✓ 新文件夹内容干净：' + inside.join(', '));

    console.log('\n[desktop:explorer] 全部通过 — 导航 / 新建 / 复制 / 双重验证');
  } finally {
    const titlePart = String(root).split(/[\\/]/).filter(Boolean).pop();
    await client.close();
    await closeExplorerWindows(titlePart);
    await sleep(300);
    if (!KEEP) {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        /* Windows 句柄可能延迟释放 */
      }
    } else {
      console.log('  · 临时目录保留在：' + root);
    }
  }
}

void main().catch((e) => {
  console.error('[desktop:explorer] 失败：' + (e?.stack || e));
  if (e?.report) {
    console.error(
      '  已完成的步骤：' + e.report.steps.map((s) => s.name + (s.ok ? '✓' : '✗')).join(' → '),
    );
  }
  process.exitCode = 1;
});
