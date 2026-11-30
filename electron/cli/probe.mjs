/**
 * CLI-Anything · 本机软件探测（P2）
 *
 * version 探测跑 <cmd> --version；where 探测在 Windows 用 where.exe，其它用 which。
 * 全部 execFile + shell:false + 短超时；只返回布尔，不把版本串/路径回给渲染层。
 * 纯模块：execFile 可注入，Node 自检用假实现。
 */

import { execFile as nodeExecFile } from "node:child_process";
import { platform } from "node:os";

const PROBE_TIMEOUT = 2500;

export function createProbe({ execFile = nodeExecFile, timeoutMs = PROBE_TIMEOUT } = {}) {
  const run = (cmd, args) =>
    new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      try {
        const child = execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err) =>
          done(!err),
        );
        child?.on?.("error", () => done(false));
      } catch {
        done(false);
      }
    });

  return async function probe(spec) {
    if (!spec) return false;
    if (spec.kind === "version") return run(spec.cmd, spec.args || ["--version"]);
    if (spec.kind === "where") {
      const finder = platform() === "win32" ? "where.exe" : "which";
      return run(finder, [spec.target]);
    }
    return false;
  };
}
