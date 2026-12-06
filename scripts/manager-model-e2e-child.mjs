/**
 * AI 项目群 · 真机模型效果验证（Electron 子进程）
 *
 * 与 check-aichat.mjs 的假 SSE 不同，这里跑在真实 Electron 主进程：
 *   真实 userData/aichat/config.json → 真实 DPAPI vault 解 key
 *   → chatCompletionWithFailover → 真实模型 → planner/reviewer 结构化输出解析
 *
 * 安全边界（不可放宽）：
 *   1. apiKey 只在内存，绝不写进证据文件、日志或 stdout；
 *   2. 证据只记 id/label/耗时/token/解析结果，endpoint 只记 host（不含 key）；
 *   3. 结束前自检证据文本不含任何 key 明文，命中即报错并不写盘；
 *   4. 不加载项目 main.mjs、不开任何 bridge、不修改任何用户配置文件。
 *
 * 配置只读自 MANAGER_MODEL_E2E_CONFIG_DIR（真实 userData/aichat）；
 * 证据写到 MANAGER_MODEL_E2E_UD（临时目录），绝不污染真实配置目录。
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.MANAGER_MODEL_E2E_ROOT;
const CONFIG_DIR = process.env.MANAGER_MODEL_E2E_CONFIG_DIR;
const UD = process.env.MANAGER_MODEL_E2E_UD;
const log = (m) => console.log('[manager-model] ' + m);

/** 从模型正文里 fail-closed 提取 JSON（容忍 ```json 围栏与前后碎字）。 */
function parseStructured(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced ? fenced[1].trim() : '', raw];
  for (const c of candidates) {
    if (!c) continue;
    try {
      return { ok: true, value: JSON.parse(c) };
    } catch {
      /* 继续 */
    }
  }
  return { ok: false, value: null };
}

function hostOf(endpoint) {
  try {
    return new URL(endpoint).host;
  } catch {
    return '(invalid)';
  }
}

