/**
 * AI 项目群 · 第二期真机冒烟（驱动方）
 *
 * 启动真实 Electron 跑 scripts/manager-phase2-e2e-child.mjs：
 * 真实 roundtable 内核写群消息 + 真实 node 子进程当桌面 CLI 成员 + 策略重排。
 * 不联网、不烧 token，刻意不进 verify:all:fast（与其他 e2e 一致）。
 *
 * 用法：npm run manager:phase2:e2e [-- --keep]
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = process.cwd();
const ELECTRON = join(ROOT, "node_modules", "electron", "dist", "electron.exe");
const CHILD = join(ROOT, "scripts", "manager-phase2-e2e-child.mjs");
const KEEP = process.argv.includes("--keep");

function main() {
  if (!existsSync(ELECTRON)) {
    console.error("[phase2-e2e] 找不到 Electron：" + ELECTRON);
    process.exit(1);
  }
  const ud = mkdtempSync(join(tmpdir(), "manager-phase2-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.NODE_EXTRA_CA_CERTS;
  env.MANAGER_PHASE2_UD = ud;
  env.MANAGER_PHASE2_ROOT = ROOT;

  console.error("[phase2-e2e] 启动真实 Electron 冒烟（临时 userData，不联网）…");
  const r = spawnSync(ELECTRON, [CHILD], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 120000,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);

  const file = join(ud, "manager-phase2-evidence.json");
  let ev;
  try {
    ev = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    console.error("[phase2-e2e] FAIL 未生成证据文件 rc=" + r.status + " signal=" + r.signal);
    if (!KEEP) try { rmSync(ud, { recursive: true, force: true }); } catch {}
    process.exit(1);
  }
  for (const [k, v] of Object.entries(ev.checks || {})) {
    console.log((v ? "  ok  " : "  FAIL ") + k);
  }
  if (ev.error) console.error("[phase2-e2e] 子进程错误：" + ev.error);
  const ok = ev.ok === true && r.status === 0;
  console.error("[phase2-e2e] " + (ok ? "ALL_GREEN" : "FAILED") + "（证据：" + file + "）");
  if (!KEEP) try { rmSync(ud, { recursive: true, force: true }); } catch {}
  process.exit(ok ? 0 : 1);
}

main();
