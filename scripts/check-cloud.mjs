#!/usr/bin/env node
/**
 * 毕设包云后端门禁（npm run cloud:check）
 *
 * 验证目标（对应 MiniBrowser-毕设包多人运行规划-20261212.md 的 A 纯计数口径）：
 *   - 纯函数：计数零参数/归零、回环判定、路径穿越防护、清单校验、限流
 *   - 静态源码：服务端不写访问日志、不落盘、计数 bump 不接收请求信息
 *   - 端到端：本地临时端口起真实服务，GET /latest.json 计数累加、/count 仅回环、
 *             路径穿越拒绝、安装包字节一致、限并发生效
 *
 * 只用临时目录与回环端口，不写真实 APPDATA / 不访问外网 / 不碰真实服务器。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  createCounter,
  isLoopback,
  safeInstallerName,
  validInstallerUrl,
  validateManifest,
  createConcurrencyGuard,
  createByteLimiter,
} from '../cloud/cloud-lib.mjs';
import { createCloudServer, parseArgs } from '../cloud/server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const serverSrc = readFileSync(join(ROOT, 'cloud', 'server.mjs'), 'utf8');
const libSrc = readFileSync(join(ROOT, 'cloud', 'cloud-lib.mjs'), 'utf8');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [OK] ${name}`);
  } catch (err) {
    failures.push(`${name} · ${err?.message ?? err}`);
    console.log(`  [FAIL] ${name} · ${err?.message ?? err}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
}
function eq(a, b, what) {
  if (a !== b) throw new Error(`${what || ''} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
}

console.log('[cloud] 纯函数单测');

await check('A 纯计数：bump 零参数、可累加、reset 归零', () => {
  const c = createCounter();
  eq(c.bump.length, 0, 'bump 形参数量');
  eq(c.value(), 0, '初值');
  for (let i = 0; i < 10; i += 1) c.bump();
  eq(c.value(), 10, '累加 10 次');
  c.reset();
  eq(c.value(), 0, '重启归零');
});

await check('回环判定：127.0.0.1 / 127.x / ::1 / ::ffff:127 为真，公网为假', () => {
  for (const a of ['127.0.0.1', '127.0.0.2', '::1', '::ffff:127.0.0.1']) {
    assert(isLoopback(a) === true, `应为回环：${a}`);
  }
  for (const a of ['', '8.8.8.8', '192.168.1.1', '::ffff:192.168.1.1', undefined]) {
    assert(isLoopback(a) === false, `应为非回环：${a}`);
  }
});

await check('路径穿越防护：纯 .exe 文件名才放行', () => {
  eq(safeInstallerName('MiniBrowser-0.1.166-x-nsis.exe'), 'MiniBrowser-0.1.166-x-nsis.exe', '合法名');
  for (const bad of [
    '../evil.exe',
    '..\\evil.exe',
    'a/b.exe',
    '/etc/passwd',
    'x%2f.exe',
    'x..exe',
    'setup.bat',
    '',
    'a'.repeat(300) + '.exe',
  ]) {
    assert(safeInstallerName(bad) === null, `应拒绝：${bad}`);
  }
});

await check('installerUrl 校验：仅 http(s) 且指向 /installers/', () => {
  assert(validInstallerUrl('https://49.233.78.159:8443/installers/app.exe') === true, '合法');
  for (const bad of ['ftp://host/installers/a.exe', 'https://host/other/a.exe', 'javascript:alert(1)', 'not-a-url']) {
    assert(validInstallerUrl(bad) === false, `应拒绝：${bad}`);
  }
});

await check('清单校验：最小字段集齐全才通过', () => {
  const good = {
    app: 'omnibox-queryparser',
    buildSeq: 166,
    version: '0.1.166',
    sha256: 'a'.repeat(64),
    size: 157403784,
    installerUrl: 'https://host:8443/installers/app.exe',
  };
  eq(validateManifest(good).ok, true, '合法清单');
  assert(validateManifest({ ...good, buildSeq: -1 }).ok === false, '负序号拒绝');
  assert(validateManifest({ ...good, sha256: 'xyz' }).ok === false, '坏 sha 拒绝');
  assert(validateManifest({ ...good, installerUrl: 'http://host/evil' }).ok === false, '坏 URL 拒绝');
  assert(validateManifest({ ...good, installerUrl: undefined, installerFile: 'app.exe' }).ok === true, '本地文件名兜底');
  assert(validateManifest(null).ok === false, 'null 拒绝');
});

await check('单IP限并发：到顶拒绝、释放后可再用', () => {
  const g = createConcurrencyGuard({ maxPerIp: 2 });
  const r1 = g.acquire('1.2.3.4');
  const r2 = g.acquire('1.2.3.4');
  assert(r1 && r2, '前两次应成功');
  eq(g.acquire('1.2.3.4'), null, '第三次应拒绝');
  eq(g.activeOf('1.2.3.4'), 2, '占用计数');
  r1();
  eq(g.activeOf('1.2.3.4'), 1, '释放一次');
  assert(g.acquire('1.2.3.4') !== null, '释放后再取应成功');
  r2();
});

await check('字节限速：令牌桶先快后等待', () => {
  const b = createByteLimiter({ bytesPerSecond: 1024 });
  eq(b.take(512), 0, '桶内够，不等待');
  assert(b.take(1024) > 0, '超出桶容量，应等待');
});

await check('CLI 参数解析：端口越界拒绝', () => {
  const cfg = parseArgs(['--root', '.', '--port', '8443']);
  eq(cfg.port, 8443, '端口');
  let threw = false;
  try {
    parseArgs(['--port', '99999']);
  } catch {
    threw = true;
  }
  assert(threw, '越界端口应抛错');
});

await check('CLI 参数解析：限速与并发合法值', () => {
  const cfg = parseArgs([
    '--root', '.', '--port', '8443',
    '--bytes-per-second', '450000', '--max-per-ip', '1',
  ]);
  eq(cfg.bytesPerSecond, 450000, 'bytesPerSecond');
  eq(cfg.maxPerIp, 1, 'maxPerIp');
});

await check('CLI 参数解析：限速与并发非法值拒绝', () => {
  const cases = [
    ['--bytes-per-second', '0'],
    ['--bytes-per-second', '-1'],
    ['--bytes-per-second', 'abc'],
    ['--max-per-ip', '0'],
    ['--max-per-ip', '1.5'],
  ];
  for (const args of cases) {
    let threw = false;
    try {
      parseArgs(args);
    } catch {
      threw = true;
    }
    assert(threw, `非法参数应抛错：${args.join(' ')}`);
  }
});

console.log('[cloud] 静态源码断言（零存储不变量）');

await check('计数 bump() 不接收请求信息', () => {
  assert(/bump\(\)\s*\{/.test(libSrc), 'bump 应无形参');
  assert(/\bcounter\.bump\(\);/.test(serverSrc), '服务端应零参调用 bump');
  assert(!/counter\.bump\([^)]/.test(serverSrc), '不得给 bump 传参');
});

await check('服务端不写访问日志（无 per-request console）', () => {
  const requests = serverSrc.match(/console\.(log|info|warn|error)\([^\n]*(req|request|ip|ua|remoteAddress)[^\n]*\)/gi);
  assert(!requests || requests.length === 0, '不得打印请求元数据');
});

await check('服务端不落盘（无 fs 写 / 无 sqlite）', () => {
  // 剥离块注释与行注释后再扫，避免把「不落盘」的说明文字当成写盘代码
  const code = serverSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');
  for (const needle of ['writeFile', 'appendFile', 'createWriteStream', 'sqlite', 'better-sqlite3']) {
    assert(!code.includes(needle), `不得出现 ${needle}`);
  }
});

await check('/count 仅回环可读（服务端调用 isLoopback）', () => {
  assert(/isLoopback\(req\.socket\.remoteAddress\)/.test(serverSrc), '应校验回环');
  assert(/pathname === '\/count'/.test(serverSrc), '应有 /count 分支');
});

await check('安装包走白名单文件名 + 限并发 + 限速', () => {
  assert(/safeInstallerName\(decoded\)/.test(serverSrc), '应校验文件名');
  assert(/guard\.acquire\(ip\)/.test(serverSrc), '应限并发');
  assert(/limiter\.take/.test(serverSrc), '应限速');
});

await check('package.json 与 verify-all 已接入 cloud:check', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  eq(pkg.scripts['cloud:check'], 'node scripts/check-cloud.mjs', 'cloud:check 脚本');
  const verify = readFileSync(join(ROOT, 'scripts', 'verify-all.mjs'), 'utf8');
  assert(verify.includes('cloud:check'), 'verify-all 应含 cloud:check');
});

console.log('[cloud] 端到端（临时端口 + 临时目录）');

const tmp = mkdtempSync(join(tmpdir(), 'mb-cloud-'));
let srv;
try {
  const installers = join(tmp, 'installers');
  mkdirSync(installers, { recursive: true });
  const payload = Buffer.from('FAKE-NSIS-PAYLOAD-FOR-CLOUD-CHECK-' + 'x'.repeat(2000));
  const installerName = 'MiniBrowser-0.1.166-test-nsis.exe';
  writeFileSync(join(installers, installerName), payload);
  const digest = createHash('sha256').update(payload).digest('hex');
  const manifest = {
    app: 'omnibox-queryparser',
    buildSeq: 166,
    version: '0.1.166',
    installerFile: installerName,
    sha256: digest,
    size: payload.length,
  };
  writeFileSync(join(tmp, 'latest.json'), JSON.stringify(manifest));

  srv = createCloudServer({
    root: tmp,
    host: '127.0.0.1',
    port: 0, // 系统分配临时端口
    maxPerIp: 1,
    bytesPerSecond: 8 * 1024 * 1024,
  });
  await srv.listen();
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;

  const get = async (path, root = base) => {
    const res = await fetch(root + path);
    const buffer = Buffer.from(await res.arrayBuffer());
    return { status: res.status, text: buffer.toString('utf8'), buffer };
  };

  // 注意：Node fetch 可能复用连接，下面按序 await，计数可精确断言。
  await check('端到端：GET /latest.json 逐次累加计数', async () => {
    const r1 = await get('/latest.json');
    eq(r1.status, 200, '首次状态');
    eq(JSON.parse(r1.text).buildSeq, 166, '清单内容');
    await get('/latest.json');
    await get('/latest.json');
    const c = await get('/count');
    eq(c.status, 200, '/count 状态');
    eq(JSON.parse(c.text).count, 3, '计数=3');
  });

  await check('端到端：/count 返回体只含 count（无 ip/ua/时间）', async () => {
    const c = await get('/count');
    const obj = JSON.parse(c.text);
    eq(Object.keys(obj).join(','), 'count', '只一个字段');
  });

  await check('端到端：路径穿越请求被拒（400/404）', async () => {
    for (const p of ['/installers/..%2Fevil.exe', '/installers/%2e%2e%2Fevil.exe', '/installers/setup.bat']) {
      const r = await get(p);
      assert(r.status === 400 || r.status === 404, `应拒绝：${p} 实际 ${r.status}`);
    }
  });

  await check('端到端：安装包字节一致 + sha256 吻合清单', async () => {
    const r = await get('/installers/' + installerName);
    eq(r.status, 200, '下载状态');
    assert(r.buffer.equals(payload), '字节一致');
    eq(createHash('sha256').update(r.buffer).digest('hex'), digest, 'sha256');
  });

  await check('端到端：限并发 maxPerIp=1 时第二请求被 429', async () => {
    // 用大包制造并发窗口：限速调低，两个请求几乎同时发出。
    const slow = createCloudServer({
      root: tmp,
      host: '127.0.0.1',
      port: 0,
      maxPerIp: 1,
      bytesPerSecond: 1024,
    });
    await slow.listen();
    try {
      const port2 = slow.address().port;
      const url = `http://127.0.0.1:${port2}/installers/${installerName}`;
      const [a, b] = await Promise.all([fetch(url), fetch(url)]);
      const codes = [a.status, b.status].sort();
      // 抓取两个 body 避免连接挂起
      await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
      assert(codes[0] === 200 && codes[1] === 429, `期望 200/429，实际 ${codes.join('/')}`);
    } finally {
      await slow.close();
    }
  });
} finally {
  if (srv) await srv.close();
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

console.log('');
if (failures.length) {
  console.log(`[cloud] 结论：FAIL（${failures.length} 项）`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`[cloud] 结论：PASS（${passed} 项）`);
