#!/usr/bin/env node
/**
 * 匿名使用统计自检：重点不是「统计得准」，而是「关着的时候一个字节都不写、开了也只写白名单字段」。
 * 全程纯 Node + 临时目录，不启动 Electron、不访问网络。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODULES, SCHEMA, createUsageStats, sanitizeUsage } from '../electron/stats/collector.mjs';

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
const tmpRoots = [];
const newDir = (tag) => {
  const d = mkdtempSync(join(tmpdir(), `mb-stats-${tag}-`));
  tmpRoots.push(d);
  return d;
};
const FIXED = new Date(2026, 11, 14, 10, 30, 0).getTime();
const clock = () => FIXED;

console.log('[stats] 匿名使用统计 -------------------------------------');

check('默认关闭：什么都不做时不创建文件', () => {
  const dir = newDir('default');
  const usage = createUsageStats({ dir, now: clock });
  const s = usage.status();
  eq(s.enabled, false, '默认 enabled');
  eq(s.opens, 0, '默认打开次数');
  ok(!existsSync(join(dir, 'usage.json')), '默认不应创建 usage.json');
});

check('关闭态零写盘：recordOpen / recordModule 都不落盘', () => {
  const dir = newDir('off');
  const usage = createUsageStats({ dir, now: clock });
  usage.recordOpen();
  usage.recordModule('ai');
  usage.recordModule('search');
  ok(!existsSync(join(dir, 'usage.json')), '关闭态不应写文件');
  eq(usage.status().opens, 0, '关闭态打开次数');
});

check('开启后累计：打开次数 / 活跃天数 / 模块命中', () => {
  const dir = newDir('on');
  const usage = createUsageStats({ dir, now: clock });
  usage.configure({ enabled: true });
  usage.recordOpen();
  usage.recordOpen();
  usage.recordModule('ai');
  usage.recordModule('ai');
  usage.recordModule('search');
  const s = usage.status();
  eq(s.opens, 2, '打开次数');
  eq(s.activeDayCount, 1, '同一天只算一个活跃日');
  eq(s.moduleHits.ai, 2, 'ai 命中');
  eq(s.moduleHits.search, 1, 'search 命中');
  const raw = JSON.parse(readFileSync(join(dir, 'usage.json'), 'utf8'));
  eq(raw.schema, SCHEMA, 'schema');
  eq(raw.enabled, true, '落盘 enabled');
  eq(raw.counts.activeDays[0], '2026-12-14', '活跃日按本地日');
});

check('模块名白名单：未知模块被拒绝且不落盘', () => {
  const dir = newDir('module');
  const usage = createUsageStats({ dir, now: clock });
  usage.configure({ enabled: true });
  const r = usage.recordModule('https://evil.example/a?q=secret');
  eq(r.ok, false, '未知模块应失败');
  eq(r.error, 'unknown-module', '错误码');
  const text = readFileSync(join(dir, 'usage.json'), 'utf8');
  ok(!text.includes('evil'), '文件里不应出现未知模块内容');
  ok(MODULES.length >= 3, '模块枚举不应被清空');
});

check('字段白名单：落盘文本不含 URL / 标题 / 查询词 / 正文', () => {
  const dir = newDir('fields');
  const usage = createUsageStats({ dir, now: clock });
  usage.configure({ enabled: true });
  usage.recordOpen();
  usage.recordModule('ai');
  const text = readFileSync(join(dir, 'usage.json'), 'utf8');
  for (const needle of ['url', 'title', 'query', 'text', 'hostname', 'http', '@', '\\\\']) {
    ok(!text.includes(needle), `落盘文本不应出现 ${needle}`);
  }
  const keys = Object.keys(JSON.parse(text));
  eq(
    keys.sort().join(','),
    'anonId,counts,enabled,endpoint,firstSeenAt,lastOpenAt,lastSentAt,schema,sentCount',
    '顶层字段',
  );
});

check('关闭后立即停止采集：计数与 mtime 都不再变化', () => {
  const dir = newDir('disable');
  const usage = createUsageStats({ dir, now: clock });
  usage.configure({ enabled: true });
  usage.recordOpen();
  usage.configure({ enabled: false });
  const before = statSync(join(dir, 'usage.json')).mtimeMs;
  const opensBefore = usage.status().opens;
  usage.recordOpen();
  usage.recordModule('ai');
  const after = statSync(join(dir, 'usage.json')).mtimeMs;
  eq(after, before, '关闭后 mtime');
  eq(usage.status().opens, opensBefore, '关闭后打开次数');
});

check('损坏文件容错：非法 JSON 回到安全默认且不抛错', () => {
  const dir = newDir('broken');
  writeFileSync(join(dir, 'usage.json'), '{ not json', 'utf8');
  const usage = createUsageStats({ dir, now: clock });
  const s = usage.status();
  eq(s.ok, true, 'status 仍应返回');
  eq(s.enabled, false, '损坏文件按未开启处理');
  eq(s.opens, 0, '损坏文件不给出计数');
});

check('越界钳制：非法日期 / 未知模块 / 非数字计数全部丢弃', () => {
  const s = sanitizeUsage({
    enabled: 'yes',
    firstSeenAt: -5,
    counts: {
      opens: 'abc',
      activeDays: ['2026-13-99', 'x', '2026-12-14', '2026-12-14', 12345],
      moduleHits: { ai: 'oops', search: 3, evil: 9 },
    },
    url: 'https://secret.example',
  });
  eq(s.enabled, false, 'enabled 只认布尔 true');
  eq(s.firstSeenAt, 0, '负时间被清零');
  eq(s.counts.opens, 0, '非数字计数归零');
  eq(s.counts.activeDays.join(','), '2026-12-14', '只保留合法日期且去重');
  eq(s.counts.moduleHits.search, 3, '合法模块保留');
  eq(s.counts.moduleHits.evil, undefined, '未知模块被丢弃');
  ok(!JSON.stringify(s).includes('secret'), '额外字段被丢弃');
});

check('清空：删除文件后回到未开启状态', () => {
  const dir = newDir('clear');
  const usage = createUsageStats({ dir, now: clock });
  usage.configure({ enabled: true });
  usage.recordOpen();
  ok(existsSync(join(dir, 'usage.json')), '清空前文件应存在');
  const r = usage.clear();
  eq(r.ok, true, '清空结果');
  ok(!existsSync(join(dir, 'usage.json')), '清空后文件应删除');
  eq(usage.status().enabled, false, '清空后 enabled');
});

console.log('[stats] 上报通道 -----------------------------------------');

const received = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => {
    body += c;
  });
  req.on('end', () => {
    received.push({ url: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const endpoint = `http://127.0.0.1:${server.address().port}/api/usage`;

check('端点校验：只接受 https 或本机回路', () => {
  const dir = newDir('endpoint');
  const usage = createUsageStats({ dir, now: clock });
  eq(usage.configure({ enabled: true, endpoint: 'http://example.com/api' }).ok, false, 'http 公网');
  eq(usage.configure({ enabled: true, endpoint: 'ftp://127.0.0.1/x' }).ok, false, '协议');
  eq(usage.configure({ enabled: true, endpoint: '不是地址' }).ok, false, '非 URL');
  eq(usage.configure({ enabled: true, endpoint }).ok, true, '本机 http 应允许');
  eq(usage.status().hasEndpoint, true, '端点已保存');
  eq(
    usage.configure({ enabled: true, endpoint: 'https://stat.example/api/usage' }).ok,
    true,
    'https',
  );
});

await checkAsync('关闭态不发送：flush 被跳过且零请求', async () => {
  const dir = newDir('off');
  const usage = createUsageStats({ dir, now: clock });
  const r = await usage.flush();
  eq(r.skipped, 'disabled', '关闭态上报应被跳过');
  eq(received.length, 0, '关闭态不应发出任何请求');
});

await checkAsync('未配端点不发送：skipped=no-endpoint', async () => {
  const dir = newDir('noendpoint');
  const usage = createUsageStats({ dir, now: clock });
  usage.configure({ enabled: true });
  const r = await usage.flush();
  eq(r.skipped, 'no-endpoint', '未配端点应被跳过');
  eq(received.length, 0, '未配端点不应发出请求');
});

await checkAsync('开启+端点：报文只含白名单字段并记录上报次数', async () => {
  const dir = newDir('send');
  const usage = createUsageStats({ dir, now: clock, version: '0.1.188', platform: 'win32' });
  usage.configure({ enabled: true, endpoint });
  usage.recordOpen();
  usage.recordOpen();
  usage.recordModule('ai');
  const r = await usage.flush();
  eq(r.ok, true, '上报结果');
  eq(received.length, 1, '应发出一次请求');
  const body = JSON.parse(received[0].body);
  eq(
    Object.keys(body).sort().join(','),
    'activeDays,anon,at,moduleHits,opens,platform,schema,version',
    '报文顶层字段',
  );
  eq(body.schema, SCHEMA, '报文 schema');
  ok(/^[0-9a-f]{12}$/.test(body.anon), '匿名标识应为 12 位哈希');
  eq(body.opens, 2, '报文打开次数');
  eq(body.activeDays.length, 1, '只带最近活跃日');
  eq(body.moduleHits.ai, 1, '报文模块命中');
  const text = received[0].body;
  for (const needle of ['url', 'title', 'query', 'text', 'hostname', 'secret']) {
    ok(!text.includes(needle), `报文不应包含 ${needle}`);
  }
  const after = usage.status();
  eq(after.sentCount, 1, '上报计数');
  ok(after.lastSentAt > 0, '最近上报时间应记录');
});

await checkAsync('上报失败不抛错、不虚增次数', async () => {
  const dir = newDir('fail');
  const usage = createUsageStats({
    dir,
    now: clock,
    fetchImpl: async () => ({ ok: false, status: 500 }),
  });
  usage.configure({ enabled: true, endpoint });
  const r = await usage.flush();
  eq(r.ok, false, '失败应如实返回');
  eq(usage.status().sentCount, 0, '失败不应累计上报次数');
  const boom = createUsageStats({
    dir,
    now: clock,
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  const r2 = await boom.flush();
  eq(r2.ok, false, '抛错应被捕获');
});

check('手改文件把端点写成 http 公网：读取时被丢弃', () => {
  const dir = newDir('tamper');
  const usage = createUsageStats({ dir, now: clock });
  usage.configure({ enabled: true });
  const raw = JSON.parse(readFileSync(join(dir, 'usage.json'), 'utf8'));
  raw.endpoint = 'http://evil.example/collect';
  raw.anonId = 'not-hex';
  writeFileSync(join(dir, 'usage.json'), JSON.stringify(raw), 'utf8');
  const fresh = createUsageStats({ dir, now: clock });
  eq(fresh.status().endpoint, '', '非法端点应被丢弃');
  eq(fresh.status().anonHash, '', '非法匿名标识应被丢弃');
});

server.close();

for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });

console.log('');
if (failures.length) {
  console.error(`[stats] ${passed} 通过 / ${failures.length} 失败`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`[stats] ${passed}/${passed} 通过`);
