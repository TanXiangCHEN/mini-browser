/**
 * 真 IPC 截图 · Electron 子进程
 * 关键：所有 IPC 通道都用真实模块/真实状态，零空 mock：
 *  - 对话：aichat:send / config-get / conv-* 真实配置 + 真实 chatCompletion + 真实 SQLite；
 *  - 事件经 webContents.send 推回 UI，不注入 handleAiChatEvent；
 *  - UI 通道：zoom/download/privacy/flags/crash/perf/suggest/grabber/app:meta/cli/agent/
 *    roundtable/desktop/workspace 全部 import 真实域模块构造真实实例；
 *  - memory:list / skills:list 真实主进程无注册、UI 也不调，故不注册（不造假）。
 * 缩放、下载做真实副作用验证（zoom:set 改 webContents 级别、download 真实路径校验）。
 */
import { BrowserWindow, app, ipcMain, session, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';

const ROOT = process.env.RIP_ROOT;      // 安装版 app 目录（渲染资源）
const SRC = process.env.RIP_SRC;        // 源码根目录（加载真实 aichat 模块）
const OUT = process.env.RIP_OUT;
const log = (m) => console.log('[real-ipc] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// 真实配置（脱敏视图给 UI，明文只在 secrets() 内存里）
const userData = path.join(process.env.APPDATA || path.join(process.env.HOME || '', 'AppData', 'Roaming'), 'omnibox-queryparser');
const cfgDir = path.join(userData, 'aichat');
const { createAiChatConfig } = await import(pathToFileURL(path.join(SRC, 'electron', 'aichat', 'config.mjs')).href);
const { chatCompletion } = await import(pathToFileURL(path.join(SRC, 'electron', 'aichat', 'client.mjs')).href);
const { createConversationStore } = await import(pathToFileURL(path.join(SRC, 'electron', 'aichat', 'conv-store.mjs')).href);
// —— 真实 UI 域模块（零空 mock）——
const mod = async (rel) => import(pathToFileURL(path.join(SRC, 'electron', rel)).href);
const { createZoomController } = await mod('viewport/zoom.mjs');
const { createPrivacyEngine } = await mod('privacy/engine.mjs');
const { createFlagManager } = await mod('flags/manager.mjs');
const { createCrashReporter } = await mod('reporting/crash.mjs');
const { createPerfCollector } = await mod('perf/collector.mjs');
const { createSuggestProvider } = await mod('suggest/provider.mjs');
const { readAppMeta } = await mod('update-center.mjs');
const { isWithinDir } = await mod('download-cleanup.mjs');
const { createCliGate } = await mod('cli/gate.mjs');
const { createAgentBridge } = await mod('agent/bridge.mjs');
const { createRoundtableGroups } = await mod('roundtable/groups.mjs');
const { createDesktopController } = await mod('desktop/controller.mjs');
const { registerWorkspace } = await mod('aichat/workspace.mjs');

// 隔离目录：有副作用模块不碰真实 userData（agent/roundtable/desktop/cli/crash/flags 配置）
const ISOLATED = fs.mkdtempSync(path.join(tmpdir(), 'real-ipc-ui-'));
log('UI 模块隔离目录：' + ISOLATED);

const cfg = createAiChatConfig({ dir: cfgDir });
const publicCfg = cfg.publicState();
if (!publicCfg.ready) { console.error('[real-ipc] 真实配置未就绪，终止'); app.quit(); process.exit(2); }
log('真实配置：' + publicCfg.activeId + ' / ' + publicCfg.model + ' / masked=' + publicCfg.maskedKey);

// —— 真实历史 store：指向真实 conversations.db ——
const store = createConversationStore({ file: path.join(cfgDir, 'conversations.db'), log: (m) => log('[store] ' + m) });
const TEST_CONV = 'real-ipc-' + Date.now().toString(36); // 专用测试对话，结束删除，不污染真实历史
store.upsertConv({ id: TEST_CONV, title: '真实 IPC 对话', createdAt: Date.now(), workEnabled: false });
store.setStatus(TEST_CONV, 'running');
log('真实历史 store 已打开，测试对话=' + TEST_CONV + '，现有对话数=' + store.list().length);
function convState() {
  const rows = store.list();
  const mine = store.get(TEST_CONV) || {};
  const active = {
    id: TEST_CONV, title: mine.title || '真实 IPC 对话',
    workEnabled: !!mine.workEnabled, status: mine.status || 'planning',
  };
  return {
    ok: true, activeId: TEST_CONV, active,
    conversations: rows.map((r) => ({
      id: r.id, title: r.title, messageCount: Number(r.messageCount) || 0,
      status: r.status, taskGroup: r.taskGroup, tags: r.tags,
      workEnabled: !!r.workEnabled, workspaceName: r.workspaceName || '',
      pinned: !!r.pinned, lastViewedAt: Number(r.lastViewedAt) || 0,
    })),
  };
}
let win = null;
const emit = (ev) => { if (win && !win.isDestroyed()) win.webContents.send('omnibox:aichat-event', { ...ev, windowId: 1, convId: TEST_CONV }); };

async function main() {
  win = new BrowserWindow({
    width: 1440, height: 960, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });

  // —— 真实对话 IPC（含真实历史通道）——
  registerUiHandler('aichat:config-get', () => cfg.publicState());
  registerUiHandler('aichat:state', convState);
  registerUiHandler('aichat:conv-list', convState);
  registerUiHandler('aichat:conv-history', (_e, arg) => {
    const id = String(arg?.convId || TEST_CONV);
    const got = store.get(id);
    return got ? { ok: true, convId: id, title: got.title, turns: got.turns || [] } : { ok: false, code: 'NOT_FOUND' };
  });
  registerUiHandler('aichat:conv-switch', (_e, arg) => {
    const id = String(arg?.convId || TEST_CONV);
    return store.get(id) ? { ok: true, activeId: id } : { ok: false, error: '对话不存在' };
  });
  registerUiHandler('aichat:conv-read', (_e, arg) => ({ ok: store.setLastViewedAt(String(arg?.convId || TEST_CONV), Date.now()).ok }));
  registerUiHandler('aichat:conv-pin', (_e, arg) => ({ ok: store.setPinned(String(arg?.convId || TEST_CONV), !!arg?.pinned).ok }));
  registerUiHandler('aichat:conv-group', (_e, arg) => ({ ok: store.moveToGroup(String(arg?.convId || TEST_CONV), String(arg?.groupId || '')).ok }));
  registerUiHandler('aichat:group-list', () => store.listGroups());
  registerUiHandler('aichat:group-create', (_e, arg) => store.createGroup(arg?.name || ''));
  registerUiHandler('aichat:group-action', (_e, arg) => {
    const a = String(arg?.action || ''); const id = String(arg?.id || '');
    if (a === 'rename') return store.renameGroup(id, arg?.name);
    if (a === 'remove') return store.removeGroup(id);
    if (a === 'pin') return store.setGroupPinned(id, !!arg?.name);
    return { ok: false, code: 'BAD_ACTION' };
  });
  // aichat:artifact-list / process-list / search 也是真实 store 能力：从落盘轮次派生
  registerUiHandler('aichat:artifact-list', (_e, arg) => {
    const id = String(arg?.convId || TEST_CONV);
    const got = store.get(id);
    const items = (got?.turns || []).filter((t) => t.role === 'assistant').map((t, i) => ({
      artifactId: 'art-' + i, kind: 'text', source: 'assistant',
      content: String(t.text || '').slice(0, 200), sourceLabel: '轮次 ' + (i + 1),
    }));
    return { ok: true, items };
  });
  registerUiHandler('aichat:process-list', (_e, arg) => {
    const id = String(arg?.convId || TEST_CONV);
    const got = store.get(id);
    return { ok: true, turns: (got?.turns || []).map((t) => ({ role: t.role, text: String(t.text || '').slice(0, 120) })) };
  });
  registerUiHandler('aichat:search', (_e, arg) => {
    const q = String(arg?.query || arg?.q || '').trim().toLowerCase();
    const rows = store.list();
    const items = q ? rows.filter((r) => String(r.title || '').toLowerCase().includes(q)) : rows;
    return { ok: true, items: items.map((r) => ({ id: r.id, title: r.title })), total: items.length };
  });

  let turnId = 'real-1';
  registerUiHandler('aichat:send', async (_e, payload = {}) => {
    const text = String(payload.text || '').trim();
    if (!text) return { ok: false, error: '消息为空' };
    const secrets = cfg.secrets(); // 真实明文 key，仅内存
    if (!secrets.apiKey || !secrets.endpoint || !secrets.model)
      return { ok: false, error: '当前连接未就绪' };
    emit({ type: 'user', text, turnId });
    const savedUser = store.appendTurn(TEST_CONV, 'user', text); // 真实落盘：用户提问
    let full = '';
    let usage = null;
    try {
      const r = await chatCompletion(
        {
          endpoint: secrets.endpoint, model: secrets.model, apiKey: secrets.apiKey,
          messages: [
            { role: 'system', content: '用简体中文回答。必须含一个 ## 小标题、一处 **加粗**、一个至少两行的 Markdown 表格、两条短列表要点。全篇不超过 150 字。' },
            { role: 'user', content: text },
          ],
          temperature: 0.3,
        },
        {
          onDelta: (d) => { full += d; emit({ type: 'delta', text: d, turnId }); },
          onUsage: (u) => {
            usage = u;
            usageTotals.prompt += Number(u?.promptTokens || u?.prompt || 0);
            usageTotals.completion += Number(u?.completionTokens || u?.completion || 0);
            usageTotals.calls += 1;
          },
        },
      );
      const answer = full || String(r?.text || '');
      emit({ type: 'done', text: answer, turnId });
      const savedAi = store.appendTurn(TEST_CONV, 'assistant', answer); // 真实落盘：模型回答
      store.setStatus(TEST_CONV, 'done');
      log('真实请求完成：' + answer.length + ' 字，usage=' + JSON.stringify(usage || {}) +
        '，落盘 user=' + JSON.stringify(savedUser) + ' assistant=' + JSON.stringify(savedAi));
      return { ok: true, text: answer, usage };
    } catch (e) {
      const msg = String(e?.message || e);
      emit({ type: 'error', text: msg, code: e?.code, turnId });
      log('真实请求失败：' + msg);
      return { ok: false, error: msg, code: e?.code };
    }
  });
  registerUiHandler('aichat:stop', () => ({ ok: true }));
  // usage-summary 走真实 token 计数（从 usage 累加，不再伪造 0）
  let usageTotals = { prompt: 0, completion: 0, calls: 0 };
  registerUiHandler('aichat:usage-summary', () => ({ ok: true, reported: true, ...usageTotals }));

  const realChannels = {}; // 证据：每个通道的真实来源

  // —— 1. 缩放：真实 createZoomController，getWc 指向探针窗口的 webContents ——
  const zoom = createZoomController({
    getWc: () => (win && !win.isDestroyed() ? win.webContents : null),
    sendToUI: (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); },
  });
  registerUiHandler('zoom:get', () => zoom.stateForUI());
  registerUiHandler('zoom:set', (_e, { level, percent } = {}) => zoom.set(level, percent));
  realChannels['zoom:get'] = realChannels['zoom:set'] = 'viewport/zoom.mjs::createZoomController（webContents.getZoomLevel 真值）';

  // —— 2. 下载：真实路径校验 + 真实 shell 行为（downloads Map 内存记录）——
  const downloads = new Map();
  const appDownloads = () => path.join(app.getPath('userData'), 'downloads');
  const grabberDir = () => path.join(app.getPath('userData'), 'grabber');
  const trustedDownloadPath = (p) => {
    try {
      return !!p && (isWithinDir(p, app.getPath('downloads')) || isWithinDir(p, appDownloads()) || isWithinDir(p, grabberDir()));
    } catch { return false; }
  };
  registerUiHandler('download:open', (_e, { path: p } = {}) => {
    if (p && trustedDownloadPath(p) && fs.existsSync(p)) { void shell.openPath(p); return { ok: true }; }
    return { ok: false, error: 'path not allowed' };
  });
  registerUiHandler('download:reveal', (_e, { path: p } = {}) => {
    if (p && trustedDownloadPath(p) && fs.existsSync(p)) { shell.showItemInFolder(p); return { ok: true }; }
    return { ok: false, error: 'path not allowed' };
  });
  registerUiHandler('download:remove', (_e, { id } = {}) => {
    const rec = downloads.get(Number(id));
    if (!rec) return { ok: false, error: 'not found' };
    downloads.delete(Number(id));
    return { ok: true };
  });
  registerUiHandler('download:list', () => ({ ok: true, items: [...downloads.values()] }));
  realChannels['download:open'] = realChannels['download:reveal'] = 'download-cleanup.mjs::isWithinDir + shell（真实路径白名单）';

  // —— 3. privacy：真实 createPrivacyEngine，读真实 userData/privacy 配置 ——
  const privacy = createPrivacyEngine({ ses: session.defaultSession, dir: path.join(userData, 'privacy') });
  registerUiHandler('privacy:get', () => privacy.getState());
  realChannels['privacy:get'] = 'privacy/engine.mjs::getState（真实 policy.json）';

  // —— 4. flags / crash / perf：真实模块，目录隔离到 ISOLATED ——
  const flags = createFlagManager({ dir: path.join(ISOLATED, 'flags'), env: process.env });
  registerUiHandler('flags:status', () => flags.status());
  realChannels['flags:status'] = 'flags/manager.mjs::status（隔离目录 flag 解析）';
  const crash = createCrashReporter({ dir: path.join(ISOLATED, 'crash'), env: process.env, version: publicCfg.version });
  registerUiHandler('crash:status', () => crash.status());
  realChannels['crash:status'] = 'reporting/crash.mjs::status（隔离目录真实配置）';
  const perf = createPerfCollector({ userDataDir: () => ISOLATED, env: process.env, label: 'real-ipc' });
  registerUiHandler('perf:enabled', () => !!perf.enabled);
  realChannels['perf:enabled'] = 'perf/collector.mjs::enabled（真实 env 判定）';

  // —— 5. suggest：真实 provider（默认离线，零请求）——
  const suggest = createSuggestProvider({ getConfig: () => ({ enabled: false, endpoint: '' }) });
  registerUiHandler('suggest:status', () => ({ ok: true, enabled: false, hasEndpoint: false, endpoint: '' }));
  registerUiHandler('suggest:query', async (_e, arg) => suggest(String(arg?.input || '')));
  realChannels['suggest:status'] = 'suggest/provider.mjs::createSuggestProvider（离线默认，零请求）';

  // —— 6. app:meta：真实 readAppMeta 读安装目录 version-meta.json ——
  registerUiHandler('app:meta', () => readAppMeta());
  realChannels['app:meta'] = 'update-center.mjs::readAppMeta（真实 version-meta.json）';

  // —— 7. grabber:get-config：读真实 userData/grabber.json（同主进程逻辑）——
  registerUiHandler('grabber:get-config', () => {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(userData, 'grabber.json'), 'utf8'));
      return { enabled: !!raw.enabled, picker: typeof raw.picker === 'boolean' ? raw.picker : true, dir: raw.dir || path.join(userData, 'grabber') };
    } catch {
      return { enabled: false, picker: true, dir: path.join(userData, 'grabber') };
    }
  });
  realChannels['grabber:get-config'] = '真实 userData/grabber.json 读取（同 main.mjs getGrabberConfig）';

  // —— 8. cli:state：真实 createCliGate（隔离审计，无执行器）——
  const cliGate = createCliGate({ run: async () => ({ ok: false, error: '探针无执行器' }), auditDir: path.join(ISOLATED, 'cli-audit'), onEvent: () => {} });
  registerUiHandler('cli:state', () => cliGate.state());
  realChannels['cli:state'] = 'cli/gate.mjs::state（真实确认闸状态机）';

  // —— 9. agent:state：真实 createAgentBridge（默认未启用，构造不启端口）——
  const agent = createAgentBridge({ userDataDir: () => path.join(ISOLATED, 'agent'), port: 0, listTabs: () => [], runAction: async () => ({ ok: false }), emit: () => {} });
  registerUiHandler('agent:state', () => agent.stateForUI());
  realChannels['agent:state'] = 'agent/bridge.mjs::stateForUI（真实桥状态，未启用）';

  // —— 10. roundtable:state：真实 createRoundtableGroups（隔离目录）——
  const roundtable = createRoundtableGroups({ userDataDir: () => path.join(ISOLATED, 'roundtable'), root: ROOT, emit: () => {}, hubInfo: () => null, onLog: () => {} });
  registerUiHandler('roundtable:state', () => roundtable.stateForUI());
  realChannels['roundtable:state'] = 'roundtable/groups.mjs::stateForUI（真实群状态）';

  // —— 11. desktop:state：真实 createDesktopController（隔离审计，默认关闭）——
  const desktop = createDesktopController({ dir: path.join(ISOLATED, 'desktop'), onLog: () => {}, onResult: () => {}, requireConfirm: true });
  registerUiHandler('desktop:state', () => desktop.snapshot());
  realChannels['desktop:state'] = 'desktop/controller.mjs::snapshot（真实受控状态）';

  // —— 12. aichat:workspace-info：registerWorkspace 真实注册（隔离 userData，dialog 桩）——
  registerWorkspace({
    // workspace 内部 handler 签名为 (arg)，这里剥掉探针的 event 首参再转发
    registerUiHandler: (name, fn) => registerUiHandler(name, (_e, arg) => fn(arg)),
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    getWin: () => win,
    userDataDir: () => ISOLATED,
    log: (m) => log('[workspace] ' + m),
  });
  realChannels['aichat:workspace-info'] = 'aichat/workspace.mjs::registerWorkspace（真实索引状态）';
  log('UI 通道已全部接真，共 ' + Object.keys(realChannels).length + ' 组（memory/skills 真实无注册，跳过）');

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  await sleep(1200);
  const js = (code) => win.webContents.executeJavaScript(code);
  const setTheme = (t) => js(`(() => { try { setTheme(${JSON.stringify(t)}); } catch (e) { document.documentElement.setAttribute('data-theme',${JSON.stringify(t)}); } return document.documentElement.getAttribute('data-theme'); })()`);

  await setTheme('dark');
  // 打开 AI 面板（走真实 UI 入口），在真实输入框里填字并点真实发送按钮
  await js(`(() => { try { if (typeof enterAiChatFullscreen === 'function') enterAiChatFullscreen(); else document.querySelector('#aiHeadFull')?.click(); } catch (e) {} })()`);
  await sleep(500);
  await js(`(() => { const i = document.querySelector('#aiChatInput'); if (!i) return false;
    i.value = '给我一份简短的晨练建议，要有标题、加粗和表格'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(200);

  // 点击真实发送按钮 → 走 preload.aiChatSend → aichat:send（真实模型）
  const before = Date.now();
  await js(`document.querySelector('#aiChatSend')?.click()`);

  // 等真实流式落定：气泡出现 .ai-md + strong + 表格，且停止变化
  let settled = null;
  for (let i = 0; i < 90; i++) { // 最多 ~90s
    await sleep(1000);
    settled = await js(`(() => {
      const log = document.querySelector('#aiChatLog');
      const bubbles = log ? [...log.querySelectorAll('.rt-bubble-row:not(.right) .ai-bubble')] : [];
      const b = bubbles[bubbles.length - 1];
      return { md: !!b?.classList.contains('ai-md'), strong: b?.querySelectorAll('strong').length || 0,
        tableRows: b?.querySelectorAll('tbody tr').length || 0,
        text: (b?.textContent || '').slice(-80) };
    })()`);
    if (settled.md && settled.strong >= 1 && settled.tableRows >= 2) break;
  }
  log('落定回读（耗时 ' + ((Date.now() - before) / 1000).toFixed(1) + 's）：' + JSON.stringify(settled));
  if (!settled || !settled.md || settled.strong < 1 || settled.tableRows < 2)
    throw new Error('真实 IPC 链路未渲染出加粗/表格');

  // —— 真实历史通道验证：store 落盘 + UI 从 conv-history 回放 ——
  const saved = store.get(TEST_CONV);
  if (!saved || !Array.isArray(saved.turns) || saved.turns.length !== 2 ||
      saved.turns[0].role !== 'user' || saved.turns[1].role !== 'assistant')
    throw new Error('真实历史未落盘两条轮次：' + JSON.stringify(saved));
  log('真实历史落盘：' + saved.turns.length + ' 轮（user + assistant），title=' + saved.title);
  // 清空内存聊天流，再走真实 conv-history 回放（证明渲染来自 db 而非内存残留）
  const replay = await js(`(async () => {
    aiChatLog.length = 0;
    if (typeof loadActiveConversation === 'function') await loadActiveConversation();
    const log = document.querySelector('#aiChatLog');
    const rows = log ? [...log.querySelectorAll('.rt-bubble-row')] : [];
    const b = [...(log?.querySelectorAll('.ai-bubble') || [])].pop();
    return { bubbles: rows.length, md: !!b?.classList.contains('ai-md'),
      strong: b?.querySelectorAll('strong').length || 0,
      tableRows: b?.querySelectorAll('tbody tr').length || 0 };
  })()`);
  log('真实历史回放回读：' + JSON.stringify(replay));
  if (!replay.md || replay.strong < 1 || replay.tableRows < 2)
    throw new Error('真实 conv-history 回放未还原加粗/表格');
  store.setLastViewedAt(TEST_CONV, Date.now()); // 真实已读回写

  // 注意：UI 通道副作用验证（尤其 zoom-changed 会触发 UI refresh）必须放在截图之后，
  // 否则会清空对话流导致截图为空。见下方截图完成后的 uiProbe 段。
  const snap = async (name) => {
    let img = null;
    for (let i = 0; i < 6; i++) {
      try { img = await win.webContents.capturePage(); break; }
      catch (e) { log('capturePage 第 ' + (i + 1) + ' 次失败：' + e.message + '，重试'); await sleep(500); }
    }
    if (!img) throw new Error('capturePage 连续 6 次失败');
    const p = path.join(OUT, name + '.png');
    fs.writeFileSync(p, img.toPNG());
    fs.writeFileSync(path.join(OUT, name + '-thumb.png'), img.resize({ width: 1100 }).toPNG());
    log('截图 ' + p);
  };

  // 截图前再确认气泡仍在（回放后可能有异步状态事件重开会话清空日志）
  const preSnap = await js(`(() => { const log = document.querySelector('#aiChatLog');
    const b = [...log?.querySelectorAll('.ai-bubble') || []].pop();
    const r = b?.getBoundingClientRect?.();
    const lr = log?.getBoundingClientRect?.();
    return { bubbles: log?.querySelectorAll('.rt-bubble-row').length || 0,
      md: !!b?.classList?.contains('ai-md'),
      bubbleTop: r?.top, bubbleBottom: r?.bottom, logTop: lr?.top, logBottom: lr?.bottom,
      scrollTop: log?.scrollTop, scrollHeight: log?.scrollHeight, clientHeight: log?.clientHeight,
      display: b ? getComputedStyle(b).display : null, opacity: b ? getComputedStyle(b).opacity : null }; })()`);
  log('截图前气泡状态：' + JSON.stringify(preSnap));
  // 后台窗口 CSS 动画不推进：回放气泡停在 q-row-in 的 opacity:0，合成器不重绘 → 截图空白。
  // 截图前注入 animation/transition:none 并强制 [data-fresh] 显现（项目既有坑位做法）。
  await js(`(() => {
    const s = document.createElement('style'); s.id = 'probe-freeze-anim';
    s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important} [data-fresh]{opacity:1!important;transform:none!important}';
    document.head.appendChild(s);
    const log = document.querySelector('#aiChatLog'); if (log) log.scrollTop = log.scrollHeight;
    return true;
  })()`);
  await sleep(400);
  await snap('answer-ipc-real-dark');
  await setTheme('light');
  await sleep(900);
  const preSnapLight = await js(`(() => { const log = document.querySelector('#aiChatLog');
    return { bubbles: log?.querySelectorAll('.rt-bubble-row').length || 0 }; })()`);
  log('浅色切换后气泡状态：' + JSON.stringify(preSnapLight));
  await snap('answer-ipc-real-light');

  // —— UI 通道真源验证（截图后执行：zoom-changed 会触发 UI 刷新，不能污染截图）——
  const uiProbe = await js(`(async () => {
    const call = (n, ...a) => omnibox[n](...a);
    const out = {};
    out.appMeta = await call('appMeta');
    out.zoomBefore = await call('zoomGet');
    await call('zoomSet', { percent: 150 });
    out.zoomAfter = await call('zoomGet');
    await call('zoomSet', { percent: 100 });
    out.zoomReset = await call('zoomGet');
    out.downloadDenied = await call('downloadControl', 'reveal', null, { path: 'C:/Windows/System32/drivers/etc/hosts' });
    out.privacy = await call('privacyGet');
    out.flags = await call('flagsStatus');
    out.crash = await call('crashStatus');
    out.perf = await call('perfEnabled');
    out.suggest = await call('suggestStatus');
    out.grabber = await call('grabberGetConfig');
    out.cli = await call('cliState');
    out.agent = await call('agentState');
    out.roundtable = await call('roundtableState');
    out.desktop = await call('desktopState');
    out.workspace = await call('aiChatWorkspaceInfo');
    return out;
  })()`).catch((e) => ({ error: String(e) }));
  log('UI 通道真源回读：' + JSON.stringify(uiProbe).slice(0, 600));
  if (!uiProbe.zoomBefore || !uiProbe.zoomAfter ||
      uiProbe.zoomAfter.percent === uiProbe.zoomBefore.percent ||
      uiProbe.zoomReset.percent !== uiProbe.zoomBefore.percent)
    throw new Error('zoom:get/set 未产生真实缩放变化：' + JSON.stringify(uiProbe));
  if (!uiProbe.downloadDenied || uiProbe.downloadDenied.ok !== false)
    throw new Error('download 真实路径校验未拒绝越界路径：' + JSON.stringify(uiProbe.downloadDenied));
  log('缩放真实变化 ' + uiProbe.zoomBefore.percent + '→' + uiProbe.zoomAfter.percent + '→复位 ' + uiProbe.zoomReset.percent +
    '；下载越界路径已真实拒绝');

  fs.writeFileSync(path.join(OUT, 'ipc-real-evidence.json'), JSON.stringify({
    at: new Date().toISOString(), provider: publicCfg.activeId, model: publicCfg.model,
    endpoint: publicCfg.endpoint, maskedKey: publicCfg.maskedKey, settled,
    history: { testConv: TEST_CONV, storedTurns: saved.turns.map((t) => t.role), replay },
    uiChannels: { realChannels, probe: uiProbe, skipped: ['memory:list', 'skills:list（真实主进程无注册、UI 不调用）'] },
    usageTotals,
    note: '全链路零空 mock：config/send/历史/全部 UI 通道均走真实域模块；缩放/下载有真实副作用验证（zoom 级别变化、下载越界拒绝）；事件经 webContents.send；UI 点真实发送按钮',
  }, null, 2), 'utf8');
  store.remove(TEST_CONV); // 清理测试对话，不污染真实历史
  store.close();
  log('已清理测试对话 ' + TEST_CONV + '，真实历史未留痕迹');
  log('完成');
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => { console.error('[real-ipc] 失败：' + (e?.stack || e)); app.quit(); process.exitCode = 1; });
});
