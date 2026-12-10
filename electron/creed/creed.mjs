/**
 * 迷你浏览器 · AI 工作准则（单一真相源 · 通用底座 + 场景包）
 *
 * 把「五层防错体系 + 五条工作准则 + 元规则」收敛成一份纯常量与纯函数，
 * 供侧栏 AI 对话与自动化任务 agent 共同注入，避免两处提示词各写一套、越用越漂。
 *
 * 两种用法：
 *   通用底座：compact() 每轮常驻，所有任务都遵守；
 *   场景包：matchScene(目标文本) 命中后追加该场景的审美/自检/风格规则，不命中不加，
 *           既不污染通用对话，也不浪费 token（省钱优先）。
 *
 * 零 Electron / 网络 / 文件依赖；所有函数 fail-closed、长度有上限：
 *   1. classifyLayer / matchScene 只做规则匹配，不调用模型、不额外烧 token；
 *   2. resolveLayer / resolveScene 白名单收敛，未知值回退默认；
 *   3. 注入文本截断到安全上限，长版供面板/回写使用，短版每轮携带控成本。
 *
 * 隐私：本模块不接触密钥、端点、令牌、产物正文，只输出准则文本与枚举。
 */

/** 五层防错体系：越靠前的层越该「让错误没有机会发生」，而不是靠人盯。 */
export const LAYERS = Object.freeze([
  Object.freeze({
    id: "workspace",
    label: "工作空间服务",
    rule: "选题进选题项目、封面进封面项目，命名统一；发现不可用成果立刻挪到『旧稿/不要用』，正式目录只留唯一可用件且名字写清（如『某某文章-可用』）；对话乱了重开一轮，只带可用稿和规则。",
  }),
  Object.freeze({
    id: "checklist",
    label: "自检清单",
    rule: "每纠正一次，把『这类错误交稿前怎么拦』写成清单项，让 AI 交付前自查（如片头≤3s 写进视频自检表）；不只改当前成品。",
  }),
  Object.freeze({
    id: "aesthetic",
    label: "审美规矩",
    rule: "不说『错了重做』，写清为什么不行、什么才算对、哪里该停、怎么判定能发，作为 AI 每次必读的规则（如科技蓝光为何不行、好效果是什么）。",
  }),
  Object.freeze({
    id: "style-guide",
    label: "风格指南",
    rule: "把审美判断沉淀为可复用的风格/模板规则，同类任务直接套用，不靠每次重新口述。",
  }),
  Object.freeze({
    id: "final",
    label: "终检",
    rule: "交付前最后看一眼，但不靠人肉从头盯：能写清单的进第二层，能靠文件夹/模板杜绝的进第一层；终检只验清单与结构，不重做。",
  }),
]);

/** 五条工作准则：覆盖语言、流程、工程、安全、验证。任何任务都遵守。 */
export const RULES = Object.freeze([
  Object.freeze({
    id: "language",
    label: "语言与表达",
    rule: "全程简体中文思考、沟通、写文档与代码注释（专有名词/标识符除外）；结论先行，直接给方案和结果，不说套话、不无端推诿；不确定就直说，绝不编造文件、接口或测试结果。",
  }),
  Object.freeze({
    id: "plan-first",
    label: "先定方案再动大代码",
    rule: "多文件修改、新功能架构或复杂重构前，先给简洁计划与文件清单，等确认后再动手；局部小改动直接做，遵循最小改动，不顺手重写或格式化无关代码。",
  }),
  Object.freeze({
    id: "engineering",
    label: "工程与代码规范",
    rule: "严格遵循当前目录结构、代码风格、命名与既有包管理器/锁文件；未经明确要求不升级依赖、不引入不必要的重型库。",
  }),
  Object.freeze({
    id: "security",
    label: "安全红线",
    rule: "严禁在代码、日志或提交中硬编码 API Key、密码等敏感信息；批量删除、覆盖重要数据、git push --force、改系统全局环境变量等不可逆或高风险操作，执行前先提示并征得同意。",
  }),
  Object.freeze({
    id: "verify",
    label: "验证与交付",
    rule: "改完尽量本地构建、静态检查或测试验证；汇报列明改了哪些文件、跑过哪些验证，严格区分『已实测通过』与『未验证』。",
  }),
]);

/** 元规则：准则如何自我完善。纠错等于补拦网，不只修当前成品。 */
export const META_RULE = Object.freeze({
  id: "meta",
  label: "纠错先问拦在哪一层",
  rule: "每次纠正先问『这类错误本该在哪一层被拦住』：能写清单就补第二层，能靠文件夹/模板防住就改第一层，属审美/风格就补第三、四层。纠错＝补拦网，不只修当前成品。",
});

