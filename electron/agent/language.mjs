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
    params: { limit: "最多列几个可点元素（可选，默认 60）" },
    example: { action: "snapshot" },
    note: "返回带编号的清单，例如 [3] 按钮 登录；后续 click / type 直接用这个编号",
  },
  {
    action: "click",
    label: "点击",
    icon: "👆",
    params: { ref: "snapshot 返回的编号", text: "或按可见文字找", selector: "或用 CSS 选择器" },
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
    action: "wait",
    label: "等一下",
    icon: "⏳",
    params: { ms: "等待毫秒（默认 800，上限 10000）", selector: "或等某个 CSS 选择器出现" },
    example: { action: "wait", ms: 1000 },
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

export function actionSpec(name) {
  return ACTION_SPECS.find((s) => s.action === String(name || "").toLowerCase()) || null;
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
        detail: "把按钮、链接、输入框列成一份带编号的清单",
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
    case "wait":
      return {
        icon,
        title: p.selector ? "等待页面上的内容出现" : "稍等一下，让页面加载完",
        detail: p.selector ? clip(p.selector, 80) : (Number(p.ms) || 800) + " 毫秒",
      };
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
