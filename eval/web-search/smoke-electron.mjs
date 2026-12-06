/**
 * S12c · Electron 主进程真实联网检索冒烟
 *
 * 与 smoke.mjs 的差别：这里跑在 Electron 主进程里，web-search 会自动复用 Chromium
 * 网络栈（net.fetch），也就是 App 里真正的取页路径。每个引擎都关掉降级，
 * 只有引擎自己返回真实结果才算 PASS。
 *
 * 报告只记条数/耗时/错误码，不记网页正文。
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "electron";
import { webSearch, SEARCH_ENGINES } from "../../electron/aichat/web-search.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT = join(HERE, "smoke-electron.report.json");
const QUERY = "electron 应用开发";

app.whenReady().then(async () => {
  const rows = [];
  for (const engine of Object.keys(SEARCH_ENGINES)) {
    const t0 = Date.now();
    const r = await webSearch({ query: QUERY, engine, limit: 3, fallback: false });
    rows.push({
      engine,
      ok: !!r.ok,
      code: r.code || null,
      total: Number(r.total) || 0,
      ms: Date.now() - t0,
    });
  }
  const passed = rows.every((r) => r.ok && r.total >= 1);
  writeFileSync(
    REPORT,
    JSON.stringify({ at: new Date().toISOString(), query: QUERY, passed, rows }, null, 2) + "\n",
    "utf8",
  );

  console.log("\n== S12c Electron 运行时三引擎冒烟（关闭降级）==");
  for (const r of rows)
    console.log(`  ${r.engine.padEnd(8)} ${String(r.total).padStart(2)} 条 · ${r.ms}ms · ${r.ok ? "OK" : r.code}`);
  console.log(`\n[${passed ? "PASS" : "FAIL"}] 三引擎均自行返回结果 · 报告 eval/web-search/smoke-electron.report.json`);
  app.exit(passed ? 0 : 1);
});
