/**
 * 离线英汉小词典（P1 划词翻译）。
 *
 * 这是「完全本地」的那一半：选中网页上的英文单词，直接在页面里查，
 * 不产生任何网络请求，也不上报选中的文字。收词以网页 / 浏览器 /
 * 账户与常见高频词为主，够应付日常读页面；整页机翻走 engine.mjs 的可选端点。
 *
 * 纯数据 + 纯函数，可直接被 Node 自检导入。
 */
export const WORDS = Object.freeze({
  // 浏览器 / 网页
  browser: "浏览器",
  page: "页面",
  tab: "标签页",
  window: "窗口",
  link: "链接",
  url: "网址",
  address: "地址",
  website: "网站",
  site: "站点",
  homepage: "主页",
  bookmark: "书签",
  history: "历史记录",
  download: "下载",
  upload: "上传",
  refresh: "刷新",
  reload: "重新加载",
  search: "搜索",
  query: "查询",
  navigate: "导航",
  navigation: "导航",
  back: "返回",
  forward: "前进",
  scroll: "滚动",
  zoom: "缩放",
  print: "打印",
  screenshot: "截图",
  settings: "设置",
  preferences: "偏好设置",
  option: "选项",
  options: "选项",
  button: "按钮",
  menu: "菜单",
  toolbar: "工具栏",
  panel: "面板",
  dialog: "对话框",
  popup: "弹窗",
  modal: "模态框",
  input: "输入框",
  field: "字段",
  form: "表单",
  checkbox: "复选框",
  dropdown: "下拉菜单",
  toggle: "开关",
  slider: "滑块",
  table: "表格",
  row: "行",
  column: "列",
  cell: "单元格",
  list: "列表",
  header: "页眉 / 表头",
  footer: "页脚",
  sidebar: "侧边栏",
  content: "内容",
  text: "文本",
  image: "图片",
  video: "视频",
  audio: "音频",
  media: "媒体",
  file: "文件",
  folder: "文件夹",
  directory: "目录",
  path: "路径",
  error: "错误",
  warning: "警告",
  notice: "提示",
  message: "消息",
  loading: "加载中",
  pending: "待处理",
  success: "成功",
  failed: "失败",
  retry: "重试",
  cancel: "取消",
  confirm: "确认",
  submit: "提交",
  save: "保存",
  saved: "已保存",
  delete: "删除",
  remove: "移除",
  edit: "编辑",
  update: "更新",
  create: "创建",
  add: "添加",
  close: "关闭",
  open: "打开",
  view: "查看",
  show: "显示",
  hide: "隐藏",
  enable: "启用",
  disable: "禁用",
  enabled: "已启用",
  disabled: "已禁用",
  default: "默认",
  copy: "复制",
  paste: "粘贴",
  cut: "剪切",
  select: "选择",
  clear: "清除",
  reset: "重置",
  restore: "还原",
  apply: "应用",
  install: "安装",
  // 账户 / 安全
  account: "账户",
  login: "登录",
  logout: "退出登录",
  signin: "登录",
  signup: "注册",
  register: "注册",
  username: "用户名",
  password: "密码",
  email: "邮箱",
  phone: "电话",
  profile: "个人资料",
  avatar: "头像",
  privacy: "隐私",
  security: "安全",
  permission: "权限",
  permissions: "权限",
  verify: "验证",
  verification: "验证",
  authentication: "身份验证",
  session: "会话",
  cookie: "Cookie / 小型文本数据",
  token: "令牌",
  encrypt: "加密",
  encrypted: "已加密",
  decrypt: "解密",
  certificate: "证书",
  secure: "安全的",
  trusted: "受信任的",
  blocked: "已阻止",
  allow: "允许",
  phishing: "网络钓鱼",
  malware: "恶意软件",
  scam: "诈骗",
  suspicious: "可疑的",
  // 网络 / 技术
  network: "网络",
  server: "服务器",
  client: "客户端",
  request: "请求",
  response: "响应",
  connection: "连接",
  timeout: "超时",
  offline: "离线",
  online: "在线",
  proxy: "代理",
  cache: "缓存",
  storage: "存储",
  database: "数据库",
  api: "接口（API）",
  protocol: "协议",
  domain: "域名",
  host: "主机",
  port: "端口",
  browser_tab: "标签页",
  source: "来源 / 源代码",
  code: "代码",
  script: "脚本",
  plugin: "插件",
  extension: "扩展",
  version: "版本",
  release: "发布 / 版本",
  build: "构建",
  update_available: "有可用更新",
  // 通用高频
  about: "关于",
  help: "帮助",
  support: "支持",
  contact: "联系",
  home: "首页",
  start: "开始",
  stop: "停止",
  continue: "继续",
  next: "下一步 / 下一个",
  previous: "上一个",
  done: "完成",
  finish: "完成",
  name: "名称",
  title: "标题",
  description: "描述",
  details: "详情",
  date: "日期",
  time: "时间",
  today: "今天",
  yesterday: "昨天",
  year: "年",
  month: "月",
  week: "周",
  day: "天",
  hour: "小时",
  minute: "分钟",
  second: "秒",
  status: "状态",
  result: "结果",
  total: "总计",
  count: "数量",
  size: "大小",
  type: "类型",
  all: "全部",
  none: "无",
  other: "其他",
  more: "更多",
  less: "更少",
  yes: "是",
  no: "否",
  ok: "确定",
  agree: "同意",
  accept: "接受",
  terms: "条款",
  policy: "政策",
  license: "许可",
  copyright: "版权",
  language: "语言",
  translate: "翻译",
  translation: "译文",
  dictionary: "词典",
  english: "英语",
  chinese: "中文",
  word: "单词",
  words: "单词",
  sentence: "句子",
  phrase: "短语",
  meaning: "含义",
  example: "示例",
  user: "用户",
  users: "用户",
  admin: "管理员",
  guest: "访客",
  free: "免费",
  premium: "高级版",
  price: "价格",
  plan: "套餐",
  payment: "付款",
  billing: "账单",
  order: "订单",
  cart: "购物车",
  product: "产品",
  service: "服务",
  company: "公司",
  team: "团队",
  article: "文章",
  news: "新闻",
  post: "帖子",
  comment: "评论",
  share: "分享",
  follow: "关注",
  like: "点赞",
  subscribe: "订阅",
  notification: "通知",
  inbox: "收件箱",
  send: "发送",
  receive: "接收",
  available: "可用的",
  unavailable: "不可用",
  required: "必填",
  optional: "可选",
  required_field: "必填项",
  invalid: "无效",
  valid: "有效",
  empty: "空",
  full: "满",
  limit: "限制",
  maximum: "最大值",
  minimum: "最小值",
  current: "当前",
  recent: "最近",
  popular: "热门",
  recommended: "推荐",
  public: "公开",
  private: "私有",
  personal: "个人",
  general: "通用",
  advanced: "高级",
  basic: "基础",
  custom: "自定义",
  automatic: "自动",
  manual: "手动",
  local: "本地",
  remote: "远程",
  sync: "同步",
  enabled_features: "已启用功能",
  feature: "功能",
  tool: "工具",
  tools: "工具",
});

