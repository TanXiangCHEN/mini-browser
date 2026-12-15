/**
 * AI 驾驶模式 · 人话层
 *
 * 外部 AI 发来的是 {action:"click", ref:3} 这种机器指令；
 * 浏览器里的人要看到的是「正在点击『登录』按钮」。
 * 本模块只做「机器 → 人话」的翻译与动作字典，纯函数、无 Electron 依赖，
 * 因此可以在 Node 自检里直接跑（scripts/check-agent.mjs）。
 */
export const AGENT_VERSION = 1;

/** 动作字典：GET /help 原样返回，外部 AI 一次请求即可自助接入 */
export const ACTION_SPECS = [
  {
    action: "goto",
    label: "打开网页",
    icon: "🌐",
    params: {
      url: "网址，或直接写搜索词（必填）",
      newTab: "是否在新标签页打开（可选）",
      explain: "给人看的一句话（可选，覆盖自动文案）",
    },
    example: { action: "goto", url: "https://example.com" },
  },
  {
    action: "snapshot",
    label: "看看页面上有什么",
    icon: "🔎",
    params: {
      limit: "最多列几个可点元素（可选，默认 60）",
      mode: '填 "ax" 走 CDP 语义树，返回 e1/e2 角色编号（可选，默认数字编号）',
    },
    example: { action: "snapshot" },
    note: "默认返回带编号的清单，例如 [3] 按钮 登录；mode=ax 时返回「e1 button 登录」，click/type 都能用这两种编号",
  },
  {
    action: "observe",
    label: "看一眼页面有什么（紧凑版）",
    icon: "👁",
    params: {
      limit: "最多列几项（可选，默认 60）",
      from: "从第几项开始（可选，翻页用）",
      delta: "只返回新增项（可选）",
      mode: '填 "ax" 用语义角色编号 e1/e2（可选，默认数字编号）',
    },
    example: { action: "observe", limit: 30 },
    note: "默认返回一行「1 按钮 登录|2 输入框 搜索」；mode=ax 返回「e1 button 登录|e2 textbox 搜索」，编号体系与 snapshot(mode=ax) 相同。",
  },
  {
    action: "click",
    label: "点击",
    icon: "👆",
    params: {
      ref: "snapshot/observe 返回的数字编号，或 mode=ax 返回的角色编号 e1/e2",
      text: "或按可见文字找",
      selector: "或用 CSS 选择器",
    },
    example: { action: "click", ref: 3 },
  },
  {
    action: "type",
    label: "输入文字",
    icon: "⌨️",
    params: { ref: "目标编号（也可用 text / selector）", value: "要输入的文字" },
    example: { action: "type", ref: 5, value: "你好" },
  },
  {
    action: "press",
    label: "按键",
    icon: "↵",
    params: { key: "Enter / Tab / Escape / Backspace / Space / ArrowDown / 单个字母" },
    example: { action: "press", key: "Enter" },
  },
  {
    action: "scroll",
    label: "滚动页面",
    icon: "↕️",
    params: { direction: "down 或 up（默认 down）", amount: "像素（默认 600）" },
    example: { action: "scroll", direction: "down" },
  },
  {
    action: "read",
    label: "读页面文字",
    icon: "📖",
    params: { limit: "最多返回多少字（默认 6000）" },
    example: { action: "read" },
  },
  {
    action: "screenshot",
    label: "截图",
    icon: "📷",
    params: {},
    example: { action: "screenshot" },
  },
  {
    action: "see",
    label: "看一张带坐标网格的图（视觉兜底）",
    icon: "🗺",
    params: {
      maxEdge: "缩略图长边上限（可选，默认 1024；再大只是烧 token）",
    },
    example: { action: "see" },
    note: "返回带网格的缩略图 + 会话 ref + 几何参数。你在图上看到的坐标是图像像素，clickAt 会自己换算，不要自己除以倍率。",
  },
  {
    action: "clickAt",
    label: "按图上的坐标点击",
    icon: "🎯",
    params: {
      ref: "see() 返回的会话编号（可选，但强烈建议带上，防止点过期坐标）",
      x: "图上的横向图像像素坐标",
      y: "图上的纵向图像像素坐标",
      source: "image（默认，图像坐标）或 css（显式 CSS 坐标）",
    },
    example: { action: "clickAt", ref: "v1", x: 552, y: 540 },
    note: "与 click 同级的网页内点击，不需要人工确认；点击前后会回读验证。被遮挡或点空会报 PICK_OCCLUDED，布局变了报 VIEW_CHANGED，重取 see() 即可恢复。",
  },
  {
    action: "wait",
    label: "等一下 / 等到页面就绪",
    icon: "⏳",
    params: {
      ms: "等待上限毫秒（默认：无 until 时 800，有 until 时 5000，上限 10000）",
      selector: "或等某个 CSS 选择器出现",
      until: "条件对象（可组合，AND）：{nodes:N} 可点元素数达标 / {text:'关键字'} 正文出现 / {selector:'..'} / {stable:K} 指纹连续 K 次不变 / {networkIdle:true} 无在途请求",
    },
    example: { action: "wait", ms: 1000 },
    note: "异步渲染用 until 而不是盲目 sleep；返回看 ready 字段（不是 ok），超时也带回当前 n/blocked 供判断。",
  },
  {
    action: "say",
    label: "播报一句话",
    icon: "💬",
    params: { text: "要告诉旁边人的话" },
    example: { action: "say", text: "我正在对比三家店的价格" },
    note: "只播报、不操作浏览器，适合解释 AI 的思路",
  },
  {
    action: "plan",
    label: "列出任务清单",
    icon: "📋",
    params: { steps: "中文步骤数组，例如 ['打开网站','搜索商品','记下价格']" },
    example: { action: "plan", steps: ["打开网站", "搜索商品", "记下价格"] },
  },
  {
    action: "highlight",
    label: "指一下某个元素",
    icon: "🎯",
    params: { ref: "编号", text: "或文字", selector: "或 CSS 选择器" },
    example: { action: "highlight", text: "立即购买" },
  },
  {
    action: "back",
    label: "返回上一页",
    icon: "←",
    params: {},
    example: { action: "back" },
  },
  {
    action: "forward",
    label: "前进一页",
    icon: "→",
    params: {},
    example: { action: "forward" },
  },
  {
    action: "reload",
    label: "刷新页面",
    icon: "⟳",
    params: {},
    example: { action: "reload" },
  },
  {
    action: "activate",
    label: "切换标签页",
    icon: "🗂",
    params: { tabId: "标签 id（见 /state.tabs）" },
    example: { action: "activate", tabId: "tab-1-abcd" },
  },
  {
    action: "closetab",
    label: "关闭标签页",
    icon: "✕",
    params: { tabId: "标签 id；不传则关闭当前页" },
    example: { action: "closetab" },
  },
  {
    action: "eval",
    label: "高级：在页面里执行一段查询",
    icon: "🧩",
    params: { code: "JS 表达式，返回值需可序列化" },
    example: { action: "eval", code: "document.title" },
    note: "仅在 AI 驾驶模式开启且持有令牌时可用；全过程会显示在时间线里",
  },
  {
    action: "scholar.search",
    label: "学术检索（查论文）",
    icon: "📚",
    params: {
      query: "研究问题或关键词（必填，只发送查询词）",
      limit: "最多返回几条（可选，默认 15）",
    },
    example: { action: "scholar.search", query: "大语言模型检索增强" },
    note: "聚合 OpenAlex / arXiv / PubMed 并按 DOI 去重。学术增强默认关闭时零外发、直接返回提示；开启后也只发查询词，绝不含页面正文/Cookie/令牌。",
  },
  {
    action: "scholar.open",
    label: "打开论文卡片",
    icon: "📄",
    params: {
      identifier: "DOI / arXiv ID / PMID（任选其一）",
      id: "或本地文献库的文献 id（任选其一）",
    },
    example: { action: "scholar.open", identifier: "10.1038/nature14539" },
    note: "只读：返回归一化论文卡片（标题/作者/年份/ venue / OA 链接）；离线返回缓存或明确失败，不硬造。",
  },
  {
    action: "scholar.save",
    label: "存入本地文献库（需人确认）",
    icon: "💾",
    params: {
      card: "要入库的论文卡片对象（来自 scholar.open 的返回）",
      confirmId: "用户确认卡给出的 id，必须与卡片 id 严格一致",
    },
    example: {
      action: "scholar.save",
      card: { id: "doi-10.1038/nature14539" },
      confirmId: "doi-10.1038/nature14539",
    },
    note: "写操作：不传 confirmId 或不一致时只返回待确认预览，绝不静默入库；确认只能来自可信 UI，AI 不能自行确认。",
  },
  {
    action: "desktop.status",
    label: "查看桌面能力状态",
    icon: "🖥",
    params: {},
    example: { action: "desktop.status" },
    note: "只看状态与允许清单，不执行任何操作。桌面模式默认关闭，只能由人在界面开启。",
  },
  {
    action: "desktop.windows",
    label: "看看有哪些已授权窗口",
    icon: "🪟",
    params: { waitMs: "等待结果毫秒（可选，上限 30000）" },
    example: { action: "desktop.windows" },
    note: "只返回允许清单内窗口的数量与类名分布，不返回窗口标题或内容。",
  },
  {
    action: "desktop.explorer",
    label: "读资源管理器当前目录",
    icon: "🗂",
    params: {
      window: '可选 {className:"CabinetWClass", hwnd:123}；只接受资源管理器',
      waitMs: "等待结果毫秒（可选）",
    },
    example: { action: "desktop.explorer" },
    note: "只返回条目数与状态栏计数，不返回文件名；未授权窗口会被拒绝。",
  },
  {
    action: "desktop.notepad",
    label: "让记事本写一段并回读校验",
    icon: "📝",
    params: {
      text: "要写入隔离临时文件的正文（必填，上限 2000 字）",
      waitMs: "等待结果毫秒（可选，上限 30000）",
    },
    example: { action: "desktop.notepad", text: "项目：演示\n内容：AI 写入并回读" },
    note: "写操作：提交后返回 pending，必须由用户在桌面面板点确认；确认后用 desktop.result 读结果。AI 不能自行确认。",
  },
  {
    action: "desktop.result",
    label: "读取已提交桌面动作的结果",
    icon: "📬",
    params: { id: "desktop.notepad 返回的动作 id", waitMs: "等待上限毫秒（可选）" },
    example: { action: "desktop.result", id: 12 },
    note: "只读取 controller 的终态；不会确认、不会开启、不会急停。",
  },
];

