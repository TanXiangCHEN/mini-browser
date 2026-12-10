/**
 * AI 项目群 · 自动化任务管理者 · 总结交付（M5）
 *
 * 到点 / 人工 stop 收尾后调用，产出三份交付：
 *   1. 报告文件 userData/manager/runs/<runId>/summary.md + evidence.json；
 *   2. 群内 /report 汇报（「任务管理者」署名，让其他 agent 看到全局）；
 *   3. 面板可读的结构化 summary + 可打开的报告目录。
 *
 * 隐私红线（不可放宽）：
 *   - evidence.json 只记归因（taskId / channel / verdict / 时间戳 / 耗时），
 *     不记 apikey、端点明文、prompt 原文、模型正文；
 *   - 群汇报是纯文本摘要，不回灌 artifact 全文；
 *   - 报告路径来自注入的 dir，不接受渲染层传来的任意路径。
 *
 * 零 Electron / 网络依赖：落盘用注入的 fs，群汇报用注入的 report(input)。
 */
import { mkdirSync as nodeMkdirSync, writeFileSync as nodeWriteFileSync } from "node:fs";
import { join } from "node:path";

const MAX_REASON = 200;

function esc(text) {
  return String(text ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ")
    .slice(0, MAX_REASON);
}

function fmtDuration(ms) {
  const n = Math.max(0, Math.floor(Number(ms) || 0));
  const m = Math.floor(n / 60000);
  const s = Math.floor((n % 60000) / 1000);
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`;
}

function verdictOf(task) {
  const status = String(task?.status ?? "");
  if (status === "accepted") return "pass";
  if (["rejected", "failed", "timeout", "interrupted"].includes(status)) return "fail";
  return "pending";
}

/**
 * @param {object} deps
 * @param {string} deps.dir                报告根目录（userData/manager/runs）
 * @param {object} [deps.fs]              注入的 fs（mkdirSync / writeFileSync）
 * @param {Function} [deps.report]        群内汇报函数 reportWork(input)
 * @param {Function} [deps.now]           当前时间
 * @param {object} [deps.workspace]       第一层工作空间（commit 规范命名可用件）
 */
export function createSummarizer({ dir, fs = null, report = null, now = null, workspace = null } = {}) {
  if (!dir) throw new Error("manager/summarizer: 缺少 dir");
  const fsm = fs || { mkdirSync: nodeMkdirSync, writeFileSync: nodeWriteFileSync };
  const clock = typeof now === "function" ? now : () => Date.now();

  /** 生成报告文件，返回 { ok, runId, dir, summaryPath, evidencePath } */
  function writeReport(summary, audit = []) {
    if (!summary || !summary.runId) return { ok: false, error: "没有可总结的运行" };
    const runDir = join(
      dir,
      String(summary.runId)
        .replace(/[^A-Za-z0-9_-]/g, "")
        .slice(0, 80),
    );
    fsm.mkdirSync(runDir, { recursive: true });
    const summaryPath = join(runDir, "summary.md");
    const evidencePath = join(runDir, "evidence.json");

    const tasks = Array.isArray(summary.tasks) ? summary.tasks : [];
    const lines = [
      "# 自动化任务总结",
      "",
      `- 目标：${esc(summary.goal)}`,
      `- 用时：${fmtDuration(summary.elapsedMs)}`,
      `- 结束原因：${esc(summary.endReason)}`,
      `- 运行编号：${esc(summary.runId)}`,
      "",
      "## 统计",
      "",
      "| 指标 | 值 |",
      "|---|---|",
    ];
    const stats = summary.stats || {};
    for (const [key, value] of Object.entries(stats)) lines.push(`| ${esc(key)} | ${esc(value)} |`);
    lines.push(
      "",
      "## 任务清单",
      "",
      "| 任务 | 通道 | 状态 | 重试 | 产物 | 验收理由 |",
      "|---|---|---|---|---|---|",
    );
    for (const t of tasks) {
      lines.push(
        "| " +
          [
            esc(t.title || t.id),
            esc(t.channel),
            esc(t.status),
            esc(t.attempts ?? 0),
            `${Number(t.artifactChars || 0)} 字`,
            esc(t.note),
          ].join(" | ") +
          " |",
      );
    }
    // 第五层终检结论写进报告；任一拦网未过就是 pending，不谎报完成。
    const delivery = summary.delivery || null;
    if (delivery) {
      lines.push(
        "",
        "## 终检",
        "",
        `- 结论：${delivery.status === "ready" ? "可交付" : "待确认（pending）"}`,
        `- 自检清单项数：${Number(delivery.checklistTotal) || 0}`,
      );
      for (const item of Array.isArray(delivery.items) ? delivery.items : [])
        lines.push(`- ${item.ok ? "通过" : "未过"} ${esc(item.label)}：${esc(item.reason)}`);
    }

    // 第一层硬闸：把规范化命名的唯一可用件写进 可用/，旧件 rename 到 旧稿-不要用/。
    let workspaceResult = null;
    if (workspace && typeof workspace.commit === "function") {
      workspaceResult = workspace.commit({
        topic: summary.goal || summary.runId,
        content: lines.join("\n"),
        ext: ".md",
      });
      lines.push(
        "",
        "## 工作空间",
        "",
        `- 可用件：${esc(workspaceResult?.name || "未生成")}`,
        `- 隔离旧稿：${Number(workspaceResult?.quarantined?.length) || 0} 份`,
      );
    }
    lines.push("", "（本报告只记归因与统计，不含密钥、端点、提示词与模型正文全文。）", "");
    fsm.writeFileSync(summaryPath, lines.join("\n"), "utf8");

    // evidence.json 只记归因，白名单字段逐一显式构造，杜绝把 task 整对象透传出去。
    const evidence = {
      runId: String(summary.runId),
      goal: String(summary.goal || "").slice(0, 500),
      generatedAt: clock(),
      elapsedMs: Number(summary.elapsedMs) || 0,
      endReason: String(summary.endReason || ""),
      stats: { ...stats },
      tasks: tasks.map((t) => ({
        taskId: String(t.id || ""),
        channel: String(t.channel || ""),
        verdict: verdictOf(t),
        status: String(t.status || ""),
        attempts: Number(t.attempts || 0),
        reviewOrigin: String(t.reviewOrigin || ""),
        artifactChars: Number(t.artifactChars || 0),
      })),
      audit: (Array.isArray(audit) ? audit : []).map((e) => ({
        event: String(e?.event || ""),
        at: Number(e?.at || 0),
        taskId: String(e?.taskId || ""),
        code: String(e?.code || ""),
        origin: String(e?.origin || ""),
      })),
      delivery: delivery
        ? {
            status: String(delivery.status || "pending"),
            failed: (Array.isArray(delivery.failed) ? delivery.failed : []).map((x) => String(x)),
            checkedAt: Number(delivery.checkedAt) || 0,
            checklistTotal: Number(delivery.checklistTotal) || 0,
          }
        : null,
      workspace: workspaceResult
        ? {
            ok: workspaceResult.ok === true,
            name: String(workspaceResult.name || ""),
            path: String(workspaceResult.path || ""),
            quarantined: Number(workspaceResult.quarantined?.length) || 0,
            clean: workspaceResult.clean !== false,
          }
        : null,
    };
    fsm.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n", "utf8");
    return { ok: true, runId: evidence.runId, dir: runDir, summaryPath, evidencePath };
  }

  /** 群内汇报：以「任务管理者」署名 /report，内容是短摘要，不回灌成果全文。 */
  function announce(summary) {
    if (typeof report !== "function" || !summary) return { ok: false, skipped: true };
    const stats = summary.stats || {};
    const text = [
      `目标：${String(summary.goal || "").slice(0, 160)}`,
      `完成 ${Number(stats.accepted || 0)} 项 / 驳回 ${Number(stats.rejected || 0)} 次 / 超时 ${Number(stats.timedOut || 0)} 次`,
      `终检${summary.delivery?.status === "ready" ? "可交付" : "待确认（pending）"}`,
      `用时 ${fmtDuration(summary.elapsedMs)}，结束原因 ${String(summary.endReason || "").slice(0, 40)}`,
    ].join("；");
    try {
      const result = report({
        name: "任务管理者",
        project: "自动化任务总结",
        content: text.slice(0, 800),
      });
      return result && typeof result.then === "function" ? result : Promise.resolve(result);
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200) };
    }
  }

  return { writeReport, announce, reportDir: dir };
}
