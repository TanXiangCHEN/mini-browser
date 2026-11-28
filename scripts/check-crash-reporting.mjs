#!/usr/bin/env node
/**
 * P3 崩溃上报自检：重点不是「能发出去」，而是「不该发时一个字节都不发」。
 * 全程纯 Node + 临时目录，不启动 Electron、不访问网络。
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCrashReporter, sanitizeCrashEvent } from '../electron/reporting/crash.mjs';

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
  const d = mkdtempSync(join(tmpdir(), `mb-crash-${tag}-`));
  tmpRoots.push(d);
  return d;
};
const response = () => ({ ok: true, status: 200, body: { cancel: async () => {} } });

console.log('[P3] 崩溃上报 -------------------------------------------');

check('事件白名单：URL / 标题 / 堆栈 / 消息 / cookie 全部丢弃', () => {
  const e = sanitizeCrashEvent(
    {
      reason: 'crashed',
      process: 'renderer',
      url: 'https://secret.example/token=abc',
      title: '内部文档',
      stack: 'Error: secret at C:\\Users\\alice\\file.js',
      message: 'password=1234',
      cookie: 'session=xyz',
      input: '信用卡 1234',
      cohorts: ['p3.crashDetails', 'https://evil.example', 'C:\\secret'],
      exitCode: 99999,
    },
    { version: '0.1.76', platform: 'win32', arch: 'x64', installId: 'install-abc', now: 1000 },
  );
  const text = JSON.stringify(e);
  for (const needle of [
    'secret.example',
    '内部文档',
    'alice',
    'password',
    'session',
    '信用卡',
    'evil.example',
  ]) {
    ok(!text.includes(needle), `事件里不应出现 ${needle}`);
  }
  eq(e.reason, 'crashed', '原因');
  eq(e.process, 'renderer', '进程');
  eq(e.exitCode, 255, '退出码被钳制');
  eq(e.cohorts.length, 1, '只保留合法 cohort');
  eq(e.cohorts[0], 'p3.crashDetails', 'cohort');
  eq(e.version, '0.1.76', '版本');
  eq(e.installHash.length, 12, '安装 ID 只留哈希前 12 位');
  ok(!text.includes('install-abc'), '完整安装 ID 不外泄');
});

check('未知原因 / 进程归一化，避免把自由文本写进事件', () => {
  const e = sanitizeCrashEvent({ reason: '用户说「页面炸了」并附邮箱 a@b.c', process: '??' });
  eq(e.reason, 'other', '未知原因');
  eq(e.process, 'other', '未知进程');
});

check('默认本地留痕：写盘但零请求', async () => {
  const dir = newDir('default');
  let calls = 0;
  const r = createCrashReporter({
    dir,
    installId: 'abc',
    fetchImpl: async () => {
      calls += 1;
      return response();
    },
  });
  r.record({ process: 'renderer', reason: 'oom' });
  ok(existsSync(join(dir, 'crash-events.jsonl')), '事件文件存在');
  eq(r.status().pending, 1, '待上报条数');
  eq(calls, 0, '默认零请求');
});

await checkAsync('默认 / 未同意时 flush 仍零请求', async () => {
  const dir = newDir('offline');
  let calls = 0;
  const r = createCrashReporter({
    dir,
    fetchImpl: async () => {
      calls += 1;
      return response();
    },
    env: { OMNIBOX_CRASH_ENDPOINT: 'https://report.example/v1' },
  });
  r.record({ process: 'renderer', reason: 'crashed' });
  eq(r.status().enabled, false, 'endpoint 种子不会自动同意');
  const out = await r.flush();
  eq(out.skipped, 'offline', '跳过原因');
  eq(calls, 0, '未同意时零请求');
});

check('同进程同原因 60 秒内去重，每小时限流', () => {
  let clock = 1_000_000;
  const dir = newDir('limit');
  const r = createCrashReporter({ dir, now: () => clock, installId: 'abc' });
  eq(r.record({ process: 'renderer', reason: 'crashed' }).ok, true, '第一条');
  eq(r.record({ process: 'renderer', reason: 'crashed' }).suppressed, 'duplicate', '重复被抑制');
  clock += 61_000;
  eq(r.record({ process: 'renderer', reason: 'crashed' }).ok, true, '60 秒后可再记');
  for (let i = 0; i < 9; i += 1) {
    clock += 61_000;
    r.record({ process: 'main', reason: 'uncaught-exception', errorClass: 'TypeError' });
  }
  clock += 61_000;
  eq(
    r.record({ process: 'main', reason: 'uncaught-exception' }).suppressed,
    'rate-limit',
    '每小时上限',
  );
  ok(r.status().total <= 10, '总条数不超过上限');
});

check('配置校验：远端 http 拒绝，本机回路允许', () => {
  const r = createCrashReporter({ dir: newDir('endpoint') });
  eq(
    r.configure({ enabled: true, endpoint: 'http://report.example/v1' }).ok,
    false,
    '远端 http 被拒',
  );
  const s = r.configure({ enabled: true, endpoint: 'http://127.0.0.1:8787/crash' });
  eq(s.ok, true, '本机 http 允许');
  eq(s.enabled, true, '同意状态');
  eq(r.configure({ enabled: false }).hasEndpoint, false, '关闭时清除地址');
});

await checkAsync('同意 + 合法 endpoint：只发脱敏 JSON，标记已发，冷却期内不重发', async () => {
  const dir = newDir('send');
  const calls = [];
  const r = createCrashReporter({
    dir,
    now: () => 5_000_000,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response();
    },
    installId: 'install-xyz',
    version: '0.1.76',
  });
  r.record({
    process: 'renderer',
    reason: 'crashed',
    url: 'https://bank.example/account',
    stack: 'token=abc',
    cohorts: ['p3.crashDetails'],
  });
  r.configure({ enabled: true, endpoint: 'https://report.example/api/crash' });
  const out = await r.flush({ force: true });
  eq(out.sent, 1, '本次发送条数');
  eq(calls.length, 1, '请求次数');
  ok(calls[0].url.startsWith('https://report.example/'), '发往配置地址');
  eq(calls[0].init.method, 'POST', 'POST');
  const body = calls[0].init.body;
  for (const needle of ['bank.example', 'token=abc', 'account']) {
    ok(!body.includes(needle), `请求体不应含 ${needle}`);
  }
  eq(r.status().pending, 0, '已标记发送');
  eq(r.status().sentCount, 1, '累计发送计数');
  const again = await r.flush();
  eq(again.skipped, 'empty', '没有待发时不请求');
  eq(calls.length, 1, '没有额外请求');
});

await checkAsync('上报失败保留队列，下次可重试', async () => {
  const dir = newDir('retry');
  let n = 0;
  const r = createCrashReporter({
    dir,
    now: () => 9_000_000 + n * 120_000,
    fetchImpl: async () => {
      n += 1;
      return n === 1 ? { ok: false, status: 503, body: { cancel: async () => {} } } : response();
    },
  });
  r.record({ process: 'renderer', reason: 'oom' });
  r.configure({ enabled: true, endpoint: 'https://report.example/crash' });
  eq((await r.flush()).ok, false, '第一次失败');
  eq(r.status().pending, 1, '队列保留');
  eq((await r.flush()).sent, 1, '第二次重试成功');
  eq(r.status().pending, 0, '重试后清空待发');
});

check('清空本地记录', () => {
  const r = createCrashReporter({ dir: newDir('clear') });
  r.record({ process: 'renderer', reason: 'crashed' });
  eq(r.clear().total, 0, '清空后条数');
});

for (const d of tmpRoots.splice(0)) {
  try {
    rmSync(d, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响门禁结论 */
  }
}

console.log(`[crash] ${passed}/${passed + failures.length} 项通过`);
if (failures.length) {
  console.log('[crash] 失败：' + failures.join(' | '));
  process.exit(1);
}
