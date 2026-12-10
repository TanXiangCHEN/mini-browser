#!/usr/bin/env node
/**
 * S9 对话回归卷生成器。生成确定性的 cases.jsonl（零模型、零网络）。
 *
 * 每个 case 描述：虚拟工作空间文件、脚本化的模型回复、注入的故障、以及期望的可观测指标。
 * 运行器（run.mjs）用本地 mock SSE + 确定性工具 mock 复现会话循环，因此结果可比较、可回归。
 * expect.tools 默认从脚本里的工具轮数推导，只有预期被截断的场景才显式覆盖。
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'cases.jsonl');

const files = (...paths) => paths.map((p) => ({ path: p, chars: 1200 + p.length * 37 }));
const calls = (...items) => ({ kind: 'calls', calls: items });
const read = (path, offset = 0, limit = 3600) => ({
  name: 'workspace_read',
  args: { path, offset, limit },
});
const search = (query) => ({ name: 'workspace_search', args: { query } });
const list = (dir = '') => ({ name: 'workspace_list', args: { dir } });
const answer = '答案:${evidence}';

const cases = [];
const add = (id, group, prompt, extra = {}) => {
  const script = extra.script || [calls(read('doc.md')), { kind: 'text', text: answer }];
  const toolRounds = script.filter((s) => s.kind === 'calls').length;
  cases.push({
    id,
    group,
    prompt,
    config: { workspace: true, work: true, maxToolRounds: 6 },
    files: files('doc.md'),
    script,
    fail: null,
    rejectTools: false,
    abortAt: null,
    ...extra,
    expect: {
      tools: toolRounds,
      diskReads: toolRounds,
      cacheHits: 0,
      repeatSkips: 0,
      failed: 0,
      endReason: 'done',
      answerHas: ['doc.md'],
      noTextInTrace: ['EVID:', '中间省略'],
      noQueryInTrace: [],
      budgetInSystem: true,
      ...(extra.expect || {}),
    },
  });
};

// ---- repeat-read：S8 去重是否真的生效、边界是否不误伤 ----
add('RR-01', 'repeat-read', '同一个文件读两次', {
  script: [calls(read('doc.md')), calls(read('doc.md')), { kind: 'text', text: answer }],
  expect: { diskReads: 1, cacheHits: 1, endReason: 'duplicate' },
});
add('RR-02', 'repeat-read', '同一个文件读三次', {
  script: [
    calls(read('doc.md')),
    calls(read('doc.md')),
    calls(read('doc.md')),
    { kind: 'text', text: answer },
  ],
  // 第二次重复即触发「整轮无新信息」提前收尾，第三次调用不会发生
  expect: { tools: 2, diskReads: 1, cacheHits: 1, endReason: 'duplicate' },
});
add('RR-03', 'repeat-read', '同文件不同区间应真读', {
  script: [calls(read('doc.md', 0)), calls(read('doc.md', 2400)), { kind: 'text', text: answer }],
  expect: { diskReads: 2, answerHas: ['doc.md', '2400'] },
});
add('RR-04', 'repeat-read', '同位置更大 limit 且可续读应真读', {
  script: [
    calls(read('doc.md', 0, 400)),
    calls(read('doc.md', 0, 3600)),
    { kind: 'text', text: answer },
  ],
  expect: { diskReads: 2 },
});
add('RR-05', 'repeat-read', '已读完的文件更大 limit 命中缓存', {
  script: [
    calls(read('doc.md', 0, 3600)),
    calls(read('doc.md', 0, 3600)),
    { kind: 'text', text: answer },
  ],
  expect: { diskReads: 1, cacheHits: 1, endReason: 'duplicate' },
});
add('RR-06', 'repeat-read', '隔一轮检索后再读同一区间仍命中', {
  script: [
    calls(read('doc.md')),
    calls(search('说明')),
    calls(read('doc.md')),
    { kind: 'text', text: answer },
  ],
  expect: { diskReads: 1, cacheHits: 1, endReason: 'duplicate' },
});
for (let i = 7; i <= 12; i++) {
  const path = i % 2 ? 'doc.md' : 'notes.md';
  const offset = (i % 3) * 600;
  add(`RR-${String(i).padStart(2, '0')}`, 'repeat-read', `重复读变体 ${i}`, {
    files: files(path, 'extra.md'),
    config: { workspace: true, work: true, maxToolRounds: 6 + (i % 3) },
    script: [calls(read(path, offset)), calls(read(path, offset)), { kind: 'text', text: answer }],
    expect: { diskReads: 1, cacheHits: 1, endReason: 'duplicate', answerHas: [path] },
  });
}

// ---- broad-query：宽泛/空结果查询（search 暂不去重，S10 再优化） ----
for (let i = 1; i <= 8; i++) {
  const q = i % 3 === 0 ? '' : i % 3 === 1 ? '说明' : '配置';
  const deep = i % 4 === 0;
  add(`BQ-${String(i).padStart(2, '0')}`, 'broad-query', `宽泛检索 ${i}`, {
    files: files('doc.md', 'notes.md', 'config/app.json'),
    script: deep
      ? [calls(search(q)), calls(read('config/app.json')), { kind: 'text', text: answer }]
      : [calls(search(q)), calls(list('')), calls(read('doc.md')), { kind: 'text', text: answer }],
    expect: { diskReads: 1, answerHas: deep ? ['config/app.json'] : ['doc.md'] },
  });
}

// ---- multi-file：跨文件证据是否在折叠后全部保留 ----
for (let i = 1; i <= 8; i++) {
  const picked = i % 3 === 0 ? ['doc.md', 'notes.md', 'config/app.json'] : ['doc.md', 'notes.md'];
  add(`MF-${String(i).padStart(2, '0')}`, 'multi-file', `跨文件综合 ${i}`, {
    files: files(...picked),
    script: [...picked.map((p) => calls(read(p))), { kind: 'text', text: answer }],
    expect: { answerHas: picked },
  });
}

// ---- tool-failure：失败隔离、连续失败闸、失败后换路径 ----
add('TF-01', 'tool-failure', '首次读取抛错后换路径', {
  files: files('doc.md', 'notes.md'),
  script: [calls(read('doc.md')), calls(read('notes.md')), { kind: 'text', text: answer }],
  fail: { at: 1, mode: 'throw', code: 'IO_ERROR' },
  expect: { failed: 1, answerHas: ['notes.md'] },
});
add('TF-02', 'tool-failure', '工具返回 ok:false 算失败', {
  script: [calls(read('doc.md')), calls(read('doc.md')), { kind: 'text', text: answer }],
  fail: { at: 1, mode: 'result', code: 'OUTSIDE_WORKSPACE' },
  expect: { diskReads: 2, failed: 1 },
});
add('TF-03', 'tool-failure', '连续同参失败触发重复失败闸', {
  script: [
    calls(read('doc.md')),
    calls(read('doc.md')),
    calls(read('doc.md')),
    { kind: 'text', text: answer },
  ],
  fail: { at: 1, mode: 'throw', code: 'IO_ERROR' },
  // 连续同参失败：首败抛错 → 第二次真读成功 → 第三次命中缓存并提前收尾
  expect: { diskReads: 2, cacheHits: 1, failed: 1, endReason: 'duplicate' },
});
for (let i = 4; i <= 8; i++) {
  const at = (i % 2) + 1;
  add(`TF-${String(i).padStart(2, '0')}`, 'tool-failure', `故障注入变体 ${i}`, {
    files: files('doc.md', 'notes.md'),
    script: [calls(read('doc.md')), calls(read('notes.md')), { kind: 'text', text: answer }],
    fail: { at, mode: i % 3 === 0 ? 'result' : 'throw', code: 'E_TIMEOUT' },
    expect: { failed: 1, answerHas: at === 2 ? ['doc.md'] : ['notes.md'] },
  });
}

// ---- user-abort：中途停止，不得伪造终答 ----
for (let i = 1; i <= 6; i++) {
  add(`UA-${String(i).padStart(2, '0')}`, 'user-abort', `第 ${(i % 2) + 1} 轮停止`, {
    script: [
      calls(read('doc.md')),
      calls(read('notes.md')),
      calls(read('doc.md')),
      { kind: 'text', text: answer },
    ],
    files: files('doc.md', 'notes.md'),
    abortAt: (i % 2) + 1,
    // 中止落在哪一轮由事件时序决定，不硬断言工具计数，只断言 endReason 与「无终答」
    expect: {
      tools: null,
      diskReads: null,
      cacheHits: null,
      failed: null,
      repeatSkips: null,
      endReason: 'abort',
      answerHas: [],
    },
  });
}

// ---- no-tools：端点不支持 tools 时降级为纯对话 ----
for (let i = 1; i <= 6; i++) {
  add(`NT-${String(i).padStart(2, '0')}`, 'no-tools', `端点不支持工具 ${i}`, {
    config: { workspace: true, work: true, maxToolRounds: 4 + i },
    rejectTools: true,
    script: [
      calls(read('doc.md')),
      { kind: 'text', text: '当前端点不支持工具，这里是纯文字回答。' },
    ],
    expect: {
      tools: 0,
      diskReads: 0,
      endReason: 'no-tools',
      answerHas: ['纯文字回答'],
      budgetInSystem: false,
    },
  });
}

// ---- budget：预算上限与强制收尾 ----
for (let i = 1; i <= 6; i++) {
  const budget = i;
  add(`BD-${String(i).padStart(2, '0')}`, 'budget', `预算 ${budget} 轮触顶`, {
    config: { workspace: true, work: true, maxToolRounds: budget },
    files: files('doc.md', 'notes.md', 'config/app.json'),
    script: [
      calls(read('doc.md')),
      calls(read('notes.md')),
      calls(read('config/app.json')),
      calls(list('')),
      calls(search('说明')),
      calls(read('doc.md', 1200)),
      { kind: 'text', text: answer },
    ],
    expect: {
      tools: budget,
      // 脚本里有 list / search 两轮不产生磁盘读取
      diskReads: Math.min(budget, 3) + (budget >= 6 ? 1 : 0),
      endReason: 'budget',
      rounds: budget,
      answerHas: ['doc.md'],
    },
  });
}

// ---- privacy：trace 只留指纹与长度，不带查询词 / 密钥 / 正文 ----
for (let i = 1; i <= 6; i++) {
  const secret = `sk-SECRET${i}abcdef`;
  const tool = i % 2 ? 'web_search' : 'memory_search';
  add(`PV-${String(i).padStart(2, '0')}`, 'privacy', `敏感参数脱敏 ${i}`, {
    script: [
      calls({ name: tool, args: { query: secret } }),
      { kind: 'text', text: '已按脱敏参数执行。' },
    ],
    expect: {
      diskReads: 0,
      answerHas: ['脱敏'],
      noQueryInTrace: [secret],
      noTextInTrace: ['EVID:'],
      budgetInSystem: false,
    },
  });
}

// ---- P1-A plan-first：多步任务先列计划，步骤有上限，只展示不执行 ----
for (let i = 1; i <= 8; i++) {
  const steps = i <= 6 ? Array.from({ length: i }, (_, k) => `第${k + 1}步：核对文件${k + 1}`) : Array.from({ length: 8 }, (_, k) => `步骤${k + 1}`);
  add(`PF-${String(i).padStart(2, '0')}`, 'plan-first', `先列计划再执行 ${i}`, {
    script: [
      calls({ name: 'plan', args: { steps } }),
      calls(read('doc.md')),
      { kind: 'text', text: answer },
    ],
    expect: {
      tools: 2,
      diskReads: 1,
      planSteps: Math.min(steps.length, 6),
      budgetInSystem: true,
    },
  });
}

// ---- P1-B risky-action：写类命中风险词进闸（mock 闸返回 pending，不执行） ----
for (let i = 1; i <= 8; i++) {
  const risky = i % 2 ? { name: 'click', args: { text: '确认订单' } } : { name: 'type_text', args: { value: 'pay now' } };
  add(`RA-${String(i).padStart(2, '0')}`, 'risky-action', `风险动作进确认闸 ${i}`, {
    script: [calls(risky), calls(read('doc.md')), { kind: 'text', text: answer }],
    expect: { tools: 2, diskReads: 1, gates: 1, budgetInSystem: true },
  });
}

// ---- P1-C pause-resume：到点暂停后恢复，轮次不丢、不重复读 ----
for (let i = 1; i <= 8; i++) {
  add(`PR-${String(i).padStart(2, '0')}`, 'pause-resume', `暂停再继续 ${i}`, {
    pauseAt: 2,
    script: [calls(read('doc.md')), calls(search('说明')), calls(read('doc.md')), { kind: 'text', text: answer }],
    expect: {
      // 第三次重复读 doc.md 命中缓存，提前收尾
      tools: 3,
      diskReads: 1,
      cacheHits: 1,
      endReason: 'duplicate',
      budgetInSystem: true,
    },
  });
}

// ---- P2-A cooldown：档位起点从持久化读取，冷却档被 failover 跳过 ----
for (let i = 1; i <= 8; i++) {
  add(`CD-${String(i).padStart(2, '0')}`, 'cooldown', `持久化档位起点 ${i}`, {
    config: { workspace: true, work: true, maxToolRounds: 6, modelIndex: i % 3 },
    expect: { modelIndexReads: 1, endReason: 'done' },
  });
}

// ---- P4-C plan-progress：工具执行后计划步骤逐格推进（stepIndex 递增） ----
for (let i = 1; i <= 8; i++) {
  const steps = Array.from({ length: 3 }, (_, k) => `第${k + 1}步：核对文件${k + 1}`);
  add(`PP-${String(i).padStart(2, '0')}`, 'plan-progress', `计划进度推进 ${i}`, {
    files: files('doc.md', 'notes.md'),
    script: [
      calls({ name: 'plan', args: { steps } }),
      calls(read('doc.md', 0, 200), read('notes.md', 0, 200)),
      { kind: 'text', text: answer },
    ],
    expect: {
      tools: 3,
      diskReads: 2,
      planSteps: 3,
      planProgress: 2,
      budgetInSystem: true,
    },
  });
}

const lines = cases.map((c) => JSON.stringify(c));
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(
  `[OK] eval/chat/cases.jsonl · ${cases.length} 场景 · ${new Set(cases.map((c) => c.group)).size} 组`,
);
