/**
 * V4 门禁：Task 数据模型契约（拍板方案 C）。
 *
 * 核心不变量：
 *   - 会话即任务载体：convs 只加法新增 kind（默认 chat），不新建第 4 套任务存储；
 *   - TaskStep 落在 conv-store 同一 db 的 task_steps 表，步骤字段只存归因摘要；
 *   - 权限不落库（运行时走 cli/gate），绝对路径与敏感串 fail-closed；
 *   - main.mjs 零接线（行数棘轮不动），IPC 只补在现有 aichat wire + preload；
 *   - 渲染层新增调用全部带 typeof 守卫（new Function 沙箱单测会抠出 handleAiChatEvent）。
 *
 * 纯静态，零 Electron / 零网络。
 */
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConversationStore } from '../electron/aichat/conv-store.mjs';
import { MAIN_LINE_LIMIT } from './main-line-budget.mjs';
import { openDatabase } from '../electron/roundtable/sqlite.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');

const failures = [];
let total = 0;
function check(name, fn) {
  total += 1;
  try {
    if (fn() === false) throw new Error('断言为 false');
  } catch (err) {
    failures.push(`${name} → ${err.message}`);
  }
}

const store = read('electron/aichat/conv-store.mjs');
const wire = read('electron/aichat/wire.mjs');
const preload = read('electron/preload.cjs');
const app = read('app.js');
const main = read('electron/main.mjs');

