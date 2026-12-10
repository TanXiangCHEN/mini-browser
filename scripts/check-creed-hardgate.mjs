#!/usr/bin/env node
/**
 * C2 硬闸门禁（npm run creed:hardgate:check）
 *
 * 只验准则从「提示词」变成「代码事实」的那部分：
 *   1) 第一层：可用/旧稿-不要用 目录隔离、唯一可用件、旧稿不删除；
 *   2) 第二层：验收器按自检清单逐条判定，checks 有未过项强制 fail；
 *   3) 第三/四层：审美/风格规则白名单、去重、场景注入且不撑爆 token；
 *   4) 第五层：终检 pending、报告与群汇报都带状态；
 *   5) 接线：orchestrator / summarizer / wire / preload / UI 全部贯通，主进程零增长。
 *
 * 不跑模型、不起 Electron、不联网；用内存 fs 真跑文件语义。
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

function memFs() {
  const files = new Map();
  const dirs = new Set();
  return {
    files,
    dirs,
    mkdirSync(p) {
      dirs.add(p);
    },
    writeFileSync(p, d) {
      files.set(p, d);
    },
    renameSync(a, b) {
      const v = files.get(a);
      if (v === undefined) throw new Error('ENOENT');
      files.set(b, v);
      files.delete(a);
    },
    existsSync(p) {
      return files.has(p) || dirs.has(p);
    },
    readdirSync(p) {
      return [...files.keys()].filter((k) => dirname(k) === p).map((k) => k.slice(p.length + 1));
    },
  };
}

const { createWorkspaceStore, usableName, USABLE_DIR, QUARANTINE_DIR } =
  await import('../electron/creed/workspace-store.mjs');
const { mergeRules, normalizeRule, rulesForScene, parseRulesJson, toRulesJson } =
  await import('../electron/creed/style-rules.mjs');
const { finalCheck } = await import('../electron/creed/final-check.mjs');
const { selfCheckItems, agentCreed, LAYERS } = await import('../electron/creed/creed.mjs');
const { sanitizeReason, rejectionToRule, recordRejection } =
  await import('../electron/creed/rule-writer.mjs');
const { distill, distillConversation, distillRun } =
  await import('../electron/creed/distiller.mjs');
const { createRuleStore } = await import('../electron/creed/rule-store.mjs');
const { parseVerdict, mechanicalChecklist } = await import('../electron/manager/reviewer.mjs');

console.log('\n[creed-hardgate] C2 准则硬闸门禁\n');

check('C2 四个新模块与类型声明齐备', () =>
  ['workspace-store', 'style-rules', 'final-check'].every(
    (n) => relExists(`electron/creed/${n}.mjs`) && relExists(`electron/creed/${n}.d.mts`),
  ),
);

check('第一层：目录拆成 可用/ 与 旧稿-不要用/，命名 <主题>-可用', () => {
  const fs = memFs();
  const ws = createWorkspaceStore({ dir: join('data', 'workspace'), fs, now: () => 1000 });
  const a = ws.commit({ topic: '文章', content: '旧版正文' });
  const b = ws.commit({ topic: '文章', content: '新版正文' });
  return (
    ws.usableDir.endsWith(USABLE_DIR) &&
    ws.quarantineDir.endsWith(QUARANTINE_DIR) &&
    a.ok &&
    b.ok &&
    ws.assertSingle('文章').ok &&
    ws.listUsable().join() === usableName('文章') &&
    ws.listQuarantine().length === 1 &&
    [...fs.files.values()].includes('旧版正文') &&
    [...fs.files.values()].includes('新版正文') &&
    ws.quarantine({ topic: '文章' }).ok &&
    ws.listUsable().length === 0
  );
});

check('第一层：坏路径收敛、写入失败 fail-closed 不抛', () => {
  const fs = memFs();
  const ws = createWorkspaceStore({
    dir: 'data/w',
    fs: {
      ...fs,
      writeFileSync: () => {
        throw new Error('disk full');
      },
    },
  });
  const r = ws.commit({ topic: '../../etc/passwd', content: 'x' });
  return (
    r.ok === false && r.code === 'WORKSPACE_WRITE_FAILED' && !usableName('../x').includes('..')
  );
});

check('第二层：自检清单 id 白名单稳定，验收器按清单逐条判定', () => {
  const ids = new Set(selfCheckItems().map((x) => x.id));
  const withFail = parseVerdict(
    JSON.stringify({
      verdict: 'pass',
      reasons: [],
      checks: [{ id: 'rule-verify', reason: '没验证' }],
    }),
    { allowedIds: ids },
  );
  const hack = parseVerdict(
    JSON.stringify({ verdict: 'pass', checks: [{ id: 'hack', reason: 'x' }] }),
    {
      allowedIds: ids,
    },
  );
  const mech = mechanicalChecklist('sk-abcdefghijklmnop', '', selfCheckItems());
  return (
    ids.size >= 11 &&
    withFail.verdict === 'fail' &&
    withFail.checklist.complete === true &&
    hack.checklist.complete === false &&
    mech.failed.length > 0
  );
});

check('第三/四层：规则白名单、去重、场景过滤与 token 上限', () => {
  const rules = mergeRules([
    { kind: 'aesthetic', scene: 'video', text: '片头不要长 Logo 动画' },
    { kind: 'style-guide', scene: 'general', text: '蓝色只用于主行动按钮' },
    { kind: 'danger', scene: 'video', text: '越权类别' },
    { kind: 'aesthetic', scene: 'video', text: '片头不要长 Logo 动画' },
  ]);
  const injected = agentCreed('reviewer', 'video', rules);
  return (
    normalizeRule({ kind: 'danger', text: 'x' }) === null &&
    rules.length === 2 &&
    rulesForScene(rules, 'code').length === 1 &&
    injected.includes('蓝色只用于主行动按钮') &&
    injected.length < 4000 &&
    parseRulesJson('{oops').length === 0 &&
    parseRulesJson(toRulesJson(rules)).length === 2
  );
});

check('第五层：终检 pending 不谎报，异常项逐条可追', () => {
  const good = {
    status: 'accepted',
    artifact: '正文',
    reviewOrigin: 'model',
    reviewChecklist: { total: 12, failed: [], passed: 12, complete: true, source: 'model' },
  };
  const ready = finalCheck({ tasks: [{ ...good }], summary: { goal: '写一篇选题文章' } });
  const pending = finalCheck({
    tasks: [{ ...good, reviewChecklist: { ...good.reviewChecklist, complete: false } }],
    summary: { goal: '写一篇选题文章' },
  });
  return (
    ready.status === 'ready' &&
    pending.status === 'pending' &&
    pending.failed.includes('checklist-passed') &&
    pending.items.every((x) => typeof x.id === 'string' && typeof x.reason === 'string')
  );
});

check('接线：编排器注入工作空间与规则源，终检随总结落盘', () => {
  const orch = read('electron/manager/orchestrator.mjs');
  return (
    orch.includes('import { finalCheck } from "../creed/final-check.mjs"') &&
    orch.includes('summary.delivery = finalCheck(') &&
    orch.includes('deps.workspace.quarantine(') &&
    orch.includes('ruleSource: loadRules') === false &&
    orch.includes('typeof deps.ruleSource === "function"')
  );
});

check('接线：总结器写终检段与唯一可用件，evidence 只记归因', () => {
  const s = read('electron/manager/summarizer.mjs');
  return (
    s.includes('workspace && typeof workspace.commit === "function"') &&
    s.includes('## 终检') &&
    s.includes('delivery: delivery') &&
    s.includes('workspaceResult')
  );
});

check('接线：wire 注册 manager:creed，preload / UI 暴露终检状态', () => {
  const wire = read('electron/manager/wire.mjs');
  const preload = read('electron/preload.cjs');
  const ui = read('app.js');
  return (
    wire.includes('register("manager:creed"') &&
    wire.includes('createWorkspaceStore') &&
    wire.includes('ruleSource: loadRules') &&
    wire.includes('manager:delivery-pending') &&
    preload.includes('managerCreed:') &&
    ui.includes('终检待确认') &&
    ui.includes("delivery.status !== 'ready'")
  );
});

check(
  'C3 回写模块与类型声明齐备',
  () =>
    relExists('electron/creed/rule-writer.mjs') && relExists('electron/creed/rule-writer.d.mts'),
);

check('C3 驳回理由先脱敏再按五层归类，转成既有两类规则', () => {
  const clean = sanitizeReason(
    '[人工否决·user] 交稿前没自检 sk-abcdefghijklmnop https://example.com/key',
  );
  const rule = rejectionToRule({ reason: clean, title: '写一篇选题文章', origin: 'human' });
  return (
    !clean.includes('sk-abcdefghijklmnop') &&
    !clean.includes('https://') &&
    rule?.layer === 'checklist' &&
    rule?.kind === 'style-guide' &&
    rule?.text.includes('[第2层·自检清单]') &&
    rule?.text.includes('判定能发') &&
    rule?.source === 'reject:human' &&
    LAYERS.every((l) => rejectionToRule({ reason: l.label + '没做到' }) !== null)
  );
});

check('C3 稳定去重、上限 12 条，回写规则下次注入带上', () => {
  const first = recordRejection({ reason: '命名不统一旧稿混放' }, []);
  const again = recordRejection({ reason: '命名不统一旧稿混放' }, first.rules);
  let rules = first.rules;
  for (let i = 0; i < 20; i++)
    rules = recordRejection({ reason: `第${i}批低级错误终检没看` }, rules).rules;
  return (
    first.added === true &&
    again.added === false &&
    again.rules.length === 1 &&
    rules.length <= 12 &&
    parseRulesJson(toRulesJson(rules)).length === rules.length &&
    rules.every((r) => agentCreed('reviewer', r.scene, [r]).includes(r.text.slice(0, 60)))
  );
});

check('接线：编排器发回写回调，wire 统一落盘并推 UI', () => {
  const orch = read('electron/manager/orchestrator.mjs');
  const wire = read('electron/manager/wire.mjs');
  return (
    orch.includes('typeof deps.ruleSink === "function"') &&
    orch.includes('audit("creed:rule-recorded"') &&
    orch.includes('audit("creed:rule-failed"') &&
    wire.includes('function persistRules(') &&
    wire.includes('recordRejection(input, loadRules())') &&
    wire.includes('push("manager:rule-added"') &&
    wire.includes('ruleSink,')
  );
});

check('接线：面板可查看/编辑/删除规则，预加载透传', () => {
  const wire = read('electron/manager/wire.mjs');
  const ui = read('app.js');
  const css = read('app.css');
  const preload = read('electron/preload.cjs');
  return (
    wire.includes('action === "save"') &&
    wire.includes('action === "remove"') &&
    wire.includes('layers: LAYERS.map') &&
    ui.includes("managerCreed({ action: 'view' })") &&
    ui.includes("managerCreed({ action: 'save', rules })") &&
    ui.includes('data-mgr-rule-text=') &&
    ui.includes('data-mgr-rule-remove=') &&
    css.includes('.mgr-rule-row') &&
    preload.includes('managerCreed:')
  );
});

check('C4 蒸馏模块与类型声明齐备', () =>
  ['distiller', 'rule-store'].every(
    (n) => relExists(`electron/creed/${n}.mjs`) && relExists(`electron/creed/${n}.d.mts`),
  ),
);

check('C4 会话与运行只蒸馏失败信号，脱敏且无信号不生成规则', () => {
  const chat = distillConversation({
    goal: '写一篇选题文章',
    turns: [
      { role: 'user', text: '不对，交稿前没自检' },
      {
        role: 'assistant',
        text: '重试失败：sk-abcdefghijklmnop https://example.com/key 报错',
      },
    ],
  });
  const quiet = distillConversation({
    turns: [
      { role: 'user', text: '写一篇选题文章' },
      { role: 'assistant', text: '已完成，结构完整' },
    ],
  });
  const run = distillRun({
    summary: {
      goal: '写一篇综述',
      tasks: [{ status: 'rejected', note: '配色审美不对，科技蓝光喧宾夺主' }],
      delivery: { status: 'pending', items: [{ ok: false, reason: '报告写入失败' }] },
    },
  });
  const done = distillRun({
    summary: {
      tasks: [{ status: 'accepted', note: '' }],
      delivery: { status: 'ready', items: [] },
    },
  });
  return (
    chat.rules.length > 0 &&
    chat.rules.every((r) => r.source === 'distill:chat') &&
    !JSON.stringify(chat.rules).includes('sk-abcdefghijklmnop') &&
    !JSON.stringify(chat.rules).includes('https://example.com') &&
    quiet.skipped === true &&
    run.rules.length >= 2 &&
    run.rules.every((r) => r.source === 'distill:run') &&
    done.skipped === true &&
    distill({ kind: '???' }).ok === false
  );
});

check('C4 共用规则存储：坏 JSON 降级、白名单去重上限 12', () => {
  const fs = memFs();
  const store = createRuleStore({ file: 'C:/tmp/creed/rules.json', fs });
  const empty = store.load();
  const saved = store.persist(
    Array.from({ length: 20 }, (_, i) => ({
      kind: 'style-guide',
      scene: 'general',
      text: '第' + i + '条自检没拦住',
    })),
  );
  return (
    empty.length === 0 &&
    saved.length === 12 &&
    parseRulesJson([...fs.files.values()][0]).length === 12 &&
    ![...fs.files.values()][0].includes('endpoint')
  );
});

check('接线：工作模式蒸馏入口贯通', () => {
  const wire = read('electron/aichat/wire.mjs');
  const preload = read('electron/preload.cjs');
  const ui = read('app.js');
  return (
    wire.includes('"aichat:distill"') &&
    wire.includes('distill({ kind: "chat"') &&
    wire.includes('createRuleStore') &&
    preload.includes('aiChatDistill:') &&
    ui.includes('aiDistillToggle') &&
    ui.includes('aiChatDistillCurrent')
  );
});

check('接线：项目群蒸馏入口贯通', () => {
  const wire = read('electron/manager/wire.mjs');
  const preload = read('electron/preload.cjs');
  const ui = read('app.js');
  return (
    wire.includes('"manager:distill"') &&
    wire.includes('distill({ kind: "run"') &&
    wire.includes('createRuleStore') &&
    preload.includes('managerDistill:') &&
    ui.includes('mgrRuleDistill') &&
    ui.includes('managerDistill({})')
  );
});

check('主进程行数不越棘轮（C2/C3/C4 零主进程接线）', () => {
  const main = read('electron/main.mjs').split('\n').length;
  const budget = read('scripts/main-line-budget.mjs');
  const limit = Number(budget.match(/MAIN_LINE_LIMIT\s*=\s*(\d+)/)?.[1] || 0);
  return main <= limit && !read('electron/main.mjs').includes('workspace-store');
});

check('npm 脚本 creed:hardgate:check 已登记并并入全量门禁', () => {
  const pkg = JSON.parse(read('package.json'));
  const verify = read('scripts/verify-all.mjs');
  return (
    pkg.scripts?.['creed:hardgate:check'] === 'node scripts/check-creed-hardgate.mjs' &&
    verify.includes('creed:hardgate:check')
  );
});

const total = pass + failures.length;
console.log(
  `\n[creed-hardgate] ${pass}/${total} 通过${failures.length ? ` · 失败：${failures.join('、')}` : ' · ALL_GREEN'}\n`,
);
if (failures.length) process.exit(1);
