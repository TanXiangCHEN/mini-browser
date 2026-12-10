/**
 * AI 项目群 · peer 嘉宾匹配器（M7）
 *
 * 按任务的 label / title / project 与项目群嘉宾画像（role / hint / capability）
 * 做确定性打分，挑出最合适的嘉宾身份，供 executor 派单时填 owner 与 participantId。
 *
 * 安全边界（不可放宽）：
 *   1. 纯函数：只读画像，不发网络、不读文件、不碰 Electron；
 *   2. 只输出身份（id/name/role/owner），**绝不输出 apiKey / joinToken / endpoint 明文**；
 *   3. 画像字段一律截断，恶意超长文本不影响打分性能；
 *   4. 无可用嘉宾或无匹配时返回 null，由 executor 降级 local，不硬派给错误的人。
 *
 * 打分语义对齐 roundtable/router.mjs 的 capability 关键词：
 *   reasoning / code / vision / fast / general，外加中文职务同义词。
 */
const MAX_TEXT = 200;

/** capability 关键词表（与 router.CAPABILITY_PATTERNS 语义一致，独立实现避免耦合） */
const CAPABILITY_RULES = [
  ["reasoning", /推理|架构|规划|方案|reason|r1|o1|deepseek|qwq|think/i],
  ["code", /代码|开发|编码|code|coder/i],
  ["vision", /视觉|截图|图|vision|vl|llava/i],
  ["fast", /摘要|总结|汇总|审|查|质检|校验|review|fast|轻量|mini|tiny/i],
];

/** label → 能力偏好：把规划器给的短标签映射到能力维度 */
const LABEL_CAPABILITY = [
  [/检索|搜索|调研|research|search/i, ["reasoning", "general"]],
  [/摘要|总结|汇总|整理|summary|digest/i, ["fast", "general"]],
  [/审核|验收|校验|质检|review|qa|验收/i, ["fast", "reasoning"]],
  [/代码|开发|编码|实现|code|dev/i, ["code", "general"]],
  [/方案|规划|架构|设计|plan|design/i, ["reasoning", "general"]],
  [/图|视觉|截图|vision/i, ["vision", "general"]],
];

function clean(value, max = MAX_TEXT) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

/** 从画像推断 capability：显式 capability 优先，其次按 role/hint/model 关键词 */
export function capabilityOfGuest(participant = {}) {
  const explicit = clean(participant.capability, 30).toLowerCase();
  if (explicit && CAPABILITY_RULES.some(([cap]) => cap === explicit)) return explicit;
  const text =
    clean(participant.role) + " " + clean(participant.hint) + " " + clean(participant.model, 60);
  for (const [cap, re] of CAPABILITY_RULES) if (re.test(text)) return cap;
  return "general";
}

/** 从任务 label/title 推断偏好的能力序列 */
export function preferredCapabilities(task = {}) {
  const label = clean(task.label, 30);
  for (const [re, prefs] of LABEL_CAPABILITY) if (re.test(label)) return prefs;
  const title = clean(task.title, 120);
  for (const [re, prefs] of LABEL_CAPABILITY) if (re.test(title)) return prefs;
  return ["general"];
}

/**
 * 给单个嘉宾打分。分数越高越匹配；返回 -Infinity 表示不可用（不参与选择）。
 */
function scoreParticipant(participant, task, prefs) {
  if (!participant || typeof participant !== "object") return -Infinity;
  const id = clean(participant.id, 60);
  if (!id) return -Infinity;

  let score = 0;
  // 有 joinToken 的嘉宾才能经 HTTP 桥回报；没 token 的仅作兜底（低优先）。
  if (participant.hasToken === true || participant.joinToken) score += 10;

  const cap = capabilityOfGuest(participant);
  const capIndex = prefs.indexOf(cap);
  if (capIndex === 0) score += 8;
  else if (capIndex > 0) score += 4;

  const text = [
    clean(participant.role, 40),
    clean(participant.name, 40),
    clean(participant.hint, 120),
  ]
    .join(" ")
    .toLowerCase();
  const label = clean(task.label, 30).toLowerCase();
  const title = clean(task.title, 120).toLowerCase();
  if (label && text.includes(label)) score += 6;
  // 标题词与画像词的交集（简单词命中，避免引入分词依赖）
  const words = title.split(/[\s,，。、:：]+/).filter((w) => w.length >= 2);
  for (const w of words.slice(0, 12)) if (text.includes(w)) score += 1;

  // 显式 project 匹配（guest 画像可能带 project 字段）
  const project = clean(task.project, 60).toLowerCase();
  if (project && clean(participant.project, 60).toLowerCase() === project) score += 3;

  return score;
}

/**
 * 选出最匹配且可用的嘉宾身份。
 * @param {object} task 任务（label/title/project）
 * @param {Array<object>} participants stateForUI().participants 画像数组
 * @returns {{id:string,name:string,role:string,capability:string,owner:string,score:number}|null}
 */
export function matchPeer(task = {}, participants = []) {
  if (!Array.isArray(participants) || participants.length === 0) return null;
  const prefs = preferredCapabilities(task);
  let best = null;
  let bestScore = -Infinity;
  for (const participant of participants) {
    const score = scoreParticipant(participant, task, prefs);
    if (score === -Infinity) continue;
    if (score > bestScore) {
      bestScore = score;
      best = participant;
    }
  }
  if (!best) return null;
  const role = clean(best.role, 40);
  const name = clean(best.name, 40) || role || "项目群嘉宾";
  return {
    id: clean(best.id, 60),
    name,
    role,
    capability: capabilityOfGuest(best),
    owner: name.slice(0, 40),
    score: bestScore,
  };
}
