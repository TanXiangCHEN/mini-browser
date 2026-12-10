#!/usr/bin/env node
/**
 * AI 工作准则门禁（npm run creed:check）
 *
 * 只验纯逻辑与接线边界，不跑模型、不起 Electron：
 *   1) 准则模块与类型声明齐备，五层/五条/六场景结构完整；
 *   2) 通用底座常驻、场景命中才追加、白名单收敛 fail-closed；
 *   3) 侧栏对话与三个自动化 agent 都真正接线注入；
 *   4) 不碰主进程行数棘轮、不泄漏密钥字段名到注入文本。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeRule, mergeRules, rulesForScene, styleRulesText } from '../electron/creed/style-rules.mjs';
import { createProjectContext } from '../electron/aichat/project-context.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const failures = [];

function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${err?.message ?? err}`);
  }
}
function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}
function relExists(rel) {
  return existsSync(join(ROOT, rel));
}

const {
  LAYERS,
  RULES,
  SCENES,
  DEFAULT_LAYER,
  DEFAULT_SCENE,
  resolveLayer,
  resolveScene,
  classifyLayer,
  matchScene,
  selfCheckList,
  fullCreed,
  compact,
  sceneCreed,
  chatCreed,
  agentCreed,
} = await import('../electron/creed/creed.mjs');

console.log('\n[creed] AI 工作准则门禁\n');

check('准则模块与类型声明齐备', () => {
  return relExists('electron/creed/creed.mjs') && relExists('electron/creed/creed.d.mts');
});

check('五层防错体系结构完整（工作空间→终检）', () => {
  const ids = LAYERS.map((l) => l.id).join(',');
  return (
    ids === 'workspace,checklist,aesthetic,style-guide,final' &&
    LAYERS.every((l) => l.rule.length > 20)
  );
});

check('五条工作准则结构完整（语言→验证）', () => {
  return (
    RULES.map((r) => r.id).join(',') === 'language,plan-first,engineering,security,verify' &&
    RULES.every((r) => r.rule.length > 20)
  );
});

check('六个场景包含通用底座之外的审美与判定', () => {
  return (
    SCENES.length === 6 &&
    SCENES.every((s) => s.creed.includes('判定能发') && s.keywords.length >= 3)
  );
});

check('白名单收敛：未知层回 checklist、未知场景回 general', () => {
  return (
    resolveLayer('???') === DEFAULT_LAYER &&
    resolveLayer(null) === DEFAULT_LAYER &&
    resolveScene('???') === DEFAULT_SCENE &&
    resolveScene(undefined) === DEFAULT_SCENE
  );
});

check('场景识别按关键词命中，未命中只走通用', () => {
  return (
    matchScene('剪一个短视频片头').scene === 'video' &&
    matchScene('写一篇选题文章').scene === 'writing' &&
    matchScene('今天天气如何').scene === DEFAULT_SCENE &&
    matchScene('x'.repeat(5000)).scene === DEFAULT_SCENE
  );
});

check('责任层分类：模糊理由回补拦网', () => {
  return (
    classifyLayer('命名不统一旧稿混放').layer === 'workspace' &&
    classifyLayer('交稿前没自检').layer === 'checklist' &&
    classifyLayer('这个不太行').layer === DEFAULT_LAYER
  );
});

check('短版常驻控成本，场景命中才追加', () => {
  return (
    compact().length < 500 &&
    chatCreed().includes(compact()) &&
    !chatCreed('随便聊聊').includes('场景准则') &&
    chatCreed('做一个视频片头').includes('场景准则（视频与片头）') &&
    sceneCreed('general') === ''
  );
});

check('agent 按角色裁剪：规划/验收/执行各取所需', () => {
  const p = agentCreed('planner');
  const r = agentCreed('reviewer');
  const e = agentCreed('executor');
  return (
    p.includes('先给简洁计划') &&
    !p.includes('硬编码 API Key') &&
    r.includes('不确定时倾向 fail') &&
    r.includes('[审美规矩]') &&
    e.includes('硬编码 API Key') &&
    agentCreed('planner', 'video').includes('场景准则（视频与片头）')
  );
});

check('自检清单与长版全文含场景项且长度受控', () => {
  return (
    selfCheckList().length === LAYERS.length + RULES.length + 1 &&
    selfCheckList('video').some((x) => x.includes('场景·视频与片头')) &&
    fullCreed().includes('【场景包 · 命中才追加】') &&
    fullCreed().length <= 4000
  );
});

check('侧栏对话已接线准则注入', () => {
  const s = read('electron/aichat/session.mjs');
  return (
    s.includes('import { chatCreed } from "../creed/creed.mjs"') &&
    s.includes('CHAT_SYSTEM +') &&
    s.includes('chatCreed(text)')
  );
});

check('三个自动化 agent 已按角色接线注入', () => {
  const p = read('electron/manager/planner.mjs');
  const r = read('electron/manager/reviewer.mjs');
  const e = read('electron/manager/executor.mjs');
  return (
    p.includes('agentCreed("planner", matchScene(goal).scene)') &&
    r.includes('agentCreed("reviewer", scene, rules)') &&
    r.includes('selfCheckItems(scene)') &&
    e.includes('agentCreed("executor", matchScene(String(task.title ?? "")).scene)')
  );
});

check('注入文本不含真实凭据形态或端点 URL（提及字段名属必要告诫）', () => {
  const all =
    compact() + fullCreed() + SCENES.map((s) => s.creed).join('') + agentCreed('executor');
  // 「硬编码 API Key」这类告诫必须保留；这里只拦 sk-/Bearer/真实 http(s) 端点。
  return !/sk-[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}|https?:\/\//i.test(all);
});

check('主进程行数不越棘轮（准则零主进程接线）', () => {
  const main = read('electron/main.mjs').split('\n').length;
  const budget = read('scripts/main-line-budget.mjs');
  const limit = Number(budget.match(/MAIN_LINE_LIMIT\s*=\s*(\d+)/)?.[1] || 0);
  return main <= limit && !read('electron/main.mjs').includes('creed');
});

check('npm 脚本 creed:check 已登记', () => {
  const pkg = JSON.parse(read('package.json'));
  return pkg.scripts?.['creed:check'] === 'node scripts/check-creed.mjs';
});

// P1-B：项目规则复用 creed 白名单格式（不是另写一套），项目级覆盖全局的注入顺序
check('P1-B 项目规则复用 normalizeRule 白名单：非法 kind 丢弃、source=project', () => {
  const r = normalizeRule({ kind: 'style-guide', text: '项目规则文本', source: 'project' });
  if (!r || r.source !== 'project' || r.kind !== 'style-guide') throw new Error('归一化失败');
  if (normalizeRule({ kind: 'shell', text: '危险', source: 'project' })) throw new Error('非法 kind 未丢');
  const merged = mergeRules([r, r]);
  if (merged.length !== 1) throw new Error('去重失败');
});

check('P1-B 项目规则按场景筛选与 styleRulesText 行为不变', () => {
  const rules = [
    normalizeRule({ kind: 'style-guide', text: '通用项目规则', scene: 'general' }),
    normalizeRule({ kind: 'aesthetic', text: '代码场景规则', scene: 'code' }),
  ];
  if (rulesForScene(rules, 'code').length !== 2) throw new Error('场景筛选错');
  if (rulesForScene(rules, 'writing').length !== 1) throw new Error('通用规则未保留');
  if (!styleRulesText(rules, 'code').includes('代码场景规则')) throw new Error('规则文本缺项');
});

check('P1-B 项目规则注入优先于全局 creed：session 拼接顺序正确', () => {
  const src = readFileSync(join(ROOT, 'electron/aichat/session.mjs'), 'utf8');
  const main = src.indexOf('chatCreed(text) +');
  const persona = src.indexOf('personaBlock() +');
  const project = src.indexOf('projectBlock() +');
  const workspace = src.indexOf('projectBlock() +\n          workspaceBlock()');
  if (main < 0 || persona < main) throw new Error('专家应在 creed 之后');
  if (project < 0 || project < persona) throw new Error('项目规则应在专家之后');
  if (workspace < 0) throw new Error('项目规则应在工作空间之前');
});

check('P1-B 切工作区即时重载：路径变化触发 project.load', () => {
  const src = readFileSync(join(ROOT, 'electron/aichat/wire.mjs'), 'utf8');
  if (!src.includes('projectLoadedPath')) throw new Error('缺少路径变化跟踪');
  if (!src.includes('project.load(path)')) throw new Error('未调用项目加载');
  if (!src.includes('projectContextState()')) throw new Error('未提供只读状态门面');
});

check('P1-B 项目上下文不写工作区：模块无 writeFileSync / unlinkSync', () => {
  const src = readFileSync(join(ROOT, 'electron/aichat/project-context.mjs'), 'utf8');
  if (/writeFileSync|unlinkSync|rmSync|mkdirSync/.test(src)) throw new Error('项目上下文不应写工作区');
  const ctx = createProjectContext();
  const root = mkdtempSync(join(tmpdir(), 'creed-p1-'));
  try {
    mkdirSync(join(root, '.omnibox'), { recursive: true });
    writeFileSync(join(root, '.omnibox', 'rules.md'), '- 一条项目规则\n');
    ctx.load(root);
    if (!ctx.contextBlock().includes('一条项目规则')) throw new Error('规则未注入');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const total = pass + failures.length;
console.log(
  `\n[creed] ${pass}/${total} 通过${failures.length ? ` · 失败：${failures.join('、')}` : ' · ALL_GREEN'}\n`,
);
if (failures.length) process.exit(1);
