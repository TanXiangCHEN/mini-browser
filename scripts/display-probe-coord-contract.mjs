/**
 * D-08 · 坐标换算契约验证（不切换系统缩放）
 *
 * 目的：缩放无法在本会话真实切换（见 D-08 报告 §3）。但"缩放会不会破坏桌面动作"
 * 这个问题可以部分回答：只要检查**动作集是否依赖像素坐标**，以及**尺寸换算是否有统一契约**。
 *
 * 验证内容：
 *   1. 受控动作集里有没有"按坐标点击"（有的话缩放一定影响它）；
 *   2. snapshot 返回的 rect 是否被任何业务逻辑当作定位依据；
 *   3. 在同一环境下用"声明感知"和"未声明感知"两种读数，算出逻辑/物理换算比，
 *      并检验项目里是否存在硬编码的 96/120/144/192 假设。
 *
 * 只读，不改任何显示设置。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

function ps(script, timeout = 90000) {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout,
  });
  return String(r.stdout || '').trim();
}

/** 遍历 electron/desktop 与 electron/agent，找坐标/DPI 相关用法 */
function scanSources() {
  const dirs = ['electron/desktop', 'electron/agent', 'electron'];
  const seen = new Set();
  const hits = [];
  for (const dir of dirs) {
    let names = [];
    try {
      names = readdirSync(join(ROOT, dir));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/\.(mjs|cjs|js|ps1)$/.test(name)) continue;
      const rel = join(dir, name);
      if (seen.has(rel)) continue;
      seen.add(rel);
      let src = '';
      try {
        src = readFileSync(join(ROOT, rel), 'utf8');
      } catch {
        continue;
      }
      const patterns = {
        boundingRect: /BoundingRectangle|boundingRectangle/,
        clickAt: /clickAt|mouseMove|SetCursorPos|MouseMove/,
        hardcodedDpi: /\b(96|120|144|192)\b.*dpi|dpi.*\b(96|120|144|192)\b/i,
        scaleFactor: /scaleFactor|devicePixelRatio|dpiScale/i,
      };
      const found = Object.entries(patterns)
        .filter(([, re]) => re.test(src))
        .map(([k]) => k);
      if (found.length) hits.push({ file: rel.replace(/\\/g, '/'), patterns: found });
    }
  }
  return hits;
}

const CONTRACT = String.raw`
$code = @"
using System;
using System.Runtime.InteropServices;
public class ConvT {
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int v);
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
  [DllImport("gdi32.dll")] public static extern int GetDeviceCaps(IntPtr dc, int i);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  public static string Read() {
    IntPtr dc0 = GetDC(IntPtr.Zero);
    int unaware = GetDeviceCaps(dc0, 88);
    int wUnaware = GetSystemMetrics(0);
    ReleaseDC(IntPtr.Zero, dc0);
    SetProcessDpiAwareness(2);
    IntPtr dc1 = GetDC(IntPtr.Zero);
    int aware = GetDeviceCaps(dc1, 88);
    int wAware = GetSystemMetrics(0);
    ReleaseDC(IntPtr.Zero, dc1);
    return unaware + "|" + aware + "|" + wUnaware + "|" + wAware;
  }
}
"@
Add-Type -TypeDefinition $code
[ConvT]::Read()
`;

const raw = ps(CONTRACT);
const [unawareDpi, awareDpi, wUnaware, wAware] = raw.split('|').map((x) => Number(x));
const ratio = awareDpi && unawareDpi ? awareDpi / unawareDpi : 0;
const widthRatio = wUnaware && wAware ? wAware / wUnaware : 0;

const scans = scanSources();
const coordActions = scans.filter((s) => s.patterns.includes('clickAt'));

const result = {
  capturedAt: new Date().toISOString(),
  dpi: { unaware: unawareDpi, aware: awareDpi, virtualizedRatio: ratio },
  width: { unaware: wUnaware, aware: wAware, ratio: widthRatio },
  // 这两个比值应一致（都是缩放比例）；不一致说明存在额外虚拟化
  ratiosConsistent: Math.abs(ratio - widthRatio) < 0.001,
  sources: scans,
  coordinateDependentActions: coordActions.length,
  conclusion:
    coordActions.length === 0
      ? '当前受控动作集不依赖像素坐标点击；缩放影响集中在 snapshot 的 rect 展示与窗口吸附，不改变控件定位路径'
      : '存在按坐标操作的动作，缩放会直接影响命中精度，必须在目标缩放值下复验',
};

console.log(JSON.stringify(result, null, 2));