/**
 * 场景包：通用底座之上按任务类型追加。
 * 每包都写清「为什么不行 / 什么才算对 / 哪里停 / 怎么判定能发」，把脑子里的审美导成必读规则。
 * 关键词用于命中判定；未命中任何场景时只注入通用底座，不浪费 token。
 */
export const SCENES = Object.freeze([
  Object.freeze({
    id: "writing",
    label: "文章与选题",
    keywords: ["选题", "文章", "写作", "文案", "综述", "标题", "正文", "改稿", "投稿", "公众号"],
    creed:
      "文章场景：先定主题与读者，再列结构；结论先行，禁止空话与同义反复。" +
      "选题要有明确问题意识，标题写清写给谁、解决什么，不用『震惊/必看』式空标题。" +
      "交稿前自检：主题是否单一、每节是否推进论点、引用是否可核对、是否为唯一可用件（旧稿移入『旧稿/不要用』）。" +
      "判定能发：结构完整、无事实编造、名字写清『某某文章-可用』。",
  }),
  Object.freeze({
    id: "visual",
    label: "封面与图",
    keywords: ["封面", "海报", "主图", "配图", "图片", "图", "banner", "缩略图", "图标", "logo"],
    creed:
      "视觉场景：主体一眼可辨，信息层级不超过三层，留白足够，文字在缩略图尺寸下仍可读。" +
      "配色服务主题而非炫技：不明说明的科技蓝光、霓虹渐变、满屏高饱和不作为默认审美，因为会让主体失焦且显得模板化。" +
      "好效果是主体突出、对比克制、颜色有明确语义。" +
      "停下来改的信号：主体被背景吞没、文字与底色对比不足、五个颜色以上抢注意力。" +
      "判定能发：缩略图可读、主体清晰、命名写清用途与版本，旧版移入『旧稿/不要用』。",
  }),
  Object.freeze({
    id: "video",
    label: "视频与片头",
    keywords: ["视频", "片头", "剪辑", "分镜", "镜头", "时长", "转场", "配音", "字幕", "短视频"],
    creed:
      "视频场景：片头不超过 3 秒，直接进主题，禁止长 Logo 动画与无信息空镜。" +
      "科技蓝光不是默认审美：它会让画面像模板、主体失焦；好效果是光线服务内容、色调统一、信息随镜头推进。" +
      "停下来改的信号：片头超时、连续空镜、字幕与画面不同步、转场盖过内容。" +
      "判定能发：片头≤3s、字幕同步、节奏不拖、成片命名写清版本，旧版移入『旧稿/不要用』。",
  }),
  Object.freeze({
    id: "code",
    label: "代码与工程",
    keywords: [
      "代码",
      "函数",
      "重构",
      "接口",
      "api",
      "bug",
      "测试",
      "构建",
      "模块",
      "报错",
      "修复",
    ],
    creed:
      "代码场景：先方案后大改，最小改动，不顺手格式化无关代码；遵循现有目录/风格/包管理器。" +
      "不硬编码密钥；高风险操作先提示征得同意。改完必须本地验证并区分已实测与未验证。" +
      "判定能发：验证通过、改动文件列明、无敏感信息入日志或提交。",
  }),
  Object.freeze({
    id: "academic",
    label: "学术与文献",
    keywords: ["论文", "学术", "文献", "引用", "综述", "摘要", "参考文献", "期刊", "scholar"],
    creed:
      "学术场景：引用必须可核对，不编造文献、出处或结论；不确定就标注不确定。" +
      "隐私红线优先：联网前过白名单，密钥与正文不外泄。" +
      "判定能发：每条引用有来源、结论与证据对应、版本命名写清，旧稿隔离。",
  }),
  Object.freeze({
    id: "automation",
    label: "自动化任务",
    keywords: ["自动化", "任务", "项目群", "派单", "验收", "agent", "成员", "嘉宾", "编排"],
    creed:
      "自动化场景：规划只拆可独立验收的任务，验收不确定即 fail，成果为空直接驳回。" +
      "派单按成员画像匹配，本地/嘉宾通道按省钱优先、效率次之；密钥只留主进程内存。" +
      "群消息写归因摘要不回灌全文；节点可追溯、失败分类不混用。" +
      "判定能发：成果非空且过验收、报告只记归因、无密钥入日志。",
  }),
]);

const SCENE_IDS = Object.freeze(SCENES.map((s) => s.id));
export const DEFAULT_LAYER = "checklist";
export const DEFAULT_SCENE = "general";
const MAX_TEXT = 4000;
const MAX_MATCH_TEXT = 2000;

const LAYER_IDS = Object.freeze(LAYERS.map((l) => l.id));