/** 常见固定短语（先于单词匹配，避免逐词拆开）。 */
export const PHRASES = Object.freeze({
  "sign in": "登录",
  "sign up": "注册",
  "log in": "登录",
  "log out": "退出登录",
  "forgot password": "忘记密码",
  "reset password": "重置密码",
  "terms of service": "服务条款",
  "privacy policy": "隐私政策",
  "read more": "阅读更多",
  "learn more": "了解更多",
  "get started": "开始使用",
  "not found": "未找到",
  "access denied": "拒绝访问",
  "page not found": "页面未找到",
  "something went wrong": "出了点问题",
  "try again": "请重试",
  "save changes": "保存更改",
  "close window": "关闭窗口",
  "open in new tab": "在新标签页打开",
  "continue reading": "继续阅读",
  "see all": "查看全部",
  "show more": "显示更多",
  "welcome back": "欢迎回来",
  "click here": "点击这里",
  "no results": "无结果",
  "loading please wait": "加载中，请稍候",
  "all rights reserved": "保留所有权利",
  "sign in to continue": "登录以继续",
  "create an account": "创建账户",
  "get help": "获取帮助",
  "go back": "返回",
  "view details": "查看详情",
});

/** 去掉多余空白并限长，避免把整段选区塞进查询。 */
export function cleanText(text) {
  return String(text || "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-z0-9\u4e00-\u9fff]+/, "")
    .replace(/[^A-Za-z0-9\u4e00-\u9fff]+$/, "")
    .slice(0, 120);
}

/** 简单英文词形还原（复数 / 进行时 / 过去式），只做形态回退，不做语义猜测。 */
function* variants(word) {
  yield word;
  if (word.endsWith("ies") && word.length > 4) yield word.slice(0, -3) + "y";
  if (word.endsWith("es") && word.length > 3) yield word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 3) yield word.slice(0, -1);
  if (word.endsWith("ing") && word.length > 5) {
    yield word.slice(0, -3);
    yield word.slice(0, -3) + "e";
  }
  if (word.endsWith("ed") && word.length > 4) {
    yield word.slice(0, -2);
    yield word.slice(0, -1);
  }
  const lower = word.toLowerCase();
  if (lower !== word) yield lower;
}

/**
 * 离线查词：返回 { query, kind, results:[{word, meaning}], offline:true }。
 * 支持单词、简单变形、固定短语，以及中文释义反查。
 */
