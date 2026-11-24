/**
 * 桌面执行层 · 记事本闭环端到端自检
 *
 * 真的开一个记事本、写内容、回读校验、Ctrl+S 保存、关窗、重开、再校验。
 * 不是 mock，不跳过任何一步——这是 D1 演示脚本的可执行版本。
 *
 * 用法：npm run desktop:notepad
 *       node scripts/check-desktop-notepad.mjs --keep   （保留临时文件便于人工查看）
 *
 * 为什么用临时文件而不是「无标题」：无标题窗口保存时会弹另存为对话框，
 * 那需要额外处理一个系统对话框；用「打开一个已存在的空文件」把这条路径绕开，
 * 让自检聚焦在「写入 → 回读 → 重开」本身。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUiaClient } from '../electron/desktop/uia-client.mjs';
import {
  compareWritten,
  normalizeNewlines,
  runNotepadRoundTrip,
  toNotepadText,
} from '../electron/desktop/notepad.mjs';

const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));

function openWithNotepad(path) {
  // detached：记事本是独立进程，自检结束时不能把它一起带走
  const p = spawn('notepad.exe', [path], { detached: true, stdio: 'ignore', windowsHide: false });
  p.unref();
  return p;
}

function readDiskFile(path) {
  // 记事本保存的是 UTF-8（无 BOM）或 UTF-8 BOM，统一按 UTF-8 读并去 BOM
  const buf = readFileSync(path, 'utf8');
  return buf.replace(/^\uFEFF/, '');
}

async function testNormalization() {
  // 纯函数层：换行归一化与比对，不依赖系统，先跑这一层能快速失败
  assert.equal(normalizeNewlines('a\r\nb'), 'a\nb');
  assert.equal(normalizeNewlines('a\rb'), 'a\nb');
  assert.equal(normalizeNewlines('a\nb'), 'a\nb');
  assert.equal(toNotepadText('a\nb'), 'a\rb');

  const same = compareWritten('项目：X\n内容：Y', '项目：X\r内容：Y');
  assert.equal(same.ok, true, 'CRLF 期望值应能匹配记事本的 CR 回读');

  const diff = compareWritten('abc', 'abd');
  assert.equal(diff.ok, false);
  assert.equal(diff.firstDiff, 2, '首处差异应在第 2 个字符');

  const lenDiff = compareWritten('abc', 'abcd');
  assert.equal(lenDiff.ok, false);
  assert.equal(lenDiff.firstDiff, 3, '长度差异时首处差异应落在末尾');
  console.log('  ✓ 换行归一化与比对（CRLF / CR / LF 等价，差异定位准确）');
}

async function testRoundTrip() {
  const dir = mkdtempSync(join(tmpdir(), 'mb-desktop-'));
  const file = join(dir, 'd1-notepad.txt');
  // 预置内容：证明「写入」真的替换了原有内容，而不是新窗口本来就空
  writeFileSync(file, 'SEED-CONTENT-DO-NOT-KEEP', 'utf8');

  const client = createUiaClient({ onLog: (m) => console.log('    [uia] ' + m) });
  const text = [
    '项目：D1 桌面执行层',
    '内容：通过 UI Automation 直接写入记事本，并双重校验',
    '第二行用于确认换行被正确保留',
  ].join('\n');

  try {
    const ping = await client.ping();
    assert.equal(ping.pong, true, 'UIA 桥应能响应 ping');
    console.log('  ✓ UIA 桥握手（PowerShell ' + ping.psVersion + '）');

    const t0 = Date.now();
    openWithNotepad(file);
    const report = await runNotepadRoundTrip({
      client,
      text,
      titlePart: 'd1-notepad',
      openFileForReopen: () => openWithNotepad(file),
      settleMs: 600,
      reopenDelayMs: 900,
    });
    const ms = Date.now() - t0;

    const names = report.steps.map((s) => s.name).join(' → ');
    console.log('  ✓ 闭环七步：' + names);
    console.log('  ✓ 写入后回读一致（' + ms + 'ms）');
    console.log('  ✓ 保存 + 重开后再次一致');

    const verify1 = report.steps.find((s) => s.name === 'verify-after-write');
    const verify2 = report.steps.find((s) => s.name === 'verify-after-reopen');
    assert.equal(verify1.ok, true);
    assert.equal(verify2.ok, true);
    // 记事本把换行收敛成单个 CR：这是已实测的既定行为，断言它被正确识别
    assert.ok(
      verify1.data.codepoints.cr >= 2 && verify1.data.codepoints.crlf === 0,
      '记事本应把换行规范化为单个 CR，实测 cr=' +
        verify1.data.codepoints.cr +
        ' crlf=' +
        verify1.data.codepoints.crlf,
    );

    // 落盘校验：文件内容必须真的变了，证明 Ctrl+S 生效
    await sleep(400);
    const onDisk = readDiskFile(file);
    const diskCmp = compareWritten(text, onDisk);
    assert.equal(
      diskCmp.ok,
      true,
      '磁盘内容应与写入文本一致，实得：' + JSON.stringify(onDisk.slice(0, 120)),
    );
    assert.ok(
      !onDisk.includes('SEED-CONTENT-DO-NOT-KEEP'),
      '原预置内容应已被覆盖，说明写入与保存都真的执行了',
    );
    console.log('  ✓ 磁盘落盘校验（原内容被覆盖，Ctrl+S 生效）');

    assert.equal(report.ok, true);
    console.log('\n[desktop:notepad] 全部通过 — 写入 / 回读 / 保存 / 重开校验 四段闭环成立');
    return { file, text };
  } finally {
    await client.close();
    // 收尾：只关掉自检打开的记事本（按标题精确匹配），绝不误关用户正在编辑的窗口。
    // 标题含 d1-notepad 是自检预置的临时文件名；正常闭环里它已在 close 步被关掉，
    // 这里兜底处理异常中断残留的窗口。
    try {
      const c2 = createUiaClient();
      const { windows } = await c2.windows();
      for (const w of windows) {
        if (
          String(w.className || '') === 'Notepad' &&
          String(w.name || '').includes('d1-notepad')
        ) {
          try {
            await c2.closeWindow({ className: 'Notepad', name: w.name, hwnd: w.hwnd });
          } catch {
            /* 窗口可能已关闭 */
          }
        }
      }
      await c2.close();
    } catch {
      /* 收尾失败不影响结论 */
    }
    if (!KEEP) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* Windows 上句柄可能延迟释放 */
      }
    } else {
      console.log('  · 临时文件保留在：' + file);
    }
  }
}

async function main() {
  console.log('[desktop:notepad] 记事本写入 → 回读 → 保存 → 重开校验');
  if (process.platform !== 'win32') {
    console.log('  跳过：桌面执行层仅支持 Windows');
    return;
  }
  await testNormalization();
  const { file } = await testRoundTrip();
  if (!existsSync(file) && !KEEP) {
    console.log('  · 临时文件已清理');
  }
}

void main().catch((e) => {
  console.error('[desktop:notepad] 失败：' + (e?.stack || e));
  process.exitCode = 1;
});