/** 白名单收敛：未知值回退 checklist（补拦网是默认动作，fail-closed）。 */
export function resolveLayer(raw) {
  const id = String(raw ?? "").trim();
  return LAYER_IDS.includes(id) ? id : DEFAULT_LAYER;
}

/** 场景白名单：未知值回退 general（只注入通用底座）。 */
export function resolveScene(raw) {
  const id = String(raw ?? "")
    .trim()
    .toLowerCase();
  return SCENE_IDS.includes(id) ? id : DEFAULT_SCENE;
}

/**
 * 从目标文本匹配场景。纯规则匹配，不调用模型、不额外烧 token。
 * 返回 { scene, matched, scores, reason }；多场景命中取计数最高者，同分按表中顺序。
 */
export function matchScene(text) {
  const raw = String(text ?? "")
    .slice(0, MAX_MATCH_TEXT)
    .toLowerCase();
  const scores = {};
  for (const s of SCENES) {
    scores[s.id] = 0;
    for (const word of s.keywords) {
      if (raw.includes(String(word).toLowerCase())) scores[s.id] += 1;
    }
  }
  let best = DEFAULT_SCENE;
  let bestScore = 0;
  for (const s of SCENES) {
    if (scores[s.id] > bestScore) {
      best = s.id;
      bestScore = scores[s.id];
    }
  }
  const matched = bestScore > 0;
  return {
    scene: matched ? best : DEFAULT_SCENE,
    matched,
    scores,
    reason: matched
      ? "命中场景『" + SCENES.find((s) => s.id === best).label + "』关键词 " + bestScore + " 处"
      : "未命中特定场景，仅用通用底座",
  };
}

/**
 * 从纠正理由判定「本该在哪一层被拦住」。纯规则匹配，不调用模型、不额外烧 token。
 * 返回 { layer, matched, scores, reason }：matched=false 时回退 checklist 并说明。
 */
const LAYER_KEYWORDS = Object.freeze({
  workspace: [
    "文件夹",
    "目录",
    "命名",
    "旧稿",
    "不要用",
    "混放",
    "放错",
    "归档",
    "重开",
    "对话乱",
    "可用件",
    "位置",
    "存到",
    "存错",
  ],
  checklist: [
    "自检",
    "清单",
    "漏检",
    "漏了",
    "交稿前",
    "没拦住",
    "又犯",
    "重复",
    "补一条",
    "没自查",
    "忘了检查",
  ],
  aesthetic: [
    "审美",
    "颜色",
    "蓝光",
    "配色",
    "画面",
    "视觉",
    "不好看",
    "太丑",
    "风格不对",
    "什么才算对",
    "科技感",
  ],
  "style-guide": ["模板", "风格指南", "规范文档", "必读", "口径", "不统一", "复用", "沉淀"],
  final: ["最后看一眼", "终检", "交付前", "低级错误", "手滑", "没检查", "没看", "收尾"],
});

export function classifyLayer(text) {
  const raw = String(text ?? "").slice(0, MAX_MATCH_TEXT);
  const scores = {};
  for (const id of LAYER_IDS) {
    scores[id] = 0;
    for (const word of LAYER_KEYWORDS[id]) {
      if (raw.includes(word)) scores[id] += 1;
    }
  }
  let best = DEFAULT_LAYER;
  let bestScore = scores[best] || 0;
  for (const id of LAYER_IDS) {
    // 同分不覆盖：表中越靠前越基础（文件夹/模板能从源头杜绝，优先于人工清单）。
    if (scores[id] > bestScore) {
      best = id;
      bestScore = scores[id];
    }
  }
  const matched = bestScore > 0;
  return {
    layer: matched ? best : DEFAULT_LAYER,
    matched,
    scores,
    reason: matched
      ? "命中『" + LAYERS.find((l) => l.id === best).label + "』关键词 " + bestScore + " 处"
      : "未命中明确关键词，按默认补拦网（自检清单）处理",
  };
}

/**
 * 结构化自检项：验收器逐条判定、终检、清单展示共用同一份真相源。
 * id 是稳定白名单，模型只在 checks 里回未通过项的 id，省 token 又可追溯。
 */
export function selfCheckItems(scene = DEFAULT_SCENE) {
  const items = [];
  for (const r of RULES) items.push({ id: "rule-" + r.id, label: r.label, rule: r.rule });
  for (const l of LAYERS)
    items.push({
      id: "layer-" + l.id,
      label: "第" + (LAYER_IDS.indexOf(l.id) + 1) + "层·" + l.label,
      rule: l.rule,
    });
  const s = SCENES.find((x) => x.id === resolveScene(scene));
  if (s) items.push({ id: "scene-" + s.id, label: "场景·" + s.label, rule: s.creed });
  items.push({ id: "meta", label: META_RULE.label, rule: META_RULE.rule });
  return items;
}

