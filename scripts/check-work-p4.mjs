#!/usr/bin/env node
/** P4 semantic desktop static security gate. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLAG_DEFINITIONS } from '../electron/flags/manager.mjs';
import { P4_TOOL_DEFS, selectP4ToolDefinitions } from '../electron/aichat/p4-tool-definitions.mjs';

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
  if (actual !== expected)
    throw new Error(
      (message || 'value') +
        ': expected ' +
        JSON.stringify(expected) +
        ', got ' +
        JSON.stringify(actual),
    );
}
function read(file) {
  return readFileSync(join(ROOT, file), 'utf8');
}

console.log('[work-p4] semantic desktop gate -----------------------------');

check('flag remains rollout 0 / stage off', () => {
  eq(FLAG_DEFINITIONS.find((item) => item.key === 'agent.desktopSemanticTools')?.rollout, 0);
  eq(FLAG_DEFINITIONS.find((item) => item.key === 'agent.desktopSemanticTools')?.stage, 'off');
});

check('eight frozen schemas contain no hwnd or approval control', () => {
  eq(P4_TOOL_DEFS.length, 8);
  eq(
    createHash('sha256').update(JSON.stringify(P4_TOOL_DEFS)).digest('hex'),
    'f9d14288441f6b5bd58c33b2f62c2463587e58f05a37e0655e34f96fb57e12d5',
  );
  const text = JSON.stringify(P4_TOOL_DEFS);
  ok(!/"(hwnd|approve|enabled|token|resume|halt)"/.test(text));
});

check('desktop permission controls read/write tool visibility', () => {
  eq(selectP4ToolDefinitions({ enabled: true, desktop: 'off' }).length, 0);
  eq(selectP4ToolDefinitions({ enabled: true, desktop: 'read' }).length, 4);
  eq(selectP4ToolDefinitions({ enabled: true, desktop: 'write-approved' }).length, 8);
});

check('profiles expose only Notepad and Explorer', () => {
  const profiles = read('electron/desktop/app-profiles.mjs');
  ok(profiles.includes('notepad:'));
  ok(profiles.includes('explorer:'));
  ok(!profiles.includes('terminal: Object'));
});

check('controller keeps semantic enable/approve/stop out of model tools', () => {
  const controller = read('electron/desktop/controller.mjs');
  ok(controller.includes('runSemantic'));
  ok(controller.includes('registerSemanticBridge'));
  ok(controller.includes('semanticControllers'));
  ok(!/semantic.*.setEnabled\s*\(/i.test(controller));
});

check('UIA bridge reports password controls and global shortcut is trusted-only', () => {
  ok(read('electron/desktop/uia-bridge.ps1').includes('isPassword'));
  const emergency = read('electron/desktop/emergency-stop.mjs');
  ok(emergency.includes('Control+Alt+Shift+Escape'));
  const session = read('electron/aichat/session.mjs');
  ok(!/Control\+Alt\+Shift\+Escape/.test(session));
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

console.log('[work-p4] ' + passed + '/' + (passed + failures.length) + ' checks passed');
if (failures.length) {
  console.log('[work-p4] failures: ' + failures.join(' | '));
  process.exit(1);
}
