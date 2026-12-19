import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  escalateReasoning,
  normalizeReasoningCapability,
  resolveReasoning,
  withReasoningCapability,
} from '../electron/aichat/reasoning.mjs';

const configModule: any = await import(`${process.cwd()}/electron/aichat/config.mjs`);
const createAiChatConfig = configModule.createAiChatConfig as (
  input: Record<string, unknown>,
) => any;

const NONE = Object.freeze({
  toolCalling: true,
  reasoning: { adapter: 'none', field: '', levels: {} },
});

const OPENAI = Object.freeze({
  toolCalling: true,
  reasoning: { adapter: 'openai-effort', field: 'reasoning_effort', levels: {} },
});

describe('reasoning capability normalization', () => {
  it('accepts only declared adapters and discards unknown capability fields', () => {
    expect(normalizeReasoningCapability(OPENAI)).toMatchObject({
      toolCalling: true,
      reasoning: { adapter: 'openai-effort', field: 'reasoning_effort' },
    });
    expect(
      normalizeReasoningCapability({
        toolCalling: false,
        reasoning: { adapter: 'provider-magic', field: 'secret' },
      }),
    ).toEqual({ toolCalling: false, reasoning: { adapter: 'none', field: '', levels: {} } });
  });

  it('accepts a small custom field allowlist with all three values', () => {
    const capability = normalizeReasoningCapability({
      reasoning: {
        adapter: 'custom-json',
        field: 'thinking_budget',
        levels: { fast: 512, balanced: 2048, deep: 8192 },
      },
    }) as any;
    expect(capability.reasoning).toMatchObject({
      adapter: 'custom-json',
      field: 'thinking_budget',
      levels: { fast: 512, balanced: 2048, deep: 8192 },
    });
    expect(
      normalizeReasoningCapability({
        reasoning: {
          adapter: 'custom-json',
          field: 'api_key',
          levels: { fast: 'a', balanced: 'b', deep: 'c' },
        },
      }),
    ).toEqual(NONE);
  });
});

describe('reasoning task budgets', () => {
  it('infers fast, balanced and deep without inventing native support', () => {
    const fast = resolveReasoning({
      enabled: true,
      config: { capability: NONE, reasoningLevel: 'auto' },
      task: { text: '今天天气' },
    }) as any;
    const balanced = resolveReasoning({
      enabled: true,
      config: { capability: NONE, reasoningLevel: 'auto' },
      task: { text: '整理资料', workEnabled: true },
    }) as any;
    const deep = resolveReasoning({
      enabled: true,
      config: { capability: NONE, reasoningLevel: 'auto' },
      task: { text: '跨模块重构并修复复杂失败' },
    }) as any;

    expect(fast).toMatchObject({ level: 'fast', rounds: 4, contextLines: 240, native: false });
    expect(balanced).toMatchObject({ level: 'balanced', rounds: 10, contextLines: 600 });
    expect(deep).toMatchObject({ level: 'deep', rounds: 20, contextLines: 1_200 });
  });

  it('raises explicit fast on risk but never silently raises explicit balanced to deep', () => {
    const fast = resolveReasoning({
      enabled: true,
      config: { capability: NONE, reasoningLevel: 'fast' },
      task: { text: '修改文件', writesRequested: true },
    }) as any;
    expect(fast.level).toBe('balanced');

    const balanced = resolveReasoning({
      enabled: true,
      config: { capability: NONE, reasoningLevel: 'balanced' },
      task: { text: '修复验证失败', failedVerification: true },
    }) as any;
    const repeated = escalateReasoning(balanced, {
      trigger: 'repeated-failure',
      failures: 3,
    }) as any;
    expect(repeated.level).toBe('balanced');
  });

  it('escalates a requested auto profile to deep after repeated failure', () => {
    const resolved = resolveReasoning({
      enabled: true,
      config: { capability: OPENAI, reasoningLevel: 'auto' },
      task: { text: '日常编码', workEnabled: true },
    }) as any;
    const deep = escalateReasoning(resolved, { trigger: 'repeated-failure', failures: 2 }) as any;
    expect(deep).toMatchObject({
      requested: 'auto',
      level: 'deep',
      escalated: true,
      rounds: 20,
      native: true,
      adapter: 'openai-effort',
    });
  });

  it('re-resolves the adapter per failover candidate while preserving the task level', () => {
    const resolved = resolveReasoning({
      enabled: true,
      config: { capability: OPENAI, reasoningLevel: 'deep' },
      task: { text: '复杂任务' },
    }) as any;
    const second = withReasoningCapability(resolved, NONE) as any;
    expect(second).toMatchObject({ level: 'deep', rounds: 20, native: false, adapter: 'none' });
  });
});

describe('reasoning config persistence', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mb-reasoning-config-'));
  });

  it('persists task level and sanitized connection capability without public secrets', () => {
    try {
      const config = createAiChatConfig({ dir }) as any;
      const saved = config.update({
        reasoningLevel: 'deep',
        connection: {
          id: 'custom',
          label: 'Custom',
          endpoint: 'https://api.example.test/v1',
          apiKey: 'sk-reasoning-secret-123',
          modelMode: 'manual',
          model: 'custom-model',
          capability: {
            toolCalling: true,
            reasoning: {
              adapter: 'custom-json',
              field: 'reasoning_effort',
              levels: { fast: 'brief', balanced: 'normal', deep: 'thorough' },
              unsafe: 'discard-me',
            },
            apiKey: 'never-public',
          },
        },
        activeId: 'custom',
      });
      expect(saved.ok).toBe(true);
      expect(saved.state.reasoningLevel).toBe('deep');
      expect(saved.state.capability.reasoning.adapter).toBe('custom-json');
      expect(JSON.stringify(saved.state)).not.toContain('sk-reasoning-secret-123');
      expect(JSON.stringify(saved.state)).not.toContain('never-public');

      const reopened = createAiChatConfig({ dir }) as any;
      expect(reopened.publicState().reasoningLevel).toBe('deep');
      expect(reopened.secrets().capability.reasoning.adapter).toBe('custom-json');
      expect(reopened.failoverChain()[0].capability.reasoning.adapter).toBe('custom-json');
      expect(JSON.parse(readFileSync(reopened.file, 'utf8'))).toMatchObject({
        reasoningLevel: 'deep',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects an invalid level without changing persisted state', () => {
    try {
      const config = createAiChatConfig({ dir }) as any;
      expect(config.update({ reasoningLevel: 'maximum' })).toMatchObject({ ok: false });
      expect(config.publicState().reasoningLevel).toBe('auto');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
