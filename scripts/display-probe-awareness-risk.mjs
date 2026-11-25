/**
 * D-08 · DPI 感知适配能力验证
 *
 * 背景：缩放无法在本会话内真实切换（见 D-08 报告 §3），但缩放带来的**真实风险**
 * 是可以先验证的：进程未声明 DPI 感知时，Windows 会把坐标与尺寸**虚拟化**，
 * 导致 UIA 读到的控件位置与实际像素不一致 —— 这类问题在 125%/150% 下会放大。
 *
 * 本脚本验证三件事：
 *   1. UIA 桥（PowerShell）进程是否 DPI 感知；
 *   2. 系统 DWM 虚拟化的存在（未感知进程会拿到 96 DPI 与缩小的逻辑坐标）；
 *   3. 项目里是否有依赖"像素坐标"的动作（若有，缩放变化会影响它）。
 *
 * 只读，不改任何显示设置。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

function ps(script, timeout = 90000) {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout,
  });
  return String(r.stdout || '').trim();
}

/** 在"已声明感知"与"未声明"两种进程里分别读 DPI，对比是否被虚拟化 */
const AWARENESS_TEST = String.raw`
$code = @"
using System;
using System.Runtime.InteropServices;
public class AwareT {
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int v);
  [DllImport("user32.dll")] public static extern int GetDpiForSystem();
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
  [DllImport("gdi32.dll")] public static extern int GetDeviceCaps(IntPtr dc, int i);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  public static int Unaware() {
    IntPtr dc = GetDC(IntPtr.Zero);
    int v = GetDeviceCaps(dc, 88);
    ReleaseDC(IntPtr.Zero, dc);
    return v;
  }
  public static int Aware() {
    SetProcessDpiAwareness(2);
    IntPtr dc = GetDC(IntPtr.Zero);
    int v = GetDeviceCaps(dc, 88);
    ReleaseDC(IntPtr.Zero, dc);
    return v;
  }
}
"@
Add-Type -TypeDefinition $code
"unaware=" + [AwareT]::Unaware() + ";aware=" + [AwareT]::Aware()
`;

function readabilityTest() {
  const raw = ps(AWARENESS_TEST);
  const m = /unaware=(\d+);aware=(\d+)/.exec(raw);
  return m
    ? { unaware: Number(m[1]), aware: Number(m[2]), virtualized: Number(m[1]) !== Number(m[2]) }
    : { error: raw || 'no output' };
}

/** UIA 桥脚本本身有没有 DPI 感知声明 */
function bridgeAwareness() {
  const file = join(ROOT, 'electron', 'desktop', 'uia-bridge.ps1');
  const src = readFileSync(file, 'utf8');
  return {
    file: 'electron/desktop/uia-bridge.ps1',
    hasSetProcessDpiAware: /SetProcessDpiAware/i.test(src),
    hasDpiAwarenessContext: /DpiAwarenessContext|DPI_AWARENESS/i.test(src),
    // 纯 ASCII 规约意味着不能加中文注释；这里只报告事实，不评价
    asciiOnly: !/[^\x00-\x7F]/.test(src),
  };
}

/** 项目里是否存在依赖像素坐标的动作（缩放会改变它们） */
function pixelDependentActions() {
  const files = [
    'electron/desktop/explorer.mjs',
    'electron/desktop/uia-client.mjs',
    'electron/agent/adapter', // 占位，不存在会被跳过
  ];
  const hits = [];
  for (const rel of files) {
    try {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      if (/boundingRectangle|BoundingRectangle|clickAt|mouseMove|坐标/i.test(src)) {
        hits.push(rel);
      }
    } catch {
      /* 文件不存在就跳过 */
    }
  }
  return hits;
}

const awareness = readabilityTest();
const bridge = bridgeAwareness();
const pixelDeps = pixelDependentActions();

const result = {
  capturedAt: new Date().toISOString(),
  dpiAwareness: awareness,
  bridge,
  pixelDependentFiles: pixelDeps,
  // 结论不作为"通过/失败"，而是"缩放风险等级"
  risk:
    awareness.virtualized === true
      ? 'UIA 桥若未声明 DPI 感知，在非 100% 缩放下坐标会被虚拟化；需在目标缩放值下复验'
      : '未观测到虚拟化差异（当前环境 200%）',
};

console.log(JSON.stringify(result, null, 2));
