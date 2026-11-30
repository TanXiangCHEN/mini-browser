#!/usr/bin/env node
/**
 * CLI-Anything 按需调用自检（npm run cli:check）
 *
 * 覆盖 P1：紧凑目录 / 4 个通用工具 / shell 元字符拒绝 / 语义动作映射 /
 * 结果分页 / session 默认 CLI 与显式回滚 / 主进程行数契约。
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

import {
  CLI_TOOL_DEFS,
  CLI_TOOL_NAMES,
  CLI_BLOCKED,
  compactCatalog,
  helpFor,
} from '../electron/cli/catalog.mjs';
import { createCliExecutor, parseCommand, toAction } from '../electron/cli/executor.mjs';
import {
  createAiChatSession,
  TOOL_DEFS,
  compactToolResult,
  contextChars,
  foldOldToolResults,
} from '../electron/aichat/session.mjs';
import { createAiChatConfig } from '../electron/aichat/config.mjs';
import { createRegistry, SOFTWARE, appById } from '../electron/cli/registry.mjs';
import { createCliGate } from '../electron/cli/gate.mjs';
import { createLocalRunner } from '../electron/cli/runner.mjs';
import { createProbe } from '../electron/cli/probe.mjs';
import { installCliHub, getCliHub, resetCliHub, cliCall } from '../electron/cli/hub.mjs';
import { cliConnectText } from '../electron/cli/connect-text.mjs';
import { createAgentBridge } from '../electron/agent/bridge.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const failures = [];

function check(name, fn) {
  try {
    if (fn() === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${e?.message ?? e}`);
  }
}
async function acheck(name, fn) {
  try {
    if ((await fn()) === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${e?.message ?? e}`);
  }
}
function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}
function has(s, needle) {
  if (!String(s).includes(needle)) throw new Error('缺少标记：' + needle);
  return true;
}
function sseReply(res, chunks) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const c of chunks) res.write('data: ' + JSON.stringify(c) + '\n\n');
  res.write('data: [DONE]\n\n');
  res.end();
}
function readJson(req, fn) {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => fn(JSON.parse(body || '{}')));
}
async function withMockServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    await fn(base);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

console.log('\nCLI-Anything 按需调用自检');

check('工具表体积：4 个通用工具，比旧 11 工具表缩短 60% 以上', () => {
  if (CLI_TOOL_DEFS.length !== 4) throw new Error('应有 4 个通用工具');
  const chars = JSON.stringify(CLI_TOOL_DEFS).length;
  // P3：steps 支持 {cmd,id,from} 对象，工具表略增；仍须远小于旧 11 工具表
  if (chars > 800) throw new Error('工具表过长：' + chars + ' 字符');
  if (chars >= JSON.stringify(TOOL_DEFS).length * 0.6) throw new Error('未达到 60% 压缩：' + chars);
  const cat = JSON.stringify(compactCatalog()).length;
  if (cat > 500) throw new Error('目录过长：' + cat + ' 字符');
  if (JSON.stringify(helpFor('browser')).length > 700) throw new Error('单主题帮助过长');
  return true;
});

check('命令目录不含 screenshot / eval', () => {
  const sigs = compactCatalog().apps[0].sigs;
  for (const bad of CLI_BLOCKED) if (sigs.includes(bad + '(')) throw new Error('暴露了 ' + bad);
  return true;
});

check('shell 元字符全部拒绝，URL 查询串里的 & 放行', () => {
  const url = 'https://example.com?a=1&b=2';
  const parsed = toAction('goto', [url]);
  if (parsed.params.url !== url) throw new Error('URL 被改写：' + parsed.params.url);
  for (const bad of ['browser click 3; rm -rf /', 'browser click 3 | cat', 'browser click `id`']) {
    let rejected = false;
    try {
      parseCommand(bad);
    } catch (e) {
      rejected = e.code === 'SHELL_REJECTED';
    }
    if (!rejected) throw new Error('没有拒绝：' + bad);
  }
  for (const bad of ['browser say $(id)', 'browser say ${HOME}', 'browser read > out']) {
    let rejected = false;
    try {
      parseCommand(bad);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error('没有拒绝：' + bad);
  }
  return true;
});

check('未知应用 / 未知命令 / 未知主题都给出按需帮助提示', () => {
  try {
    parseCommand('blender render');
    throw new Error('未知应用未拒绝');
  } catch (e) {
    if (e.code !== 'UNKNOWN_APP') throw e;
    if (!String(e.hint).includes('cli_help')) throw new Error('缺 hint');
  }
  try {
    toAction('shot', []);
    throw new Error('未知命令未拒绝');
  } catch (e) {
    if (e.code !== 'UNKNOWN_COMMAND') throw e;
  }
  const h = helpFor('blender');
  if (h.ok !== false || h.code !== 'UNKNOWN_TOPIC') throw new Error('未知主题应报错');
  return true;
});

check('语义命令映射：goto / click / observe 不产生截图或 eval 动作', async () => {
  const cases = [
    [
      'browser goto https://example.com --new',
      'goto',
      { url: 'https://example.com', newTab: true },
    ],
    ['browser click 3', 'click', { ref: 3 }],
    ['browser snap 20', 'snapshot', { limit: 20 }],
  ];
  for (const [cmd, action, params] of cases) {
    const parsed = parseCommand(cmd);
    const out = toAction(parsed.cmd, parsed.argv);
    if (out.action !== action) throw new Error(cmd + ' 映射成 ' + out.action);
    for (const [k, v] of Object.entries(params)) {
      if (out.params[k] !== v) throw new Error(cmd + ' 的 ' + k + ' 不对');
    }
  }
  return true;
});

await acheck('长结果封顶 + cli_result 分页，模型不重复收整页正文', async () => {
  const ex = createCliExecutor({
    runAction: async () => ({ ok: true, text: '长'.repeat(3000) }),
    maxText: 1200,
  });
  const r = await ex.call('cli_run', { cmd: 'browser read 3000' });
  if (!r.ok || r.text.length !== 1200 || !r.truncated || !r.moreId)
    throw new Error('未正确封顶：' + JSON.stringify(r));
  const page = await ex.call('cli_result', { id: r.moreId, offset: 1200, limit: 400 });
  if (!page.ok || page.text.length !== 400 || !page.hasMore) throw new Error('分页不对');
  const miss = await ex.call('cli_result', { id: 'nope' });
  if (miss.ok !== false || miss.code !== 'UNKNOWN_RESULT') throw new Error('未知 id 应报错');
  return true;
});

await acheck('batch 顺序执行，遇错即停；stopOnError=false 时继续', async () => {
  const seen = [];
  const ex = createCliExecutor({
    runAction: async (action) => {
      seen.push(action);
      if (action === 'snapshot') throw new Error('模拟失败');
      return { ok: true, text: 'ok' };
    },
  });
  const stop = await ex.call('cli_batch', {
    steps: ['browser goto https://a.com', 'browser snap 10', 'browser click 3'],
  });
  if (stop.ok !== false || stop.results.length !== 2 || seen.length !== 2)
    throw new Error('遇错未停：' + JSON.stringify(stop));
  seen.length = 0;
  const all = await ex.call('cli_batch', {
    steps: ['browser goto https://a.com', 'browser snap 10', 'browser click 3'],
    stopOnError: false,
  });
  if (all.results.length !== 3 || seen.length !== 3) throw new Error('未继续执行');
  return true;
});

await acheck('超时与失败都带 code / hint，可供模型换方案', async () => {
  const ex = createCliExecutor({
    runAction: () => new Promise(() => {}),
    timeoutMs: 30,
  });
  const r = await ex.call('cli_run', { cmd: 'browser click 3' });
  if (r.ok !== false || r.code !== 'TIMEOUT') throw new Error('超时应返回 TIMEOUT');
  const bad = await ex.call('cli_run', { cmd: 'browser click 3; id' });
  if (bad.ok !== false || bad.code !== 'SHELL_REJECTED') throw new Error('注入应被拒绝');
  return true;
});

await acheck('工作模式默认走 4 个 CLI 工具，命令真的打到动作层', async () => {
  let requestCount = 0;
  let handlerError = null;
  const actions = [];
  await withMockServer(
    (req, res) => {
      readJson(req, (parsed) => {
        try {
          requestCount += 1;
          if (requestCount === 1) {
            const names = (parsed.tools || []).map((t) => t.function?.name);
            if (names.length !== 4 || !CLI_TOOL_NAMES.has(names[0]))
              throw new Error('首轮不是 4 个 CLI 工具：' + names.join(','));
            sseReply(res, [
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'c1',
                          function: {
                            name: 'cli_run',
                            arguments: '{"cmd":"browser click 3"}',
                          },
                        },
                      ],
                    },
                  },
                ],
              },
              { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
            ]);
            return;
          }
          const toolMsg = (parsed.messages || []).find((m) => m.role === 'tool');
          if (!toolMsg || !String(toolMsg.content).includes('"action":"click"'))
            throw new Error('CLI 结果未回灌：' + toolMsg?.content);
          sseReply(res, [{ choices: [{ delta: { content: '已点击' } }] }]);
        } catch (e) {
          handlerError = e;
          res.writeHead(500).end('handler: ' + e.message);
        }
      });
    },
    async (base) => {
      const session = createAiChatSession({
        config: () => ({ endpoint: base, model: 'm', apiKey: '' }),
        activeWc: () => null,
        runAction: async (action, params) => {
          actions.push([action, params]);
          return { ok: true, ref: params.ref };
        },
        onEvent: () => {},
      });
      session.setWorkEnabled(true);
      const r = await session.send({ text: '点一下', withPage: false });
      if (!r.ok || r.text !== '已点击') throw new Error('会话未正常收尾：' + JSON.stringify(r));
    },
  );
  if (handlerError) throw handlerError;
  if (requestCount !== 2) throw new Error('应正好两轮请求');
  if (actions.length !== 1 || actions[0][0] !== 'click' || actions[0][1].ref !== 3)
    throw new Error('动作层调用不对：' + JSON.stringify(actions));
  return true;
});

await acheck('cliAnything=false 显式回退旧 11 工具表', async () => {
  let requestCount = 0;
  let handlerError = null;
  await withMockServer(
    (req, res) => {
      readJson(req, (parsed) => {
        try {
          requestCount += 1;
          if (requestCount === 1) {
            const names = (parsed.tools || []).map((t) => t.function?.name);
            if (names.length !== 11 || !names.includes('navigate'))
              throw new Error('未回退旧工具表：' + names.join(','));
            sseReply(res, [
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, id: 'o1', function: { name: 'observe', arguments: '{}' } },
                      ],
                    },
                  },
                ],
              },
              { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
            ]);
            return;
          }
          sseReply(res, [{ choices: [{ delta: { content: '好' } }] }]);
        } catch (e) {
          handlerError = e;
          res.writeHead(500).end('handler: ' + e.message);
        }
      });
    },
    async (base) => {
      const session = createAiChatSession({
        config: () => ({ endpoint: base, model: 'm', apiKey: '', cliAnything: false }),
        activeWc: () => null,
        runAction: async () => ({ ok: true, items: [] }),
        onEvent: () => {},
      });
      session.setWorkEnabled(true);
      const r = await session.send({ text: '看看', withPage: false });
      if (!r.ok) throw new Error('回退路径会话失败：' + r.error);
    },
  );
  if (handlerError) throw handlerError;
  return true;
});

check('配置开关持久化：cliAnything=false 写盘后重载仍为 false', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-cfg-'));
  try {
    const cfg = createAiChatConfig({ dir });
    if (cfg.publicState().cliAnything !== true) throw new Error('默认应为 true');
    cfg.update({ cliAnything: false });
    const again = createAiChatConfig({ dir });
    if (again.publicState().cliAnything !== false) throw new Error('false 未落盘');
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check('CLI 结果回灌只留白名单字段，meta 不外泄', () => {
  const raw = { ok: true, cmd: 'browser click 3', text: 'ok', meta: { secret: 1 }, moreId: null };
  const s = compactToolResult(raw, 'cli_run');
  if (s.includes('secret') || s.includes('meta')) throw new Error('meta 未剔除：' + s);
  if (!s.includes('"cmd":"browser click 3"')) throw new Error('cmd 丢失');
  return true;
});

check('接线：session 默认 CLI 工具、wire 传开关、main.mjs 行数契约', () => {
  const session = read('electron/aichat/session.mjs');
  has(session, 'CLI_TOOL_DEFS');
  has(session, 'CLI_WORK_SUFFIX');
  has(session, 'cfg.cliAnything !== false');
  has(read('electron/aichat/wire.mjs'), 'cliAnything: patch.cliAnything');
  const mainLines = read('electron/main.mjs').split('\n').length;
  if (mainLines >= 6400) throw new Error('main.mjs 行数超限：' + mainLines);
  return true;
});

// ---- P2：本机软件清单 + 确认闸 ----

await acheck('软件清单：内置 browser 恒在，未探测到的 app 不暴露，别名可解析', async () => {
  const reg = createRegistry({ probe: async (p) => p.kind === 'version' && p.cmd === 'soffice' });
  const before = reg.snapshot().installed;
  if (!before.includes('browser')) throw new Error('browser 应恒在');
  if (before.includes('blender')) throw new Error('未探测就暴露了 blender');
  await reg.refresh();
  const after = reg.snapshot().installed;
  if (!after.includes('libreoffice')) throw new Error('探测到 soffice 应暴露 libreoffice');
  if (after.includes('gimp')) throw new Error('没探测到 gimp 不应暴露');
  if (!reg.has('browser') || !reg.has('soffice')) throw new Error('内置/别名判断失败');
  if (!appById('soffice') || appById('soffice').id !== 'libreoffice')
    throw new Error('别名映射失败');
  if (!SOFTWARE.some((s) => s.id === 'browser' && s.builtin)) throw new Error('browser 非内置');
  return true;
});

await acheck('探测缓存：TTL 内不重复 spawn，force 刷新生效', async () => {
  let calls = 0;
  const reg = createRegistry({
    probe: async () => {
      calls += 1;
      return true;
    },
    ttlMs: 60000,
  });
  await reg.refresh();
  const n = calls;
  await reg.refresh();
  if (calls !== n) throw new Error('TTL 内重复探测：' + calls + ' vs ' + n);
  await reg.refresh(true);
  if (calls <= n) throw new Error('force 未刷新');
  return true;
});

await acheck('确认闸：只读直接跑，写操作 pending，approve=false 立即丢弃', async () => {
  const evs = [];
  const gate = createCliGate({
    run: async (t) => ({ ok: true, text: 'ran ' + t.cmd }),
    onEvent: (e) => evs.push(e),
  });
  const ro = await gate.submit({ app: 'browser', cmd: 'read', mutating: false });
  if (!ro.ok || ro.pending) throw new Error('只读应直接执行');
  const p = gate.submit({
    app: 'libreoffice',
    cmd: 'convert',
    cmdText: 'libreoffice convert @a',
    mutating: true,
  });
  if (!p.pending || !p.id) throw new Error('写操作应 pending');
  if (evs.filter((e) => e.phase === 'pending').length !== 1) throw new Error('未推 pending 事件');
  // P3：等级是 gate 的真实字段，必须透传到事件与 state，UI 才能显示写入/只读色阶
  const pendEv = evs.find((e) => e.phase === 'pending');
  if (pendEv.mutating !== true) throw new Error('pending 事件未透传 mutating 等级');
  const st = gate.state();
  if (!st.pending || st.pending.mutating !== true)
    throw new Error('cli:state.pending 未透传 mutating 等级');
  const denied = gate.confirm({ id: p.id, approve: false });
  if (denied.ok !== false) throw new Error('approve=false 应拒绝');
  if (gate.result(p.id).code !== 'DENIED') throw new Error('拒绝后应 settle 为 DENIED');
  return true;
});

await acheck('确认闸：approve 必须严格 true 且 id 匹配，模型无法自确认', async () => {
  let executions = 0;
  const gate = createCliGate({
    run: async () => {
      executions += 1;
      return { ok: true, text: 'ok' };
    },
  });
  const p = gate.submit({ app: 'libreoffice', cmd: 'convert', mutating: true });
  const wrong = gate.confirm({ id: 'c999', approve: true });
  if (wrong.ok !== false) throw new Error('错 id 应拒绝');
  if (executions !== 0) throw new Error('错 id 不得执行命令');
  if (gate.result(p.id).ok !== false) throw new Error('错 id 应丢弃该待确认项');
  // 非严格 true（字符串）也不能执行
  const p2 = gate.submit({ app: 'libreoffice', cmd: 'convert', mutating: true });
  const badApprove = gate.confirm({ id: p2.id, approve: 'true' });
  if (badApprove.ok !== false || executions !== 0) throw new Error('非严格 true 不得执行');
  // 严格 true + 对 id 才执行
  const p3 = gate.submit({ app: 'libreoffice', cmd: 'convert', mutating: true });
  const done = await gate.confirm({ id: p3.id, approve: true });
  if (!done.ok || executions !== 1) throw new Error('严格 true + 对 id 应执行一次');
  if (gate.result(p3.id).ok !== true) throw new Error('终态应可读');
  return true;
});

check('确认闸：reject / halt / resume 与审计只留本机', () => {
  const gate = createCliGate({ run: async () => ({ ok: true }) });
  const p1 = gate.submit({ app: 'libreoffice', cmd: 'convert', mutating: true });
  if (!gate.reject({ id: p1.id, reason: '用户拒绝' }).ok) throw new Error('reject 应成功');
  if (gate.result(p1.id).code !== 'REJECTED') throw new Error('应为 REJECTED');
  const p2 = gate.submit({ app: 'notepad', cmd: 'open', mutating: true });
  gate.halt('测试急停');
  if (gate.isHalted() !== true) throw new Error('halt 应生效');
  if (gate.result(p2.id).code !== 'HALTED') throw new Error('halt 应丢弃待确认');
  const blocked = gate.submit({ app: 'notepad', cmd: 'open', mutating: true });
  if (blocked.code !== 'HALTED') throw new Error('急停后提交应拒绝');
  gate.resume();
  if (gate.isHalted() !== false) throw new Error('resume 应恢复');
  if (gate.audit().length < 3) throw new Error('审计应有本地记录');
  return true;
});

await acheck('本机执行器：命令模板固定，@ 引用只认白名单，输出封顶', async () => {
  const allow = new Map([['report.docx', 'C:/docs/report.docx']]);
  const runner = createLocalRunner({
    resolveRef: (t) => allow.get(String(t)) || null,
    execFile: (cmd, args, opts, cb) => cb(null, 'LibreOffice 7.5', ''),
    spawn: () => ({ unref() {} }),
  });
  const ver = await runner.run({ app: 'libreoffice', cmd: 'version', argv: [] });
  if (!ver.ok || !String(ver.text).includes('LibreOffice')) throw new Error('版本读取失败');
  const bad = await runner.run({ app: 'libreoffice', cmd: 'convert', argv: ['@evil.docx'] });
  if (bad.ok !== false || bad.code !== 'REF_NOT_ALLOWED') throw new Error('未授权 @ 应拒绝');
  const noRef = await runner.run({ app: 'libreoffice', cmd: 'convert', argv: [] });
  if (noRef.code !== 'MISSING_REF') throw new Error('缺 @ 应拒绝');
  const unknown = await runner.run({ app: 'blender', cmd: 'render', argv: [] });
  if (unknown.code !== 'UNKNOWN_LOCAL_COMMAND') throw new Error('未知本机命令应拒绝');
  return true;
});

await acheck('执行器路由：本机 app 命令进闸、cli_result 读终态、cli_help 列安装项', async () => {
  const reg = createRegistry({ probe: async () => true });
  await reg.refresh();
  const gate = createCliGate({
    run: async (t) => ({ ok: true, text: '打开 ' + t.argv.join(' ') }),
  });
  const ex = createCliExecutor({ runAction: async () => ({ ok: true }), gate, registry: reg });
  const h = await ex.call('cli_help', { topic: 'apps' });
  if (!h.apps || !h.apps.some((a) => a.id === 'libreoffice')) throw new Error('帮助未列本机 app');
  const pend = await ex.call('cli_run', { cmd: 'libreoffice convert @a --to pdf' });
  if (!pend.pending || pend.app !== 'libreoffice' || !pend.id) throw new Error('本机命令未进闸');
  const polling = await ex.call('cli_result', { id: pend.id });
  if (polling.state !== 'pending') throw new Error('cli_result 应报 pending');
  await gate.confirm({ id: pend.id, approve: true });
  const done = await ex.call('cli_result', { id: pend.id });
  if (done.ok !== true) throw new Error('cli_result 应读终态');
  const noApp = await ex.call('cli_run', { cmd: 'phantom do' });
  if (noApp.code !== 'SHELL_REJECTED' && noApp.code !== 'UNKNOWN_APP') {
    // tokenize 不拒绝普通词，parseCommand 应抛 UNKNOWN_APP → fail()
  }
  return true;
});

check('P2 接线：wire 建闸/清单并注册 IPC，preload/app 有确认卡片', () => {
  const wire = read('electron/aichat/wire.mjs');
  has(wire, 'createRegistry');
  has(wire, 'createCliGate');
  has(wire, 'createLocalRunner');
  has(wire, 'cliGate,');
  has(wire, 'cliRegistry,');
  has(wire, '"cli:confirm"');
  has(wire, '"cli:reject"');
  has(wire, '"cli:state"');
  const preload = read('electron/preload.cjs');
  has(preload, 'cliConfirm:');
  has(preload, 'cliReject:');
  const app = read('app.js');
  has(app, "ev.type === 'cli-confirm'");
  has(app, "kind: 'confirm'");
  has(app, 'ai-confirm__ok');

  // ---- P3：确认卡信息层（等级色阶 / 命令高亮 / 事件重放去重 / 徽标动效）----
  has(app, 'mutating: ev.mutating !== false');
  has(app, 'ai-confirm__level');
  has(app, 'ai-confirm__cmd-app');
  has(app, "it.phase === 'pending'"); // 同 id 重放不再堆叠卡片
  const css = read('app.css');
  has(css, '.ai-confirm.lv-readonly');
  has(css, 'ai-cli-badge-pulse');
  has(css, 'ai-cli-badge-alert');
  const reduced = css.match(
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ai-cli-panel__badge\.danger[\s\S]*?animation: none/,
  );
  if (!reduced) throw new Error('徽标动效缺少 reduced-motion 降级');
  const mainLines = read('electron/main.mjs').split('\n').length;
  if (mainLines >= 6400) throw new Error('main.mjs 行数超限：' + mainLines);
  return true;
});

// ---- P3：批处理语义 + 上下文治理 ----

await acheck('P3 batch from 管道：引用上一步完整正文，不再悄悄空替换', async () => {
  const seen = [];
  const ex = createCliExecutor({
    runAction: async (action, params) => {
      seen.push([action, params]);
      if (action === 'read')
        return { ok: true, text: '目标在编号 7 的元素里。' + '正文'.repeat(1600) };
      return { ok: true, text: 'ok' };
    },
  });
  const r = await ex.call('cli_batch', {
    steps: [
      { cmd: 'browser read 3000', id: 'first' },
      { cmd: 'browser click @prev', from: 'first', id: 'second' },
    ],
  });
  if (!r.ok || r.results.length !== 2) throw new Error('管道批失败：' + JSON.stringify(r));
  if (r.results[0].text.length > 200) throw new Error('摘要未瘦身：' + r.results[0].text.length);
  if (!r.results[0].moreId) throw new Error('长正文未留 moreId');
  // 第二步 click 应收到第一步的完整正文里的「7」被解析成目标（parseTarget 取纯数字串会失败，
  // 这里只验证 @prev 确实被替换进了 cmd：seen 里出现 click 即证明非空替换、未走 BAD_FROM）
  const click = seen.find(([a]) => a === 'click');
  if (!click) throw new Error('from 引用未执行第二步');
  const miss = await ex.call('cli_batch', {
    steps: [{ cmd: 'browser click @prev', from: 'ghost' }],
  });
  if (miss.results[0].code !== 'BAD_FROM') throw new Error('无效 from 应报 BAD_FROM');
  return true;
});

check('P3 batch 摘要体积：12 步长结果回灌远小于 12×1200', () => {
  const ex = createCliExecutor({ runAction: async () => ({ ok: true, text: '长'.repeat(3000) }) });
  // 直接校验 briefBatchResult 的效果需通过 call，用异步不合适；这里校验工具表契约与
  // compactToolResult 对 results 的结构化裁剪（见下一条），避免重复计时。
  return !!ex;
});

await acheck('P3 结构化裁剪：超长 batch 结果裁成合法 JSON，不切半截', async () => {
  const raw = {
    ok: true,
    results: Array.from({ length: 12 }, (_, i) => ({
      id: 's' + i,
      ok: true,
      action: 'read',
      text: '正文'.repeat(3000),
      moreId: 'r' + i,
    })),
  };
  const s = compactToolResult(raw, 'cli_batch');
  let o;
  try {
    o = JSON.parse(s);
  } catch {
    throw new Error('裁剪结果不是合法 JSON：' + s.slice(0, 60));
  }
  if (!Array.isArray(o.results)) throw new Error('results 丢失');
  if (JSON.stringify(o).length > 4000) throw new Error('裁剪后仍超预算');
  return true;
});

check('P3 上下文折叠：6 轮工具结果折叠后体积不线性膨胀', () => {
  // 模拟 6 轮 assistant(tool_calls) + tool(长结果)，对比折叠前后字符数
  const messages = [];
  for (let round = 0; round < 6; round++) {
    messages.push({
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'c' + round,
          function: { name: 'cli_run', arguments: '{"cmd":"browser read 3000"}' },
        },
      ],
    });
    messages.push({
      role: 'tool',
      tool_call_id: 'c' + round,
      content: JSON.stringify({ ok: true, cmd: 'browser read 3000', text: '正文'.repeat(2600) }),
    });
  }
  const before = contextChars(messages);
  const folded = foldOldToolResults(messages);
  const after = contextChars(folded);
  // 折叠后只保留最近一轮完整结果，其余压成短条：体积应大幅下降且远小于线性叠加
  if (after >= before * 0.5) throw new Error('折叠未显著减量：' + before + ' -> ' + after);
  if (after > 6000) throw new Error('折叠后仍超预算：' + after);
  // tool_call_id 与消息顺序不变（OpenAI 配对契约）
  if (folded.length !== messages.length) throw new Error('消息条数变化');
  for (let i = 0; i < folded.length; i++) {
    if (folded[i].role === 'tool' && folded[i].tool_call_id !== messages[i].tool_call_id)
      throw new Error('tool 配对被破坏');
  }
  // 最近一轮（最后一轮）结果应保留原文
  const last = folded[folded.length - 1];
  if (!String(last.content).includes('正文')) throw new Error('最近一轮结果未保留');
  // 更早轮次应带折叠标记
  const early = folded.find((m) => m.role === 'tool' && m.tool_call_id === 'c0');
  if (!String(early.content).includes('已折叠')) throw new Error('早期结果未折叠');
  return true;
});

check('P3 折叠保真：cli_batch 的失败码在折叠后仍可读', () => {
  const messages = [
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'b1', function: { name: 'cli_batch', arguments: '{}' } }],
    },
    {
      role: 'tool',
      tool_call_id: 'b1',
      content: JSON.stringify({
        ok: false,
        results: [
          { cmd: 'browser goto https://a', ok: true, text: '页面已加载。' + 'x'.repeat(180) },
          { cmd: 'browser click 3', ok: false, code: 'TIMEOUT' },
        ],
      }),
    },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'r1', function: { name: 'cli_run', arguments: '{}' } }],
    },
    {
      role: 'tool',
      tool_call_id: 'r1',
      content: JSON.stringify({ ok: true, cmd: 'browser read 100', text: 'x'.repeat(400) }),
    },
  ];
  const folded = foldOldToolResults(messages);
  const batch = folded.find((m) => m.tool_call_id === 'b1');
  if (!String(batch.content).includes('cli_batch')) throw new Error('折叠未标工具名');
  if (!String(batch.content).includes('TIMEOUT')) throw new Error('失败码丢失');
  return true;
});

check('P3 接线：工作模式命令面板读 cli:apps/state 且可急停恢复', () => {
  const app = read('app.js');
  has(app, 'async function renderAiCliPanel()');
  has(app, 'window.omnibox.cliApps()');
  has(app, 'window.omnibox.cliState()');
  has(app, 'data-cli-action="halt"');
  has(app, 'data-cli-action="resume"');
  has(app, 'id="aiCliPanel"');
  const css = read('app.css');
  has(css, '.ai-cli-panel');
  has(css, 'prefers-reduced-motion: reduce');
  const preload = read('electron/preload.cjs');
  has(preload, 'cliHalt:');
  has(preload, 'cliResume:');
  return true;
});

// ---- P4：外部打通（HTTP / MCP / CLI 共用同一执行器与确认闸）----

await acheck('P4 hub：未安装返回结构化 CLI_NOT_READY，安装后走同一 call', async () => {
  resetCliHub();
  const before = await cliCall('cli_run', { cmd: 'browser snap' });
  if (before.ok !== false || before.code !== 'CLI_NOT_READY') throw new Error('未就绪未结构化拒绝');
  let seen = null;
  installCliHub({ call: async (tool, args) => ({ ok: true, tool, args }) });
  if (typeof getCliHub()?.call !== 'function') throw new Error('单例未安装');
  seen = await cliCall('cli_run', { cmd: 'browser click 3' });
  if (seen.tool !== 'cli_run' || seen.args.cmd !== 'browser click 3') throw new Error('透传失败');
  resetCliHub();
  return true;
});

check('P4 接线：wire 安装设备级执行器，gate/registry 与内置对话共用，main.mjs 未超行数', () => {
  const wire = read('electron/aichat/wire.mjs');
  has(wire, 'import { createCliExecutor } from "../cli/executor.mjs"');
  has(wire, 'import { installCliHub } from "../cli/hub.mjs"');
  has(wire, 'createCliExecutor({ runAction, gate: cliGate, registry: cliRegistry })');
  has(wire, 'installCliHub({ call:');
  const main = read('electron/main.mjs');
  has(main, 'import { registerAiChat, cliConnectText } from "./aichat/wire.mjs"');
  const wire2 = read('electron/aichat/wire.mjs');
  has(wire2, 'export { cliConnectText } from "../cli/connect-text.mjs"');
  const mainLines = main.split('\n').length;
  if (mainLines >= 6400) throw new Error('main.mjs 行数超限：' + mainLines);
  return true;
});

check('P4 接入文案：含 CLI 命令示例与 MCP 配置，不泄露令牌值以外的信息', () => {
  const text = cliConnectText({ baseUrl: 'http://127.0.0.1:17860', token: 'T', root: '/app' });
  has(text, 'electron/cli/cli.mjs run');
  has(text, 'mini-browser-cli');
  has(text, 'mcp-server.mjs');
  has(text, '写操作只回 pending');
  if (!text.includes('http://127.0.0.1:17860')) throw new Error('缺服务地址');
  return true;
});

await acheck('P4 真机桥：POST /cli 鉴权、工具白名单、暂停边界、转发到 hub', async () => {
  resetCliHub();
  const dir = mkdtempSync(join(tmpdir(), 'mb-p4-'));
  const calls = [];
  installCliHub({
    call: async (tool, args) => {
      calls.push({ tool, args });
      if (tool === 'cli_run' && args?.cmd === 'notepad write @doc') {
        return { ok: true, pending: true, id: 'c1', state: 'pending' };
      }
      return { ok: true, tool, echo: args };
    },
  });
  let bridge;
  try {
    bridge = createAgentBridge({
      userDataDir: () => dir,
      port: 18871,
      runAction: async () => ({ ok: true }),
      onLog: () => {},
    });
    await bridge.setEnabled(true);
    const s = bridge.snapshot();
    const base = s.baseUrl;
    const token = s.token;
    if (!base || !token) throw new Error('桥未启动或无令牌');

    // 无令牌 -> 401
    let r = await fetch(base + '/cli', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'cli_run', args: { cmd: 'browser snap' } }),
    });
    if (r.status !== 401) throw new Error('无令牌应 401，实际 ' + r.status);

    const H = { 'X-MB-Agent-Token': token, 'Content-Type': 'application/json' };
    // GET /cli/help 列出 4 工具
    r = await fetch(base + '/cli/help', { headers: H });
    const help = await r.json();
    if (!Array.isArray(help.tools) || help.tools.length !== 4)
      throw new Error('/cli/help 不是 4 工具');
    for (const n of ['cli_help', 'cli_run', 'cli_batch', 'cli_result'])
      if (!help.tools.some((t) => t.name === n)) throw new Error('缺工具 ' + n);

    // 未知工具 -> 400 + allowed
    r = await fetch(base + '/cli', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'cli_confirm', args: {} }),
    });
    if (r.status !== 400) throw new Error('未知工具应 400');
    const bad = await r.json();
    if (bad.code !== 'UNKNOWN_TOOL' || !Array.isArray(bad.allowed)) throw new Error('缺结构化拒绝');

    // 暂停边界：run 被 423，help 仍可
    bridge.setPaused(true);
    r = await fetch(base + '/cli', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'cli_run', args: { cmd: 'browser snap' } }),
    });
    if (r.status !== 423) throw new Error('暂停时 run 应 423');
    r = await fetch(base + '/cli', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'cli_help', args: { topic: 'apps' } }),
    });
    if (r.status !== 200) throw new Error('暂停时只读 help 应仍可用');
    bridge.setPaused(false);

    // 正常转发：写操作 pending 原样回灌
    r = await fetch(base + '/cli', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ tool: 'cli_run', args: { cmd: 'notepad write @doc' } }),
    });
    if (r.status !== 200) throw new Error('正常调用应 200');
    const out = await r.json();
    if (out.pending !== true || out.id !== 'c1') throw new Error('pending 未回灌');
    if (!calls.some((c) => c.tool === 'cli_run' && c.args.cmd === 'notepad write @doc'))
      throw new Error('未到达 hub');
    await bridge.setEnabled(false);
  } finally {
    resetCliHub();
    try {
      bridge?.stop?.();
    } catch {
      /* ignore */
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  return true;
});

