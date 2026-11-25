/**
 * D-08 显示环境探针（独立进程）
 *
 * 为什么必须新开进程：缩放生效与否要以**新进程读到的有效 DPI 与屏幕边界**为准，
 * 不能只看注册表值（写了注册表但未广播/未重登时，屏幕仍是旧尺寸）。
 *
 * 用法：node scripts/probe-display.mjs [--json]
 */
import { execFileSync } from 'node:child_process';

function runPs(script) {
  const out = execFileSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', timeout: 60000 },
  );
  return String(out || '').trim();
}

/** 有效 DPI：优先用 Win32 API（对当前会话真实生效值），退回注册表 */
function effectiveDpi() {
  const script = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class DpiProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
  [DllImport("gdi32.dll")] public static extern int GetDeviceCaps(IntPtr hdc, int index);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hdc);
  public static int LogPixelsX() {
    IntPtr dc = GetDC(IntPtr.Zero);
    int v = GetDeviceCaps(dc, 88); // LOGPIXELSX
    ReleaseDC(IntPtr.Zero, dc);
    return v;
  }
}
"@
[DpiProbe]::LogPixelsX()
`.trim();
  try {
    return Number(runPs(script));
  } catch {
    return 0;
  }
}

function screenInfo() {
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$s = [System.Windows.Forms.Screen]::AllScreens
$rows = @()
foreach ($x in $s) {
  $rows += ($x.DeviceName + '|' + $x.Primary + '|' + $x.Bounds.Width + '|' + $x.Bounds.Height + '|' + $x.Bounds.X + '|' + $x.Bounds.Y)
}
$rows -join ';'
`.trim();
  const raw = runPs(script);
  const screens = raw
    .split(';')
    .filter(Boolean)
    .map((row) => {
      const [device, primary, w, h, x, y] = row.split('|');
      return {
        device,
        primary: primary === 'True',
        width: Number(w),
        height: Number(h),
        x: Number(x),
        y: Number(y),
      };
    });
  return screens;
}

function physical() {
  const script =
    "(Get-CimInstance Win32_VideoController | Where-Object {$_.CurrentHorizontalResolution} | Select-Object -First 1 | ForEach-Object { $_.CurrentHorizontalResolution.ToString() + 'x' + $_.CurrentVerticalResolution })";
  return runPs(script);
}

const screens = screenInfo();
const dpi = effectiveDpi();
const phys = physical() || '';
const [pw] = phys.split('x').map(Number);
const primary = screens.find((s) => s.primary) || screens[0] || null;
const scale = primary && pw ? Math.round((pw / primary.width) * 100) : 0;

const result = {
  dpi,
  scalePercent: scale,
  screenCount: screens.length,
  screens,
  physicalResolution: phys,
  capturedAt: new Date().toISOString(),
};

if (process.argv.includes('--json')) {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} else {
  // 重要：本探针在**未声明 DPI 感知**的进程里运行，GetDeviceCaps(LOGPIXELSX) 会被
  // DWM 虚拟化成 96。所以这里的 dpi 字段不可用于判断真实缩放，
  // 真实缩放请看 scripts/probe-dpi-aware.mjs。
  console.log(
    `DPI(虚拟化值,不可信)=${dpi}  缩放≈${scale}%（按物理/逻辑边界反推更为可靠）  屏幕数=${screens.length}  物理=${phys}`,
  );
  console.log('  提示：本探针未声明 DPI 感知，dpi 恒为 96；真实 DPI 请用 probe-dpi-aware.mjs');
  for (const s of screens) {
    console.log(
      `  ${s.device} primary=${s.primary} 逻辑=${s.width}x${s.height} @(${s.x},${s.y})`,
    );
  }
}
