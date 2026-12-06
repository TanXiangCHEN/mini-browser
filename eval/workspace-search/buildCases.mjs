#!/usr/bin/env node
/**
 * S10 工作空间检索质量评测卷生成器。
 *
 * 与 S9 的 broad-query 不同：S9 测的是会话工程链路（search 是脚本 mock），
 * 本卷直接调用真实 registerWorkspace().search()，测「宽泛查询下 top-1 是不是用户要的文件」。
 *
 * 卷是确定性的：文件树 + 查询 + 语义期望 top-1，零模型、零网络。
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'cases.jsonl');

/** 典型项目文件树：同时含中英文文件名、目录名、扩展名、源码/配置/测试三类候选 */
const TREE = [
  'README.md',
  '使用说明.md',
  'docs/API文档.md',
  'docs/architecture.md',
  'config/app.json',
  'config/settings.yaml',
  'src/app.ts',
  'src/config.ts',
  'src/utils/helpers.ts',
  'test/app.test.ts',
  'package.json',
];

const cases = [];
const add = (id, query, top1, note) =>
  cases.push({
    id,
    group: 'broad-query',
    query,
    top1,
    note,
    files: TREE,
  });

// 精确文件名：基线应该已经能做对，作为不回归的护栏
add('BQ-01', '说明', '使用说明.md', '中文精确文件名');
add('BQ-02', 'readme', 'README.md', '英文不区分大小写');
add('BQ-03', 'helpers', 'src/utils/helpers.ts', '深层路径精确文件名');
add('BQ-04', 'package', 'package.json', '根文件精确名');
add('BQ-05', 'architecture', 'docs/architecture.md', '文档精确名');

// 中文宽泛词 ↔ 英文路径：当前算法只做字面子串，预期是主要失分点
add('BQ-06', '配置', 'config/app.json', '中文→config 同义词，目录命中');
add('BQ-07', '测试', 'test/app.test.ts', '中文→test 同义词，目录命中');
add('BQ-08', '文档', 'docs/API文档.md', '中文→docs 同义词 + 文件名命中');
add('BQ-09', '设置', 'config/settings.yaml', '中文→settings 同义词');
add('BQ-10', '指南', '使用说明.md', '中文→说明/readme 弱同义词');

// 英文宽泛词：多候选排序，测「源码 vs 配置 vs 测试」的优先级
add('BQ-11', 'config', 'config/app.json', '目录 config 与 src/config.ts 竞争');
add('BQ-12', 'app', 'src/app.ts', '源码 app 与配置/测试 app 竞争');
add('BQ-13', 'test', 'test/app.test.ts', '测试目录命中');
add('BQ-14', 'settings', 'config/settings.yaml', '英文文件名精确');
add('BQ-15', 'api', 'docs/API文档.md', '大小写混合前缀');
add('BQ-16', 'utils', 'src/utils/helpers.ts', '仅目录命中，需回灌目录原因');

// 扩展名 / 多词组合
add('BQ-17', 'json', 'config/app.json', '扩展名查询');
add('BQ-18', 'yaml', 'config/settings.yaml', '扩展名查询');
add('BQ-19', 'app config', 'config/app.json', '多词 AND：目录与文件名各命中一词');
add('BQ-20', '使用 说明', '使用说明.md', '多词同文件');
add('BQ-21', 'api 文档', 'docs/API文档.md', '多词中英混合');
add('BQ-22', 'setup', 'config/settings.yaml', 'setup→settings 同义词');
add('BQ-23', '配置 文件', 'config/app.json', '中英混合同义词');
add('BQ-24', 'missing-word', null, '无结果查询：必须明确返回空，不能硬凑');

