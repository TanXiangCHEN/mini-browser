/**
 * V1a/V1b 门禁：起始页意图预览的 config 完整性 + 提交分流契约（学术优先 → AI 预填 → 原导航）。
 *
 * 背景（实测）：ParseConfig 三个字段是 parseQuery 的必填项。缺字段时 classifyForms 内部
 * 抛错被 catch 吞掉 → 信号全空 → www.baidu.com 被判成 search（navigate=0），网址直达失效。
 * 用户报告的现象就是这一条。本脚本把它钉成回归：任何一次 config 退化都会先在这里红。
 *
 * 纯静态 + 纯函数，零网络、零 Electron、零浏览器。
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');

const failures = [];
let total = 0;
function check(name, fn) {
  total += 1;
  try {
    const ok = fn();
    if (ok === false) throw new Error('断言为 false');
  } catch (err) {
    failures.push(`${name} → ${err.message}`);
  }
}

// ---- 1. 引擎在 vm 里跑起来（与 index.html 注入的是同一份产物）----------------
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(read('electron/omni/engine.js') + '\n;globalThis.__MQ = MiniQuery;', ctx);
const MQ = ctx.__MQ;
const P = (raw, config) => MQ.parseQuery({ raw, now: 0, locale: 'zh-CN', config });

const FULL = {
  enableCalculator: true,
  intranetNames: new Set(),
  brandSet: new Set(),
};
const FULL_INTRA = {
  enableCalculator: true,
  intranetNames: new Set(['wiki']),
  brandSet: new Set(['baidu']),
};

check('engine.js 导出 parseQuery / scoreIntents', () => {
  if (typeof MQ?.parseQuery !== 'function') throw new Error('缺 parseQuery');
  if (typeof MQ?.scoreIntents !== 'function') throw new Error('缺 scoreIntents');
  return true;
});

// ---- 2. 行为回归：config 缺失 → 网址直达失效（这就是 V1a 要修的东西）----------
check('不给 config：www.baidu.com 被判成 search（复现回归）', () => {
  const r = P('www.baidu.com');
  if (!(r.intents.search > 0.9)) throw new Error('当前 engine 行为已变，请复核本断言');
  if (r.intents.navigate > 0.1) throw new Error('期望 navigate≈0，实际 ' + r.intents.navigate);
  return true;
});

check('残缺 config（仅 enableCalculator）：网址仍可直达', () => {
  const r = P('www.baidu.com', { enableCalculator: true });
  if (r.intents.navigate < 0.9) throw new Error('navigate=' + r.intents.navigate);
  return true;
});

// ---- 3. 完整 config 的四条正向能力 ------------------------------------------
check('完整 config：网址判 navigate', () => {
  const r = P('www.baidu.com', FULL);
  if (r.intents.navigate < 0.9) throw new Error('navigate=' + r.intents.navigate);
  return true;
});

check('完整 config：IPv4 / localhost 判 navigate', () => {
  for (const q of ['127.0.0.1', 'localhost:3000']) {
    const r = P(q, FULL);
    if (r.intents.navigate < 0.9) throw new Error(q + ' navigate=' + r.intents.navigate);
  }
  return true;
});

check('完整 config：内网名靠 intranetNames 判直达（空 Set 则不生效）', () => {
  const withName = P('wiki', FULL_INTRA);
  const without = P('wiki', FULL);
  if (withName.intents.navigate <= without.intents.navigate) {
    throw new Error('intranetNames 未参与打分');
  }
  if (withName.intents.navigate <= 0.5) throw new Error('navigate=' + withName.intents.navigate);
  return true;
});

check('完整 config：品牌词靠 brandSet 走搜索，不误判直达', () => {
  const r = P('baidu', FULL_INTRA);
  if (!(r.intents.search > r.intents.navigate)) {
    throw new Error('search=' + r.intents.search + ' navigate=' + r.intents.navigate);
  }
  return true;
});

check('完整 config：算式进 command', () => {
  const r = P('1+1', FULL);
  if (r.intents.command < 0.9) throw new Error('command=' + r.intents.command);
  return true;
});

check('完整 config：学术前缀进 directives.scholar 且意图仍是五键', () => {
  const r = P('论文:大模型', FULL);
  const hit = (r.directives || []).find((d) => d.type === 'scholar');
  if (!hit) throw new Error('未识别 scholar 指令');
  const keys = Object.keys(r.intents).sort().join(',');
  const want = ['navigate', 'search', 'local', 'command', 'siteSearch'].sort().join(',');
  if (keys !== want) throw new Error('意图键漂移：' + keys);
  return true;
});

// ---- 4. 前端接线契约 ---------------------------------------------------------
const app = read('app.js');

check('app.js：ParseConfig 三字段齐备且是 Set', () => {
  const m = /intentConfig\s*=\s*\{([\s\S]{0,200}?)\};/.exec(app);
  if (!m) throw new Error('未找到 intentConfig 构造');
  const body = m[1];
  for (const field of ['enableCalculator', 'intranetNames', 'brandSet']) {
    if (!body.includes(field + ':')) throw new Error('缺字段 ' + field);
  }
  if (!/intranetNames:\s*new Set\(/.test(body)) throw new Error('intranetNames 必须是 Set');
  if (!/enableCalculator:\s*true/.test(body)) throw new Error('enableCalculator 必须为 true');
  return true;
});

check('app.js：brandSet 从常用站点 + 最近访问派生，缓存签名纳入历史', () => {
  const at = app.indexOf('const intentParseConfig = () => {');
  if (at < 0) throw new Error('未找到 intentParseConfig');
  const block = app.slice(at, at + 1400);
  if (!/state\.history \|\| \[\]\)\.slice\(0, 40\)/.test(block)) throw new Error('未派生最近访问');
  if (!/recent\.join\('\|'\)/.test(block)) throw new Error('缓存签名未纳入历史');
  if (!/for \(const url of recent\)/.test(block)) throw new Error('未把历史 host 写入 brandSet');
  return true;
});

check('app.js：parseQuery 调用带完整 config 与固定 locale', () => {
  if (!/MQ\.parseQuery\(\{\s*raw,\s*now:\s*0,\s*locale:\s*'zh-CN',\s*config:\s*intentParseConfig\(\)\s*\}\)/.test(app)) {
    throw new Error('parseQuery 调用形态不符');
  }
  return true;
});

check('app.js：引擎缺失/异常时静默回退，不抛错', () => {
  if (!/typeof MQ\.parseQuery !== 'function'\)\s*return null/.test(app)) {
    throw new Error('缺引擎守卫');
  }
  if (!/catch \(_\) \{\s*return null;/.test(app)) throw new Error('缺异常回退');
  return true;
});

check('app.js：提交分流契约（学术优先 → AI 预填 → 原导航，不自动发）', () => {
  const at = app.indexOf("page.querySelector('#startForm').addEventListener('submit'");
  if (at < 0) throw new Error('未找到起始页提交处理');
  const block = app.slice(at, at + 700);
  if (!block.includes('handleScholarCommand(')) throw new Error('学术分支丢失');
  if (!block.includes("classifyHomeInput(input.value) === 'ai'")) throw new Error('问答/任务分流丢失');
  if (!block.includes('prefillAiChat(input.value)')) throw new Error('AI 预填分支丢失');
  if (!block.includes('navigateActiveUrl(url)')) throw new Error('导航分支丢失');
  // 学术必须先于 AI 分流判断
  if (block.indexOf('handleScholarCommand(') > block.indexOf('classifyHomeInput(')) {
    throw new Error('学术分支必须优先于 AI 分流');
  }
  return true;
});

check('app.js：AI 预填只填框不发消息（不烧 token、用户可改）', () => {
  const at = app.indexOf('const prefillAiChat = (raw) => {');
  if (at < 0) throw new Error('未找到 prefillAiChat');
  const block = app.slice(at, at + 500);
  if (!/box\.value = String\(raw \|\| ''\)\.trim\(\)/.test(block)) throw new Error('未写入输入框');
  if (/aiChatSend\s*\(/.test(block)) throw new Error('预填分支不得自动发送消息');
  if (!/dispatchEvent\(new Event\('input'/.test(block)) throw new Error('未触发 input 事件同步状态');
  return true;
});

check('app.js：问答/任务启发式先排除网址，避免破坏直达', () => {
  const at = app.indexOf('const classifyHomeInput = (raw) => {');
  if (at < 0) throw new Error('未找到 classifyHomeInput');
  const block = app.slice(at, at + 1400);
  for (const pat of ['https?:\\/\\/', '[a-z0-9-]+(\\.[a-z0-9-]+)+', 'localhost', '(\\d{1,3}\\.){3}\\d{1,3}']) {
    if (!block.includes(pat)) throw new Error('网址排除规则缺失：' + pat);
  }
  if (!/[？?]\s*\$/.test(block)) throw new Error('问号问句规则缺失');
  if (!/总结|生成|帮我|分析/.test(block)) throw new Error('任务动词规则缺失');
  return true;
});

check('app.js：角标仍写 data-kind（既有 CSS 与探针依赖）', () => {
  if (!/kindEl\.dataset\.kind = kind;/.test(app)) throw new Error('data-kind 写入丢失');
  if (!/kindEl\.dataset\.intent = intent\.key;/.test(app)) throw new Error('data-intent 未写入');
  return true;
});

check('app.js：角标 AI 别名与提交路由同源（AI 问答）', () => {
  if (!/classifyHomeInput\(raw\) === 'ai'\)[\s\S]{0,160}?kind = 'ai'/.test(app)) {
    throw new Error('角标未按 AI 分流写别名');
  }
  if (!/label = 'AI 问答'/.test(app)) throw new Error('AI 角标文案缺失');
  return true;
});

check('app.js：placeholder 改写保留 id 与 focus 监听', () => {
  if (!/id="startInput"[^>]*placeholder="搜索网页、打开网址，或问我任何问题"/.test(app)) {
    throw new Error('placeholder 未按 V1b 改写');
  }
  if (!/input\.addEventListener\('focus'/.test(app)) throw new Error('focus 监听丢失');
  return true;
});

check('app.css：AI 角标别名有配色规则', () => {
  if (!/\[data-kind='ai'\]/.test(read('app.css'))) throw new Error('AI 角标无样式');
  return true;
});

// ---- 汇总 -------------------------------------------------------------------
if (failures.length) {
  console.error(`[intent-preview] ${total - failures.length}/${total} 通过`);
  for (const f of failures) console.error('  FAIL  ' + f);
  process.exit(1);
}
console.log(`[intent-preview] ${total}/${total} 通过`);