export const ACTION_NAMES = ACTION_SPECS.map((s) => s.action);

/**
 * 极短签名：给 GET /help?compact=1 拼装用。
 * 单独维护会与 ACTION_SPECS 漂移，所以每条 SPEC 直接内联 sig，
 * 由 check-agent.mjs 断言「compact 视图覆盖全部动作」来兜底。
 */
export const ACTION_SIGS = {
  goto: "goto(url|text)",
  snapshot: "snapshot([limit,mode])",
  observe: "observe([limit,from,delta,mode])",
  click: "click(ref|text|selector)",
  type: "type(target,value)",
  press: "press(key[,modifiers])",
  scroll: "scroll([dir,amount])",
  read: "read([limit])",
  screenshot: "screenshot()",
  see: "see([maxEdge])",
  clickAt: "clickAt(ref,x,y[,source])",
  wait: "wait([ms|selector|until])",
  say: "say(text)",
  plan: "plan(steps[])",
  highlight: "highlight(target)",
  back: "back()",
  forward: "forward()",
  reload: "reload()",
  activate: "activate(tabId)",
  closetab: "closetab([tabId])",
  eval: "eval(code)",
  "scholar.search": "scholar.search(query)",
  "scholar.open": "scholar.open(id|doi)",
  "scholar.save": "scholar.save(card[,confirm])",
  "desktop.status": "desktop.status()",
  "desktop.windows": "desktop.windows([waitMs])",
  "desktop.explorer": "desktop.explorer([window,waitMs])",
  "desktop.notepad": "desktop.notepad(text)",
  "desktop.result": "desktop.result(id[,waitMs])",
};

