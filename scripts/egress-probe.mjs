#!/usr/bin/env node
/**
 * 外发探针：按进程 PID 采样 TCP 连接，产出「外发 0 / 回环 N」的机器证据 JSON。
 *
 * 定位：抓包截图之外的**第二层证据**（第一层是 Wireshark，见 docs/技术底稿-零外发抓包验证.md）。
 * 截图能被质疑「你只抓了一个网卡」，探针直接读系统连接表，按 PID 归属，不依赖抓包接口。
 *
 * 用法：
 *   node scripts/egress-probe.mjs --label s1-boot --seconds 60
 *   node scripts/egress-probe.mjs --pid 1234 --pid 5678 --seconds 30 --out assets/evidence/x.json
 *   node scripts/egress-probe.mjs --self-test
 *
 * 判定口径（与底稿一致，不另立标准）：
 *   - 回环（127.0.0.0/8、::1）= 本机进程间通信，不算外发；
 *   - 局域网（10/8、172.16/12、192.168/16、169.254/16、fe80::/10）= 单独计数并告警；
 *   - 公网 = 外发，出现即退出码 1（含 SYN_SENT：连不上的外发尝试同样是证据）；
 *   - LISTENING 是监听，不参与外发判定。
 *
 * 局限（写进 JSON 的 limitations 里，不隐瞒）：只覆盖 TCP；UDP 无对端地址，DNS 需配合抓包看。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SCHEMA = 'minibrowser.egress.v1';
const DEFAULT_IMAGES = ['omnibox-queryparser.exe'];

function argValue(argv, name, fallback = '') {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}
function argList(argv, name) {
  const out = [];
  argv.forEach((a, i) => {
    if (a === name && argv[i + 1]) out.push(argv[i + 1]);
  });
  return out;
}

/** 拆 host:port；IPv6 形如 [::1]:4321 */
export function splitHostPort(addr) {
  const s = String(addr || '').trim();
  if (!s || s === '*:*' || s === '*') return { host: '', port: 0 };
  const v6 = /^\[(.+)\]:(\d+)$/.exec(s) || /^\[(.+)\]$/.exec(s);
  if (v6) return { host: v6[1], port: Number(v6[2] || 0) };
  const idx = s.lastIndexOf(':');
  if (idx < 0) return { host: s, port: 0 };
  return { host: s.slice(0, idx), port: Number(s.slice(idx + 1)) || 0 };
}

const isV4 = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h);

/** 把 ::ffff:127.0.0.1 这类映射地址折回 v4，避免被误判成公网 */
function normalizeHost(host) {
  const h = String(host || '').toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h);
  return mapped ? mapped[1] : h;
}

/** loopback / lan / public / listen / unknown —— 唯一判定入口，门禁与主流程共用 */
export function classifyRemote(host) {
  const raw = String(host || '').trim();
  if (!raw || raw === '*' || raw === '*:*') return 'listen';
  const parsed = splitHostPort(raw);
  const h = normalizeHost(parsed.host || raw);
  if (!h || h === '*' || h === '::' || h === '0.0.0.0') return 'listen';
  if (h === '::1' || h === 'localhost') return 'loopback';
  if (isV4(h)) {
    const [a, b] = h.split('.').map(Number);
    if (a === 127) return 'loopback';
    if (a === 10) return 'lan';
    if (a === 172 && b >= 16 && b <= 31) return 'lan';
    if (a === 192 && b === 168) return 'lan';
    if (a === 169 && b === 254) return 'lan';
    if (a === 0) return 'listen';
    return 'public';
  }
  if (/^fe[89ab][0-9a-f]:/.test(h)) return 'lan'; // fe80::/10 链路本地
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return 'lan'; // fc00::/7 唯一本地
  if (h === 'ffff::' || h === 'ff00::') return 'listen';
  return 'public';
}

