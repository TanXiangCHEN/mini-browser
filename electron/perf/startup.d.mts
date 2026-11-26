/**
 * electron/perf/startup.mjs 的类型声明。
 *
 * 为什么需要：tsconfig 的 strict 覆盖 test/，而该模块是 .mjs；
 * 测试要真正调用函数（验证零开销、缺段语义、预算口径），就必须有声明。
 * 只声明测试与实际调用方用到的导出，保持最小面。
 */

export interface StartupRow {
  ts: number;
  label: string;
  pid?: number;
  ready?: number;
  window?: number;
  firstPaint?: number;
  /** 进程起点 → app ready */
  toReady: number | null;
  /** ready → 窗口创建（本进程串行 await 的启动工作量） */
  toWindow: number | null;
  /** 窗口创建 → UI 首帧 */
  toFirstPaint: number | null;
  total: number | null;
}

export interface StartupMeter {
  enabled: boolean;
  mark: (name: string) => void;
  marks: () => Record<string, number>;
  finish: (extra?: Record<string, unknown>) => StartupRow | null;
  dir: () => string;
}

export function startupMeterEnabled(env?: Record<string, string | undefined>): boolean;

export function createStartupMeter(opts: {
  userDataDir: string | (() => string);
  env?: Record<string, string | undefined>;
  t0?: number;
  now?: () => number;
}): StartupMeter;
