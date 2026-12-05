import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SNAPSHOT_VERSION,
  buildSnapshot,
  validateSnapshot,
  redactSecrets,
} from './readonly-snapshot.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '..');

test('快照只含白名单字段，不泄漏端点、密钥或命令正文', () => {
  const built = buildSnapshot({
    connections: [
      {
        id: 'c1',
        label: '方舟',
        provider: 'ark',
        model: 'deepseek-v4.1',
        ready: true,
        endpoint: 'https://secret.example/v1',
        keyRef: 'vault:sk-abcdefghijklmnopqrstuvwx',
      },
    ],
    jobs: [
      {
        id: 'j1',
        name: '检查',
        kind: 'cron',
        schedule: { kind: 'cron', expr: '0 9 * * 1-5', tz: 'Asia/Shanghai' },
        nextAt: 1000,
        lastStatus: 'done',
        enabled: 1,
        cmd: 'shell:run',
        argv: ['--token', 'abcdefghijklmnopqrstuvwx'],
      },
    ],
    memories: [{ id: 'm1', kind: 'preference', text: '偏好中文', source: 'user', createdAt: 1 }],
    skills: [{ id: 'skill-a', enabled: true }],
  });
  assert.equal(built.snapshot.version, SNAPSHOT_VERSION);
  const json = JSON.stringify(built.snapshot);
  assert.doesNotMatch(json, /secret\.example/);
  assert.doesNotMatch(json, /vault:/);
  assert.doesNotMatch(json, /shell:run/);
  assert.doesNotMatch(json, /abcdefghijklmnopqrstuvwx/);
  assert.deepEqual(Object.keys(built.snapshot.connections[0]).sort(), [
    'id', 'label', 'model', 'provider', 'ready',
  ]);
  assert.deepEqual(Object.keys(built.snapshot.jobs[0]).sort(), [
    'enabled', 'id', 'kind', 'lastStatus', 'name', 'nextAt', 'schedule',
  ]);
  assert.equal(validateSnapshot(built.snapshot).ok, true);
});

test('脱敏覆盖令牌样式、身份证与 Bearer，残留条目不落库', () => {
  assert.match(redactSecrets('token=abcdefghijklmnopqrstuvwx'), /\[已脱敏\]/);
  assert.match(redactSecrets('Bearer eyJhbGciOiJIUzI1NiJ9xxxx'), /\[已脱敏\]/);
  assert.match(redactSecrets('身份证 110101199001011234'), /\[已脱敏\]/);
  const built = buildSnapshot({
    memories: [
      { id: 'm1', kind: 'task', text: 'sk-abcdefghijklmnopqrstuvwx', source: 'flush', createdAt: 1 },
      { id: 'm2', kind: 'task', text: '合法短句', source: 'flush', createdAt: 2 },
    ],
  });
  assert.equal(built.snapshot.memories.length, 1);
  assert.equal(built.snapshot.memories[0].id, 'm2');
  assert.ok(built.stats.rejected >= 1);
});

test('validateSnapshot 拒绝额外字段、错版本与超限数组', () => {
  const base = buildSnapshot({ source: 'empty' }).snapshot;
  assert.equal(validateSnapshot(base).ok, true);
  assert.equal(validateSnapshot({ ...base, evil: 1 }).code, 'EXTRA_FIELD');
  assert.equal(validateSnapshot({ ...base, version: '0.1.17' }).code, 'BAD_VERSION');
  assert.equal(validateSnapshot({ ...base, memories: new Array(201).fill({}) }).code, 'BAD_ARRAY');
  assert.equal(validateSnapshot({ ...base, source: 'remote' }).code, 'BAD_SOURCE');
});

test('面板脚本只读：不调用任何 omnibox 写通道，只 fetch 本地快照', () => {
  const panel = fs.readFileSync(path.join(dir, 'readonly-panel.global.js'), 'utf8');
  assert.doesNotMatch(panel, /omnibox\./);
  assert.doesNotMatch(panel, /localStorage|indexedDB|XMLHttpRequest/);
  assert.match(panel, /fetch\(SNAPSHOT_FILE/);
  assert.match(panel, /validateSnapshot\(data\)/);
  assert.match(panel, /textContent/);
});

test('浏览器 IIFE 已生成且导出校验 API', () => {
  const global = fs.readFileSync(path.join(dir, 'readonly-snapshot.global.js'), 'utf8');
  assert.match(global, /__readonlySnapshot/);
  assert.match(global, /validateSnapshot,/);
  assert.doesNotMatch(global, /^export /m);
});
