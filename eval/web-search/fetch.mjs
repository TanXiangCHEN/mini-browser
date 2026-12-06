/**
 * S12b · 真实外网正文抓取冒烟（不进 verify:all:fast，需人工/定时运行）
 *
 * 先用 Bing 取三条结果，再逐条尝试 web_fetch；任一抓到 >=80 字正文即 PASS。
 * 部分站点会拒绝脚本 UA，所以允许失败候选，但报告如实记录每条的主机与错误码。
 * 报告只记标题/长度/错误码，不写正文，避免把网页内容带进评测产物。
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { webFetch, webSearch } from "../../electron/aichat/web-search.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT = join(HERE, "fetch.report.json");
const QUERY = "electron 应用开发";

const found = await webSearch({ query: QUERY, engine: "bing", limit: 3 });
const candidates = found.ok ? found.items.slice(0, 3) : [];
const attempts = [];
let passed = false;
let got = null;

for (const item of candidates) {
  const t0 = Date.now();
  const r = await webFetch({ url: item.url, maxChars: 2000 });
  let host = "unknown";
  try {
    host = new URL(item.url).host;
  } catch {}
  attempts.push({
    host,
    ok: !!r.ok,
    code: r.code || null,
    chars: Number(r.chars) || 0,
    ms: Date.now() - t0,
  });
  if (r.ok && Number(r.chars) >= 80) {
    passed = true;
    got = { host, titleLength: String(r.title || "").length, chars: Number(r.chars) };
    break;
  }
}

const report = {
  at: new Date().toISOString(),
  query: QUERY,
  search: { ok: !!found.ok, engine: found.engine || null, total: Number(found.total) || 0 },
  passed,
  got,
  attempts,
};
writeFileSync(REPORT, JSON.stringify(report, null, 2) + "\n", "utf8");

console.log("\n== S12b 真实外网正文抓取冒烟 ==");
for (const a of attempts)
  console.log(`  ${a.host.padEnd(28)} ${String(a.chars).padStart(4)} 字 · ${a.code || "OK"} · ${a.ms}ms`);
console.log(`\n[${passed ? "PASS" : "FAIL"}] 至少一条正文抓取成功 · 报告 eval/web-search/fetch.report.json`);
process.exit(passed ? 0 : 1);
