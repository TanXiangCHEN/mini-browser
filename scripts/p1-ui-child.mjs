/**
 * P1 UI 回读 · Electron 子进程
 *
 * 加载真实渲染层，用最小 IPC stub 注入技能 / 专家 / 项目数据，回读真实 DOM。
 * 同时把前端 app.js 的 SLASH_COMMANDS 常量与后端纯模块对照，防两处漂移。
 * 这是 DOM 回读，不是真人点击或模型链路验证。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.P1_ROOT;
const UD = process.env.P1_UD;
const log = (m) => console.log('[p1-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), checks: {}, events: [] };

const deny = { ok: false, error: 'untrusted sender' };
const assertTrustedSender = (event) => {
  const url = String(event?.senderFrame?.url || '');
  return url.startsWith('file://') && url.endsWith('index.html') ? { ok: true } : deny;
};
const registerUiHandler = (name, fn) => {
  ipcMain.handle(name, (event, ...args) =>
    assertTrustedSender(event).ok ? fn(event, ...args) : deny,
  );
};

const SKILLS = [
  { id: 'alpha', name: '演示技能', description: '只读说明', source: 'local', enabled: true },
  { id: 'beta', name: '停用技能', description: '已停用', source: 'local', enabled: false },
];
const PERSONAS = [
  { id: 'reviewer', name: '审稿人', description: '严格验收', scope: 'code', hash: 'abc1234567', active: true },
  { id: 'writer', name: '写手', description: '通俗表达', scope: 'writing', hash: 'def9876543', active: false },
];
const PROJECT = {
  workspace: 'demo-project', rules: 2, skills: ['项目技能A'], commands: ['/项目检查'],
  memory: true, assets: 5, rejected: ['SENSITIVE'], error: null, chars: 120,
};

async function main() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    show: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });

  for (const name of [
    'aichat:config-get', 'aichat:state', 'aichat:usage-summary', 'aichat:list',
    'cli:state', 'memory:list', 'skills:list', 'aichat:conv-list',
  ]) {
    registerUiHandler(name, () => ({ ok: true, connections: [], conversations: [], items: [] }));
  }
  registerUiHandler('aichat:local-skill-list', () => ({
    skills: SKILLS, rejected: [], state: { error: null, disabled: ['beta'] },
  }));
  registerUiHandler('aichat:local-skill-read', () => ({
    ok: true, id: 'alpha', name: '演示技能', description: '只读说明', body: '一段提示词',
  }));
  registerUiHandler('aichat:local-skill-create', () => ({ ok: true, id: 'new-skill' }));
  registerUiHandler('aichat:local-skill-update', () => ({ ok: true }));
  registerUiHandler('aichat:local-skill-remove', () => ({ ok: true }));
  registerUiHandler('aichat:local-skill-set', () => ({ ok: true }));
  registerUiHandler('aichat:persona-list', () => ({
    personas: PERSONAS, activeId: 'reviewer', personaHash: 'abc1234567', error: null,
  }));
  registerUiHandler('aichat:persona-set', () => ({ ok: true, activeId: 'reviewer' }));
  registerUiHandler('aichat:context-state', () => ({
    personaId: 'reviewer', personaHash: 'abc1234567', skillsEnabled: 1, projectRules: 2,
  }));
  registerUiHandler('aichat:project-context', () => PROJECT);

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(5000),
  ]);
  await sleep(600);

  const opened = await win.webContents.executeJavaScript(
    "(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()",
  );
  evidence.checks.panelOpened = opened === true;
  log('AI 面板打开：' + opened);
  await sleep(300);

  const readJS = (js) => win.webContents.executeJavaScript(js);

  // ---- P1-A1：技能面板打开 + 列表 ----
  await readJS("(() => { document.querySelector('#aiSkillToggle')?.click(); return true; })()");
  await sleep(500);
  const skill = await readJS(`(() => {
    const box = document.querySelector('#aiSkillPanel');
    if (!box) return { found: false };
    return {
      found: true, opened: !box.hidden,
      rows: box.querySelectorAll('.ai-ext-item').length,
      text: box.textContent || '',
      toggles: [...box.querySelectorAll('[data-skill-toggle]')].length,
    };
  })()`);
  evidence.checks.skill = skill;
  evidence.checks.skillTogglePass = skill.found && skill.opened === true;
  evidence.checks.skillListPass =
    skill.found && skill.rows === 2 && skill.toggles === 2 &&
    skill.text.includes('演示技能') && skill.text.includes('不可调用');
  log('技能面板：' + JSON.stringify(skill));

  // ---- P1-A2：专家面板 ----
  await readJS("(() => { document.querySelector('#aiPersonaToggle')?.click(); return true; })()");
  await sleep(500);
  const persona = await readJS(`(() => {
    const box = document.querySelector('#aiPersonaPanel');
    if (!box) return { found: false };
    return {
      found: true, opened: !box.hidden,
      rows: box.querySelectorAll('[data-persona]').length,
      active: box.querySelectorAll('.ai-persona-item.on').length,
      text: box.textContent || '',
    };
  })()`);
  evidence.checks.persona = persona;
  evidence.checks.personaTogglePass = persona.found && persona.opened === true;
  evidence.checks.personaListPass =
    persona.found && persona.rows >= 2 && persona.active === 1 &&
    persona.text.includes('审稿人') && persona.text.includes('abc12345');
  log('专家面板：' + JSON.stringify(persona));

  // ---- 互斥：打开专家面板时技能面板自动关闭 ----
  const mutual = await readJS(`(() => {
    const skill = document.querySelector('#aiSkillPanel');
    const persona = document.querySelector('#aiPersonaToggle');
    if (!skill || !persona) return { found: false };
    // 当前专家面板已打开，回读技能面板应为关闭
    return { found: true, skillClosed: skill.hidden, personaOpen: !document.querySelector('#aiPersonaPanel').hidden };
  })()`);
  evidence.checks.mutual = mutual;
  evidence.checks.mutualExclusionPass = mutual.found && mutual.skillClosed === true && mutual.personaOpen === true;
  log('浮层互斥：' + JSON.stringify(mutual));

  // ---- P1：context 事件 → 上下文摘要行 ----
  win.webContents.send('omnibox:aichat-event', {
    type: 'context', personaId: 'reviewer', personaHash: 'abc1234567',
    skillsEnabled: 1, projectRules: 2,
  });
  await sleep(250);
  const ctxLine = await readJS(`(() => {
    const el = document.querySelector('#aiContextLine');
    return { found: !!el, hidden: el ? el.hidden : null, text: el ? el.textContent : '' };
  })()`);
  evidence.checks.contextLine = ctxLine;
  evidence.checks.contextLinePass =
    ctxLine.found && ctxLine.hidden === false &&
    ctxLine.text.includes('abc12345') && ctxLine.text.includes('技能 1') && ctxLine.text.includes('项目规则 2');
  log('上下文行：' + JSON.stringify(ctxLine));

  // ---- P1-A2：斜杠命令填入输入框（妙招广场）----
  await readJS("(() => { document.querySelector('#aiPaletteToggle')?.click(); return true; })()");
  await sleep(250);
  const slash = await readJS(`(() => {
    const box = document.querySelector('#aiPalette');
    const btn = box && box.querySelector('[data-slash="/总结本页"]');
    if (!btn) return { found: false };
    btn.click();
    const input = document.querySelector('#aiChatInput');
    return { found: true, value: input ? input.value : '' };
  })()`);
  evidence.checks.slash = slash;
  evidence.checks.slashFillPass = slash.found && slash.value === '/总结本页';
  log('斜杠填入：' + JSON.stringify(slash));

  // ---- P1-B：项目上下文区块（技能面板内）----
  await readJS("(() => { document.querySelector('#aiSkillToggle')?.click(); return true; })()");
  await sleep(500);
  const project = await readJS(`(() => {
    const el = document.querySelector('#aiProjectContextBlock');
    return { found: !!el, text: el ? el.textContent : '' };
  })()`);
  evidence.checks.project = project;
  evidence.checks.projectContextPass =
    project.found && project.text.includes('项目规则 2') &&
    project.text.includes('项目技能 1') && project.text.includes('demo-project');
  log('项目上下文：' + JSON.stringify(project));

  // ---- 前端 / 后端斜杠命令表一致性（防漂移）----
  const { slashCatalog } = await import(pathToFileURL(path.join(ROOT, 'electron', 'aichat', 'slash-commands.mjs')).href);
  const backend = slashCatalog().map((c) => c.name).join(',');
  const frontend = await readJS(
    "(typeof SLASH_COMMANDS !== 'undefined' ? SLASH_COMMANDS.map(c => c.name).join(',') : '')",
  );
  evidence.checks.slashTables = { backend, frontend };
  evidence.checks.slashTableSyncPass = frontend === backend && backend.includes('/调研');
  log('斜杠表一致性：' + JSON.stringify(evidence.checks.slashTables));

  const shot = await win.webContents.capturePage().catch(() => null);
  if (shot) fs.writeFileSync(path.join(UD, 'p1-ui-shot.png'), shot.toPNG());

  const keys = [
    'panelOpened', 'skillTogglePass', 'skillListPass', 'personaTogglePass',
    'personaListPass', 'contextLinePass', 'slashFillPass', 'mutualExclusionPass',
    'projectContextPass', 'slashTableSyncPass',
  ];
  const allPass = keys.every((k) => evidence.checks[k] === true);
  evidence.allPass = allPass;
  fs.writeFileSync(path.join(UD, 'p1-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('验收：' + (allPass ? 'ALL PASS' : 'FAIL ' + JSON.stringify(evidence.checks)));
  app.exit(allPass ? 0 : 1);
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[p1-ui] ' + (e?.stack || e));
  app.exit(1);
}));