/** 浏览器侧动作（compact 视图默认只列这些；桌面动作用 desktop.* 前缀，可按需展开） */
export const BROWSER_ACTIONS = ACTION_NAMES.filter((a) => !a.startsWith("desktop."));

export function actionSpec(name) {
  return ACTION_SPECS.find((s) => s.action === String(name || "").toLowerCase()) || null;
}

/**
 * 给 AI 的极简能力清单（GET /help?compact=1 原样返回）。
 *
 * 为什么需要它：完整 /help 约 1982 tokens，其中 70% 是动作字典。
 * AI 每次接入都读一遍，光"知道能做什么"就烧掉 2000。
 * 这里把同一份 ACTION_SPECS 压成签名 + 三条用法规则，约 70 tokens——
 * 语义等价（动作名集合完全覆盖），只是把"给人看的说明"换成了"给 AI 看的签名"。
 */
export function compactHelp(includeDesktop = false) {
  const names = includeDesktop ? ACTION_NAMES : BROWSER_ACTIONS;
  const sigs = names.map((n) => ACTION_SIGS[n]).filter(Boolean);
  // 规则要压到最短：每条只留「什么时候做什么」，去掉解释性文字
  const rules = [
    "observe→click ref",
    "AX: observe(mode=ax)→click(eN)",
    "see→clickAt(x,y)→查 verified",
    "fail→run hint",
    "batch: steps[]",
  ];
  return {
    acts: sigs.join(" "),
    rules,
    ref: includeDesktop ? undefined : "desktop.* 见 /help",
  };
}

