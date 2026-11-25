/**
 * D-08 有效 DPI 探针（DPI-aware 版本）
 *
 * 为什么需要这个：未声明 DPI 感知的进程（PowerShell 默认、Electron 部分子进程）
 * 调用 GetDeviceCaps(LOGPIXELSX) / GetDpiForSystem 会得到 96 —— 那是 DWM 虚拟化后的
 * 结果，不是真实生效缩放。必须显式 SetProcessDpiAwareness(PER_MONITOR_AWARE_V2) 后再读。
 *
 * 输出：真实生效的 DPI、缩放百分比、屏幕逻辑边界、物理分辨率。
 * 用法：node scripts/display-probe-dpi.mjs [--json]
 */
import { spawnSync } from 'node:child_process';

const PS = String.raw`
$code = @"
using System;
using System.Runtime.InteropServices;
public class DpiAwareProbe {
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
  [DllImport("user32.dll")] public static extern int GetDpiForSystem();
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
  [DllImport("gdi32.dll")] public static extern int GetDeviceCaps(IntPtr hdc, int index);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hdc);
  [DllImport("user32.dll")] public static extern IntPtr GetDesktopWindow();

  public static string Probe() {
    // 2 = PROCESS_PER_MONITOR_DPI_AWARE
    int hr = SetProcessDpiAwareness(2);
    IntPtr desktop = GetDesktopWindow();
    uint w = GetDpiForWindow(desktop);
    IntPtr dc = GetDC(IntPtr.Zero);
    int logX = GetDeviceCaps(dc, 88);
    ReleaseDC(IntPtr.Zero, dc);
    int sys = GetDpiForSystem();
    return hr + "|" + sys + "|" + w + "|" + logX;
  }
}
"@
Add-Type -TypeDefinition $code
[DpiAwareProbe]::Probe()
`;

const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', PS], {
  encoding: 'utf8',
  timeout: 60000,
});
const raw = String(r.stdout || '').trim();
const parts = raw.split('|').map((x) => Number(x));
const [hr, dpiSystem, dpiWindow, logPixelsX] = parts;

// 推荐/物理 DPI：raw 值说明该屏的推荐缩放不是 100%，因此不能按 96 基准换算 AppliedDPI
const RDP = String.raw`
$code = @"
using System;
using System.Runtime.InteropServices;
public class RawDpiT {
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int v);
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr hmon, int t, out uint x, out uint y);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT p, uint f);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x; public int y; }
  public static string Probe() {
    SetProcessDpiAwareness(2);
    var p = new POINT(); p.x = 0; p.y = 0;
    IntPtr m = MonitorFromPoint(p, 1);
    uint ex, ey, rx, ry;
    GetDpiForMonitor(m, 0, out ex, out ey);
    GetDpiForMonitor(m, 2, out rx, out ry);
    return ex + "|" + rx;
  }
}
"@
Add-Type -TypeDefinition $code
[RawDpiT]::Probe()
`;
const rdpRaw = String(
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', RDP], {
    encoding: 'utf8',
    timeout: 60000,
  }).stdout || '',
).trim();
const [effectiveDpiAware, rawDpi] = rdpRaw.split('|').map((x) => Number(x));

const screensScript = String.raw`
Add-Type -AssemblyName System.Windows.Forms
$rows = @()
foreach ($x in [System.Windows.Forms.Screen]::AllScreens) {
  $rows += ($x.DeviceName + '|' + $x.Primary + '|' + $x.Bounds.Width + '|' + $x.Bounds.Height + '|' + $x.Bounds.X + '|' + $x.Bounds.Y)
}
$rows -join ';'
`;
const sr = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', screensScript], {
  encoding: 'utf8',
  timeout: 60000,
});
const screens = String(sr.stdout || '')
  .trim()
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

const physScript =
  "(Get-CimInstance Win32_VideoController | Where-Object {$_.CurrentHorizontalResolution} | Select-Object -First 1 | ForEach-Object { $_.CurrentHorizontalResolution.ToString() + 'x' + $_.CurrentVerticalResolution })";
const pr = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', physScript], {
  encoding: 'utf8',
  timeout: 60000,
});
const physicalResolution = String(pr.stdout || '').trim();
const [pw] = physicalResolution.split('x').map(Number);
const primary = screens.find((s) => s.primary) || screens[0] || null;

// 以"真实生效 DPI"为基准算缩放；跨机时物理分辨率可能读不到，则退回按逻辑边界反推
const effectiveDpi = dpiSystem || dpiWindow || logPixelsX || 0;
const scaleFromDpi = effectiveDpi ? Math.round((effectiveDpi / 96) * 100) : 0;
const scaleFromBounds = primary && pw ? Math.round((pw / primary.width) * 100) : 0;

const result = {
  setAwareHr: hr,
  dpiSystem,
  dpiWindow,
  logPixelsX,
  effectiveDpi,
  // 声明感知后的 effective 与 raw（推荐/物理）；raw≠effective 说明该屏推荐缩放不是 100%
  effectiveDpiAware,
  rawDpi,
  scaleFromDpi,
  scaleFromBounds,
  screenCount: screens.length,
  screens,
  physicalResolution,
  capturedAt: new Date().toISOString(),
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(
    `有效DPI=${effectiveDpi} 缩放≈${scaleFromDpi}%（按边界≈${scaleFromBounds}%） 屏幕数=${screens.length} 物理=${physicalResolution} 推荐DPI=${rawDpi || '?'}`,
  );
  for (const s of screens) {
    console.log(`  ${s.device} primary=${s.primary} 逻辑=${s.width}x${s.height} @(${s.x},${s.y})`);
  }
}