/** 解析 netstat -ano：UDP 行没有状态列，靠「最后一段是 PID」兜住 */
export function parseNetstat(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(TCP|TCPv6|UDP|UDPv6)\s+(\S+)\s+(\S+)\s+(.*)$/i.exec(line);
    if (!m) continue;
    const proto = m[1].toUpperCase();
    const tokens = (m[4] || '').trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const pid = Number(tokens[tokens.length - 1]);
    if (!Number.isSafeInteger(pid)) continue;
    const state = tokens.length > 1 ? tokens[0].toUpperCase() : '';
    rows.push({ proto, local: m[2], remote: m[3], state, pid });
  }
  return rows;
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}` };
}

/** 按镜像名找 PID；同镜像的子进程（renderer/gpu/utility）会一并覆盖 */
export function findPids(images) {
  const pids = new Map();
  for (const image of images) {
    const r = run('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH']);
    for (const line of r.out.split(/\r?\n/)) {
      const cells = line.split('","').map((c) => c.replace(/^"|"$/g, ''));
      if (cells.length < 2) continue;
      const pid = Number(cells[1]);
      if (Number.isSafeInteger(pid) && pid > 0) pids.set(pid, image);
    }
  }
  return pids;
}

export function summarize(connections, { pids = [] } = {}) {
  const buckets = { loopback: 0, lan: 0, public: 0, listen: 0, unknown: 0 };
  const byClass = { loopback: [], lan: [], public: [] };
  for (const c of connections) {
    const kind = c.class in buckets ? c.class : 'unknown';
    buckets[kind] += 1;
    if (byClass[kind]) byClass[kind].push(c);
  }
  return {
    ...buckets,
    external: buckets.public,
    verdict: buckets.public > 0 ? 'HAS_EXTERNAL' : 'EGRESS_ZERO',
    processCount: pids.length,
    publicPeers: [...new Set(byClass.public.map((c) => c.remote))],
  };
}

function nowIso() {
  return new Date().toISOString();
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) return selfTest();

  if (process.platform !== 'win32') {
    console.error('[egress] 探针依赖 Windows netstat/tasklist；其他平台请用 ss -tunap 手工对照。');
    process.exit(3);
  }

  const label = argValue(argv, '--label', 'run');
  const seconds = Math.max(1, Number(argValue(argv, '--seconds', '60')) || 60);
  const interval = Math.max(200, Number(argValue(argv, '--interval', '1000')) || 1000);
  const images = argList(argv, '--image');
  const explicitPids = argList(argv, '--pid')
    .map((v) => Number(v))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  const outPath = argValue(argv, '--out', '');

  const pidMap = explicitPids.length
    ? new Map(explicitPids.map((pid) => [pid, 'explicit']))
    : findPids(images.length ? images : DEFAULT_IMAGES);

  if (!pidMap.size) {
    console.error(
      '[egress] 没有找到目标进程：先启动 Mini Browser，或用 --pid <主进程PID> 显式指定。',
    );
    process.exit(2);
  }

  const startedAt = nowIso();
  const first = new Map();
  let samples = 0;

  const take = () => {
    const r = run('netstat', ['-ano']);
    const rows = parseNetstat(r.out).filter((row) => pidMap.has(row.pid));
    const at = nowIso();
    for (const row of rows) {
      if (row.proto.startsWith('UDP') && row.remote === '*:*') continue;
      const kind = row.state === 'LISTENING' ? 'listen' : classifyRemote(row.remote);
      const key = `${row.pid}|${row.proto}|${row.local}|${row.remote}|${row.state}`;
      const prev = first.get(key);
      if (prev) {
        prev.hits += 1;
        prev.lastSeenAt = at;
      } else {
        first.set(key, { ...row, class: kind, hits: 1, firstSeenAt: at, lastSeenAt: at });
      }
    }
    samples += 1;
  };

  take();
  const timer = setInterval(take, interval);
  console.log(
    `[egress] ${label} · 采样 ${seconds}s / 每 ${interval}ms · 进程 ${[...pidMap.keys()].join(',')}（Ctrl+C 可提前结束并落盘）`,
  );

  const finish = () => {
    clearInterval(timer);
    const connections = [...first.values()].sort(
      (a, b) => a.class.localeCompare(b.class) || a.pid - b.pid,
    );
    const summary = summarize(connections, { pids: [...pidMap.keys()] });
    const report = {
      schema: SCHEMA,
      label,
      generatedAt: nowIso(),
      startedAt,
      durationMs: Date.now() - Date.parse(startedAt),
      intervalMs: interval,
      samples,
      platform: process.platform,
      images: [...new Set(pidMap.values())],
      processes: [...pidMap.entries()].map(([pid, image]) => ({ pid, image })),
      connections,
      summary,
      limitations: [
        '只覆盖 TCP；UDP 无对端地址，需配合抓包看 DNS。',
        'netstat 是快照采样，极短连接可能落在两次采样之间，因此走查要求配合 Wireshark 双证据。',
        '局域网与公网分开计数：局域网单独告警，不计入 external。',
      ],
    };

    const path =
      outPath ||
      join(
        ROOT,
        'assets',
        'evidence',
        `egress-${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      );
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    } catch (e) {
      console.error('[egress] 证据写入失败：' + (e?.message || e));
    }

    console.log(
      `[egress] 外发 ${summary.public} / 局域网 ${summary.lan} / 回环 ${summary.loopback} / 监听 ${summary.listen}`,
    );
    if (summary.publicPeers.length) {
      console.log('[egress] 公网对端：' + summary.publicPeers.join(', '));
    }
    if (summary.lan > 0) {
      console.log('[egress] 注意：存在局域网连接（不计入外发，但需在底稿第 4 节记录）。');
    }
    console.log(`[egress] ${summary.verdict} · 证据 ${path}`);
    process.exit(summary.public > 0 ? 1 : 0);
  };

  process.on('SIGINT', finish);
  setTimeout(finish, seconds * 1000);
}

