#!/usr/bin/env node
/**
 * P3 灰度开关自检：确定性分桶 + 优先级 + 未知 key 拒绝。
 * 全程纯 Node；不启动 Electron、不发请求。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bucketFor,
  createFlagManager,
  envKeyFor,
  parseRolloutConfig,
} from '../electron/flags/manager.mjs';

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
const eq = (a, b, what) => {
  if (a !== b)
    throw new Error(`${what || '值'} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what || '断言失败');
};
const roots = [];
const newDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'mb-flags-'));
  roots.push(d);
  return d;
};

console.log('[P3] 灰度 feature flag ---------------------------------');

check('分桶稳定：同 ID 同 key 恒定，跨 key 独立', () => {
  eq(
    bucketFor('install-1', 'p3.crashDetails'),
    bucketFor('install-1', 'p3.crashDetails'),
    '同 ID 同 key',
  );
  ok(
    bucketFor('install-1', 'p3.crashDetails') !== bucketFor('install-1', 'ai.pageContext'),
    '不同 key 不应完全同步',
  );
  const buckets = new Set(
    Array.from({ length: 200 }, (_, i) => bucketFor(`install-${i}`, 'p3.crashDetails')),
  );
  ok(buckets.size > 150, `200 个安装应散布到多个桶（实得 ${buckets.size}）`);
});

check('rollout=100 全开，rollout=0 全关，25% 灰度真有分流', () => {
  const dir = newDir();
  const m = createFlagManager({ dir });
  const byKey = Object.fromEntries(m.status().flags.map((f) => [f.key, f]));
  eq(byKey['omnibox.remoteSuggest'].enabled, true, '稳定功能');
  eq(byKey['p3.verboseCrashDiag'].enabled, false, '急停位');
  const canary = byKey['p3.crashDetails'];
  eq(canary.rollout, 25, '灰度比例');
  const ids = Array.from({ length: 200 }, (_, i) => `id-${i}`);
  const enabled = ids.filter((id) => bucketFor(id, canary.key) < 2500).length;
  ok(enabled > 30 && enabled < 70, `25% 灰度命中数应在合理区间（实得 ${enabled}）`);
});

check('用户覆盖优先级最高，且可持久化', () => {
  const dir = newDir();
  const first = createFlagManager({ dir });
  const stable = first.status().flags.find((f) => f.key === 'omnibox.remoteSuggest');
  eq(stable.source, 'rollout', '初始来源');
  first.setOverride('omnibox.remoteSuggest', false);
  eq(first.isEnabled('omnibox.remoteSuggest'), false, '用户关掉');
  const second = createFlagManager({ dir });
  eq(second.isEnabled('omnibox.remoteSuggest'), false, '重启后仍关闭');
  eq(
    second.status().flags.find((f) => f.key === 'omnibox.remoteSuggest').source,
    'user',
    '来源标记',
  );
  second.resetOverrides();
  eq(createFlagManager({ dir }).isEnabled('omnibox.remoteSuggest'), true, '重置后恢复');
});

check('env 显式开关与 rollout 配置优先级正确', () => {
  const dir = newDir();
  const key = 'omnibox.remoteSuggest';
  const forced = createFlagManager({
    dir,
    env: { [envKeyFor(key)]: '0', OMNIBOX_FLAGS_CONFIG: JSON.stringify({ [key]: 100 }) },
  });
  eq(forced.isEnabled(key), false, 'env 显式 0 覆盖 rollout 配置');
  eq(forced.status().flags.find((f) => f.key === key).source, 'env', '来源标记');
  const configured = createFlagManager({
    dir: newDir(),
    env: { OMNIBOX_FLAGS_CONFIG: JSON.stringify({ rollouts: { [key]: 0 } }) },
  });
  eq(configured.isEnabled(key), false, 'env rollout 生效');
});

check('配置解析：未知 key / 越界值被丢弃', () => {
  const parsed = parseRolloutConfig(
    JSON.stringify({ 'p3.crashDetails': 42, 'evil.key': 100, 'omnibox.remoteSuggest': 999 }),
  );
  eq(parsed['p3.crashDetails'], 42, '合法值');
  eq(parsed['evil.key'], undefined, '未知 key');
  eq(parsed['omnibox.remoteSuggest'], 100, '越界值钳制到 100');
  eq(Object.keys(parseRolloutConfig('{bad json')).length, 0, '坏 JSON');
});

check('未知 flag 不能被覆盖；状态不泄露完整安装 ID', () => {
  const m = createFlagManager({ dir: newDir() });
  eq(m.setOverride('evil.key', true).ok, false, '未知 key 拒绝');
  eq(m.setOverride('p3.crashDetails', 'yes').ok, false, '非法值拒绝');
  const s = m.status();
  eq(s.installHash.length, 12, '只给哈希前缀');
  const id = JSON.parse(readFileSync(m.stateFile, 'utf8')).id;
  ok(!JSON.stringify(s).includes(id), '完整安装 ID 不进入 status');
});

check('工作模式能力位均为 rollout=0 急停态', () => {
  const m = createFlagManager({ dir: newDir() });
  for (const key of [
    'agent.workRuntimeV2',
    'agent.desktopSemanticTools',
    'agent.nativeSandbox',
    'agent.reasoningControls',
    'agent.workspaceToolsV2',
    'agent.patchTransactionsV2',
    'agent.processTools',
  ]) {
    const flag = m.status().flags.find((item) => item.key === key);
    ok(flag, key + ' 必须存在');
    eq(flag.rollout, 0, key + ' 默认 rollout');
    eq(flag.stage, 'off', key + ' 默认阶段');
    eq(flag.enabled, false, key + ' 默认关闭');
  }
});

for (const d of roots.splice(0)) {
  try {
    rmSync(d, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响门禁结论 */
  }
}

console.log(`[flags] ${passed}/${passed + failures.length} 项通过`);
if (failures.length) {
  console.log('[flags] 失败：' + failures.join(' | '));
  process.exit(1);
}
