/**
 * S12 · 真实联网检索冒烟门禁（不进 verify:all:fast，需人工/定时运行）
 *
 * 对每个白名单搜索引擎各发一次真实查询，验证「用户从任一引擎入口都能拿到结果」。
 * 这是纯 Node 路径：个别引擎会反爬 Node 的 TLS 指纹，裸解析 0 条会由降级兜底；
 * 只有完整链路返回 0 条才算 FAIL。App 真实路径（Chromium 网络栈、关闭降级）见
 * eval/web-search/smoke-electron.mjs。
 *
 * 查询词固定且无隐私内容；报告只记条数/耗时/错误码，不记网页正文。
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { webSearch, SEARCH_ENGINES } from "../../electron/aichat/web-search.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT = join(HERE, "smoke.report.json");
const QUERY = "electron 应用开发";

const rows = [];
for (const engine of Object.keys(SEARCH_ENGINES)) {
  const t0 = Date.now();
  const r = await webSearch({ query: QUERY, engine, limit: 3 });
  rows.push({
    engine,
    ok: !!r.ok,
    code: r.code || null,
    finalEngine: r.engine || null,
    total: Number(r.total) || 0,
    attempts: Array.isArray(r.attempts) ? r.attempts : [],
    ms: Date.now() - t0,
  });
}

const passed = rows.every((r) => r.ok && r.total >= 1);
const report = { at: new Date().toISOString(), query: QUERY, passed, rows };
writeFileSync(REPORT, JSON.stringify(report, null, 2) + "\n", "utf8");

console.log("\n== S12 真实联网检索冒烟（从各引擎入口进入）==");
for (const r of rows) {
  const desc = r.attempts.map((a) => `${a.engine}:${a.code || a.items + "条"}`).join(" → ");
  console.log(
    `  ${r.engine.padEnd(12)} ${String(r.total).padStart(2)} 条 · ${r.ms}ms` +
      (desc ? ` · ${desc}` : ""),
  );
}
console.log(`\n[${passed ? "PASS" : "FAIL"}] 三引擎入口均有结果 · 报告 eval/web-search/smoke.report.json`);
process.exit(passed ? 0 : 1);
