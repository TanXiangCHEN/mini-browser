/**
 * A-01 模板化角色协作（纯函数，零 electron 依赖）
 *
 * 四个预设模板：论文（文献综述）/ 代码评审 / 资料调研 / 方案对比。
 * 每个模板预设角色与质疑职责，但不假设每个模型都具备相同能力：
 *   - 只产出「角色草稿」，adapter / 端点 / 密钥一律不预设，由人在 UI 调整；
 *   - 每个角色都带 challengeDuty（质疑职责），验收员单独承担最终验收；
 *   - 失败路径返回明确错误文字，供 UI 回显，不静默套用。
 *
 * S5-1 文献综述即 paper 模板的实例：检索员 / 筛选员 / 质疑员 / 验收员。
 */
const TEMPLATES = Object.freeze({
  paper: Object.freeze({
    id: "paper",
    name: "论文 · 文献综述",
    description: "把研究问题拆成检索、筛选、质疑与验收四步，产物可回查依据。",
    roles: Object.freeze([
      Object.freeze({
        key: "searcher",
        role: "检索员",
        name: "检索员",
        hint: "按研究问题聚合检索，记录检索式与来源；只报导检索到的条目，不补写结论。",
        challengeDuty: "核对每条文献的标识符与出处，发现无法回查的条目立即标出。",
      }),
      Object.freeze({
        key: "screener",
        role: "筛选员",
        name: "筛选员",
        hint: "按纳入/排除标准筛选，逐条写明纳入或排除理由。",
        challengeDuty: "质疑检索员漏掉的高相关文献，以及自己曾排除但现在存疑的条目。",
      }),
      Object.freeze({
        key: "challenger",
        role: "质疑员",
        name: "质疑员",
        hint: "对结构化提取与综述草稿逐条反方质疑，重点查样本量、方法与结论是否匹配。",
        challengeDuty: "为每个质疑给出依据锚点；没有依据的质疑不得写成结论。",
      }),
      Object.freeze({
        key: "verifier",
        role: "验收员",
        name: "验收员",
        hint: "核对引用链完整性与最终交付物；只有全部质疑有回应才验收。",
        challengeDuty: "复核质疑是否被真正回应，拒绝「已处理」这类空话。",
      }),
    ]),
    tasks: Object.freeze([
      Object.freeze({ title: "明确研究问题与纳入排除标准", note: "写入项目群主题，供全员共用。" }),
      Object.freeze({ title: "聚合检索并 DOI 去重", note: "记录检索式与各源命中数。" }),
      Object.freeze({ title: "逐条筛选并写明理由", note: "纳入/排除都要有可回查依据。" }),
      Object.freeze({
        title: "结构化提取与综述草稿",
        note: "样本量/方法/数据集/结论，附句级引用。",
      }),
      Object.freeze({
        title: "反方质疑与逐条回应",
        note: "质疑必须带依据，回应必须指向具体条目。",
      }),
      Object.freeze({
        title: "验收交付物与引用链",
        note: "从交付物可回查谁说、依据、谁质疑、谁验收。",
      }),
    ]),
  }),
  "code-review": Object.freeze({
    id: "code-review",
    name: "代码评审",
    description: "作者、主审、质疑员与验收员分工，逐条问题带依据。",
    roles: Object.freeze([
      Object.freeze({
        key: "author",
        role: "作者",
        name: "作者",
        hint: "说明改动意图与影响面，逐条回应评审意见。",
        challengeDuty: "自查未覆盖的边界条件，主动标出不确定处。",
      }),
      Object.freeze({
        key: "reviewer",
        role: "主审",
        name: "主审",
        hint: "按功能、安全与可维护性给出评审意见。",
        challengeDuty: "指出缺少测试或可能回归的路径，附文件与行号。",
      }),
      Object.freeze({
        key: "challenger",
        role: "质疑员",
        name: "质疑员",
        hint: "从反方视角复核主审结论，防止漏审。",
        challengeDuty: "质疑无依据的放行意见，要求补证据。",
      }),
      Object.freeze({
        key: "verifier",
        role: "验收员",
        name: "验收员",
        hint: "确认所有阻塞问题已关闭并归档最终评审结论。",
        challengeDuty: "复核「已修复」是否真的对应原问题。",
      }),
    ]),
    tasks: Object.freeze([
      Object.freeze({ title: "说明改动意图与影响面", note: "" }),
      Object.freeze({ title: "逐文件评审并标注问题", note: "问题要附文件与行号。" }),
      Object.freeze({ title: "反方复核与回应", note: "" }),
      Object.freeze({ title: "验收并归档评审结论", note: "" }),
    ]),
  }),
  research: Object.freeze({
    id: "research",
    name: "资料调研",
    description: "检索、整理、质疑、验收四步，每条结论都能回到出处。",
    roles: Object.freeze([
      Object.freeze({
        key: "searcher",
        role: "检索员",
        name: "检索员",
        hint: "按主题收集资料并记录来源链接与访问时间。",
        challengeDuty: "标注无法访问或来源不明的条目。",
      }),
      Object.freeze({
        key: "synthesizer",
        role: "整理员",
        name: "整理员",
        hint: "把资料归并为要点，每点附来源编号。",
        challengeDuty: "发现相互矛盾的资料时并列呈现，不擅自取舍。",
      }),
      Object.freeze({
        key: "challenger",
        role: "质疑员",
        name: "质疑员",
        hint: "逐条核对要点是否真的被来源支持。",
        challengeDuty: "标出过度推断与无来源要点。",
      }),
      Object.freeze({
        key: "verifier",
        role: "验收员",
        name: "验收员",
        hint: "确认最终报告的每条要点都有可回查来源。",
        challengeDuty: "拒绝来源缺失的要点进入最终报告。",
      }),
    ]),
    tasks: Object.freeze([
      Object.freeze({ title: "收集资料并记录来源", note: "" }),
      Object.freeze({ title: "归并与编号要点", note: "每点附来源编号。" }),
      Object.freeze({ title: "来源核对与反方质疑", note: "" }),
      Object.freeze({ title: "验收最终报告", note: "" }),
    ]),
  }),
  compare: Object.freeze({
    id: "compare",
    name: "方案对比",
    description: "两套方案并列陈述，由质疑员找出隐含假设，验收员定稿。",
    roles: Object.freeze([
      Object.freeze({
        key: "plan-a",
        role: "方案甲陈述",
        name: "方案甲",
        hint: "陈述方案甲的优势、代价与适用条件。",
        challengeDuty: "主动列出本方案最脆弱的假设。",
      }),
      Object.freeze({
        key: "plan-b",
        role: "方案乙陈述",
        name: "方案乙",
        hint: "陈述方案乙的优势、代价与适用条件。",
        challengeDuty: "主动列出本方案最脆弱的假设。",
      }),
      Object.freeze({
        key: "challenger",
        role: "质疑员",
        name: "质疑员",
        hint: "对比两套方案的隐含假设与失效条件。",
        challengeDuty: "为每个假设给出反例或证据缺口。",
      }),
      Object.freeze({
        key: "verifier",
        role: "验收员",
        name: "验收员",
        hint: "按统一维度汇总对比结论并定稿。",
        challengeDuty: "拒绝把个人偏好写成事实结论。",
      }),
    ]),
    tasks: Object.freeze([
      Object.freeze({ title: "分别陈述两套方案", note: "" }),
      Object.freeze({ title: "列出隐含假设与反例", note: "" }),
      Object.freeze({ title: "按统一维度汇总对比", note: "" }),
      Object.freeze({ title: "验收对比结论", note: "" }),
    ]),
  }),
});