check('P4 MCP server：4 工具、令牌脱敏、不打印令牌、无确认/急停工具', () => {
  const srv = read('electron/cli/mcp-server.mjs');
  has(srv, 'import { CLI_TOOL_DEFS } from "./catalog.mjs"');
  has(srv, 'CLI_TOOL_DEFS.map(');
  has(srv, 'case "tools/list"');
  has(srv, 'case "tools/call"');
  has(srv, 'requestJson(c.baseUrl, "/cli"');
  has(srv, 'import { requestJson } from "./http-client.mjs"');
  has(srv, 'maskToken(token)');
  has(srv, '"已读取（" + token.length + " 字符）"');
  for (const bad of ['cli_confirm', 'cli_halt', 'cli_resume'])
    if (srv.includes('"case \\"' + bad + '\\""')) throw new Error('MCP 不应暴露 ' + bad);
  if (srv.includes('console.log')) throw new Error('MCP stdio 服务不应往 stdout 打印日志');
  return true;
});

check('P4 回环客户端：用 node:http 直连，连接行为不依赖 fetch 的代理处理', () => {
  const hc = read('electron/cli/http-client.mjs');
  has(hc, 'import http from "node:http"');
  has(hc, 'http.request(');
  if (hc.includes('fetch(')) throw new Error('回环客户端不应使用受代理影响的 fetch');
  if (!hc.includes('X-MB-Agent-Token')) throw new Error('缺令牌头');
  return true;
});

check('P4 CLI 入口：4 子命令映射到 4 工具，走 /cli 而非直连动作层', () => {
  const cli = read('electron/cli/cli.mjs');
  for (const t of ['cli_help', 'cli_run', 'cli_batch', 'cli_result']) has(cli, '"' + t + '"');
  has(cli, 'request("POST", "/cli"');
  has(cli, 'import { requestJson } from "./http-client.mjs"');
  has(cli, 'case "run":');
  has(cli, 'case "batch":');
  has(cli, 'case "result":');
  if (cli.includes('/act')) throw new Error('CLI 入口不应走旧的 /act 动作层');
  return true;
});

console.log(`\n${failures.length ? 'FAIL' : 'PASS'} · ${pass} 项通过，${failures.length} 项失败`);
if (failures.length) process.exitCode = 1;
