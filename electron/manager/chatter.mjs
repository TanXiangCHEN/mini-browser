/**
 * AI 项目群 · 自动化任务「对话进群」转写器（第二期）
 *
 * 把编排器的审计事件转写成项目群消息，让管理者在群里有可读的过程对话：
 * 规划 → 派单 → 成果回读 → 验收 → 交付/终止。
 *
 * 安全边界（不可放宽）：
 *   1. 纯函数 + 注入 report，零 Electron / fetch / 文件依赖；
 *   2. 只消费事件白名单，字段取白名单后截断；错误正文不整段外泄；
 *   3. 每条消息带稳定幂等键，重复 tick 不会刷屏；
 *   4. report 抛错一律吞掉并走 onLog，绝不反过来打断状态机；
 *   5. 未绑群时由调用方决定是否写默认群；本模块只透传 group。
 */
import { publicStyles } from "./style.mjs";

const MAX_TEXT = 400;
const MAX_LABEL = 60;

const EVENTS = Object.freeze({
  "run:start": "开始",
  "plan:done": "规划",
  "task:dispatched": "派单",
  "task:collected": "成果",
  "task:accepted": "验收",
  "task:rejected": "回炉",
  "task:requeued": "重派",
  "task:exhausted": "失败",
  "task:interrupted": "中断",
  "run:drain": "收尾",
  "run:done": "交付",
  "run:failed": "失败",
});

function clean(value, max = MAX_LABEL) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, max);
}

/** 管理员发言前缀：风格只影响语气标签，不改闸门语义。 */
export function adminPrefix(styleId) {
  const styles = publicStyles();
  const hit = styles.find((s) => s.id === styleId) || styles[0];
  return "【管理者·" + clean(hit?.label || "均衡", 20) + "】";
}

/**
 * @param {object} deps
 * @param {(input:object)=>any} deps.report roundtable.reportWork 的薄包装（含 group 路由）
 * @param {string} [deps.styleId] 管理员风格 id
 * @param {string} [deps.runId] 本次 run id（幂等键一部分）
 * @param {(taskId:string)=>object|null} [deps.lookupTask] 只读任务查询，用于补标题/指派
 * @param {(msg:string)=>void} [deps.onLog]
 */
export function createChatter({ report, styleId, runId, lookupTask, onLog } = {}) {
  const deliver = typeof report === "function" ? report : () => ({ ok: false, skipped: true });
  const log = typeof onLog === "function" ? onLog : () => {};
  const prefix = adminPrefix(styleId);
  const rid = clean(runId, 80);
  const seen = new Set();

  function taskOf(id) {
    if (typeof lookupTask !== "function" || !id) return null;
    try {
      return lookupTask(String(id)) || null;
    } catch {
      return null;
    }
  }

  /** 事件 → 群消息正文；返回空串表示这类事件不进群。 */
  function textOf(event) {
    const label = EVENTS[String(event?.event || "")];
    if (!label) return "";
    const task = taskOf(event.taskId);
    const title = task ? clean(task.title, 80) : clean(event.taskId, 40);
    const assignee = task ? clean(task.assigneeName || task.owner, 40) : "";
    switch (event.event) {
      case "run:start":
        return "自动化任务已启动。我会按管理员风格拆解、派单、验收并同步进度。";
      case "plan:done":
        return "规划完成：本次共 " + Math.max(0, Number(event.count || 0)) + " 项任务。";
      case "task:dispatched":
        return "派单：" + (title || "一项任务") + (assignee ? " → " + assignee : "");
      case "task:collected":
        return "收到成果：" + (title || "一项任务") + "（" + Math.max(0, Number(event.chars || 0)) + " 字）。";
      case "task:accepted":
        return "验收通过：" + (title || "一项任务") + (event.origin === "human" ? "（人工否决后复核）" : "");
      case "task:rejected":
      case "task:requeued":
        return "未达标，已回炉：" + (title || "一项任务") + (event.code ? "（" + clean(event.code, 40) + "）" : "");
      case "task:exhausted":
        return "重试已用尽：" + (title || "一项任务") + "，本项不再重派。";
      case "task:interrupted":
        return "已中断：" + (title || "一项任务") + "，成果不作数。";
      case "run:drain":
        return "收到停止指令，正在等在途任务收尾。";
      case "run:done":
        return "本次自动化任务已交付，报告已落盘。";
      case "run:failed":
        return "自动化任务失败：" + clean(event.message || event.code, 160);
      default:
        return "";
    }
  }

  return {
    /** 由 wire 在编排器 onLog 里同步调用；任何失败都只记日志。 */
    onEvent(event = {}) {
      const label = EVENTS[String(event?.event || "")];
      if (!label) return;
      const key = rid + ":" + clean(event.event, 40) + ":" + clean(event.taskId, 40);
      if (seen.has(key)) return;
      seen.add(key);
      const body = textOf(event);
      if (!body) return;
      try {
        const r = deliver({
          name: "任务管理者",
          project: "自动化任务",
          content: (prefix + body).slice(0, MAX_TEXT),
          idempotencyKey: key,
        });
        if (r && typeof r.then === "function") {
          void r.catch((e) => log("群消息写入异常：" + String(e?.message || e).slice(0, 120)));
        }
      } catch (e) {
        log("群消息写入失败：" + String(e?.message || e).slice(0, 120));
      }
    },
    /** 自检：已转写事件数（不含被白名单过滤的）。 */
    count: () => seen.size,
  };
}