writeFileSync(OUT, cases.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');
console.log(`[OK] eval/workspace-search/cases.jsonl · ${cases.length} 条 broad-query`);

/**
 * 留出集：另一套文件树，刻意不参与 S10 调参。
 * 用来检验 top-1 提升是否只是把主卷背下来；HO-09/HO-10 是已知缺口，留给 S11。
 */
const HOLDOUT_TREE = [
  'README.md',
  'CHANGELOG.md',
  'docs/user-guide.md',
  'docs/design.md',
  'lib/cache.js',
  'lib/cache-utils.js',
  'settings/prod.yaml',
  'settings/dev.yaml',
  'scripts/deploy.sh',
  'tests/cache.test.js',
];
const HOLDOUT_OUT = join(HERE, 'holdout.jsonl');
const holdoutSpecs = [
  ['HO-01', 'cache', 'lib/cache.js', '短主干优先于 cache-utils'],
  ['HO-02', 'guide', 'docs/user-guide.md', '文件名分词命中'],
  ['HO-03', 'design', 'docs/design.md', '文件名精确'],
  ['HO-04', 'changelog', 'CHANGELOG.md', '大小写不敏感'],
  ['HO-05', 'deploy', 'scripts/deploy.sh', '脚本名精确'],
  ['HO-06', 'dev', 'settings/dev.yaml', '短主干优先'],
  ['HO-07', 'prod', 'settings/prod.yaml', '文件名精确'],
  ['HO-08', 'test', 'tests/cache.test.js', '目录近似 + 文件名分词'],
  ['HO-09', '缓存', 'lib/cache.js', '已知缺口：同义词表未覆盖'],
  ['HO-10', '脚本', 'scripts/deploy.sh', '已知缺口：同义词表未覆盖'],
  ['HO-11', 'readme', 'README.md', '精确文件名'],
  ['HO-12', 'settings', 'settings/dev.yaml', '顶层目录精确后短主干优先'],
];
const holdout = holdoutSpecs.map(([id, query, top1, note]) => ({
  id,
  group: 'holdout',
  query,
  top1,
  note,
  files: HOLDOUT_TREE,
}));
writeFileSync(HOLDOUT_OUT, holdout.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');
console.log(`[OK] eval/workspace-search/holdout.jsonl · ${holdout.length} 条留出集（不调参）`);

/**
 * S11 第二留出集：第三套文件树，同样不参与调参。
 * 用途：S11 按第一留出集缺口扩了「缓存 / 脚本」，第一留出集已变成训练集；
 * 这里用全新的目录结构验证新映射真的泛化，并确认原有命中没有被压掉。
 */
const HOLDOUT2_TREE = [
  'README.md',
  'docs/quickstart.md',
  'src/cache/index.js',
  'src/cache/lru.js',
  'scripts/build.sh',
  'scripts/test.sh',
  'config/db.json',
  'data/export.csv',
];
const HOLDOUT2_OUT = join(HERE, 'holdout2.jsonl');
const holdout2Specs = [
  ['H2-01', '缓存', 'src/cache/lru.js', '新映射：目录 cache，短主干优先'],
  ['H2-02', '脚本', 'scripts/test.sh', '新映射：顶层目录 scripts，短主干优先'],
  ['H2-03', '配置', 'config/db.json', '原有映射不回归'],
  ['H2-04', '文档', 'docs/quickstart.md', '原有映射不回归'],
  ['H2-05', 'csv', 'data/export.csv', '扩展名命中不回归'],
  ['H2-06', 'lru', 'src/cache/lru.js', '字面精确不回归'],
  ['H2-07', 'build', 'scripts/build.sh', '字面精确不回归'],
  ['H2-08', 'readme', 'README.md', '字面精确不回归'],
  ['H2-09', 'index', 'src/cache/index.js', '字面精确不回归'],
  ['H2-10', 'sh', 'scripts/test.sh', '扩展名同分短主干优先'],
];
const holdout2 = holdout2Specs.map(([id, query, top1, note]) => ({
  id,
  group: 'holdout2',
  query,
  top1,
  note,
  files: HOLDOUT2_TREE,
}));
writeFileSync(HOLDOUT2_OUT, holdout2.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');
console.log(`[OK] eval/workspace-search/holdout2.jsonl · ${holdout2.length} 条第二留出集（不调参）`);