export function lookup(rawText) {
  const text = cleanText(rawText);
  const low = text.toLowerCase();
  const results = [];
  const push = (word, meaning) => {
    if (meaning && !results.some((r) => r.word === word)) results.push({ word, meaning });
  };

  if (PHRASES[low]) {
    push(low, PHRASES[low]);
    return { query: text, kind: "phrase", results, offline: true };
  }

  if (low && /^[a-z][a-z\s'-]{0,60}$/.test(low) && !low.includes(" ")) {
    for (const v of variants(low)) if (WORDS[v]) push(low, WORDS[v]);
  }

  // 多词短语：先查整句，再逐词查（最多 5 个结果，避免整段选中的刷屏）
  if (!results.length && low.includes(" ")) {
    for (const v of variants(low)) if (WORDS[v]) push(low, WORDS[v]);
    let n = 0;
    for (const token of low.split(/[^a-z']+/).filter(Boolean)) {
      if (n >= 5) break;
      const found = [...variants(token)].map((v) => WORDS[v]).find(Boolean);
      if (found) {
        push(token, found);
        n += 1;
      }
    }
  }

  // 中文反查（输入「浏览器」→ browser）
  if (!results.length && /[\u4e00-\u9fff]/.test(text)) {
    for (const [word, meaning] of Object.entries(WORDS)) {
      if (meaning.includes(text) || text.includes(meaning)) push(word, meaning);
      if (results.length >= 4) break;
    }
  }

  return {
    query: text,
    kind: results.length ? (results.length > 1 ? "words" : "word") : "none",
    results,
    offline: true,
  };
}

export function dictionarySize() {
  return Object.keys(WORDS).length + Object.keys(PHRASES).length;
}

/**
 * 离线「整句」翻译：只做词典级 / 短语级替换，**不是机器翻译**。
 *
 * 供内置翻译端点在无上游时使用：不联网、不加载模型、不外发一个字。
 * 保护 URL / 邮箱 / 反引号代码 / 纯数字，保留标点和未知词；返回覆盖率，
 * 让调用方能如实告诉用户「这只是部分替换」，而不是伪装成完整译文。
 */
export function glossText(rawText, customGlossary = null) {
  const text = String(rawText ?? "");
  if (!text.trim() || !/[A-Za-z]/.test(text)) {
    return { text, hits: 0, total: 0, partial: false, offline: true };
  }
  const PROTECTED =
    /(https?:\/\/[^\s<>"']+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|`[^`]*`|\b\d[\d.,:%/-]*\b)/g;
  // S4-3 个人术语表优先：用户条目压过内置词典，最长条目先匹配，避免短词抢先。
  const custom = Array.isArray(customGlossary)
    ? customGlossary
    : customGlossary && typeof customGlossary === "object"
      ? Object.entries(customGlossary).map(([term, translation]) => ({ term, translation }))
      : [];
  const customTerms = custom
    .filter(
      (x) => x && typeof x.term === "string" && x.term.trim() && typeof x.translation === "string",
    )
    .map((x) => ({ term: x.term.trim(), translation: x.translation.trim() }))
    .sort((a, b) => b.term.length - a.term.length);
  const phraseKeys = Object.keys(PHRASES).sort((a, b) => b.length - a.length);
  let hits = 0;
  let total = 0;
  const meaningOf = (word) => {
    for (const v of variants(word.toLowerCase())) if (WORDS[v]) return WORDS[v];
    return "";
  };

  // 个人术语替换后先占位，避免译文里的英文再被内置词典二次改写
  const glossSlots = [];
  const slotFor = (value) => {
    glossSlots.push(value);
    return `\u0000G${glossSlots.length - 1}\u0000`;
  };
  const translateChunk = (chunk) => {
    let out = chunk;
    for (const { term, translation } of customTerms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const ascii = /^[\x20-\x7e]+$/.test(term);
      const re = new RegExp(ascii ? `(?<![A-Za-z])${escaped}(?![A-Za-z])` : escaped, "gi");
      out = out.replace(re, () => {
        hits += 1;
        total += 1;
        return slotFor(translation);
      });
    }
    for (const p of phraseKeys) {
      const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp("(?<![A-Za-z])" + escaped + "(?![A-Za-z])", "gi");
      out = out.replace(re, () => {
        const n = p.split(/\s+/).length;
        hits += n;
        total += n;
        return PHRASES[p];
      });
    }
    out = out.replace(/\b[A-Za-z][A-Za-z'-]*\b/g, (w) => {
      total += 1;
      const m = meaningOf(w);
      if (m) {
        hits += 1;
        return m;
      }
      return w;
    });
    return out;
  };

  let result = "";
  let last = 0;
  let m;
  PROTECTED.lastIndex = 0;
  while ((m = PROTECTED.exec(text))) {
    result += translateChunk(text.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  result += translateChunk(text.slice(last));
  result = result.replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, "$1$2");
  result = result.replace(/\u0000G(\d+)\u0000/g, (_, i) => glossSlots[Number(i)] ?? "");
  return { text: result, hits, total, partial: hits < total, offline: true };
}