// ---- 1. 不建第四套存储 ------------------------------------------------------
check('不新建 electron/task 域模块', () => {
  if (existsSync(new URL('../electron/task/', import.meta.url))) throw new Error('存在 electron/task/ 目录');
  if (/setupTask\s*\(/.test(main)) throw new Error('main.mjs 出现任务域接线');
  return true;
});
check('不新建 tasks 主表（只有 task_steps 步骤表）', () => {
  if (/CREATE TABLE (?:IF NOT EXISTS )?tasks\s*\(/i.test(store)) throw new Error('出现 CREATE TABLE tasks');
  if (!/CREATE TABLE IF NOT EXISTS task_steps \(/i.test(store)) throw new Error('缺 task_steps 表');
  return true;
});
check('main.mjs 行数仍在棘轮上限内', () => {
  const lines = main.split('\n').length - (main.endsWith('\n') ? 1 : 0);
  if (lines >= MAIN_LINE_LIMIT) throw new Error(`main.mjs ${lines} 行已超限（上限 ${MAIN_LINE_LIMIT}）`);
  return true;
});

// ---- 2. 加法式迁移 ----------------------------------------------------------
check('kind 列走幂等 ADD COLUMN 且默认 chat', () => {
  if (!/PRAGMA table_info\(convs\)/.test(store)) throw new Error('缺幂等判断');
  if (!/ALTER TABLE convs ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'/.test(store))
    throw new Error('kind 列非默认 chat 的加法迁移');
  return true;
});
check('旧数据不被迁移改写（迁移段无 DELETE/UPDATE kind）', () => {
  const a = store.indexOf('PRAGMA table_info(convs)');
  const b = store.indexOf('txMigrateGroups();');
  if (a < 0 || b < a) throw new Error('未找到迁移段');
  const block = store.slice(a, b);
  if (/UPDATE convs SET kind\s*=/.test(block)) throw new Error('迁移期改写了旧行 kind');
  if (/DELETE FROM convs/.test(block)) throw new Error('出现删旧行');
  return true;
});
check('list/get 都返回 kind', () => {
  if ((store.match(/kind: KIND_SET\.has\(/g) || []).length < 2) throw new Error('list/get 未都返回 kind');
  return true;
});

// ---- 3. 步骤字段与隐私纪律 --------------------------------------------------
check('步骤枚举固定（type 四值 / status 五值）', () => {
  if (!/export const STEP_TYPES = \["plan", "action", "observe", "artifact"\]/.test(store))
    throw new Error('STEP_TYPES 不符');
  if (!/export const STEP_STATUSES = \["pending", "running", "done", "fail", "skipped"\]/.test(store))
    throw new Error('STEP_STATUSES 不符');
  if (!/STEP_STATUS_SET\.has\(String\(patch\.status\)\)/.test(store))
    throw new Error('updateStep 未校验状态枚举');
  return true;
});
check('权限不落库（schema 无 permissions/level/token 字段）', () => {
  const at = store.indexOf('CREATE TABLE IF NOT EXISTS task_steps');
  const block = store.slice(at, at + 520);
  for (const bad of ['permission', 'credential', 'apiKey', 'token', 'cookie', 'endpoint']) {
    if (new RegExp(bad, 'i').test(block)) throw new Error('schema 含 ' + bad);
  }
  return true;
});
check('步骤字段过敏感筛查且拒绝绝对路径', () => {
  if (!/function cleanStepField\(/.test(store)) throw new Error('缺步骤字段清洗');
  if (!store.includes('[A-Za-z]:[\\\\/]')) throw new Error('未拒绝绝对路径');
  if ((store.match(/screenTurnText\(/g) || []).length < 4) throw new Error('未复用敏感串筛查');
  return true;
});
check('saveSteps 同一事务替换 + 顺带标 task', () => {
  const at = store.indexOf('function saveSteps(');
  const block = store.slice(at, at + 1400);
  if (!/tx\(\(\) =>/.test(block)) throw new Error('saveSteps 未走事务');
  if (!/DELETE FROM task_steps/.test(block)) throw new Error('未替换旧步骤');
  if (!/UPDATE convs SET kind='task'/.test(block)) throw new Error('未自动标记任务');
  return true;
});
check('listSteps 深拷贝返回', () => {
  const at = store.indexOf('function listSteps(');
  const block = store.slice(at, at + 900);
  if (!/\.map\(\(r\) => \(\{/.test(block)) throw new Error('直接返回了 db row');
  if (!/description: String\(r\.description/.test(block)) throw new Error('未逐字段复制');
  return true;
});
check('updateStep 只允许 status/output/error', () => {
  const at = store.indexOf('function updateStep(');
  const block = store.slice(at, at + 1900);
  if (/patch\.description|patch\.type|patch\.seq|patch\.id/.test(block))
    throw new Error('允许改了白名单外字段');
  if (!/convStatus = rest\.some/.test(block)) throw new Error('末步终态未推进 conv.status');
  return true;
});
check('conv-store 导出全部 V4 API', () => {
  for (const fn of ['setKind', 'createTask', 'saveSteps', 'listSteps', 'updateStep']) {
    if (!new RegExp('\\b' + fn + ',\\n', 'm').test(store)) throw new Error('未导出 ' + fn);
  }
  return true;
});

// ---- 4. 接线：wire + preload，零 main --------------------------------------
check('wire 注册三个 task handler 且都走 uiHandler', () => {
  for (const name of ['task:steps-save', 'task:steps-list', 'task:step-update']) {
    const at = wire.indexOf(`"${name}"`);
    if (at < 0) throw new Error('缺 handler ' + name);
    if (!/uiHandler\(/.test(wire.slice(at, at + 120))) throw new Error(name + ' 未走 uiHandler');
  }
  if (!/assertTrustedSender\(event\)\.ok/.test(wire)) throw new Error('uiHandler 未做来源校验');
  return true;
});
check('preload 暴露三个方法且指向对应 IPC', () => {
  const pairs = [
    ['aiTaskStepsSave', 'task:steps-save'],
    ['aiTaskStepsList', 'task:steps-list'],
    ['aiTaskStepUpdate', 'task:step-update'],
  ];
  for (const [method, channel] of pairs) {
    if (!new RegExp(method + ':.*' + channel).test(preload)) throw new Error(method + ' 映射错误');
  }
  return true;
});

// ---- 5. 渲染层：三处调用都要过沙箱守卫 -------------------------------------
check('plan 落库调用带 typeof 守卫', () => {
  const at = app.indexOf("aiTaskStepsSave(");
  if (at < 0) throw new Error('plan 未落库');
  const block = app.slice(at - 260, at + 60);
  if (!/typeof window !== 'undefined'/.test(block)) throw new Error('缺沙箱守卫');
  if (!/\.catch\(\(\) => \{\}\)/.test(app.slice(at, at + 420))) throw new Error('IPC 失败未静默');
  return true;
});
check('plan-progress 与 done 收尾调用带 typeof 守卫', () => {
  const p = app.indexOf("aiTaskStepUpdate(");
  if (p < 0) throw new Error('进度未推进');
  if (!/typeof window !== 'undefined'/.test(app.slice(p - 260, p + 40))) throw new Error('进度缺守卫');
  const d = app.indexOf("aiTaskStepsList(");
  if (d < 0) throw new Error('done 未收尾');
  if (!/typeof window !== 'undefined'/.test(app.slice(d - 320, d + 40))) throw new Error('done 缺守卫');
  return true;
});

// ---- 6. 真实 store 行为（静态文本锁不住迁移与持久化）-----------------------
const tmp = mkdtempSync(join(tmpdir(), 'task-model-'));

const legacyFile = join(tmp, 'legacy.db');
const legacyDb = openDatabase(legacyFile);
legacyDb.exec(
  'CREATE TABLE convs (id TEXT PRIMARY KEY, title TEXT, createdAt INTEGER, updatedAt INTEGER, workEnabled INTEGER, turnCount INTEGER)',
);
legacyDb.prepare('INSERT INTO convs VALUES (?,?,?,?,?,?)').run('legacy', '旧会话', 1, 1, 0, 2);
legacyDb.close();
const migrated = createConversationStore({ file: legacyFile });
check('行为：旧库加法迁移后 kind=chat 且旧值不变', () => {
  const c = migrated.get('legacy');
  if (!c) throw new Error('旧会话丢失');
  if (c.kind !== 'chat') throw new Error('kind 不是 chat');
  if (c.title !== '旧会话') throw new Error('旧 title 被改写');
  const listed = migrated.list().find((x) => x.id === 'legacy');
  if (!listed || listed.kind !== 'chat') throw new Error('list 未返回 kind');
});
migrated.close();

const liveFile = join(tmp, 'live.db');
const s1 = createConversationStore({ file: liveFile });
check('行为：createTask + saveSteps + listSteps 全链路', () => {
  if (!s1.createTask({ id: 't1', title: '生成报告', prompt: '总结这三页' }).ok)
    throw new Error('createTask 失败');
  if (!s1.saveSteps('t1', [
      { type: 'plan', description: '读取页面' },
      { type: 'action', description: '生成报告', input: 'C:/secret/path/x' },
    ]).ok) throw new Error('saveSteps 失败');
  const steps = s1.listSteps('t1');
  if (steps.length !== 2) throw new Error('步骤数不符');
  if (steps[0].type !== 'plan' || steps[1].status !== 'pending') throw new Error('步骤字段不符');
});
check('行为：绝对路径与敏感串被拒绝，不半存半遮', () => {
  if (s1.listSteps('t1')[1].input !== '') throw new Error('绝对路径未清空');
  if (s1.saveSteps('t1', [{ description: 'api_key=abcdefghijklmnop' }]).ok !== false)
    throw new Error('敏感串未被拒');
});
check('行为：末步终态推进 conv.status=done', () => {
  s1.updateStep('t1', 0, { status: 'done' });
  const r = s1.updateStep('t1', 1, { status: 'done' });
  if (r.convStatus !== 'done') throw new Error('未推进 conv.status');
  const c = s1.get('t1');
  if (c.kind !== 'task' || c.status !== 'done') throw new Error('任务状态不符');
});
s1.close();

const s2 = createConversationStore({ file: liveFile });
check('行为：重建 store 后步骤与状态不丢', () => {
  const steps = s2.listSteps('t1');
  if (steps.length !== 2 || steps[0].status !== 'done') throw new Error('重启后步骤丢失');
  if (s2.get('t1').status !== 'done') throw new Error('重启后状态丢失');
});
s2.close();

// ---- 汇总 -------------------------------------------------------------------
if (failures.length) {
  console.error(`[task-model] ${total - failures.length}/${total} 通过`);
  for (const f of failures) console.error('  FAIL  ' + f);
  process.exit(1);
}
console.log(`[task-model] ${total}/${total} 通过`);