/** 交付前自检清单：通用五条准则 + 五层防错 + 命中场景的附加项。 */
export function selfCheckList(scene = DEFAULT_SCENE) {
  return selfCheckItems(scene).map((x) => "[" + x.label + "] " + x.rule);
}

/**
 * 第三、四层沉淀的项目规则注入文本。只收审美/风格两类，条数与长度都封顶，
 * 保证「按项目沉淀」不会把每轮 system 撑爆（省钱优先）。
 */
export function projectRuleText(rules) {
  if (!Array.isArray(rules)) return "";
  const picked = rules
    .filter((r) => ["aesthetic", "style-guide"].includes(String(r?.kind ?? "")))
    .map((r) =>
      String(r?.text ?? "")
        .trim()
        .slice(0, 180),
    )
    .filter(Boolean)
    .slice(0, 6);
  if (!picked.length) return "";
  return (
    "\n项目沉淀规则（" +
    picked.length +
    " 条）：" +
    picked
      .map((t, i) => i + 1 + ". " + t)
      .join("；")
      .slice(0, 900)
  );
}

/** 长版全文：供准则面板展示与 C3 回写落盘，不进每轮 system。 */
export function fullCreed() {
  return [
    "【五条工作准则 · 通用】",
    ...RULES.map((r) => r.label + "：" + r.rule),
    "【五层防错体系 · 通用】",
    ...LAYERS.map((l, i) => "第" + (i + 1) + "层 " + l.label + "：" + l.rule),
    "【元规则】" + META_RULE.rule,
    "【场景包 · 命中才追加】",
    ...SCENES.map((s) => s.label + "：" + s.creed),
  ]
    .join("\n")
    .slice(0, MAX_TEXT);
}

/** 通用短版：每轮常驻，约 300 字，控 token 成本（省钱优先）。 */
export function compact() {
  return [
    "工作准则：全程简体中文，结论先行，不编造文件/接口/测试结果；",
    "多文件/新功能/重构先给方案与文件清单等确认，局部小改最小改动；",
    "遵循现有目录风格与包管理器，不擅自升级依赖或引重型库；",
    "不硬编码密钥，不可逆或高风险操作先提示并征得同意；",
    "交付前验证并区分『已实测』与『未验证』。",
    "纠错先问本该在哪层拦住：清单能拦补清单，文件夹/模板能杜绝就改结构。",
  ]
    .join("")
    .slice(0, MAX_TEXT);
}

/** 场景短句：命中场景时追加，未命中返回空串（不浪费 token）。 */
export function sceneCreed(scene) {
  const s = SCENES.find((x) => x.id === resolveScene(scene));
  return s ? "\n场景准则（" + s.label + "）：" + s.creed.slice(0, 600) : "";
}

/**
 * 侧栏 AI 对话注入：通用底座常驻 + 按目标文本自动识别场景追加。
 * 传入 targetText 才会做场景匹配；不传则只注入通用底座（兼容旧调用）。
 */
export function chatCreed(targetText) {
  const base = "\n\n内置工作准则（每轮遵守）：" + compact();
  if (targetText == null) return base;
  const { scene } = matchScene(targetText);
  return base + sceneCreed(scene);
}

/**
 * 自动化 agent 按角色裁剪注入：角色决定通用子集，scene 决定追加的场景包。
 * planner：方案先行 + 语言 + 工程；reviewer：自检 + 终检 + 审美 + 不确定 fail；
 * executor：安全 + 验证 + 工程；未知角色回退短版（fail-closed）。
 */
export function agentCreed(role, scene = DEFAULT_SCENE, rules = []) {
  const byId = (id) => RULES.find((r) => r.id === id)?.rule || "";
  const layer = (id) => {
    const l = LAYERS.find((x) => x.id === id);
    return l ? "[" + l.label + "] " + l.rule : "";
  };
  let body;
  switch (String(role ?? "")) {
    case "planner":
      body = [byId("language"), byId("plan-first"), byId("engineering"), layer("workspace")]
        .filter(Boolean)
        .join("");
      break;
    case "reviewer":
      body = [layer("checklist"), layer("aesthetic"), layer("final"), "不确定时倾向 fail。"]
        .filter(Boolean)
        .join("");
      break;
    case "executor":
      body = [byId("security"), byId("verify"), byId("engineering"), byId("language")]
        .filter(Boolean)
        .join("");
      break;
    default:
      body = compact();
  }
  return "\n\n工作准则：" + (body + sceneCreed(scene) + projectRuleText(rules)).slice(0, MAX_TEXT);
}
