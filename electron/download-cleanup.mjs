/**
 * 下载清理的纯函数工具：路径归属判定 + 未完成状态判定。
 * 抽成独立模块，便于自检脚本直接 import 测试（不依赖 Electron 运行时）。
 */
import { resolve, sep } from "node:path";

/**
 * 判断 target 是否位于 base 目录之下（含 base 自身）。
 * 处理 Windows 大小写不敏感与 / \ 分隔符差异；base 必须以目录形态比较。
 */
export function isWithinDir(target, base) {
  if (!target || !base) return false;
  const t = resolve(String(target)).toLowerCase();
  const b = resolve(String(base)).toLowerCase();
  if (b.endsWith(sep)) return t === b.slice(0, -1) || t.startsWith(b);
  return t === b || t.startsWith(b + sep);
}

/** 未下载完全的状态：除 completed（成功下载）之外皆视为可清理的「未完成」 */
export function isIncompleteState(state) {
  return state !== "completed";
}
