/**
 * 内置 AI 对话 · 工作过程日志（P8）
 *
 * 目标：让每次工作「怎么想、做了什么、产出了什么」可回看——对标 WorkBuddy 的任务过程视图。
 *
 * 隐私口径（W1 用户授权放开正文后）：
 *   - 工具调用记参数 + 返回结果正文，推理记全文，供「看全工作过程」展示；
 *   - 但敏感串（密钥 / token / 私钥样式）一律整段替换为 [已脱敏]；
 *   - 每条正文有硬上限、每轮步数与推理均有容量上限，防止日志膨胀；
 *   - 落盘 mode 0o600，按 convId 分文件，容量有上限（超出丢最旧）；
 *   - 每个 turn 结束时由工作事件聚合一次，不逐 delta 写盘。
 *
 * 独立模块：main.mjs 零改动，wire.mjs 注入 userDataDir 即可。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";

/** 单个 turn 最多记多少步工具轨迹 */
export const MAX_STEPS = 40;
/** 计划步骤上限（与 session 的 PLAN_MAX_STEPS 对齐，留余量） */
export const MAX_PLAN = 8;
/** 推理正文硬上限（字符）；W1 放开全文，仍留上限防止异常端点灌爆日志 */
export const MAX_REASONING_CHARS = 8000;
/** 每个对话最多留多少个 turn 的过程记录 */
export const MAX_TURNS = 60;
/** 摘要 / 目标指纹单条长度 */
export const MAX_CLIP = 120;
/** W1 正文硬上限：参数 / 结果（与 session.mjs 的 safeProcessText 对齐，取小值兜底） */
export const MAX_ARG_TEXT = 2000;
export const MAX_RESULT_TEXT = 6000;

/** 与 conv-store / local-files 同口径的敏感串筛查 */
const SENSITIVE_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/i,
  /AKIA[0-9A-Z]{12,}/i,
  /gh[pousr]_[A-Za-z0-9_]{16,}/i,
  /(?:api[_-]?key|token|secret|password|authorization|bearer)\s*[:=]\s*[^\s"']{8,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
];

/** 命中敏感串返回 '[已脱敏]'，否则裁剪到上限 */
export function safeClip(value, limit = MAX_CLIP) {
  const s = String(value ?? "");
  if (!s) return "";
  if (SENSITIVE_PATTERNS.some((re) => re.test(s))) return "[已脱敏]";
  return s.replace(/\s+/g, " ").slice(0, limit);
}

/** 推理摘要：脱敏 + 硬截断，绝不放行原文全文 */
export function reasoningDigest(value) {
  const s = String(value ?? "");
  if (!s || SENSITIVE_PATTERNS.some((re) => re.test(s))) return "";
  return s.replace(/\s+/g, " ").slice(0, MAX_REASONING_CHARS);
}

function cleanDir(dir) {
  const abs = resolve(String(dir || ""));
  if (!abs) return null;
  return abs;
}

/**
 * @param {object} deps
 * @param {function} deps.userDataDir 返回用户数据目录的函数
 * @param {function} [deps.log] 日志回调
 */
export function createProcessLog(deps = {}) {
  const { userDataDir, log } = deps;
  if (typeof userDataDir !== "function") throw new Error("process-log: 缺少 userDataDir");
  const say = typeof log === "function" ? log : () => {};
  const root = () => join(cleanDir(userDataDir()), "aichat", "process-logs");
  const fileFor = (convId) => join(root(), String(convId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) + ".json");

  function readConv(convId) {
    const f = fileFor(convId);
    if (!existsSync(f)) return [];
    try {
      const data = JSON.parse(readFileSync(f, "utf8"));
      return Array.isArray(data?.turns) ? data.turns : [];
    } catch {
      return [];
    }
  }

  function writeConv(convId, turns) {
    const dir = root();
    mkdirSync(dir, { recursive: true });
    const f = fileFor(convId);
    const tmp = f + ".tmp";
    writeFileSync(tmp, JSON.stringify({ v: 1, convId: String(convId), turns }, null, 2) + "\n", {
      mode: 0o600,
    });
    renameSync(tmp, f);
  }

  /**
   * 记录一个已结束的 turn。entry 由 wire 层从工作事件聚合而来，这里做最后一次清洗。
   * 重复 turnId 覆盖（同一轮重试不产生重复条目）。
   */
  function record(convId, entry = {}) {
    const id = String(convId || "");
    const turnId = String(entry.turnId || "");
    if (!id || !turnId) return { ok: false, error: "缺少 convId/turnId" };
    const turns = readConv(id);
    const clean = {
      turnId,
      at: Number(entry.at) || Date.now(),
      status: ["done", "error", "abort"].includes(entry.status) ? entry.status : "done",
      plan: (Array.isArray(entry.plan) ? entry.plan : [])
        .slice(0, MAX_PLAN)
        .map((p) => safeClip(p, MAX_CLIP))
        .filter(Boolean),
      steps: (Array.isArray(entry.steps) ? entry.steps : [])
        .slice(0, MAX_STEPS)
        .map((s) => ({
          tool: safeClip(s?.tool, 40),
          round: Math.max(0, Number(s?.round) || 0),
          ms: Math.max(0, Number(s?.ms) || 0),
          ok: !!s?.ok,
          code: safeClip(s?.code, 24),
          source: ["call", "cache", "repeat-fail"].includes(s?.source) ? s.source : "call",
          cached: !!s?.cached,
          chars: Math.max(0, Number(s?.chars) || 0),
          target: s?.target ? safeClip(s.target, MAX_CLIP) : "",
          argText: safeClip(s?.argText, MAX_ARG_TEXT),
          resultText: safeClip(s?.resultText, MAX_RESULT_TEXT),
        })),
      reasoning: reasoningDigest(entry.reasoning),
      artifactIds: (Array.isArray(entry.artifactIds) ? entry.artifactIds : [])
        .slice(0, 20)
        .map((a) => String(a).slice(0, 80)),
      answerChars: Math.max(0, Number(entry.answerChars) || 0),
      fileChanges: Math.max(0, Number(entry.fileChanges) || 0),
    };
    if (!clean.plan.length && !clean.steps.length && !clean.reasoning && !clean.artifactIds.length) {
      // 纯对话（无工作轨迹）也记一条精简的，便于结果区统一展示；不写正文。
    }
    const at = turns.findIndex((t) => t?.turnId === turnId);
    if (at >= 0) turns[at] = clean;
    else turns.push(clean);
    while (turns.length > MAX_TURNS) turns.shift();
    try {
      writeConv(id, turns);
      return { ok: true, turnId };
    } catch (e) {
      say("工作过程日志写入失败：" + (e?.message || e));
      return { ok: false, error: String(e?.message || e) };
    }
  }

  /** 只读列表：返回脱敏后的记录，供水进程「过程」页签与气泡展开消费 */
  function list(convId) {
    const turns = readConv(convId);
    return { ok: true, turns: turns.map((t) => ({ ...t })) };
  }

  /** 删除某对话的过程记录（对话删除 / 清空时联动） */
  function removeConv(convId) {
    const f = fileFor(convId);
    try {
      if (existsSync(f)) writeFileSync(f, JSON.stringify({ v: 1, convId: String(convId), turns: [] }));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  }

  return { record, list, removeConv };
}