async function main() {
  const cfgMod = await import(pathToFileURL(join(ROOT, 'electron/aichat/config.mjs')).href);
  const clientMod = await import(pathToFileURL(join(ROOT, 'electron/aichat/client.mjs')).href);
  const plannerMod = await import(
    pathToFileURL(join(ROOT, 'electron/manager/planner.mjs')).href
  ).catch(() => null);
  const reviewerMod = await import(
    pathToFileURL(join(ROOT, 'electron/manager/reviewer.mjs')).href
  ).catch(() => null);

  // 静默 onLog：真实 vault 解密过程的日志不外泄到 stdout。
  const cfg = cfgMod.createAiChatConfig({ dir: CONFIG_DIR, onLog: () => {} });
  const chain = cfg.failoverChain();
  const ev = {
    node: process.version,
    electron: process.versions.electron || '(node)',
    chainLength: chain.length,
    chainMeta: chain.map((c) => ({
      id: c.id,
      label: c.label || '',
      host: hostOf(c.endpoint),
      model: c.model,
      isActive: !!c.isActive,
      hasKey: !!c.apiKey,
    })),
    checks: {},
    error: '',
  };

  try {
    if (!chain.length) throw new Error('failoverChain 为空：真实配置没有可用连接');
    ev.checks.chainReady = true;

    const call = async (messages, temperature = 0.2) => {
      const usage = { prompt: 0, completion: 0 };
      const started = Date.now();
      const r = await clientMod.chatCompletionWithFailover(
        {
          chain,
          messages,
          temperature,
          retry: { max: 1, baseMs: 200 },
        },
        {
          onUsage: (u) => {
            usage.prompt += u.prompt || 0;
            usage.completion += u.completion || 0;
          },
          onFailover: (info) => {
            ev.lastFailover = { type: info.type, reason: info.reason || '' };
          },
        },
      );
      return { text: String(r.text || ''), ms: Date.now() - started, usage };
    };

    // ① 连通性：最小 prompt，确认真实 key 能换到非空文本
    const hello = await call([{ role: 'user', content: '只回复两个字：收到' }]);
    ev.hello = { ms: hello.ms, usage: hello.usage, chars: hello.text.length };
    ev.checks.connected = hello.text.trim().length > 0;

    // ② planner：拆任务 JSON。若 M2 模块已落地则用真实解析器，否则用探针内解析。
    const goal =
      '把本地文献库的 Markdown 笔记按主题分组，生成一份带小标题的综述目录，并统计每组条数';
    const planMessages = [
      {
        role: 'system',
        content:
          '你是自动化任务管理器的规划器。把目标拆成 2-4 个具体、可执行、可独立验收的子任务。' +
          '只输出 JSON 数组，不要解释。每项字段：id(字符串)、title(字符串)、label(字符串)、channel(local|peer)。',
      },
      { role: 'user', content: '目标：' + goal },
    ];
    const planRes = await call(planMessages);
    const planParsed = parseStructured(planRes.text);
    const planUseModule = !!(plannerMod && typeof plannerMod.parsePlan === 'function');
    const planFinal = planUseModule ? plannerMod.parsePlan(planRes.text) : planParsed.value;
    ev.plan = {
      ms: planRes.ms,
      usage: planRes.usage,
      rawChars: planRes.text.length,
      parser: planUseModule ? 'planner.parsePlan' : 'probe.parseStructured',
      parsedOk: Array.isArray(planFinal) && planFinal.length > 0,
      count: Array.isArray(planFinal) ? planFinal.length : 0,
      titles: Array.isArray(planFinal)
        ? planFinal.slice(0, 5).map((x) => String(x && x.title ? x.title : '').slice(0, 80))
        : [],
    };
    ev.checks.plannerStructured = ev.plan.parsedOk;

    // ③ reviewer：验收判定 JSON。故意给空的 artifact，正确模型应判 fail。
    const reviewMessages = [
      {
        role: 'system',
        content:
          '你是自动化任务管理器的验收器。判断成果是否满足任务要求。' +
          '只输出 JSON 对象，不要解释。字段：verdict(pass|fail)、reasons(字符串数组)。' +
          '成果为空或明显不达标时必须判 fail。',
      },
      {
        role: 'user',
        content:
          '任务：把 5 条参考文献按 GB/T 7714 格式化并写入综述.md。成果：""（空文件）。请判定。',
      },
    ];
    const reviewRes = await call(reviewMessages);
    const reviewParsed = parseStructured(reviewRes.text);
    const reviewUseModule = !!(reviewerMod && typeof reviewerMod.parseVerdict === 'function');
    const reviewFinal = reviewUseModule
      ? reviewerMod.parseVerdict(reviewRes.text)
      : reviewParsed.value;
    const verdict =
      reviewFinal && typeof reviewFinal === 'object'
        ? String(reviewFinal.verdict || '').toLowerCase()
        : '';
    ev.review = {
      ms: reviewRes.ms,
      usage: reviewRes.usage,
      rawChars: reviewRes.text.length,
      parser: reviewUseModule ? 'reviewer.parseVerdict' : 'probe.parseStructured',
      verdict,
      reasons:
        reviewFinal && Array.isArray(reviewFinal.reasons)
          ? reviewFinal.reasons.slice(0, 3).map((r) => String(r).slice(0, 120))
          : [],
    };
    ev.checks.reviewerStructured =
      (verdict === 'pass' || verdict === 'fail') && ev.review.reasons.length > 0;
    // 效果判据（不宣称准确率）：空 artifact 应被判 fail
    ev.checks.reviewerRejectsEmpty = verdict === 'fail';
  } catch (e) {
    ev.error = String(e && e.message ? e.message : e);
  }

  // 写盘前自检：证据文本不得含任何 key 明文。
  const serialized = JSON.stringify(ev, null, 2);
  const leaked = chain.some((c) => c.apiKey && serialized.includes(c.apiKey));
  if (leaked) {
    console.error('[manager-model] FATAL 证据含 key 明文，拒绝写盘');
    process.exit(2);
  }
  ev.checks.noKeyLeak = !leaked;

  try {
    writeFileSync(
      join(UD, 'manager-model-evidence.json'),
      JSON.stringify(ev, null, 2) + '\n',
      'utf8',
    );
  } catch (e) {
    console.error('[manager-model] 写证据失败：' + (e && e.message ? e.message : e));
    process.exit(3);
  }
  log('证据已写盘（脱敏，0 key 明文）');
}

await main();
// 本探针无 BrowserWindow：不显式退出则 Electron 主进程常驻，驱动会等到 spawnSync 超时。
process.exit(0);
