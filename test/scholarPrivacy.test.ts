import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALLOWED_HOSTS,
  createScholarPrivacy,
  isAllowedHost,
  PAYLOAD_KINDS,
  validatePayload,
} from '../electron/scholar/privacy.mjs';

/**
 * S0-3 隐私门负例三件套：
 *   ① 开关关闭时零外发（assertOutbound 必须在 fetch 之前抛错）
 *   ② 外发白名单：域名与载荷内容都受限
 *   ③ 审计只记归因，不含查询词 / 正文原文
 */
const dirs: string[] = [];
function makePrivacy() {
  const dir = join(
    tmpdir(),
    `scholar-privacy-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  return createScholarPrivacy({
    file: join(dir, 'privacy.json'),
    auditFile: join(dir, 'audit.jsonl'),
  });
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('学术隐私门', () => {
  it('默认关闭：磁盘无配置时任何外发都被拒绝', () => {
    const p = makePrivacy();
    expect(p.isEnabled()).toBe(false);
    expect(() =>
      p.assertOutbound({
        host: 'api.crossref.org',
        payload: { kind: PAYLOAD_KINDS.IDENTIFIER, value: '10.1038/x' },
      }),
    ).toThrow(/disabled/);
  });

  it('读取配置失败也保持关闭，不因磁盘抖动变成外发', () => {
    const dir = join(tmpdir(), `scholar-privacy-bad-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    dirs.push(dir);
    const file = join(dir, 'privacy.json');
    const { writeFileSync } = require('node:fs') as typeof import('node:fs');
    writeFileSync(file, '{not json', 'utf8');
    const p = createScholarPrivacy({ file, auditFile: join(dir, 'audit.jsonl') });
    expect(p.isEnabled()).toBe(false);
  });

  it('开启后只允许白名单域名', () => {
    const p = makePrivacy();
    p.setEnabled(true);
    expect(isAllowedHost('api.crossref.org')).toBe(true);
    expect(isAllowedHost('api.crossref.org.evil.com')).toBe(false);
    expect(isAllowedHost('localhost')).toBe(false);
    expect(ALLOWED_HOSTS).toContain('export.arxiv.org');
    expect(() =>
      p.assertOutbound({ host: 'evil.example', payload: { kind: 'query', value: 'x' } }),
    ).toThrow(/host-not-allowed/);
  });

  it('载荷只接受查询词与标识符，拒绝正文 / Cookie / 令牌 / 额外字段', () => {
    expect(validatePayload({ kind: 'query', value: 'graph neural network' }).ok).toBe(true);
    expect(validatePayload({ kind: 'identifier', value: '10.1038/s41586-021-03819-2' }).ok).toBe(
      true,
    );
    expect(validatePayload({ kind: 'body', value: '整页正文' }).ok).toBe(false);
    expect(validatePayload({ kind: 'query', value: 'a'.repeat(300) }).ok).toBe(false);
    expect(validatePayload({ kind: 'query', value: 'x', cookie: 'session=abc' } as any).ok).toBe(
      false,
    );
    expect(validatePayload({ kind: 'query', value: '<script>alert(1)</script>' }).ok).toBe(false);
  });

  it('审计只记归因，不含载荷原文', () => {
    const dir = join(tmpdir(), `scholar-privacy-audit-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    dirs.push(dir);
    const auditFile = join(dir, 'audit.jsonl');
    const p = createScholarPrivacy({ file: join(dir, 'privacy.json'), auditFile });
    p.setEnabled(true);
    p.assertOutbound({
      host: 'api.openalex.org',
      payload: { kind: PAYLOAD_KINDS.QUERY, value: 'secret-query-token' },
    });
    const raw = readFileSync(auditFile, 'utf8');
    expect(raw).not.toContain('secret-query-token');
    expect(p.auditList()).toEqual(
      expect.arrayContaining([expect.objectContaining({ host: 'api.openalex.org', ok: true })]),
    );
  });

  it('rollback 一键回到纯本地态', () => {
    const p = makePrivacy();
    p.setEnabled(true);
    expect(p.isEnabled()).toBe(true);
    const r = p.rollback();
    expect(r.ok).toBe(true);
    expect(p.isEnabled()).toBe(false);
  });
});
