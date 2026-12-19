#!/usr/bin/env node
/** P5 reasoning capability, request-shape and runtime-budget gate. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLAG_DEFINITIONS } from '../electron/flags/manager.mjs';
import {
  REASONING_BUDGETS,
  normalizeReasoningCapability,
  resolveReasoning,
} from '../electron/aichat/reasoning.mjs';
import { buildChatRequest } from '../electron/aichat/request-shape.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  [OK] ' + name);
  } catch (error) {
    failures.push(name + ' -> ' + String(error?.message || error));
    console.log('  [FAIL] ' + name + ' -> ' + String(error?.message || error));
  }
}
function ok(value, message) {
  if (!value) throw new Error(message || 'assertion failed');
}
function eq(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      (message || 'value') +
        ': expected ' +
        JSON.stringify(expected) +
        ', got ' +
        JSON.stringify(actual),
    );
  }
}
function read(file) {
  return readFileSync(join(ROOT, file), 'utf8');
}

console.log('[work-p5] reasoning controls gate ----------------------------');

check('feature flag remains rollout 0 / stage off', () => {
  const flag = FLAG_DEFINITIONS.find((item) => item.key === 'agent.reasoningControls');
  eq(flag?.rollout, 0);
  eq(flag?.stage, 'off');
});

check('fast / balanced / deep budgets are bounded and distinct', () => {
  eq(REASONING_BUDGETS.fast.rounds, 4);
  eq(REASONING_BUDGETS.balanced.rounds, 10);
  eq(REASONING_BUDGETS.deep.rounds, 20);
  eq(REASONING_BUDGETS.fast.contextLines, 240);
  eq(REASONING_BUDGETS.balanced.contextLines, 600);
  eq(REASONING_BUDGETS.deep.contextLines, 1_200);
  eq(REASONING_BUDGETS.fast.timeoutMs, 60_000);
  eq(REASONING_BUDGETS.balanced.timeoutMs, 180_000);
  eq(REASONING_BUDGETS.deep.timeoutMs, 600_000);
});

check('unknown/custom connections never gain invented reasoning fields', () => {
  const none = normalizeReasoningCapability({
    reasoning: { adapter: 'mystery', field: 'reasoning_effort' },
  });
  eq(none.reasoning.adapter, 'none');
  const profile = resolveReasoning({
    enabled: true,
    config: { capability: none },
    task: { text: '复杂跨模块重构' },
  });
  eq(profile.native, false);
  const body = buildChatRequest({ model: 'm', messages: [], reasoning: profile });
  ok(!('reasoning_effort' in body));
  ok(!('thinking_budget' in body));
});

check('declared adapters emit only allowlisted fields and public metadata stays internal', () => {
  const openai = buildChatRequest({
    model: 'm',
    messages: [],
    reasoning: { level: 'deep', adapter: 'openai-effort' },
  });
  eq(openai.reasoning_effort, 'high');
  ok(!('adapter' in openai));
  const custom = buildChatRequest({
    model: 'm',
    messages: [],
    reasoning: {
      level: 'balanced',
      adapter: 'custom-json',
      field: 'thinking_budget',
      levels: { fast: 512, balanced: 2_048, deep: 8_192 },
    },
  });
  eq(custom.thinking_budget, 2_048);
});

check('auto mode raises risky tasks and only explicit-auto can reach deep at runtime', () => {
  const auto = resolveReasoning({
    enabled: true,
    config: { capability: { reasoning: { adapter: 'none' } } },
    task: { text: '修改文件', writesRequested: true },
  });
  eq(auto.requested, 'auto');
  eq(auto.level, 'balanced');
  const explicit = resolveReasoning({
    enabled: true,
    config: { capability: { reasoning: { adapter: 'none' } }, reasoningLevel: 'balanced' },
    task: { text: '验证失败', failedVerification: true },
  });
  eq(explicit.level, 'balanced');
});

check('config, client and session are wired to the shared reasoning modules', () => {
  const config = read('electron/aichat/config.mjs');
  ok(config.includes('normalizeReasoningCapability'));
  ok(config.includes('reasoningLevel: cache.reasoningLevel'));
  ok(config.includes('capability: normalizeReasoningCapability(c.capability)'));
  const client = read('electron/aichat/client.mjs');
  ok(client.includes('buildChatRequest'));
  ok(client.includes('withReasoningCapability'));
  ok(client.includes('TOOL_CALLING_UNAVAILABLE'));
  const session = read('electron/aichat/session.mjs');
  ok(session.includes('agent.reasoningControls'));
  ok(session.includes('reasoning-profile'));
  ok(session.includes('shapeToolCallForReasoning'));
  ok(session.includes('REASONING_TIMEOUT'));
  const wire = read('electron/aichat/wire.mjs');
  ok(wire.includes('reasoningLevel: patch.reasoningLevel'));
  ok(wire.includes('reasoningLevel,'));
});

check('failover may reorder by level but never mutates the source chain', () => {
  const policy = read('electron/manager/model-policy.mjs');
  ok(policy.includes('reasoningLevel'));
  ok(policy.includes('return chain'));
  ok(!policy.includes('.sort((a, b) => a.id'));
});

check('preload and UI remain unchanged; main line budget still passes', () => {
  // Task 13 控制面更新：electron/preload.cjs 新增 9 个 ai 域工作方法、index.html 引入两个 work-mode 脚本。
  const expected = {
    'electron/preload.cjs': 'b2e5e22c509bfce77eb6ddc1a37b6a8b0fb6e29f33d79f3e7a83907464766822',
    'app.js': '7c5414613a674294704fe73b455635caebb6a624520d76cecaa9f6a3e9a257a2',
    'index.html': 'd3442d0bf210a0bd38805e846d58c1a9ed76130170a8f142abdd3c87d3ecc814',
    'app.css': '48de53aeb0f8ade425eb64fe3b5683a655ba774354cd9b5c02c8cb4d3c4a5734',
  };
  for (const [file, hash] of Object.entries(expected)) {
    eq(
      createHash('sha256')
        .update(readFileSync(join(ROOT, file)))
        .digest('hex'),
      hash,
      file,
    );
  }
  const budget = read('scripts/main-line-budget.mjs');
  const limit = Number(/MAIN_LINE_LIMIT\s*=\s*(\d+)/.exec(budget)?.[1]);
  ok(limit > 0);
  ok(read('electron/main.mjs').replace(/\n$/, '').split('\n').length < limit);
});

console.log('[work-p5] ' + passed + '/' + (passed + failures.length) + ' checks passed');
if (failures.length) {
  console.log('[work-p5] failures: ' + failures.join(' | '));
  process.exit(1);
}
