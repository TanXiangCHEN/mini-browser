#!/usr/bin/env node
/**
 * S4：从桌面 userData 导出 Android 只读镜像快照（v0.2.0）。
 *
 * 只读保证：本脚本只做 SELECT / JSON.parse，不写任何桌面数据库或配置；
 * 唯一写入是 www/readonly-snapshot.json（Android 静态资源）。
 * 白名单保证：不读取 connection.endpoint / keyRef / vault，不读取 job.cmd / argv。
 * 失败降级：单个数据源缺失只记 warning，整份快照仍可生成（source=empty）。
 *
 * 用法：
 *   node scripts/export-android-snapshot.mjs --user-data <dir> [--out <file>]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../electron/roundtable/sqlite.mjs';
import {
  buildSnapshot,
  validateSnapshot,
  SNAPSHOT_VERSION,
} from '../android-bridge/readonly-snapshot.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};

const candidateDirs = process.env.APPDATA
  ? [path.join(process.env.APPDATA, 'omnibox-queryparser'), path.join(process.env.APPDATA, 'omnibox')]
  : [];
const userData =
  opt('--user-data') || candidateDirs.find((d) => fs.existsSync(d)) || candidateDirs[0] || '';
const out =
  opt('--out') ||
  path.join(ROOT, 'android-stage0', 'MiniBrowser-Android', 'www', 'readonly-snapshot.json');

if (!userData) {
  console.error('[snapshot] 未指定 userData，且环境变量 APPDATA 不存在。请用 --user-data 指定。');
  process.exit(2);
}

const warnings = [];
let loadedGroups = 0;
const readJson = (file) => {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    loadedGroups += 1;
    return value;
  } catch (e) {
    warnings.push(path.basename(file) + ' 读取失败：' + (e?.message || e));
    return null;
  }
};
const readRows = (file, sql, mapper) => {
  if (!fs.existsSync(file)) {
    warnings.push(path.basename(file) + ' 不存在，该组为空');
    return [];
  }
  let db;
  try {
    db = openDatabase(file);
    const rows = db.prepare(sql).all().map(mapper);
    loadedGroups += 1;
    return rows;
  } catch (e) {
    warnings.push(path.basename(file) + ' 查询失败：' + (e?.message || e));
    return [];
  } finally {
    try {
      db?.close?.();
    } catch {
      /* 只读连接关闭失败不影响导出 */
    }
  }
};

// 1) 记忆：只读白名单列，text 交给 buildSnapshot 二次脱敏
const memories = readRows(
  path.join(userData, 'memory', 'memories.db'),
  'SELECT id, kind, text, source, created_at FROM memories ORDER BY updated_at DESC LIMIT 200',
  (r) => ({
    id: r.id,
    kind: r.kind,
    text: r.text,
    source: r.source,
    createdAt: Number(r.created_at) || 0,
  }),
);

// 2) 定时任务：不 SELECT cmd / argv；kind 从 schedule JSON 里取
const jobs = readRows(
  path.join(userData, 'automation', 'jobs.db'),
  'SELECT id, name, schedule, enabled, nextAt, lastStatus FROM jobs ORDER BY createdAt DESC LIMIT 50',
  (r) => {
    let kind = 'unknown';
    try {
      const s = typeof r.schedule === 'string' ? JSON.parse(r.schedule) : r.schedule;
      kind = s?.kind || 'unknown';
    } catch {
      /* schedule 损坏时保留 unknown，不读原始正文 */
    }
    return {
      id: r.id,
      name: r.name,
      kind,
      schedule: r.schedule,
      nextAt: Number(r.nextAt) || 0,
      lastStatus: r.lastStatus,
      enabled: r.enabled === 1 || r.enabled === true,
    };
  },
);

// 3) failover 连接：只取 id / label / model，绝不读 endpoint / keyRef / keyId
const rawConfig = readJson(path.join(userData, 'aichat', 'config.json'));
const connections = (Array.isArray(rawConfig?.connections) ? rawConfig.connections : [])
  .slice(0, 20)
  .map((c) => ({
    id: c.id,
    label: c.label,
    provider: c.provider || '',
    model: c.model || c.effectiveModel || '',
    ready: false, // 镜像不打开 vault，不宣称「可用」，只展示已配置的连接
  }));

// 4) 技能包：清单只含启用 id，不解析 SKILL.md 正文
const rawPacks = readJson(path.join(userData, 'skills', 'skill-packs.json'));
const enabled = Array.isArray(rawPacks?.enabled) ? rawPacks.enabled : [];
const skills = Array.from(new Set(enabled.map((id) => String(id).slice(0, 64)))).map((id) => ({
  id,
  enabled: true,
}));

const built = buildSnapshot({
  connections,
  memories,
  jobs,
  skills,
  generatedAt: Date.now(),
  source: loadedGroups ? 'desktop-userdata' : 'empty',
});
const check = validateSnapshot(built.snapshot);
if (!check.ok) {
  console.error('[snapshot] 快照自检失败：' + check.error);
  process.exit(1);
}

fs.mkdirSync(path.dirname(out), { recursive: true });
const tmp = out + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(built.snapshot, null, 2) + '\n', 'utf8');
fs.renameSync(tmp, out);
const hash = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');

console.log('[snapshot] 版本：' + SNAPSHOT_VERSION);
console.log(
  '[snapshot] 条目：连接 ' +
    built.snapshot.connections.length +
    ' / 记忆 ' +
    built.snapshot.memories.length +
    ' / 任务 ' +
    built.snapshot.jobs.length +
    ' / 技能包 ' +
    built.snapshot.skills.length,
);
console.log('[snapshot] 脱敏丢弃：' + built.stats.rejected + (built.stats.reasons.length ? '（' + built.stats.reasons.join(',') + '）' : ''));
console.log('[snapshot] 输出：' + path.relative(ROOT, out));
console.log('[snapshot] SHA-256：' + hash);
for (const w of warnings) console.log('[snapshot] WARN ' + w);
