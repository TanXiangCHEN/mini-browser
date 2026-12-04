//
// 模型 failover 纯逻辑契约（不依赖网络）：
//   - 只有故障类错误可切（网络/超时/5xx/401-403/404）；
//   - 额度用尽 / 限流耗尽 / 400 / 用户停止一律不切（费用与语义边界）；
//   - 候选链只收就绪连接、active 优先、去重、key 仅主进程可见；
//   - 单连接配置退化为链长 1，行为与旧单 endpoint 一致。
//
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(process.cwd());
const client: any = await import(`${ROOT}/electron/aichat/client.mjs`);
const config: any = await import(`${ROOT}/electron/aichat/config.mjs`);

describe('failover 错误分类：只切故障，不切额度', () => {
  it('网络错 / 超时 / 5xx / 认证失效 / 404 可切', () => {
    for (const e of [
      { code: 'NETWORK' },
      { message: '连不上模型服务：ECONNRESET' },
      { code: 'TIMEOUT' },
      { message: '请求超时（120 秒无响应）' },
      { code: 'SERVER_ERROR' },
      { code: 'AUTH_FAILED' },
      { code: 'ENDPOINT_NOT_FOUND' },
    ]) {
      expect(client.failoverErrorOf(e).switchable).toBe(true);
    }
  });

  it('额度 / 限流 / 400 / 停止不可切', () => {
    for (const e of [
      { code: 'QUOTA_EXHAUSTED' },
      { code: 'RATE_LIMITED' },
      { code: 'BAD_REQUEST' },
      { code: 'ABORTED' },
      { message: '已停止' },
    ]) {
      expect(client.failoverErrorOf(e).switchable).toBe(false);
    }
  });
});

describe('failover 候选链：配置层只给主进程', () => {
  // Windows CI 上新建连接会触发 DPAPI（每次 seal 冷启动 powershell.exe），
  // 本机 5 秒够，CI runner 上两次冷启动会超过 vitest 默认超时。
  // 这里不是放宽门禁：只给这一个涉及密钥密封的用例更长时限，断言一条不改。
  it('active 优先、只收就绪档、去重、公共视图不含 key', { timeout: 30000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-fo-test-'));
    try {
      const cfg = config.createAiChatConfig({ dir });
      cfg.update({
        connection: {
          id: 'a',
          label: 'A',
          endpoint: 'https://a.example/v1',
          models: [{ id: 'm-a' }],
          apiKey: 'sk-secret-a',
        },
      });
      cfg.update({
        connection: {
          id: 'b',
          label: 'B',
          endpoint: 'https://b.example/v1',
          models: [{ id: 'm-b' }],
          apiKey: 'sk-secret-b',
        },
      });
      cfg.update({ connection: { id: 'bad', label: 'Bad', endpoint: 'https://bad.example/v1' } });
      const chain = cfg.failoverChain();
      expect(chain).toHaveLength(2);
      expect(chain[0].isActive).toBe(true);
      expect(chain[0].label).toBe('A');
      expect(chain.map((c: any) => c.label)).toEqual(['A', 'B']);
      expect(chain[0].apiKey).toBe('sk-secret-a');
      expect(JSON.stringify(cfg.publicState())).not.toContain('sk-secret-a');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('单连接配置链长为 1（回归口径）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-fo-one-'));
    try {
      const cfg = config.createAiChatConfig({ dir });
      cfg.update({ endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen' });
      expect(cfg.failoverChain()).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
