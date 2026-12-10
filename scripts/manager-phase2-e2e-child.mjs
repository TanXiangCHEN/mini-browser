/**
 * AI 项目群 · 第二期真机冒烟（Electron 子进程）
 *
 * 不烧 token、不联网：用临时 userData 的真实 roundtable 内核验证群消息写入，
 * 用真实 node 子进程验证桌面 CLI 成员唤醒，用真实模型名验证策略重排。
 * 末尾 process.exit(0) 避免 Electron 常驻（沿用 M2 踩坑结论）。
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRoundtableGroups } from "../electron/roundtable/groups.mjs";
import { createChatter, adminPrefix } from "../electron/manager/chatter.mjs";
import { rankChain } from "../electron/manager/model-policy.mjs";
import { listCliAgents, createCliRunner } from "../electron/manager/cli-agents.mjs";

const UD = process.env.MANAGER_PHASE2_UD;
if (!UD) {
  console.error("[phase2-e2e] 缺少 MANAGER_PHASE2_UD");
  process.exit(1);
}

const out = { ok: false, checks: {} };
try {
  const rt = createRoundtableGroups({
    userDataDir: () => UD,
    emit: () => {},
    onLog: () => {},
    waitTimeoutMs: 2000,
  });
  const current = rt.stateForUI();
  const groupId = String(current?.activeGroupId || "").slice(0, 80);
  const groupOpt = groupId ? { group: groupId } : {};

  // 1) 群消息：管理者风格标签 + 规划/派单节点真的落到项目群消息里
  const written = [];
  const chatter = createChatter({
    report: (input) => {
      written.push(input);
      return rt.reportWork({ ...input, ...groupOpt });
    },
    runId: "phase2-e2e",
    styleId: "rigorous",
    lookupTask: (id) => (id === "t1" ? { title: "真机任务", assigneeName: "E2E 成员" } : null),
  });
  chatter.onEvent({ event: "plan:done", count: 2 });
  chatter.onEvent({ event: "task:dispatched", taskId: "t1" });
  chatter.onEvent({ event: "plan:done", count: 9 }); // 幂等：不应再写
  const messages = rt.stateForUI().messages || [];
  const inGroup = messages.filter((m) => String(m.text || "").includes("管理者·严谨"));
  out.checks.groupMessages = written.length === 2 && inGroup.length === 2 &&
    inGroup.some((m) => m.text.includes("真机任务 → E2E 成员"));
  out.checks.adminPrefix = adminPrefix("brisk").includes("高效");

  // 2) 模型策略：真实链上省钱优先把 flash 提前，效率优先把 turbo 提前
  const chain = [
    { id: "opus", model: "opus-4" },
    { id: "flash", model: "glm-4.7-flash" },
    { id: "turbo", model: "qwen-turbo" },
  ];
  const byCost = rankChain(chain, "cost", "execute").map((x) => x.id);
  const bySpeed = rankChain(chain, "speed", "execute").map((x) => x.id);
  out.checks.costFirst = byCost[0] === "flash";
  // flash 与 turbo 同属快模型，同分时保持原顺序；关键是两者都排在 opus 前面
  out.checks.speedFirst = bySpeed.indexOf("opus") === bySpeed.length - 1 &&
    bySpeed.indexOf("turbo") < bySpeed.indexOf("opus");

  // 3) 桌面 CLI 唤醒：真实 node 子进程跑出成果，并经 reportWork 写回群
  const agents = listCliAgents([
    {
      id: "e2e-cli",
      name: "E2E 成员",
      adapter: "cli",
      command: "node",
      args: ["-e", "process.stdout.write('CLI_E2E_OK'); /* {prompt} */"],
    },
  ]);
  const runnerReports = [];
  const runner = createCliRunner({
    report: (input) => {
      runnerReports.push(input);
      return rt.reportWork({ ...input, ...groupOpt });
    },
  });
  const result = await runner.run(agents[0], { id: "t2", title: "真机唤醒" }, { group: groupId });
  const after = rt.stateForUI().messages || [];
  out.checks.cliWake = result.ok === true && String(result.text).includes("CLI_E2E_OK") &&
    runnerReports.length === 1 &&
    after.some((m) => String(m.text || "").includes("CLI_E2E_OK"));
  out.checks.cliSafe = agents.length === 1 && agents[0].command === "node" && runner.pending() === 0;

  out.ok = Object.values(out.checks).every(Boolean);
} catch (e) {
  out.error = String(e?.message || e).slice(0, 300);
} finally {
  try { writeFileSync(join(UD, "manager-phase2-evidence.json"), JSON.stringify(out, null, 2)); } catch {}
}

process.exit(out.ok ? 0 : 1);