/** 自检：不启应用、不联网，只验解析与分类（门禁可跑） */
function selfTest() {
  const cases = [
    ['127.0.0.1:4321', 'loopback'],
    ['[::1]:5000', 'loopback'],
    ['::ffff:127.0.0.1:443', 'loopback'],
    ['10.0.0.5:8080', 'lan'],
    ['172.20.1.1:53', 'lan'],
    ['192.168.1.9:445', 'lan'],
    ['169.254.1.1:80', 'lan'],
    ['[fe80::1]:128', 'lan'],
    ['93.184.216.34:443', 'public'],
    ['[2606:2800:220:1:248:1893:25c8:1946]:443', 'public'],
    ['0.0.0.0:0', 'listen'],
    ['[::]:135', 'listen'],
    ['*:*', 'listen'],
  ];
  let failed = 0;
  for (const [addr, want] of cases) {
    const got = classifyRemote(addr);
    if (got !== want) {
      failed += 1;
      console.log(`  [FAIL] ${addr} → ${got}（期望 ${want}）`);
    } else {
      console.log(`  [OK] ${addr} → ${got}`);
    }
  }

  const sample = [
    '  TCP    127.0.0.1:4321         0.0.0.0:0              LISTENING       4242',
    '  TCP    127.0.0.1:50000        127.0.0.1:4321         ESTABLISHED     4242',
    '  TCP    192.168.1.5:50001      93.184.216.34:443      ESTABLISHED     4242',
    '  TCP    192.168.1.5:50002      1.1.1.1:443            SYN_SENT        4242',
    '  UDP    0.0.0.0:5353           *:*                                    4242',
  ].join('\r\n');
  const rows = parseNetstat(sample);
  if (rows.length !== 5) {
    failed += 1;
    console.log(`  [FAIL] netstat 解析行数 期望 5 实际 ${rows.length}`);
  } else {
    console.log('  [OK] netstat 解析 5 行（含 UDP 无状态列）');
  }
  const conns = rows.map((r) => ({
    ...r,
    class: r.state === 'LISTENING' ? 'listen' : classifyRemote(r.remote),
  }));
  const s = summarize(conns, { pids: [4242] });
  const want = { loopback: 1, lan: 0, public: 2, listen: 2, external: 2 };
  for (const [k, v] of Object.entries(want)) {
    if (s[k] !== v) {
      failed += 1;
      console.log(`  [FAIL] 汇总 ${k} 期望 ${v} 实际 ${s[k]}`);
    }
  }
  if (s.verdict !== 'HAS_EXTERNAL') {
    failed += 1;
    console.log(`  [FAIL] 判定 期望 HAS_EXTERNAL 实际 ${s.verdict}`);
  } else {
    console.log('  [OK] 汇总与判定：外发 2 / 局域网 0 / 回环 1 / LISTEN 2 → HAS_EXTERNAL');
  }
  const zero = summarize(
    conns.filter((c) => c.class !== 'public'),
    { pids: [4242] },
  );
  if (zero.verdict !== 'EGRESS_ZERO') {
    failed += 1;
    console.log(`  [FAIL] 零外发判定 期望 EGRESS_ZERO 实际 ${zero.verdict}`);
  } else {
    console.log('  [OK] 无公网对端 → EGRESS_ZERO');
  }

  console.log('');
  if (failed) {
    console.error(`[egress] 自检 ${failed} 项失败`);
    process.exit(1);
  }
  console.log('[egress] 自检全部通过');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
