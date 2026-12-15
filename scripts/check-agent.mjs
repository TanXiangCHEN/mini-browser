#!/usr/bin/env node
/**
 * AI 驾驶模式自检（npm run agent:check / agent:e2e）
 *
 * 分三层，缺一不可：
 *   1) 接线：主进程 / preload / UI / 打包白名单 / package.json 真的连起来了；
 *   2) 桥与页面脚本：真实 HTTP 服务（鉴权、路由、批量、失败中断、暂停、关闭）
 *      + vm 里跑页面助手与 HUD（编号、点击、输入、密码脱敏、浮层显隐）；
 *   3) 真实浏览器：--e2e-only 起 headless Electron + 本地 fixture 页，
 *      从 HTTP 发动作一路打到真 Chromium，验人话时间线与页面内 HUD。
 *
 * 用法：
 *   node scripts/check-agent.mjs               快速层（1 + 2）
 *   node scripts/check-agent.mjs --e2e-only    只跑真实浏览器层
 *   node scripts/check-agent.mjs --with-e2e    全跑
 */
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { readUiSource } from './ui-source.mjs';
import { readPageContext, compactContext } from '../electron/agent/context.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const ONLY_E2E = argv.includes('--e2e-only');
const WITH_E2E = argv.includes('--with-e2e') || ONLY_E2E;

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
async function acheck(name, fn) {
  try {
    const r = await fn();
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
function has(s, needle) {
  if (!s.includes(needle)) throw new Error('缺少标记：' + needle);
  return true;
}
function hasRe(s, re) {
  if (!re.test(s)) throw new Error('缺少标记（正则）：' + re);
  return true;
}
/** 通道必须真的注册为 IPC handler：兼容 ipcMain.handle 直连与 registerUiHandler 包装（内部仍是 ipcMain.handle） */
function hasIpcRegistration(s, channel) {
  const ch = channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return hasRe(s, new RegExp(`(?:ipcMain\\.handle|registerUiHandler)\\(\\s*(['"])${ch}\\1`));
}
function relExists(p) {
  return existsSync(join(ROOT, p));
}

const {
  describe,
  ACTION_SPECS,
  ACTION_NAMES,
  tokenEqual,
  isLoopbackHost,
  clip,
  compactHelp,
  BROWSER_ACTIONS,
  DATA_ACTIONS,
} = await import('../electron/agent/language.mjs');
const { fail, recoverFrom, FAIL_CODES, RESNAPSHOT_CODES, isResnapshotCode } =
  await import('../electron/agent/failure.mjs');
const { HUD_SOURCE, hudCall } = await import('../electron/agent/hud.mjs');
const { PAGE_HELPERS_SOURCE, pageCall } = await import('../electron/agent/page.mjs');
const { createAgentActions } = await import('../electron/agent/actions.mjs');
const { normalizeAgentUrl, targetOf } = await import('../electron/agent/actions.mjs');
const { parseAxTree, formatAxObserve, createAxSession, isAxRef } =
  await import('../electron/agent/ax.mjs');
const {
  toCdpPoint,
  looksBlocked,
  fingerprintChanged,
  isVisionRef,
  createVisionSession,
  GRID_SCRIPT,
  REMOVE_GRID_SCRIPT,
} = await import('../electron/agent/vision.mjs');
const { createAgentBridge, INFO_FILE } = await import('../electron/agent/bridge.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
function portClosed(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    const done = (v) => {
      try {
        s.destroy();
      } catch {
        /* ignore */
      }
      resolve(v);
    };
    s.on('connect', () => done(false));
    s.on('error', () => done(true));
    setTimeout(() => done(true), 1200);
  });
}
function rawRequest(port, { method = 'GET', path = '/state', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (c) => {
        text += c;
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* 非 JSON */
        }
        resolve({ status: res.statusCode, text, json, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// 一、接线与纯函数
// ---------------------------------------------------------------------------
function staticChecks() {
  console.log('[agent] 接线与纯函数自检');
  check('五个模块与 CLI 都在', () => {
    for (const p of [
      'electron/agent/language.mjs',
      'electron/agent/hud.mjs',
      'electron/agent/page.mjs',
      'electron/agent/bridge.mjs',
      'electron/agent/actions.mjs',
      'electron/agent/cli.mjs',
      'scripts/check-agent.mjs',
    ])
      if (!relExists(p)) throw new Error('缺文件 ' + p);
    return true;
  });
  check('打包白名单覆盖 electron/agent/**', () =>
    has(read('electron-builder.yml'), '- electron/**/*'),
  );
  check('package.json 三个脚本齐备', () => {
    const p = JSON.parse(read('package.json'));
    return !!(p.scripts['agent:ctl'] && p.scripts['agent:check'] && p.scripts['agent:e2e']);
  });
  check('verify:all 已纳入两项', () => {
    const s = read('scripts/verify-all.mjs');
    return hasRe(s, /name:\s*(['"])agent:check\1/) && hasRe(s, /name:\s*(['"])agent:e2e\1/);
  });
  check('主进程接线：桥 / IPC / HUD 注入 / 退出停服', () => {
    const s = read('electron/main.mjs');
    has(s, 'from "./agent/bridge.mjs"');
    has(s, 'from "./agent/actions.mjs"');
    has(s, 'from "./agent/hud.mjs"');
    // 四个通道必须都注册为 IPC handler；set-enabled 走 registerUiHandler 包装，set-paused 为换行写法
    for (const ch of ['agent:state', 'agent:set-enabled', 'agent:set-paused', 'agent:copy-connect'])
      hasIpcRegistration(s, ch);
    has(s, 'sendToUI("omnibox:agent-state"');
    has(s, 'if (agent?.isEnabled()) void injectAgentHud(wc, agent.hudState());');
    has(s, 'agent.stop(); // 关闭本机控制端口并清空令牌');
    has(s, 'OMNIBOX_AGENT_E2E === "1"');
    return true;
  });
  check('主进程 UI 适配函数存在（导航走 UI 历史）', () => {
    const s = readUiSource(ROOT); // 拆分后 = index.html + app.css + app.js
    has(s, 'function agentOpenUrl(url, newTab)');
    has(s, 'function agentActivateTab(id)');
    has(s, 'function agentCloseTab(id)');
    has(s, 'function renderAgentBar(s)');
    has(s, 'function renderAgentPanel(body)');
    has(s, 'function initAgentUI()');
    has(s, 'id="btnAgent"');
    has(s, 'id="agentBar"');
    has(s, 'initAgentUI();');
    has(s, "if (kind === 'agent')");
    return true;
  });
  check('preload 暴露 AI 驾驶模式 API 与事件', () => {
    const s = read('electron/preload.cjs');
    for (const k of [
      'agentState',
      'agentSetEnabled',
      'agentSetPaused',
      'agentClear',
      'agentHelp',
      'agentConnectText',
      'agentCopyConnect',
      'onAgentState',
      'agentContext',
    ])
      has(s, k + ':');
    return hasRe(s, /on\(\s*(['"])omnibox:agent-state\1\s*,\s*h\s*\)/);
  });
  check('P2 常驻侧栏：agent:context 走守卫 + UI 侧栏跟随导航', () => {
    // IPC 注册在 p1/register.mjs（主进程零增行，S0-1 行数契约 <6500）
    const p1 = read('electron/p1/register.mjs');
    has(p1, '"agent:context"');
    has(p1, 'readPageContext(getActiveWc())');
    has(p1, 'wrap('); // 走 assertTrustedSender 守卫
    const ui = readUiSource(ROOT);
    has(ui, 'id="agentSide"');
    has(ui, 'function refreshAgentSide()');
    has(ui, 'function showAgentSide()');
    has(ui, 'function hideAgentSide()');
    has(ui, 'renderAgentSide(ctx)');
    return true;
  });
  check('脚本字符串可解析且自包含', () => {
    new Function(HUD_SOURCE); // eslint-disable-line no-new-func
    new Function(PAGE_HELPERS_SOURCE); // eslint-disable-line no-new-func
    // 不能有未求值的模板插值残留；页面助手必须真的内联了选择器清单
    return (
      !HUD_SOURCE.includes('${') &&
      !PAGE_HELPERS_SOURCE.includes('${') &&
      HUD_SOURCE.includes('__mbAgentHud') &&
      PAGE_HELPERS_SOURCE.includes('querySelectorAll("a[href]')
    );
  });
  check('HUD 不挡操作、不写 innerHTML', () => {
    has(HUD_SOURCE, 'pointerEvents: "none"');
    return !HUD_SOURCE.includes('innerHTML') && !PAGE_HELPERS_SOURCE.includes('innerHTML');
  });
  check('HUD 调用代码带转义后的 JSON 载荷', () => {
    const c = hudCall('show', { title: '点击「登录」' });
    return (
      c.includes('__mbAgentHud.show(') && c.includes('点击「登录」') && !c.includes('undefined')
    );
  });
  check('页面调用代码是合法表达式', () => {
    const c = pageCall('click', 3);
    new Function('return ' + c); // eslint-disable-line no-new-func
    return c === 'window.__mbAgent.click(3)';
  });
  check('动作字典完整且无重名', () => {
    return (
      ACTION_SPECS.length >= 15 &&
      new Set(ACTION_NAMES).size === ACTION_NAMES.length &&
      ['goto', 'snapshot', 'click', 'type', 'press', 'say', 'plan', 'eval'].every((a) =>
        ACTION_NAMES.includes(a),
      )
    );
  });
  check('compact 帮助覆盖全部浏览器动作且显著小于完整字典', () => {
    const c = compactHelp();
    const text = JSON.stringify(c);
    // 每个浏览器动作都要出现在 compact 签名里，否则 AI 会以为缺能力
    const missing = BROWSER_ACTIONS.filter((a) => !c.acts.includes(a));
    return (
      missing.length === 0 &&
      c.rules.length >= 2 &&
      // 实测：完整 /help ≈1982 tokens，compact ≈180（含 P1 AX + P2 视觉规则）；
      // 字节上限从 500 提到 620，仍远小于完整字典，防止后续无限回潮。
      text.length < 620
    );
  });
  check('失败分类齐全，且每个 hint 都是可提交的 action', () => {
    const codes = Object.keys(FAIL_CODES);
    const okCodes = ['NO_TARGET', 'NOT_READY', 'NEED_LOGIN', 'IN_FRAME', 'TIMEOUT', 'NO_PAGE'];
    return (
      okCodes.every((k) => codes.includes(k)) &&
      codes.every((k) => {
        const h = FAIL_CODES[k].hint;
        return typeof h?.action === 'string' && h.action.length > 0;
      }) &&
      // 不可恢复的类别必须 retry=false，避免 AI 在登录墙上反复撞
      FAIL_CODES.NEED_LOGIN.retry === false &&
      FAIL_CODES.IN_FRAME.retry === false &&
      FAIL_CODES.NOT_READY.retry === true
    );
  });
  check('fail() 带 code / hint / retryable，普通 Error 也能兜底出建议', () => {
    const e = fail('NO_TARGET', '找不到');
    const plain = recoverFrom(new Error('随便一个错'));
    return (
      e.code === 'NO_TARGET' &&
      e.hint.action === 'observe' &&
      e.retryable === true &&
      // 动作层抛普通 Error 时也要给 AI 一条能走的路
      plain.hint.action === 'observe' &&
      plain.code === 'FAILED'
    );
  });
  check('AGENTS.md 与代码不漂移（动作名 / 安全红线 / 数字）', () => {
    const doc = read('electron/agent/AGENTS.md');
    // 1) 指引里必须列到每个浏览器动作（少一个，AI 就会以为没这个能力）
    // 用字符串包含而不是 \b 正则：中文语境下 \b 的词边界不可靠，
    // 会把 "goto(url|text)" 里的 goto 判为不存在（实测误报 19 个）。
    const missing = BROWSER_ACTIONS.filter((a) => !doc.includes(a));
    // 2) 安全红线必须在场（这几条是不能靠"模型自觉"的东西）
    const redlines = [
      '不能开启驾驶模式',
      '不能绕过令牌',
      '只监听 127.0.0.1',
      '不能代替人确认',
      '我来接管',
    ].filter((t) => !doc.includes(t));
    // 3) 关键数字必须与实测一致（改代码后忘了改文档，这里就红）
    const nums = ['1982', '1504', '6558', '2345'].filter((n) => !doc.includes(n));
    return missing.length === 0 && redlines.length === 0 && nums.length === 0;
  });
  check('每个动作都有中文人话与图标', () => {
    for (const a of ACTION_NAMES) {
      const d = describe(a, {
        url: 'https://example.com',
        ref: 3,
        value: '你好',
        text: '登录',
        key: 'Enter',
        steps: ['一', '二'],
        code: 'document.title',
      });
      if (!d.title || !d.icon || /[{}]/.test(d.title))
        throw new Error(a + ' 的人话异常：' + d.title);
    }
    return true;
  });
  check('学术动作字典 / compact / 人话 / 数据类归属齐全', () => {
    const doc = read('electron/agent/AGENTS.md');
    const names = ['scholar.search', 'scholar.open', 'scholar.save'];
    const c = compactHelp();
    return (
      names.every((n) => ACTION_NAMES.includes(n)) &&
      names.every((n) => c.acts.includes(n)) &&
      names.every((n) => doc.includes(n)) &&
      DATA_ACTIONS.has('scholar.search') &&
      DATA_ACTIONS.has('scholar.open') &&
      !DATA_ACTIONS.has('scholar.save') &&
      /零外发/.test(describe('scholar.search', { query: 'RAG' }).detail) &&
      /确认/.test(describe('scholar.save', {}).detail)
    );
  });

  check('典型人话：点击 / 输入 / 打开网页', () => {
    return (
      /点击/.test(describe('click', { ref: 3 }).title) &&
      /输入/.test(describe('type', { ref: 5, value: '关键词' }).title) &&
      /打开网页/.test(describe('goto', { url: 'https://example.com/a' }).title)
    );
  });
  check('地址归一化：域名补 https、关键词转搜索、协议不乱加', () => {
    return (
      normalizeAgentUrl('example.com') === 'https://example.com' &&
      normalizeAgentUrl('https://a.cn/x') === 'https://a.cn/x' &&
      normalizeAgentUrl('天气 北京').startsWith('https://www.bing.com/search?q=')
    );
  });
  check('目标解析：编号 / 文字 / 选择器 / AX 角色 ref', () => {
    return (
      targetOf({ ref: 3 }) === 3 &&
      targetOf({ text: '登录' }).text === '登录' &&
      targetOf({ selector: '#ok' }).selector === '#ok' &&
      targetOf({ ref: 'e3' }) === 'e3' &&
      isAxRef('e12') &&
      !isAxRef('3')
    );
  });
  check('P1 AX 语义树：过滤无名/非交互节点、密码只标记不回显', () => {
    const tree = {
      nodes: [
        { role: { value: 'button' }, name: { value: '登录' }, backendNodeId: 11 },
        {
          role: { value: 'textbox' },
          name: { value: '密码' },
          backendNodeId: 12,
          properties: [{ name: 'password', value: { value: true } }],
        },
        { role: { value: 'link' }, name: { value: '隐藏' }, ignored: true, backendNodeId: 13 },
        { role: { value: 'generic' }, name: { value: '文字' }, backendNodeId: 14 },
        { role: { value: 'button' }, name: { value: '  ' }, backendNodeId: 15 },
      ],
    };
    const p = parseAxTree(tree, { limit: 60 });
    const line = formatAxObserve(p).i;
    return (
      p.items.map((x) => x.ref).join(',') === 'e1,e2' &&
      p.items[1].sensitive === true &&
      line.includes('e1 button 登录') &&
      line.includes('e2 textbox 密码框 !') &&
      !line.includes('密码框 密码')
    );
  });
  check('P1 AX 失败分类：AX_UNAVAILABLE / AX_STALE 均可恢复且 hint 可执行', () => {
    return (
      FAIL_CODES.AX_UNAVAILABLE.retry === false &&
      FAIL_CODES.AX_STALE.retry === true &&
      FAIL_CODES.AX_UNAVAILABLE.hint.action === 'observe' &&
      FAIL_CODES.AX_STALE.hint.action === 'observe' &&
      FAIL_CODES.AX_STALE.hint.mode === 'ax'
    );
  });
  check('P1/P2 失败分类统一：可重取快照族口径一致且按通道分流', () => {
    const family = ['AX_STALE', 'PICK_OCCLUDED', 'VIEW_CHANGED'];
    return (
      [...RESNAPSHOT_CODES].join(',') === family.join(',') &&
      family.every(
        (k) =>
          FAIL_CODES[k]?.retry === true &&
          isResnapshotCode(k) &&
          recoverFrom(fail(k)).resnapshot === true &&
          typeof FAIL_CODES[k].hint.action === 'string' &&
          FAIL_CODES[k].hint.action.length > 0,
      ) &&
      // AX 重取必须回 AX 快照；视觉重取退回普通 observe
      FAIL_CODES.AX_STALE.hint.mode === 'ax' &&
      FAIL_CODES.PICK_OCCLUDED.hint.action === 'observe' &&
      FAIL_CODES.VIEW_CHANGED.hint.action === 'observe' &&
      !isResnapshotCode('AX_UNAVAILABLE') &&
      recoverFrom(new Error('未知')).resnapshot === false
    );
  });
  check('P2 视觉兜底：统一换算 / 遮挡判定 / 网格只读', () => {
    const geom = {
      cssW: 850,
      cssH: 592,
      dpr: 2.5,
      zoom: 1,
      imageW: 1024,
      imageH: 685,
      origW: 2125,
      origH: 1423,
      imageScale: Number((1024 / 850).toFixed(4)),
    };
    const p = toCdpPoint(512, 342.5, geom);
    let oob = null;
    try {
      toCdpPoint(-10, 10, geom);
    } catch (e) {
      oob = e;
    }
    let noGeom = null;
    try {
      toCdpPoint(100, 100, {});
    } catch (e) {
      noGeom = e;
    }
    return (
      Math.abs(p.x - 425) < 1 &&
      Math.abs(p.y - 342.5 / geom.imageScale) < 1 &&
      oob?.code === 'PICK_OUT_OF_VIEWPORT' &&
      noGeom?.code === 'VISION_UNAVAILABLE' &&
      isVisionRef('v1') &&
      !isVisionRef('e1') &&
      looksBlocked({ id: 'veil', tag: 'DIV' }) &&
      !looksBlocked({ id: 'target', tag: 'BUTTON' }) &&
      fingerprintChanged({ url: 'a', nodes: 1, scrollY: 0 }, { url: 'b', nodes: 1, scrollY: 0 }) &&
      !fingerprintChanged({ url: 'a', nodes: 1, scrollY: 0 }, { url: 'a', nodes: 1, scrollY: 0 }) &&
      GRID_SCRIPT.includes('pointer-events:none') &&
      REMOVE_GRID_SCRIPT.includes('.remove()')
    );
  });
  check('P2 失败分类：新码不可重取，hint 都是可提交动作', () => {
    return (
      FAIL_CODES.VISION_UNAVAILABLE?.retry === false &&
      FAIL_CODES.PICK_OUT_OF_VIEWPORT?.retry === false &&
      FAIL_CODES.VISION_UNAVAILABLE?.hint.action === 'observe' &&
      FAIL_CODES.PICK_OUT_OF_VIEWPORT?.hint.action === 'see' &&
      !isResnapshotCode('VISION_UNAVAILABLE') &&
      !isResnapshotCode('PICK_OUT_OF_VIEWPORT')
    );
  });
  check('令牌常量时间比较 & 回环 Host 判定', () => {
    return (
      tokenEqual('abc123', 'abc123') &&
      !tokenEqual('abc123', 'abc124') &&
      !tokenEqual('', 'abc') &&
      isLoopbackHost('127.0.0.1:17860') &&
      isLoopbackHost('localhost:1234') &&
      !isLoopbackHost('evil.example.com')
    );
  });
  check(
    '文字截断不会炸在 null / 超长输入',
    () => clip(null, 5) === '' && clip('x'.repeat(200), 10).endsWith('…'),
  );
}

// ---------------------------------------------------------------------------
// 二、真实 HTTP 控制桥
// ---------------------------------------------------------------------------
/** S5-2 学术动作执行层真跑：隐私门负例 / 只读卡片 / 入库确认闸（无需 Electron） */
async function scholarActionChecks() {
  let enabled = false;
  let searched = 0;
  let added = 0;
  const card = {
    ok: true,
    title: 'Attention Is All You Need',
    identifier: { kind: 'doi', value: '10.48550/arxiv.1706.03762' },
    year: 2017,
  };
  const svc = {
    privacy: { isEnabled: () => enabled },
    status: () => ({ enabled, hosts: ['api.crossref.org'] }),
    scholarSearch: {
      search: async () => {
        searched++;
        return { ok: true, items: [{ title: 'A' }], sources: [], dedup: { removed: 0 } };
      },
    },
    paperCard: { fromIdentifier: async (id) => (id ? card : null) },
    library: {
      get: (id) => (id === 'p1' ? { id: 'p1', title: '本地论文' } : null),
      add: (c) => {
        added++;
        return { ok: true, duplicate: false, paper: { id: 'p-new', ...c } };
      },
    },
  };
  const actions = createAgentActions({ scholarService: () => svc });

  // 1) 隐私门关闭：零外发，且不触达 search
  const off = await actions.run('scholar.search', { query: 'RAG' }, {});
  if (off.ok !== false || off.code !== 'SCHOLAR_DISABLED' || searched !== 0)
    throw new Error('隐私门关闭时应零外发且不调用检索');

  // 2) 开启后检索可用
  enabled = true;
  const on = await actions.run('scholar.search', { query: 'RAG' }, {});
  if (!on.ok || searched !== 1) throw new Error('开启后检索未真正执行');

  // 3) 只读卡片：标识符与本地 id 两条路径，缺参明确失败
  const byId = await actions.run('scholar.open', { identifier: '10.48550/arxiv.1706.03762' }, {});
  const byLocal = await actions.run('scholar.open', { id: 'p1' }, {});
  const none = await actions.run('scholar.open', {}, {});
  if (!byId.ok || !byLocal.ok || none.ok !== false || none.code !== 'NO_IDENTIFIER')
    throw new Error('论文卡片的只读路径或失败分支异常');

  // 4) 入库确认闸：无 confirm 只回预览、不写入；错误 confirm 也不写入；严格一致才入库
  const pending = await actions.run('scholar.save', { card }, {});
  if (!pending.pending || pending.code !== 'CONFIRM_REQUIRED' || added !== 0)
    throw new Error('无确认时不得静默入库');
  const wrong = await actions.run('scholar.save', { card, confirmId: 'wrong' }, {});
  if (!wrong.pending || added !== 0) throw new Error('错误 confirmId 不得入库');
  const saved = await actions.run('scholar.save', { card, confirmId: card.identifier.value }, {});
  if (!saved.ok || added !== 1) throw new Error('严格确认后应真正入库一次');
  return true;
}

async function bridgeChecks() {
  console.log('[agent] 真实 HTTP 控制桥自检');
  await acheck('学术动作执行层：隐私门零外发 / 卡片只读 / 入库确认闸', scholarActionChecks);
  const tmp = mkdtempSync(join(tmpdir(), 'omnibox-agent-check-'));
  const port = await freePort();
  const calls = [];
  const bridge = createAgentBridge({
    userDataDir: () => tmp,
    port,
    listTabs: () => [{ id: 'tab-1', url: 'https://example.com', title: '示例', active: true }],
    runAction: async (name, params) => {
      calls.push({ name, params });
      if (name === 'boom') throw new Error('故意失败的一步');
      if (name === 'snapshot') return { items: [{ ref: 1, name: '登录' }], count: 1 };
      return { ok: true, text: '完成' };
    },
  });
  const H = (token) => ({ 'X-MB-Agent-Token': token, 'Content-Type': 'application/json' });

  await acheck('初始为关闭态：无端口、无令牌', () => {
    const s = bridge.publicState();
    return s.enabled === false && s.token === '' && s.baseUrl === '';
  });
  await acheck('开启后分配端口、令牌并写出连接信息', async () => {
    const s = await bridge.setEnabled(true);
    const info = JSON.parse(readFileSync(join(tmp, INFO_FILE), 'utf8'));
    return (
      s.enabled &&
      s.port === port &&
      s.token.length >= 32 &&
      info.enabled === true &&
      info.token === s.token
    );
  });
  let token = bridge.publicState().token;
  await acheck('无令牌 / 错令牌一律 401 且带自助提示', async () => {
    const a = await rawRequest(port, { path: '/state' });
    const b = await rawRequest(port, { path: '/state', headers: { 'X-MB-Agent-Token': 'wrong' } });
    return a.status === 401 && b.status === 401 && !!a.json?.hint;
  });
  await acheck('非回环 Host 被拒（防 DNS rebinding）', async () => {
    const r = await rawRequest(port, {
      path: '/state',
      headers: { Host: 'evil.example.com', ...H(token) },
    });
    return r.status === 403;
  });
  await acheck('GET /help 自带动作字典与快速上手', async () => {
    const r = await rawRequest(port, { path: '/help', headers: H(token) });
    return (
      r.status === 200 && r.json.ok && r.json.actions.length >= 15 && r.json.quickstart.length >= 4
    );
  });
  await acheck('GET /state 带标签页与统计', async () => {
    const r = await rawRequest(port, { path: '/state', headers: H(token) });
    return r.status === 200 && r.json.tabs?.[0]?.id === 'tab-1' && r.json.enabled === true;
  });
  await acheck('POST /act 单步：执行 + 中文时间线 + 状态流转', async () => {
    const r = await rawRequest(port, {
      method: 'POST',
      path: '/act',
      headers: H(token),
      body: JSON.stringify({ action: 'click', ref: 3 }),
    });
    const s = bridge.publicState();
    // 默认回精简报文（t 人话 / ok 1 / ms），不含 120 条时间线
    return (
      r.status === 200 &&
      r.json.ok === true &&
      typeof r.json.t === 'string' &&
      r.json.steps === undefined &&
      /点击/.test(s.steps.at(-1).title) &&
      s.steps.at(-1).status === 'done' &&
      s.stats.ok === 1
    );
  });
  await acheck('POST /act?verbose=1 保留完整结构（供调试与自检）', async () => {
    const r = await rawRequest(port, {
      method: 'POST',
      path: '/act?verbose=1',
      headers: H(token),
      body: JSON.stringify({ action: 'say', text: '调试用' }),
    });
    return r.json.ok && r.json.steps?.length === 1 && !!r.json.state?.steps;
  });
  await acheck('POST /act 批量按序执行', async () => {
    const r = await rawRequest(port, {
      method: 'POST',
      path: '/act',
      headers: H(token),
      body: JSON.stringify({
        steps: [
          { action: 'say', text: '我先看看' },
          { action: 'snapshot' },
          { action: 'press', key: 'Enter' },
        ],
      }),
    });
    // 批量回 steps 行（每步一行精简报文），不带 state
    return (
      r.json.ok &&
      r.json.steps.length === 3 &&
      r.json.steps.every((x) => typeof x.t === 'string' && x.ok === 1) &&
      calls.at(-3).name === 'say' &&
      calls.at(-1).name === 'press'
    );
  });
  await acheck('一步失败立即停止，不留半截动作', async () => {
    const before = bridge.publicState().stats.total;
    const r = await rawRequest(port, {
      method: 'POST',
      path: '/act',
      headers: H(token),
      body: JSON.stringify({ steps: [{ action: 'boom' }, { action: 'read' }] }),
    });
    const s = bridge.publicState();
    return (
      r.status === 400 &&
      r.json.ok === false &&
      typeof r.json.err === 'string' &&
      // hint 必须可直接作为下一动作提交，否则 AI 只能反复重试
      r.json.hint?.action === 'observe' &&
      s.steps.at(-1).status === 'error' &&
      s.stats.failed === 1 &&
      s.stats.total === before + 1
    );
  });
  await acheck('GET /snapshot 返回编号清单并记一步', async () => {
    const r = await rawRequest(port, { path: '/snapshot', headers: H(token) });
    return r.status === 200 && r.json.items?.length === 1 && r.json.ok === true;
  });
  await acheck('POST /plan 写入可勾选的中文任务清单', async () => {
    const r = await rawRequest(port, {
      method: 'POST',
      path: '/plan',
      headers: H(token),
      body: JSON.stringify({ steps: ['打开网站', '记下价格'] }),
    });
    return (
      r.json.ok &&
      bridge.publicState().plan.length === 2 &&
      bridge.publicState().plan[0].done === true
    );
  });
  await acheck('点「我来接管」后动作返回 423', async () => {
    bridge.setPaused(true);
    const r = await rawRequest(port, {
      method: 'POST',
      path: '/act',
      headers: H(token),
      body: JSON.stringify({ action: 'read' }),
    });
    bridge.setPaused(false);
    return r.status === 423 && r.json.paused === true;
  });
  await acheck('HTTP 不能远程开启模式（只允许关闭）', async () => {
    const r = await rawRequest(port, {
      method: 'POST',
      path: '/mode',
      headers: H(token),
      body: JSON.stringify({ enabled: true }),
    });
    return r.status === 403 && bridge.isEnabled() === true;
  });
  await acheck('超大请求体被拒', async () => {
    const r = await rawRequest(port, {
      method: 'POST',
      path: '/act',
      headers: { ...H(token), 'Content-Length': 300000 },
      body: 'x'.repeat(300000),
    });
    return r.status === 400 || r.status === 0 || r.text === '';
  });
  await acheck('关闭：令牌清空、info 归零、端口不再监听', async () => {
    await bridge.setEnabled(false);
    const info = JSON.parse(readFileSync(join(tmp, INFO_FILE), 'utf8'));
    return (
      bridge.isEnabled() === false &&
      bridge.publicState().token === '' &&
      info.enabled === false &&
      info.token === '' &&
      (await portClosed(port)) === true
    );
  });
  await acheck('再次开启会换新令牌（不复用旧凭证）', async () => {
    const s = await bridge.setEnabled(true);
    const ok = s.enabled && s.token !== token && s.token.length >= 32;
    token = s.token;
    await bridge.setEnabled(false);
    return ok;
  });
  bridge.stop();
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// 三、页面脚本在 vm + DOM stub 里真跑
// ---------------------------------------------------------------------------
function makeDom() {
  function el(tag, attrs = {}, text = '') {
    return {
      tagName: String(tag).toUpperCase(),
      attrs: { ...attrs },
      style: {},
      children: [],
      textContent: text,
      innerText: text,
      value: '',
      isConnected: true,
      clicked: 0,
      focused: false,
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      removeAttribute(k) {
        delete this.attrs[k];
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k);
      },
      getBoundingClientRect() {
        return { left: 10, top: 20, right: 90, bottom: 50, width: 80, height: 30 };
      },
      appendChild(c) {
        this.children.push(c);
        return c;
      },
      remove() {
        this.removed = true;
      },
      click() {
        this.clicked += 1;
      },
      focus() {
        this.focused = true;
      },
      scrollIntoView() {
        this.scrolled = true;
      },
      dispatchEvent(e) {
        this.events = (this.events || 0) + 1;
        return true;
      },
      querySelector() {
        return null;
      },
    };
  }
  const button = el('button', {}, '演示按钮');
  const input = el('input', { placeholder: '演示输入框', type: 'text' });
  const password = el('input', { placeholder: '密码', type: 'password' });
  const link = el('a', { href: 'https://example.com' }, '帮助中心');
  const elements = [button, input, password, link];
  const body = el('body', {}, '这是一段演示页面正文，用来验证 AI 读取页面文字。');
  const document = {
    title: '演示页面',
    body,
    createElement: (t) => el(t),
    createTextNode: (t) => ({ textContent: String(t) }),
    querySelectorAll(sel) {
      if (String(sel).includes('data-mb-agent-ref'))
        return elements.filter((e) => e.hasAttribute('data-mb-agent-ref'));
      return elements;
    },
    querySelector(sel) {
      const m = /data-mb-agent-ref=\\?"(\d+)\\?"/.exec(String(sel));
      if (m) return elements[Number(m[1]) - 1] || null;
      if (sel === '#ok') return button;
      return null;
    },
  };
  const sandbox = {
    document,
    location: {
      href: 'http://127.0.0.1/fixture.html',
      hostname: '127.0.0.1',
      pathname: '/fixture.html',
      search: '',
    },
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    Event: class {
      constructor(type, o) {
        this.type = type;
        Object.assign(this, o || {});
      }
    },
    MouseEvent: class {
      constructor(type, o) {
        this.type = type;
        Object.assign(this, o || {});
      }
    },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    scrollBy: () => {},
    scrollY: 0,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  return { sandbox, document, elements, button, input, password, link };
}

function scriptChecks() {
  console.log('[agent] 页面助手 / HUD 脚本自检（vm）');
  check('snapshot 给可见元素编号并带中文标签', () => {
    const { sandbox, elements } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const r = sandbox.__mbAgent.snapshot(60);
    return (
      r.count === 4 &&
      r.items[0].ref === 1 &&
      r.items[0].tag === '按钮' &&
      r.items[0].name === '演示按钮' &&
      elements[0].getAttribute('data-mb-agent-ref') === '1'
    );
  });
  check('observe 用一行紧凑格式给出编号（比 snapshot 省得多）', () => {
    const { sandbox } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const r = sandbox.__mbAgent.observe(60);
    const snap = sandbox.__mbAgent.snapshot(60);
    // 一行 "1 按钮 演示按钮|2 输入框 演示输入框|..."，不含 ref/tag/name 这些重复键
    return (
      typeof r.i === 'string' &&
      r.i.includes('|') &&
      r.i.startsWith('1 按钮 演示按钮') &&
      r.n === 4 &&
      // 同一份数据：紧凑编码体积必须显著小于 snapshot（否则改造没有意义）
      JSON.stringify(r).length < JSON.stringify(snap).length &&
      !('items' in r)
    );
  });
  check('observe 无变化时不写 new（空字段主动省略，才省 token）', () => {
    const { sandbox } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const first = sandbox.__mbAgent.observe(60);
    const second = sandbox.__mbAgent.observe(60);
    // 页面没变：new 必须整个缺席，而不是给个空串占位
    return first.new === undefined && second.new === undefined;
  });
  check('observe 有变化时只列新增项，不重发整页', () => {
    const { sandbox, elements } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    sandbox.__mbAgent.observe(60);
    // 模拟页面多了一个按钮
    const extra = elements[0];
    const copy = Object.create(Object.getPrototypeOf(extra));
    Object.assign(copy, extra, { attrs: { 'aria-label': '新增按钮' }, innerText: '' });
    elements.push(copy);
    const second = sandbox.__mbAgent.observe(60, 1, true);
    return typeof second.new === 'string' && second.new.includes('新增按钮') && second.n === 5;
  });
  check('probe 只取 4 个数的页面指纹', () => {
    const { sandbox } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const p = sandbox.__mbAgent.probe();
    return (
      typeof p.u === 'string' &&
      typeof p.t === 'string' &&
      typeof p.n === 'number' &&
      p.n === 4 &&
      JSON.stringify(p).length < 200
    );
  });
  check('click 按编号 / 文字 / 选择器都能命中', () => {
    const { sandbox, button } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const a = sandbox.__mbAgent.click(1);
    const b = sandbox.__mbAgent.click('演示按钮');
    const c = sandbox.__mbAgent.click({ selector: '#ok' });
    return a.ok && b.ok && c.ok && button.clicked === 3 && button.focused === true;
  });
  check('找不到的目标给出可操作提示', () => {
    const { sandbox } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    try {
      sandbox.__mbAgent.click('根本不存在的东西');
      return false;
    } catch (e) {
      return /snapshot/.test(e.message);
    }
  });
  check('type 写入值并派发 input/change', () => {
    const { sandbox, input } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const r = sandbox.__mbAgent.type(2, '你好 AI');
    return r.ok && input.value === '你好 AI' && input.focused === true && input.events >= 2;
  });
  check('密码框内容自动脱敏，不显示给旁观者', () => {
    const { sandbox } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const r = sandbox.__mbAgent.type(3, 'super-secret');
    return r.sensitive === true && r.value === '••••••' && !r.value.includes('secret');
  });
  check('read / scroll / find / clearMarks 可用', () => {
    const { sandbox, elements } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const read = sandbox.__mbAgent.read(6000);
    const sc = sandbox.__mbAgent.scroll('down', 400);
    const fd = sandbox.__mbAgent.find('#ok');
    sandbox.__mbAgent.clearMarks();
    return (
      read.text.includes('演示页面正文') &&
      sc.ok === true &&
      fd.ok === true &&
      elements.every((e) => !e.hasAttribute('data-mb-agent-ref'))
    );
  });
  check('HUD 注入后提供 show/hide/highlight/destroy', () => {
    const { sandbox } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(HUD_SOURCE, sandbox);
    const h = sandbox.__mbAgentHud;
    return (
      h &&
      typeof h.show === 'function' &&
      typeof h.hide === 'function' &&
      typeof h.highlight === 'function' &&
      typeof h.destroy === 'function'
    );
  });
  check('HUD 用中文大字显示当前动作，关闭后隐藏', () => {
    const { sandbox, document } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(HUD_SOURCE, sandbox);
    sandbox.__mbAgentHud.show({
      enabled: true,
      step: '第 3 步',
      title: '正在点击「登录」按钮',
      detail: '按钮',
      status: 'running',
    });
    const box = document.body.children[0];
    const title = box.children[1];
    const okOpen = box.style.opacity === '1' && title.textContent === '正在点击「登录」按钮';
    sandbox.__mbAgentHud.hide();
    return okOpen && box.style.opacity === '0';
  });
  check('HUD 进行中显示计时，完成后停表', () => {
    const { sandbox } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(HUD_SOURCE, sandbox);
    const t0 = Date.now() - 2400; // 假装这一步已经跑了 2.4 秒
    sandbox.__mbAgentHud.show({ title: '正在等待页面', status: 'running', at: t0 });
    const running = sandbox.__mbAgentHud.clockText();
    sandbox.__mbAgentHud.show({ title: '完成', status: 'done', at: 0 });
    const stopped = sandbox.__mbAgentHud.clockText();
    // 进行中要给秒数（≥2.0s），完成必须清空（不是留着旧数字）
    return /\d+\.\ds/.test(running) && parseFloat(running) >= 2 && stopped === '';
  });
  check('HUD 重复注入不会叠加 DOM', () => {
    const { sandbox, document } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(HUD_SOURCE, sandbox);
    vm.runInContext(HUD_SOURCE, sandbox);
    return document.body.children.length === 2;
  });
  check('HUD 不挡点击、高亮找不到目标也不抛错', () => {
    const { sandbox, document } = makeDom();
    vm.createContext(sandbox);
    vm.runInContext(HUD_SOURCE, sandbox);
    const box = document.body.children[0];
    const cursor = document.body.children[1];
    return (
      box.style.pointerEvents === 'none' &&
      cursor.style.pointerEvents === 'none' &&
      sandbox.__mbAgentHud.highlight({ selector: '#missing' }) === false
    );
  });

  // ── P0 递归同源 iframe ────────────────────────────────────────────────
  check('助手升 v2：帧内元素带 fN ref，snapshot/read/probe 递归同源 iframe', () => {
    const { sandbox, document } = makeDom();
    // 造一个同源 iframe：严格 tagName=IFRAME + contentDocument 可读
    const innerBtns = [
      {
        tagName: 'BUTTON', attrs: { 'aria-label': '帧内题目A' },
        innerText: '第1题非常同意', getAttribute(k) { return this.attrs[k] || null; },
        setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
        hasAttribute(k) { return k in this.attrs; },
        getBoundingClientRect: () => ({ left: 5, top: 210, width: 60, height: 20 }),
        click() { this.clicked = (this.clicked || 0) + 1; }, focus() {}, scrollIntoView() {},
        dispatchEvent() { return true; },
      },
    ];
    const iframe = {
      tagName: 'IFRAME',
      contentDocument: {
        body: { innerText: '帧内问卷正文：请评价教学质量' },
        querySelectorAll(sel) {
          if (String(sel).includes('data-mb-agent-ref')) return innerBtns.filter((e) => e.hasAttribute('data-mb-agent-ref'));
          if (String(sel).includes('iframe')) return [];
          return innerBtns;
        },
        querySelector(sel) {
          if (String(sel).includes('data-mb-agent-ref')) return innerBtns[0];
          return null;
        },
      },
    };
    document.querySelectorAll = (sel) => {
      if (String(sel).includes('data-mb-agent-ref')) return [];
      if (String(sel) === 'iframe') return [iframe];
      if (String(sel).includes('[role=alert]')) return [];
      return [];
    };
    // 主帧若无元素，快照全来自 iframe
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const snap = sandbox.__mbAgent.snapshot(60);
    const read = sandbox.__mbAgent.read(6000);
    const probe = sandbox.__mbAgent.probe();
    const clicked = sandbox.__mbAgent.click('f1:1');
    return (
      sandbox.__mbAgent.v === 2 &&
      snap.frames === 2 &&
      snap.items.some((it) => String(it.ref).startsWith('f1:')) &&
      read.text.includes('帧内问卷正文') &&
      probe.f === 2 &&
      typeof probe.h === 'string' &&
      clicked.ok === true &&
      innerBtns[0].clicked === 1
    );
  });
  check('跨域 iframe（contentDocument 不可读）明确跳过并计数，不静默当空页', () => {
    const { sandbox, document } = makeDom();
    const blocked = { tagName: 'IFRAME', contentDocument: null, contentWindow: null };
    document.querySelectorAll = (sel) => (String(sel) === 'iframe' ? [blocked] : []);
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    const snap = sandbox.__mbAgent.snapshot(60);
    return snap.frames === 1 && snap.crossOrigin === 1;
  });
  check('hasText 递归帧内正文；net 在途计数探针存在', () => {
    const { sandbox, document } = makeDom();
    document.querySelectorAll = (sel) => (String(sel) === 'iframe' ? [] : []);
    vm.createContext(sandbox);
    vm.runInContext(PAGE_HELPERS_SOURCE, sandbox);
    return (
      sandbox.__mbAgent.hasText('演示页面正文') === true &&
      sandbox.__mbAgent.hasText('不存在的字') === false &&
      sandbox.__mbAgent.net &&
      typeof sandbox.__mbAgent.net.pending === 'number'
    );
  });

  // ── P1 就绪判定纯函数 ────────────────────────────────────────────────
  check('readyReason/isStable：条件 AND + 稳定性判定', async () => {
    const { readyReason, isStable } = await import('../electron/agent/actions.mjs');
    const ok = readyReason({ nodes: 10 }, { n: 12 }) === null;
    const short = /nodes</.test(readyReason({ nodes: 10 }, { n: 3 }) || '');
    const textHit = /text:/.test(readyReason({ text: '提交' }, { n: 12, textSeen: false }) || '');
    const netBusy = /networkIdle/.test(readyReason({ networkIdle: true }, { pending: 2 }) || '');
    const stableOk = isStable(['a', 'a'], 2) === true;
    const stableNo = isStable(['a', 'b'], 2) === false;
    return ok && short && textHit && netBusy && stableOk && stableNo;
  });
}

// ---------------------------------------------------------------------------
// 四、真实浏览器端到端（可选）
// ---------------------------------------------------------------------------
async function e2eChecks() {
  console.log('[agent] 真实 Chromium 端到端自检');
  const fixture = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>AI 驾驶模式 fixture</title></head>
<body><h1>演示页面</h1><p>这是一段用于端到端自检的正文。</p>
<button type="button" id="demoBtn">演示按钮</button>
<input id="demoInput" type="text" placeholder="演示输入框" />
<a href="https://example.com">帮助中心</a>
</body></html>`;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fixture);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const fixtureUrl = 'http://127.0.0.1:' + server.address().port + '/fixture.html';
  const tmp = mkdtempSync(join(tmpdir(), 'omnibox-agent-e2e-'));
  const port = await freePort();
  const env = {
    ...process.env,
    OMNIBOX_HEADLESS: '1',
    OMNIBOX_NO_ENGINE: '1',
    OMNIBOX_AGENT_E2E: '1',
    OMNIBOX_AGENT_E2E_URL: fixtureUrl,
    OMNIBOX_AGENT_USERDATA: tmp,
    OMNIBOX_AGENT_PORT: String(port),
    OMNIBOX_AGENT_DELAY: '0',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  // OMNIBOX_AGENT_EXE 可指向已安装版本的 exe，用于验证「装上去的那份」也能开桥：
  // 已装 exe 自带 main，不能再传源码 main.mjs，否则会重复加载成两个 app。
  const installedExe = process.env.OMNIBOX_AGENT_EXE || '';
  const appArgs = installedExe ? [] : [join(ROOT, 'electron', 'main.mjs')];
  let electronBin = installedExe;
  if (!electronBin) {
    try {
      electronBin = (await import('electron')).default;
    } catch {
      electronBin = null;
    }
  }
  if (!electronBin || !existsSync(electronBin)) {
    console.log('  FAIL  找不到 Electron 可执行文件');
    failures.push('Electron 可执行文件');
    server.close();
    return;
  }
  // 必须异步 spawn：fixture HTTP 服务跑在本进程，spawnSync 会阻塞事件循环，
  // 导致 Electron 里的页面永远等不到本地响应（表现为「加载超时无响应」）。
  const child = spawn(electronBin, appArgs, {
    cwd: installedExe ? dirname(installedExe) : ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  child.stdout.on('data', (b) => {
    out += b.toString();
  });
  child.stderr.on('data', (b) => {
    out += b.toString();
  });
  const killer = setTimeout(() => {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }, 180000);
  const status = await new Promise((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('exit', (code) => resolve(code));
  });
  clearTimeout(killer);
  server.close();
  const lines = out.split(/\r?\n/).filter((l) => l.includes('[agent-e2e]'));
  for (const l of lines) console.log('  | ' + l.trim());
  const ok = status === 0 && /\[agent-e2e\] 结论：PASS/.test(out);
  if (ok) {
    pass += 1;
    console.log('  ok  真浏览器：鉴权 / 批量动作 / 中文时间线 / 页面 HUD / 暂停 / 停服');
  } else {
    failures.push('真实浏览器端到端');
    console.log('  FAIL  真实浏览器端到端 · exit=' + status);
    const tail = out.trim().split(/\r?\n/).slice(-25).join('\n');
    console.log(tail.replace(/^/gm, '  | '));
  }
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
if (!ONLY_E2E) {
  staticChecks();
  await bridgeChecks();
  scriptChecks();
  // P1：AX 会话层闭环（假 CDP，不开 Electron）：导航失效 + 点击/输入命令链
  {
    let url = 'https://example.com';
    const calls = [];
    const send = async (method, params) => {
      calls.push(method);
      if (method === 'Accessibility.getFullAXTree')
        return {
          nodes: [
            { role: { value: 'button' }, name: { value: '登录' }, backendNodeId: 21 },
            { role: { value: 'textbox' }, name: { value: '搜索' }, backendNodeId: 22 },
          ],
        };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'obj' } };
      return {};
    };
    const ax = createAxSession({ send, url: () => url });
    const snap = await ax.snapshot(60);
    const clicked = await ax.click('e1');
    const typed = await ax.type('e2', '关键词');
    url = 'https://other.example.com';
    let stale = null;
    try {
      await ax.click('e1');
    } catch (e) {
      stale = e;
    }
    const good =
      snap.n === 2 &&
      snap.mode === 'ax' &&
      clicked.ref === 'e1' &&
      typed.length === 3 &&
      calls.includes('DOM.resolveNode') &&
      calls.filter((m) => m === 'Runtime.callFunctionOn').length === 2 &&
      stale?.code === 'AX_STALE';
    if (!good) {
      failures.push('P1 AX 会话层闭环（快照→角色 ref 操作→导航失效）');
      console.log('  FAIL  P1 AX 会话层闭环');
    } else {
      pass += 1;
      console.log('  ok  P1 AX 会话层闭环（快照→角色 ref 操作→导航失效）');
    }
  }
  // P2：视觉会话层闭环（假 wc）——see → 坐标点击 → 遮挡拦截 → 导航失效 → 恢复
  {
    let url = 'https://example.com/one';
    let hit = { id: 'target', tag: 'BUTTON', cls: '', text: '点我' };
    let probeCount = 0;
    const events = [];
    const vision = createVisionSession({
      send: async (method, params) => events.push({ method, params }),
      attach: async () => {},
      execute: async (code) => {
        // 用严格相等区分三段注入脚本：GRID_SCRIPT 自身也含 .remove()，
        // 用 includes 判断会把"加网格"误判成"移除网格"，进而丢掉几何参数。
        if (code === GRID_SCRIPT) return { w: 850, h: 592, dpr: 2.5 };
        if (code === REMOVE_GRID_SCRIPT) return true;
        if (code.includes('elementFromPoint')) return hit;
        if (code.includes('location.href')) {
          probeCount += 1;
          return { url, nodes: 1, scrollY: 0, textLen: probeCount, textTail: 'n' + probeCount };
        }
        return true;
      },
      capture: async () => ({
        dataURL: 'data:image/jpeg;base64,AAAA',
        width: 1024,
        height: 685,
        origW: 2125,
        origH: 1423,
      }),
      url: () => url,
      zoom: () => 1,
    });
    const shot = await vision.see();
    const clicked = await vision.clickAt({ ref: shot.ref, x: 512, y: 342 });
    hit = { id: 'veil', tag: 'DIV', cls: '', text: '' };
    let blocked = null;
    try {
      await vision.clickAt({ ref: shot.ref, x: 512, y: 342 });
    } catch (e) {
      blocked = e;
    }
    url = 'https://example.com/two';
    let stale = null;
    try {
      await vision.clickAt({ ref: shot.ref, x: 100, y: 100 });
    } catch (e) {
      stale = e;
    }
    const recovered = await vision.see();
    const good =
      isVisionRef(shot.ref) &&
      shot.w === 1024 &&
      clicked.point.x > 0 &&
      events.length === 3 &&
      events.every((e) => e.method === 'Input.dispatchMouseEvent') &&
      blocked?.code === 'PICK_OCCLUDED' &&
      stale?.code === 'VIEW_CHANGED' &&
      isVisionRef(recovered.ref) &&
      recovered.ref !== shot.ref;
    if (!good) {
      failures.push('P2 视觉会话层闭环（see→clickAt→遮挡→失效→恢复）');
      console.log('  FAIL  P2 视觉会话层闭环');
    } else {
      pass += 1;
      console.log('  ok  P2 视觉会话层闭环（see→clickAt→遮挡→失效→恢复）');
    }
  }
  // P2：当前页上下文读取器——纯函数级验证，不依赖 Electron
  {
    const empty = await readPageContext(null);
    if (empty.ok !== false) {
      failures.push('readPageContext(null) 应返回 ok=false');
      console.log('  FAIL  P2 上下文：空 wc 防护');
    } else {
      pass += 1;
      console.log('  ok  P2 上下文：空 wc 防护');
    }
    const fakeWc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.com/a',
      getTitle: () => '示例页面',
      executeJavaScript: async () => '  一段  正文  摘要  ',
    };
    const ctx = await readPageContext(fakeWc);
    const good =
      ctx.ok &&
      ctx.title === '示例页面' &&
      ctx.url === 'https://example.com/a' &&
      ctx.text.includes('一段') &&
      compactContext(ctx).includes('example.com');
    if (!good) {
      failures.push('readPageContext 正常页读取 / compactContext 压缩');
      console.log('  FAIL  P2 上下文：正常页读取与压缩');
    } else {
      pass += 1;
      console.log('  ok  P2 上下文：正常页读取与压缩');
    }
    const blank = await readPageContext({ ...fakeWc, getURL: () => 'about:blank' });
    if (blank.ok !== false || blank.reason !== 'blank') {
      failures.push('readPageContext 起始页应返回 blank');
      console.log('  FAIL  P2 上下文：起始页不读取');
    } else {
      pass += 1;
      console.log('  ok  P2 上下文：起始页不读取');
    }
    // 上限必须跟着 textLimit 走：旧调用方仍 1200，内置 AI 对话可拿 6000。
    // fake 页面故意无视注入脚本返回超长正文，专门覆盖「返回处写死 1200」的回归。
    const longWc = {
      ...fakeWc,
      executeJavaScript: async () => 'x'.repeat(9000),
    };
    const defaultCtx = await readPageContext(longWc);
    const wideCtx = await readPageContext(longWc, { textLimit: 6000 });
    if (defaultCtx.text.length !== 1200 || wideCtx.text.length !== 6000) {
      failures.push('readPageContext textLimit 应在返回处生效（默认 1200 / 显式 6000）');
      console.log(
        `  FAIL  P2 上下文：上限分叉（默认 ${defaultCtx.text.length} / 显式 ${wideCtx.text.length}）`,
      );
    } else {
      pass += 1;
      console.log('  ok  P2 上下文：默认 1200 / 显式 6000 上限生效');
    }
  }
}
if (WITH_E2E) await e2eChecks();

console.log('');
console.log(`[agent] ${pass} 项通过 · ${failures.length} 项失败`);
if (failures.length) {
  console.log('[agent] 失败项：' + failures.join('、'));
  process.exitCode = 1;
} else {
  console.log('[agent] ALL_GREEN');
}
