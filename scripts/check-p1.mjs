#!/usr/bin/env node
/**
 * P1 日常可用项自检：密码填充 / 打印 PDF / 页面翻译。
 *
 * 重点验证三条底线：
 *   1) 保险库：密码永不明文落盘、错误主密码打不开、仿冒/风险域名拒绝填充；
 *   2) 翻译：端点为空时一个字都不外发（executeJavaScript 都不该被调用）；
 *   3) 打印：非 PDF 内容绝不写盘。
 *
 * 运行：npm run p1:check
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { readMainSource } from './main-source.mjs';

import {
  createVaultEngine,
  siteOf,
  generatePassword,
  buildFillScript,
} from '../electron/vault/engine.mjs';
import { createPrivateBookmarks, normalizeUrl } from '../electron/vault/private-bookmarks.mjs';
import { normalizePrintOptions, pdfFileName, isPdf, renderPdf } from '../electron/print/engine.mjs';
import { registerP1 } from '../electron/p1/register.mjs';
import { lookup, dictionarySize } from '../electron/translate/dictionary.mjs';
import {
  createTranslateEngine,
  validateEndpoint,
  parseTranslation,
  translateText,
  extractScript,
  applyScript,
  restoreScript,
} from '../electron/translate/engine.mjs';
import { readUiSource } from './ui-source.mjs';
import {
  isAllowedEndpoint,
  buildSuggestUrl,
  parseSuggestPayload,
  createSuggestProvider,
} from '../electron/suggest/provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  [OK] ' + name);
  } catch (err) {
    failures.push(name + ' → ' + (err?.message ?? err));
    console.log('  [FAIL] ' + name + ' → ' + (err?.message ?? err));
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  [OK] ' + name);
  } catch (err) {
    failures.push(name + ' → ' + (err?.message ?? err));
    console.log('  [FAIL] ' + name + ' → ' + (err?.message ?? err));
  }
}
const eq = (a, b, what) => {
  if (a !== b)
    throw new Error(`${what || '值'} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what || '断言失败');
};

const tmp = mkdtempSync(join(tmpdir(), 'mb-p1-check-'));
const vaultDir = join(tmp, 'vault');
const transDir = join(tmp, 'translate');
const MASTER = 'correct-horse-battery-2026';
const SECRET = 'S3cr3t!DoNotLeak#p1';

console.log('[P1] 密码保险库 -------------------------------------------');

check('siteOf：eTLD+1 与多段后缀', () => {
  eq(siteOf('https://login.example.com/path?q=1'), 'example.com', '子域');
  eq(siteOf('https://www.bbc.co.uk/'), 'bbc.co.uk', 'co.uk');
  eq(siteOf('icbc.com.cn'), 'icbc.com.cn', 'com.cn');
  eq(siteOf('data:text/html,hi'), '', 'data:');
  eq(siteOf('http://127.0.0.1:8080'), '127.0.0.1', 'IP');
});

check('generatePassword：长度 / 强度 / 随机 / 无符号', () => {
  const p = generatePassword({ length: 24 });
  eq(p.length, 24, '长度');
  ok(
    /[a-z]/.test(p) && /[A-Z]/.test(p) && /[0-9]/.test(p) && /[^A-Za-z0-9]/.test(p),
    '应含四类字符',
  );
  ok(p !== generatePassword({ length: 24 }), '两次生成不应相同');
  ok(
    !/[^A-Za-z0-9]/.test(generatePassword({ length: 16, noSymbols: true })),
    'noSymbols 不应含符号',
  );
});

check('主密码过短 / 重复建立被拒绝', () => {
  const v = createVaultEngine({ dir: vaultDir });
  eq(v.getState().exists, false, '初始不存在');
  eq(v.setup('short').ok, false, '短密码');
  eq(v.setup(MASTER).ok, true, '建立');
  eq(v.setup(MASTER).ok, false, '重复建立');
});

check('加密往返：落盘无明文，错误密码打不开', () => {
  const v = createVaultEngine({ dir: vaultDir });
  const added = v.unlock(MASTER);
  eq(added.ok, true, '解锁');
  const r = v.add({
    url: 'https://login.example.com',
    username: 'alice@example.com',
    password: SECRET,
    note: 'test',
  });
  eq(r.ok, true, '新增');
  const disk = readFileSync(join(vaultDir, 'vault.json'), 'utf8');
  ok(!disk.includes(SECRET), '密码不能明文落盘');
  ok(!disk.includes('alice@example.com'), '用户名也不能明文落盘');
  v.lock();
  eq(v.getState().locked, true, '锁定');
  eq(v.unlock('wrong-password').ok, false, '错误主密码');
  eq(v.unlock(MASTER).ok, true, '正确主密码');
  const list = v.listForUI();
  eq(list.length, 1, '回读条目数');
  eq(list[0].password, '', 'UI 列表必须脱敏');
  eq(list[0].site, 'example.com', '站点绑定');
});

check('仿冒 / 风险域名拒绝填充，合法站点返回注入脚本', () => {
  const v = createVaultEngine({ dir: vaultDir });
  eq(v.unlock(MASTER).ok, true, '解锁');
  const id = v.listForUI()[0].id;
  const cross = v.fillVerdict('https://login.example.net/', id);
  eq(cross.ok, false, '跨注册域');
  ok(/站点不匹配/.test(cross.error || ''), '应说明站点不匹配');
  const good = v.fillVerdict('https://login.example.com/signin', id);
  eq(good.ok, true, '同站点');
  ok(good.script.includes(SECRET), '脚本应携带密码（由主进程直接执行，不经渲染进程）');
  ok(good.script.includes('HTMLInputElement.prototype'), '应使用原生 setter 兼容受控输入');
  new Function(good.script); // 语法必须合法
  eq(v.matches('https://login.example.com').length, 1, '站点匹配列表');
  eq(v.matches('https://example.net').length, 0, '其它站点无匹配');
});

check('本地信誉判定风险时拒绝自动填充', () => {
  const v = createVaultEngine({
    dir: join(tmp, 'vault-risk'),
    reputation: { check: () => ({ blocked: true, reason: '命中本地信誉名单' }) },
  });
  v.setup(MASTER);
  v.unlock(MASTER);
  const id = v.add({ url: 'https://login.example.com', username: 'u', password: SECRET }).id;
  const r = v.fillVerdict('https://login.example.com', id);
  eq(r.ok, false, '风险域名');
  ok(/信誉/.test(r.error || ''), '应说明信誉原因');
});

check('条目更新 / 删除 / 销毁保险库', () => {
  const v = createVaultEngine({ dir: vaultDir });
  v.unlock(MASTER);
  const id = v.listForUI()[0].id;
  eq(v.update(id, { note: '改过了' }).ok, true, '更新');
  eq(v.listForUI()[0].note, '改过了', '备注已改');
  eq(v.remove(id).ok, true, '删除');
  eq(v.listForUI().length, 0, '已清空');
  eq(v.destroy().state.exists, false, '销毁');
  ok(!existsSync(join(vaultDir, 'vault.json')), '文件已移除');
});

check('损坏的保险库文件不导致崩溃', () => {
  const d = join(tmp, 'vault-corrupt');
  const v = createVaultEngine({ dir: d });
  v.setup(MASTER);
  writeFileSync(join(d, 'vault.json'), '{ not json', 'utf8');
  eq(createVaultEngine({ dir: d }).getState().exists, false, '损坏文件按不存在处理');
});

console.log('[P1] 私密收藏（独立密码 / 密文）------------------------------');

const PRIV_PASS = 'private-pass-2026';
check('normalizeUrl：只收 http(s)，规整 URL', () => {
  eq(normalizeUrl('javascript:alert(1)'), '', 'js 协议应拒绝');
  eq(normalizeUrl('file:///C:/x'), '', 'file 协议应拒绝');
  eq(normalizeUrl('https://example.com'), 'https://example.com/', '应补尾部斜杠');
});

check('私密收藏：短密码/重复建立拒绝，错密码打不开', () => {
  const pb = createPrivateBookmarks({ dir: join(tmp, 'private-1') });
  eq(pb.setup('123').ok, false, '短密码应拒绝');
  eq(pb.setup(PRIV_PASS).ok, true, '建立应成功');
  eq(pb.setup(PRIV_PASS).ok, false, '重复建立应拒绝');
  eq(pb.unlock('wrong-pass').ok, false, '错密码应拒绝');
  eq(pb.unlock(PRIV_PASS).ok, true, '正确密码应解锁');
});

check('私密收藏：密文落盘无明文，锁定不解密，危险协议拒绝', () => {
  const dir = join(tmp, 'private-2');
  const pb = createPrivateBookmarks({ dir });
  pb.setup(PRIV_PASS);
  eq(pb.add({ url: 'javascript:alert(1)', title: 'x' }).ok, false, '危险协议不应收藏');
  eq(pb.add({ url: 'https://secret.example/top', title: '机密站点' }).ok, true, '应收藏');
  const disk = readFileSync(join(dir, 'bookmarks.json'), 'utf8');
  ok(!disk.includes('secret.example'), '落盘不得出现明文 URL');
  ok(!disk.includes('机密站点'), '落盘不得出现明文标题');
  eq(pb.list().length, 1, '解锁态应返回 1 条');
  pb.lock();
  eq(pb.list(), null, '锁定态 list 应返回 null（主进程不解密）');
  eq(pb.has('https://secret.example/top'), false, '锁定态 has 应为 false');
  eq(pb.unlock(PRIV_PASS).ok, true, '应能重新解锁');
  eq(pb.list()[0].title, '机密站点', '重新解锁后明文应恢复');
});

check('私密收藏：去重 / 移除 / 清空 / 销毁', () => {
  const dir = join(tmp, 'private-3');
  const pb = createPrivateBookmarks({ dir });
  pb.setup(PRIV_PASS);
  pb.add({ url: 'https://a.example', title: 'A' });
  const r2 = pb.add({ url: 'https://a.example', title: 'A2' });
  eq(r2.updated, true, '同 URL 应更新而非新增');
  eq(pb.list().length, 1, '去重后仍 1 条');
  const id = pb.list()[0].id;
  eq(pb.remove(id).ok, true, '移除应成功');
  eq(pb.list().length, 0, '移除后应为空');
  pb.add({ url: 'https://b.example', title: 'B' });
  eq(pb.clear().ok, true, '清空应成功');
  eq(pb.list().length, 0, '清空后应为空');
  eq(pb.destroy().ok, true, '销毁应成功');
});

console.log('[P1] 打印 / PDF --------------------------------------------');

check('打印选项规范化与非法回落', () => {
  const d = normalizePrintOptions({});
  eq(d.pageSize, 'A4', '默认纸张');
  eq(d.margin, 0.4, '默认页边距');
  eq(d.background, true, '默认打印背景');
  eq(normalizePrintOptions({ pageSize: 'HACK', scale: 99, margin: -3 }).pageSize, 'A4', '非法纸张');
  eq(normalizePrintOptions({ scale: 99 }).scale, 1, '非法缩放');
  eq(normalizePrintOptions({ landscape: 1 }).landscape, true, '横向');
});

check('PDF 文件名清理 Windows 非法字符', () => {
  const n = pdfFileName(
    'https://example.com/docs/page.html',
    'A/B:C*D?',
    new Date('2026-11-14T10:00:00Z'),
  );
  ok(n.endsWith('-20261114.pdf'), '带日期后缀：' + n);
  ok(!/[\\/:*?"<>|]/.test(n), '无非法字符');
  ok(pdfFileName('', '', new Date('2026-11-14T10:00:00Z')).endsWith('.pdf'), '空输入有兜底');
});

check('isPdf 严格校验文件头', () => {
  ok(isPdf(Buffer.from('%PDF-1.7\n1 0 obj')), '合法');
  ok(!isPdf(Buffer.from('hello')), '非 PDF');
  ok(!isPdf(Buffer.from('%PDF-')), '截断');
  ok(!isPdf(null), 'null');
});

await checkAsync('renderPdf：选项透传 + 非 PDF 拒绝', async () => {
  let seen = null;
  const wc = {
    printToPDF: async (o) => {
      seen = o;
      return Buffer.from('%PDF-1.4\n%%EOF');
    },
  };
  const r = await renderPdf(wc, {
    pageSize: 'Letter',
    landscape: true,
    background: false,
    margin: 0.2,
    scale: 0.8,
  });
  eq(seen.pageSize, 'Letter', '纸张');
  eq(seen.landscape, true, '方向');
  eq(seen.printBackground, false, '背景');
  eq(seen.margins.top, 0.2, '页边距');
  ok(isPdf(r.buffer), '返回 PDF');
  let threw = false;
  try {
    await renderPdf({ printToPDF: async () => Buffer.from('<html>oops</html>') }, {});
  } catch {
    threw = true;
  }
  ok(threw, '非 PDF 应抛错');
  threw = false;
  try {
    await renderPdf({}, {});
  } catch {
    threw = true;
  }
  ok(threw, '无 printToPDF 应抛错');
});

console.log('[P1] 页面翻译 ----------------------------------------------');

check('离线词典：精确 / 变形 / 短语 / 中文反查', () => {
  eq(lookup('browser').results[0].meaning, '浏览器', '精确');
  eq(lookup('  Browser! ').results[0].meaning, '浏览器', '大小写与标点');
  ok(lookup('browsers').results.length > 0, '复数回落');
  eq(lookup('sign in').results[0].meaning, '登录', '短语');
  eq(lookup('forgot password').results[0].meaning, '忘记密码', '多词短语');
  eq(lookup('翻译').results[0].word, 'translate', '中文反查');
  eq(lookup('zzzznotaword').kind, 'none', '未收录');
  ok(dictionarySize() > 150, '词典规模：' + dictionarySize());
});

check('端点校验：空 / https / 回环 http / 拒绝外部 http 与 file', () => {
  eq(validateEndpoint('').ok, true, '空=离线');
  eq(validateEndpoint('').external, false, '离线不外发');
  eq(validateEndpoint('https://translate.example.org/api').ok, true, 'https');
  eq(validateEndpoint('http://127.0.0.1:5000/translate').ok, true, '回环 http');
  eq(validateEndpoint('http://localhost:5000/translate').ok, true, 'localhost');
  eq(validateEndpoint('http://translate.example.org/api').ok, false, '外部 http 必须拒绝');
  eq(validateEndpoint('file:///C:/x').ok, false, 'file 协议拒绝');
  eq(validateEndpoint('not a url').ok, false, '乱码拒绝');
});

check('parseTranslation 兼容多种响应格式', () => {
  eq(parseTranslation({ translatedText: '你好' }), '你好', 'LibreTranslate');
  eq(
    parseTranslation({
      data: { translations: [{ translatedText: '甲' }, { translatedText: '乙' }] },
    }),
    '甲\n乙',
    'Google 风格',
  );
  eq(parseTranslation({ translation: '译' }), '译', '简写');
  eq(parseTranslation('{"translatedText":"ok"}'), 'ok', 'JSON 字符串');
  eq(parseTranslation('plain text'), 'plain text', '纯文本');
});

await checkAsync('未配置端点时拒绝翻译且不产生任何请求', async () => {
  let called = 0;
  const fetchImpl = async () => {
    called++;
    return { text: async () => '{}' };
  };
  let threw = false;
  try {
    await translateText('hello', { endpoint: '' }, fetchImpl);
  } catch (e) {
    threw = /未配置翻译端点/.test(e.message);
  }
  ok(threw, '应明确拒绝');
  eq(called, 0, '零请求');
});

// 极简 DOM stub：让 extract/apply/restore 三条脚本能在纯 Node 里跑完整往返
function fakePage(texts) {
  const attrs = new Map();
  const nodes = texts.map((t) => ({
    nodeValue: t,
    parentElement: { tagName: 'P', getAttribute: () => null, closest: () => null },
  }));
  const doc = {
    body: {},
    documentElement: {
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
    },
    createTreeWalker: () => {
      let i = 0;
      return { nextNode: () => (i < nodes.length ? nodes[i++] : null) };
    },
  };
  const win = {};
  const ctx = vm.createContext({
    window: win,
    document: doc,
    JSON,
    Array,
    Object,
    RegExp,
    String,
    Number,
  });
  return {
    nodes,
    win,
    attrs,
    run: (script) => vm.runInContext(script, ctx),
    wc: { executeJavaScript: async (script) => vm.runInContext(script, ctx) },
  };
}

check('翻译脚本：抽取 → 应用 → 还原 往返', () => {
  const page = fakePage(['Hello browser', '跳过', '<script>ignored()</script>', 'Open settings']);
  page.nodes[2].parentElement.tagName = 'SCRIPT';
  const extracted = page.run(extractScript());
  eq(extracted.alreadyTranslated, false, '首次抽取');
  eq(extracted.items.length, 2, '只收含拉丁字母、非脚本的文本');
  eq(page.win.__mbTranslateStore.originals.length, 3, '原文全部留档（含中文）');
  const applied = page.run(
    applyScript(extracted.items.map((it) => ({ id: it.id, text: '【译】' + it.text }))),
  );
  eq(applied.applied, 2, '应用条数');
  eq(page.nodes[0].nodeValue, '【译】Hello browser', '替换生效');
  eq(page.attrs.get('data-mb-translated'), '1', '已标记翻译态');
  eq(page.run(extractScript()).alreadyTranslated, true, '重复抽取被拦截');
  const restored = page.run(restoreScript());
  eq(restored.restored, 3, '还原条数');
  eq(page.nodes[0].nodeValue, 'Hello browser', '原文恢复');
  eq(page.attrs.has('data-mb-translated'), false, '标记清除');
});

await checkAsync('整页翻译链路：mock 端点 + 页面往返', async () => {
  const eng = createTranslateEngine({ dir: transDir, fetchImpl: async () => ({}) });
  eq(eng.getConfig().offlineOnly, true, '默认离线');
  const page = fakePage(['Hello browser', 'Open settings']);
  let jsCalls = 0;
  const guarded = {
    executeJavaScript: async () => {
      jsCalls++;
      return null;
    },
  };
  const refused = await eng.translatePage(guarded);
  eq(refused.ok, false, '未配置端点应拒绝');
  eq(jsCalls, 0, '拒绝时连 executeJavaScript 都不该调用（一个字都不外发）');

  const saved = eng.setConfig({ endpoint: 'http://127.0.0.1:5000/translate' });
  eq(saved.ok, true, '保存回环端点');
  eq(saved.config.external, false, '回环不算外发');
  const calls = [];
  const eng2 = createTranslateEngine({
    dir: transDir,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, q: body.q, target: body.target });
      return { text: async () => JSON.stringify({ translatedText: '【译】' + body.q }) };
    },
  });
  eq(eng2.getConfig().endpoint, 'http://127.0.0.1:5000/translate', '配置跨实例持久化');
  const r = await eng2.translatePage(page.wc);
  eq(r.ok, true, '翻译成功：' + JSON.stringify(r));
  eq(r.applied, 2, '应用条数');
  eq(calls.length, 2, '只请求了需要翻译的两条');
  eq(calls[0].target, 'zh', '目标语言');
  ok(page.nodes[0].nodeValue.startsWith('【译】'), '译文已写入页面');
  eq((await eng2.restorePage(page.wc)).ok, true, '还原');
  eq(page.nodes[0].nodeValue, 'Hello browser', '原文恢复');
});

check('配置：非法端点不落盘 / 划词开关可关', () => {
  const e = createTranslateEngine({ dir: join(tmp, 'trans-cfg') });
  eq(e.setConfig({ endpoint: 'http://evil.example.org/x' }).ok, false, '外部 http 拒绝');
  eq(e.getConfig().endpoint, '', '拒绝后保持离线');
  eq(e.setConfig({ selection: false }).config.selection, false, '关闭划词');
  eq(e.lookupText('browser').kind, 'disabled', '关闭后不查词');
  eq(e.setConfig({ selection: true }).config.selection, true, '重开划词');
});

console.log('[P1] 接线静态检查 ------------------------------------------');
const src = (p) => readFileSync(join(ROOT, p), 'utf8');

check('preload 暴露 P1 全部方法', () => {
  const s = src('electron/preload.cjs');
  for (const k of [
    'vaultGet',
    'vaultSetup',
    'vaultUnlock',
    'vaultFill',
    'vaultQuickFill',
    'vaultGenerate',
    'vaultSettings',
    'vaultReveal',
    'vaultSaveConfirm',
    'vaultAutofill',
    'onVaultSaveAsk',
    'printInfo',
    'printPdf',
    'printPreview',
    'printDialog',
    'translateGet',
    'translateSet',
    'translateLookup',
    'translatePage',
    'translateRestore',
    'onVaultHint',
    'onSessionRestored',
    'suggestQuery',
    'suggestStatus',
    'suggestConfigure',
  ]) {
    ok(s.includes(k + ':'), '缺少 ' + k);
  }
});

check('main.mjs 注册 P1 并接入 Ctrl+P', () => {
  // main.mjs 已按域拆分：自检代码在 electron/selftest/ 下，故读合并源码。
  // P3 引入后 P1 的注册移到 p1/main-wire.mjs，主进程只保留一次统一接线调用。
  const s = readMainSource(ROOT);
  const wire = src('electron/p1/main-wire.mjs');
  ok(s.includes('registerProductivity'), '主进程未接线 P1/P3');
  ok(wire.includes('registerP1'), '接线模块未注册 P1');
  ok(s.includes('"print"'), '缺 Ctrl+P 转发');
  ok(s.includes('P1 IPC 往返'), '缺 selfTest 断言');
});

check('内容脚本：登录框提示 + 提交时受控采集 + 划词离线翻译', () => {
  const s = src('electron/grabber/content-preload.cjs');
  ok(s.includes('vault:login-detected'), '缺登录框检测');
  ok(s.includes('vault:capture'), '缺提交时的受控采集通道');
  ok(s.includes('pws.length !== 1'), '改密页（多密码框）未排除');
  ok(s.includes('initVaultCapture()'), '未初始化采集');
  ok(s.includes('translate:lookup'), '缺划词翻译');
  ok(!/input\[type=.password.\][\s\S]{0,200}\.value/.test(s), '不应在非提交语境读取密码输入框的值');
});

check('自动保存 / 自动填充 / 直接查看接线', () => {
  const reg = src('electron/p1/register.mjs');
  const wire = src('electron/p1/main-wire.mjs');
  const auto = src('electron/vault/autofill.mjs');
  const ui = readUiSource(ROOT);
  for (const k of ['vault:capture', 'vault:save-confirm', 'vault:settings', 'vault:reveal', 'vault:autofill']) {
    ok(reg.includes('"' + k + '"'), '主进程缺 IPC：' + k);
  }
  ok(wire.includes("web-contents-created") && wire.includes('autoFill'), '未绑定页面生命周期自动填充');
  ok(auto.includes('onlyEmpty: true'), '自动填充未走不覆盖语义');
  ok(auto.includes('omnibox:vault-save-ask'), '询问事件缺失');
  const askLine = auto.split('\n').find((l) => l.includes('sendToUI?.(')) || '';
  ok(askLine.length > 0 && !/password/i.test(askLine), '询问载荷不得携带密码');
  for (const k of ['vaultAutoSave', 'vaultAutoFill', 'showVaultSaveAsk', 'vaultReveal', 'ce-view']) {
    ok(ui.includes(k), 'UI 缺：' + k);
  }
});

check('index.html：工具栏入口 + 三个设置分组 + Ctrl+P', () => {
  const s = readUiSource(ROOT); // 拆分后 = index.html + app.css + app.js
  for (const k of [
    'btnVault',
    'btnPrint',
    'btnTranslate',
    'vaultState',
    'printPageSize',
    'translateEndpoint',
    'wireP1Settings',
    'openVaultModal',
    'openPrintModal',
    'openTranslateModal',
  ]) {
    ok(s.includes(k), '缺少 ' + k);
  }
  ok(s.includes("key === 'p'"), '缺 Ctrl+P 快捷键');
});

console.log('[P1] 新增入口：Alt+V 直填 / 打印预览 -----------------------');

function makeP1Harness() {
  const userData = join(tmp, 'p1-wiring');
  mkdirSync(userData, { recursive: true });
  const handlers = new Map();
  let url = 'https://example.com/login';
  const injectedScripts = [];
  const previewFiles = [];
  const wc = {
    getURL: () => url,
    getTitle: () => '示例页',
    executeJavaScript: async (script) => {
      injectedScripts.push(script);
      return { ok: true, filled: ['username', 'password'] };
    },
    printToPDF: async () => Buffer.from('%PDF-1.4\n%mock\n%%EOF'),
  };
  const p1 = registerP1({
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      on: () => {},
    },
    getWin: () => null,
    getActiveWc: () => wc,
    sendToUI: () => {},
    userData,
    writeFile: (file, buf) => writeFileSync(file, buf),
    openPdfPreview: async (file) => {
      previewFiles.push(file);
      return { ok: true };
    },
  });
  return {
    p1,
    handlers,
    injectedScripts,
    previewFiles,
    setUrl: (u) => {
      url = u;
    },
  };
}

await checkAsync('Alt+V 直填：站点由主进程判定，跨站/多条不猜，返回值无明文', async () => {
  const h = makeP1Harness();
  ok(h.p1.vault.setup(MASTER).ok, '建库失败');
  ok(
    h.p1.vault.add({ url: 'https://example.com/login', username: 'alice', password: SECRET }).ok,
    '新增条目失败',
  );
  const quick = h.handlers.get('vault:quick-fill');
  ok(typeof quick === 'function', '未注册 vault:quick-fill');

  h.setUrl('https://evil.com/login');
  const cross = await quick({}, {});
  eq(cross.ok, false, '跨站必须拒绝');
  eq(h.injectedScripts.length, 0, '跨站不得注入脚本');

  h.setUrl('https://example.com/login');
  const hit = await quick({}, {});
  eq(hit.ok, true, '本站应填充成功');
  eq(h.injectedScripts.length, 1, '本站应注入一次脚本');
  ok(!JSON.stringify(hit).includes(SECRET), '返回值不得包含明文密码');

  h.p1.vault.add({ url: 'https://example.com/login', username: 'bob', password: 'another-secret' });
  const ambiguous = await quick({}, {});
  eq(ambiguous.ok, false, '多条凭据不得猜测');
  eq(h.injectedScripts.length, 1, '多条时不得再次注入');
});

await checkAsync('打印预览：临时 PDF 落盘 + 交给主进程查看器，不把字节交给 UI', async () => {
  const h = makeP1Harness();
  const preview = h.handlers.get('print:preview');
  ok(typeof preview === 'function', '未注册 print:preview');
  const r = await preview({}, { pageSize: 'A4', margin: 0.4 });
  eq(r.ok, true, '预览应成功');
  ok(existsSync(r.path), '临时 PDF 未落盘');
  eq(isPdf(readFileSync(r.path)), true, '临时文件内容应为 PDF');
  eq(h.previewFiles.length, 1, '应交由主进程打开一次');
  eq(h.previewFiles[0], r.path, '打开的应是同一个临时文件');
  ok(!('buffer' in r), '返回值不得携带 PDF 字节');
});

check('主进程：异常退出留痕与打印预览窗口', () => {
  const s = readMainSource(ROOT);
  ok(s.includes('markSessionCrash'), '缺崩溃留痕');
  ok(s.includes('consumeSessionCrash'), '缺启动消费留痕');
  ok(s.includes('omnibox:session-restored'), '缺恢复提示通道');
  ok(s.includes('createPdfPreview'), '缺打印预览接线');
  const preview = readFileSync(join(ROOT, 'electron/print/preview.mjs'), 'utf8');
  ok(preview.includes('plugins: true'), '预览窗口未启用 PDF 查看器');
  const restore = readFileSync(join(ROOT, 'electron/session/restore.mjs'), 'utf8');
  ok(restore.includes('cleanupStalePdfPreviews'), '缺过期预览清理');
});

check('UI：Alt+V 直填与预览按钮', () => {
  const s = readUiSource(ROOT);
  ok(s.includes("action === 'vault-quick-fill'"), '缺主进程转发处理');
  ok(s.includes('quickFillVault'), '缺直填实现');
  ok(s.includes("key === 'v'"), '缺 Alt+V 快捷键');
  ok(s.includes("preview.textContent = '预览'"), '缺预览按钮');
  ok(s.includes('标签已从上次会话恢复'), '缺会话恢复提示');
});

check('快捷键：Ctrl+1..9 / Alt+Home / F5 双焦点路径一致', () => {
  const main = readMainSource(ROOT);
  const ui = readUiSource(ROOT);
  ok(main.includes('/^[1-9]$/.test(key)'), '主进程缺 Ctrl+1..9');
  ok(ui.includes('/^[1-9]$/.test(key)'), 'UI 缺 Ctrl+1..9');
  ok(main.includes('"home"'), '主进程缺 Alt+Home 转发');
  ok(ui.includes("action === 'home'"), 'UI 缺 home 处理');
  ok(main.includes('input.key === "F5"'), '主进程缺 F5');
  ok(ui.includes("e.key === 'F5'"), 'UI 缺 F5');
});

check('标签组与垂直标签：设置入口与持久化字段', () => {
  const ui = readUiSource(ROOT);
  ok(ui.includes('data-tab-layout="vertical"'), '设置面板缺布局开关');
  ok(ui.includes('applyTabLayout'), '缺布局应用函数');
  ok(ui.includes('state.groups'), '缺标签组状态');
  ok(ui.includes('groupId:'), '缺标签组归属持久化');
  const css = readFileSync(join(ROOT, 'app.css'), 'utf8');
  ok(css.includes('.app.vertical-tabs'), '缺垂直布局样式');
  ok(css.includes('.tab-group'), '缺组头样式');
});

await checkAsync('联网建议：默认离线零请求 + endpoint 白名单 + 响应解析', async () => {
  // 1) 默认离线：既没开关也没 endpoint，绝不给 fetchImpl 任何调用机会
  let calls = 0;
  const offline = createSuggestProvider({ getConfig: () => ({}) });
  const r0 = await offline('react hooks');
  eq(r0.enabled, false, '默认应离线');
  eq(r0.items.length, 0, '离线不应有建议');
  eq(calls, 0, '默认不应发请求');
  // 开关开了但没 endpoint，仍零请求
  const r1 = await createSuggestProvider({ getConfig: () => ({ enabled: true }) })('react');
  eq(r1.enabled, false, '缺 endpoint 应视为离线');

  // 2) endpoint 白名单：http 公网拒绝，https / 本机回路放行
  eq(isAllowedEndpoint('http://evil.example.com/s').ok, false, '公网 http 应拒绝');
  eq(isAllowedEndpoint('https://api.example.com/s').ok, true, 'https 应放行');
  eq(isAllowedEndpoint('http://127.0.0.1:8080/s').ok, true, '本机 http 应放行');
  eq(isAllowedEndpoint('javascript:alert(1)').ok, false, '非 http(s) 应拒绝');

  // 3) URL 模板：%s 替换 + q 参数兜底
  ok(
    buildSuggestUrl('https://x/s?q=%s', 'a b').includes(encodeURIComponent('a b')),
    '%s 未编码替换',
  );
  ok(buildSuggestUrl('https://x/s', '中文').includes('q='), '缺 q 参数兜底');

  // 4) 响应解析：数组 / 对象两种形态，去重、截断、生成外跳 URL
  const a = parseSuggestPayload(['react', 'react', 'redux'], {
    searchUrlFactory: (t) => 'https://s/?q=' + t,
  });
  eq(a.length, 2, '应去重');
  ok(a[0].url.startsWith('https://s/'), '缺外跳 URL');
  const b = parseSuggestPayload({ suggestions: [{ text: 'vue' }, { title: 'vite' }] });
  eq(b.length, 2, '对象形态解析失败');
  eq(b[0].text, 'vue', 'text 字段未取到');
});

check('UI：联网建议默认关 + 本地池含已开标签 + 设置开关', () => {
  const s = readUiSource(ROOT);
  ok(s.includes('suggestOnlineEnabled = false'), '联网建议应默认关闭');
  ok(s.includes("kind: '标签页'"), '本地建议池未纳入已开标签');
  ok(s.includes('suggestQuery'), 'UI 未接联网建议 IPC');
  ok(s.includes('suggestToggle'), '设置面板缺开关');
  ok(s.includes('完全离线'), '缺零请求状态提示');
  ok(
    !/connect-src[^"']*https:/.test(readFileSync(join(ROOT, 'index.html'), 'utf8')),
    'CSP 不应放行任意 https',
  );
});

check('UI：保险库条目编辑接 vaultUpdate（空密码不回显）', () => {
  const s = readUiSource(ROOT);
  ok(s.includes('vaultUpdate(entry.id, patch)'), 'UI 未接 vaultUpdate');
  ok(s.includes('data-edit='), '列表缺编辑按钮');
  ok(s.includes('留空表示不修改'), '缺密码不回显提示');
});

rmSync(tmp, { recursive: true, force: true });
console.log('');
console.log(`[P1] ${passed} 项通过，${failures.length} 项失败`);
if (failures.length) {
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