export function clip(s, n = 40) {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

/** 把网址变成给人看的短标签（域名优先，其次路径） */
export function hostLabel(url) {
  try {
    const u = new URL(String(url));
    return (u.hostname || "").replace(/^www\./, "") || u.protocol;
  } catch {
    return clip(url, 36) || "网页";
  }
}

/**
 * 机器指令 → 人话。返回 {title, detail, icon}。
 * title 是浏览器顶栏/时间线里的大字，必须让完全不懂技术的人一眼看懂。
 */
export function describe(name, p = {}) {
  const icon = actionSpec(name)?.icon || "🤖";
  const target =
    p.ref !== undefined && p.ref !== null
      ? "第 " + p.ref + " 项"
      : p.text !== undefined
        ? "「" + clip(p.text, 20) + "」"
        : p.selector !== undefined
          ? "页面元素"
          : "页面元素";
  switch (String(name || "").toLowerCase()) {
    case "goto":
    case "open":
      return { icon, title: "打开网页「" + hostLabel(p.url) + "」", detail: clip(p.url, 160) };
    case "newtab":
      return {
        icon: "🗂",
        title: "新开一个标签页" + (p.url ? "，打开「" + hostLabel(p.url) + "」" : ""),
        detail: clip(p.url, 160),
      };
    case "snapshot":
      return {
        icon,
        title: "看看这个页面上有哪些能点的地方",
        detail:
          p.mode === "ax"
            ? "读浏览器语义树，把可交互元素列成 role/name 型角色编号"
            : "把按钮、链接、输入框列成一份带编号的清单",
      };
    case "observe":
      return {
        icon,
        title: "看一眼页面有什么（紧凑清单）",
        detail:
          p.mode === "ax"
            ? "语义树紧凑清单 e1 button 登录|e2 textbox 搜索"
            : p.delta
              ? "只列与上次相比新增的项"
              : "按视口顺序列出可点元素，带编号",
      };
    case "click":
      return { icon, title: "点击" + target, detail: "AI 正在代替你点页面上的这个元素" };
    case "type": {
      const v = String(p.value ?? "");
      return {
        icon,
        title: "在" + target + "里输入「" + clip(v, 24) + "」",
        detail: "输入内容长度 " + v.length + " 字",
      };
    }
    case "press":
      return { icon, title: "按下 " + clip(p.key || "Enter", 16) + " 键", detail: "模拟键盘操作" };
    case "scroll":
      return {
        icon,
        title: p.direction === "up" ? "向上滚动页面" : "向下滚动页面",
        detail: "移动 " + (Number(p.amount) || 600) + " 像素",
      };
    case "read":
      return { icon, title: "阅读当前页面的文字", detail: "把页面正文取出来给 AI 看" };
    case "screenshot":
      return { icon, title: "给当前页面截一张图", detail: "截图只保存在 AI 那边，不会自动上传" };
    case "see":
      return {
        icon,
        title: "画出坐标网格再看一眼页面",
        detail: p.maxEdge
          ? "缩略图长边 " + Number(p.maxEdge) + " 像素"
          : "给 AI 一张带坐标的缩略图",
      };
    case "clickAt":
      return {
        icon,
        title: "按图上的坐标点一下",
        detail:
          "图像坐标 (" +
          clip(p.x, 12) +
          "," +
          clip(p.y, 12) +
          ")" +
          (p.ref ? " · 会话 " + clip(p.ref, 8) : ""),
      };
    case "wait": {
      const u = p.until && typeof p.until === "object" ? p.until : null;
      const parts = [];
      if (u?.nodes !== undefined) parts.push("至少 " + u.nodes + " 个可点元素");
      if (u?.text) parts.push("出现「" + clip(u.text, 18) + "」");
      if (u?.selector) parts.push("出现页面元素");
      if (u?.networkIdle) parts.push("网络静默");
      if (u?.stable) parts.push("内容稳定 " + u.stable + " 次");
      return {
        icon,
        title: u ? "等到页面就绪" : p.selector ? "等待页面上的内容出现" : "稍等一下，让页面加载完",
        detail: u
          ? parts.join("、") + "（最多 " + (Number(p.ms) || 5000) + " 毫秒）"
          : p.selector
            ? clip(p.selector, 80)
            : (Number(p.ms) || 800) + " 毫秒",
      };
    }
    case "say":
      return {
        icon,
        title: clip(p.text, 60) || "AI 说了一句话",
        detail: "AI 主动说明它正在想什么",
      };
    case "plan": {
      const n = Array.isArray(p.steps) ? p.steps.length : 0;
      return {
        icon,
        title: "安排了一个 " + n + " 步的任务",
        detail: "步骤清单会显示在浏览器里，做完一步勾一步",
      };
    }
    case "highlight":
      return { icon, title: "指向" + target, detail: "在页面上把这个元素圈出来" };
    case "back":
      return { icon, title: "返回上一页", detail: "" };
    case "forward":
      return { icon, title: "前进到下一页", detail: "" };
    case "reload":
      return { icon, title: "重新加载这个页面", detail: "" };
    case "stop":
      return { icon: "⏹", title: "停止加载页面", detail: "" };
    case "activate":
      return { icon, title: "切换到另一个标签页", detail: clip(p.tabId, 60) };
    case "closetab":
      return { icon, title: "关闭一个标签页", detail: clip(p.tabId, 60) };
    case "eval":
      return { icon, title: "在页面里查一点信息", detail: clip(p.code, 100) };
    case "scholar.search":
      return {
        icon,
        title: "检索论文「" + clip(p.query || "学术资料", 24) + "」",
        detail: "默认零外发；仅学术增强开启时向白名单域名发送查询词",
      };
    case "scholar.open":
      return {
        icon,
        title: "打开一篇论文的卡片资料",
        detail: clip(p.identifier || p.id || "本地文献或标识符", 60),
      };
    case "scholar.save":
      return {
        icon,
        title: "把这篇论文存入本地文献库（待确认）",
        detail: "写操作：需要你在界面确认后才真正入库，AI 不能自行确认",
      };
    case "desktop.status":
      return {
        icon,
        title: "查看桌面能力状态",
        detail: "只读：桌面开关、允许清单与排队情况，不执行操作",
      };
    case "desktop.windows":
      return {
        icon,
        title: "看看有哪些已授权窗口",
        detail: "只读：只统计数据与类名，不读取窗口标题",
      };
    case "desktop.explorer":
      return {
        icon,
        title: "读资源管理器当前目录",
        detail: "只读：返回条目数，不读取文件名",
      };
    case "desktop.notepad":
      return {
        icon,
        title: "让记事本写一段并回读校验",
        detail: "写操作：先进入待确认，只有用户点确认后才会真正执行",
      };
    case "desktop.result":
      return {
        icon,
        title: "读取桌面动作的结果",
        detail: "动作 id " + clip(p.id, 40),
      };
    default:
      return { icon, title: "执行操作「" + clip(name, 24) + "」", detail: "" };
  }
}

/** 常量时间比较，避免令牌被逐字节试探 */
export function tokenEqual(a, b) {
  const x = String(a ?? ""),
    y = String(b ?? "");
  if (!y || x.length !== y.length) return false;
  try {
    // Node 侧用 crypto.timingSafeEqual；页面/自检里也能跑（无 crypto 时退化为逐字符）
    const bufA = Buffer.from(x, "utf8"),
      bufB = Buffer.from(y, "utf8");
    if (bufA.length !== bufB.length) return false;
    // eslint-disable-next-line no-undef
    return globalThis?.crypto?.timingSafeEqual
      ? globalThis.crypto.timingSafeEqual(bufA, bufB)
      : timingSafeFallback(bufA, bufB);
  } catch {
    return timingSafeFallback(Buffer.from(x, "utf8"), Buffer.from(y, "utf8"));
  }
}

function timingSafeFallback(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** 只允许本机回环地址访问，挡住 DNS rebinding */
export function isLoopbackHost(host) {
  if (!host) return false;
  const h = String(host).toLowerCase().split(":")[0];
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || h === "::1";
}

/* ==================== 精简报文（给 AI 读，不给人看） ====================
 * 背景：POST /act 原先回 { ok, steps, seq, state }，而 state 含最近 120 条时间线，
 * 实测单步 6410 tokens，其中有效载荷仅 22 tokens —— 每一步都把历史重发一遍。
 * 这里只保留「这一步发生了什么」，历史改由 GET /state 按需取。
 * 字段名刻意取单字母，因为 AI 读的就是这几个键，省下的都是它的预算。
 */

/** 把动作层返回的结果压成一句话（≤60 字），用于 d 字段 */
export function briefResult(result) {
  if (result == null) return "";
  if (typeof result === "string") return clip(result, 60);
  if (Array.isArray(result?.items)) return "列出 " + result.items.length + " 项";
  if (result?.count !== undefined && result?.items) return "列出 " + result.count + " 项";
  if (result?.ok === false) return "未完成";
  if (result?.text) return clip(result.text, 60);
  if (result?.value) return clip(String(result.value), 60);
  if (result?.url) return clip(result.url, 60);
  if (result?.key) return "已按下 " + clip(result.key, 20);
  if (result?.found !== undefined) return result.found ? "等到了" : "还没出现";
  if (result?.y !== undefined) return "滚动到 y=" + result.y;
  return "";
}

/**
 * 单步精简报文：{ t 人话, ok, d 结果摘要, n 元素数, err 分类码, hint 下一步动作 }
 * - ok 用 1/0 而不是 true/false（少 3 字节，且 AI 判断真伪同样可靠）
 * - 空字段一律省略，不要输出 null/undefined 占位
 */
/** 这些动作的结果本身就是「AI 要的数据」，必须原样回传（否则等于没回） */
export const DATA_ACTIONS = new Set([
  "observe",
  "read",
  "snapshot",
  "eval",
  "screenshot",
  // P2 视觉兜底：标注图本身就是 AI 要的数据，必须原样回传（否则等于没图可看）
  "see",
  // 学术动作的结果就是 AI 要的数据（检索结果 / 论文卡片）；
  // save 不在此列——它先回待确认预览，真正入库要等 UI 确认。
  "scholar.search",
  "scholar.open",
  // 桌面动作的结果就是它的返回值（status/窗口/目录/待确认 id），
  // 只回一句 d 摘要会让 MCP 客户端拿到 undefined —— 实测 agent:mcp:snippet 就是这么挂的。
  "desktop.status",
  "desktop.windows",
  "desktop.explorer",
  "desktop.notepad",
  "desktop.result",
]);

export function compactStep(step, extra = {}) {
  // a 是动作名：批量时 AI 需要知道"第几行对应哪个动作"，
  // 少了它，5 步里错了一步就只能靠 t 猜（实测 e2e 就是这么暴露出来的）。
  const out = {
    a: String(step.action || ""),
    t: clip(step.title, 60),
    ok: step.status === "error" ? 0 : 1,
  };
  const d = briefResult(extra.result);
  if (d) out.d = d;
  if (Number.isFinite(step.ms) && step.ms > 0) out.ms = step.ms;
  if (step.error) {
    out.err = step.code || "FAILED";
    if (step.errorText) out.d = clip(step.errorText, 80);
  }
  // hint 是「可直接提交的下一动作」，AI 不用再推理：这一条直接省掉一轮往返
  const hint = extra.hint || step.hint;
  if (hint) out.hint = hint;
  if (extra.delta) out.ch = extra.delta;
  // 数据类动作把结果主体带上：observe 的清单、read 的正文，光有 d 摘要等于没回
  if (DATA_ACTIONS.has(String(step.action || "").toLowerCase()) && extra.result != null) {
    out.r = extra.result;
  }
  return out;
}

/** 批量精简报文：每步一行，不重复包 state */
export function compactBatch(steps) {
  return steps.map((s) => compactStep(s.step, s));
}