const MAX_ROLES = 12;
const MAX_TASKS = 30;

function cleanText(value, limit) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, limit);
}

/** 模板摘要（不含完整角色提示，供菜单渲染） */
export function listTemplates() {
  return Object.values(TEMPLATES).map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    roleCount: t.roles.length,
    taskCount: t.tasks.length,
    roles: t.roles.map((r) => r.role),
  }));
}

/** 按 id 取模板；未知 id 抛错，调用方负责回显 */
export function getTemplate(id) {
  const key = cleanText(id, 40);
  const t = TEMPLATES[key];
  if (!t) throw new Error("未知协作模板：" + (key || "空"));
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    roles: t.roles.map((r) => ({ ...r })),
    tasks: t.tasks.map((task) => ({ ...task })),
  };
}

/**
 * 把模板展开成角色草稿与任务草稿。
 * 只给 role/name/hint/challengeDuty，绝不预设 adapter/端点/密钥/命令。
 * 抛出明确错误供 UI 显示失败路径。
 */
export function applyTemplate(id, opts = {}) {
  const t = getTemplate(id);
  const roles = Array.isArray(opts.roles) ? opts.roles : t.roles;
  if (!roles.length) throw new Error("模板没有可用角色");
  if (roles.length > MAX_ROLES) throw new Error("模板角色最多 " + MAX_ROLES + " 位");
  const seen = new Set();
  const participants = roles.map((r, i) => {
    const role = cleanText(r?.role ?? t.roles[i]?.role, 80);
    if (!role) throw new Error("第 " + (i + 1) + " 位角色缺少名称");
    if (seen.has(role)) throw new Error("角色重复：" + role);
    seen.add(role);
    return {
      id: cleanText(r?.id, 60) || t.id + "-" + (r?.key || "role-" + (i + 1)),
      name: cleanText(r?.name ?? role, 40) || role,
      role,
      hint: cleanText(r?.hint ?? t.roles[i]?.hint, 240),
      adapter: "mock",
      endpoint: "",
      model: "",
      apiKey: "",
      challengeDuty: cleanText(r?.challengeDuty ?? t.roles[i]?.challengeDuty, 240),
    };
  });
  const source = Array.isArray(opts.tasks) ? opts.tasks : t.tasks;
  const tasks = source.slice(0, MAX_TASKS).map((task, i) => ({
    title: cleanText(task?.title, 120) || "步骤 " + (i + 1),
    note: cleanText(task?.note, 500),
  }));
  if (!tasks.length) throw new Error("模板没有可创建的任务");
  return {
    ok: true,
    templateId: t.id,
    templateName: t.name,
    participants,
    tasks,
    verifierRole:
      participants.find((p) => p.role === "验收员")?.role || participants.slice(-1)[0].role,
  };
}

/** 模板是否包含文献综述所需的四个角色（S5-1 自检用） */
export function isScholarTemplate(id) {
  const t = TEMPLATES[cleanText(id, 40)];
  if (!t) return false;
  const roles = new Set(t.roles.map((r) => r.role));
  return ["检索员", "筛选员", "质疑员", "验收员"].every((r) => roles.has(r));
}
