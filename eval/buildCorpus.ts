/**
 * 合成评估语料生成器（难度版 v3）。
 *
 * 说明：这里没有真实抓取数据。页面全部由主题库 + 站点模板程序化生成，
 * 结构（标题 / 正文 / 多语言版本 / 镜像页 / 论坛讨论帖 / 旧版归档）接近真实技术站点，
 * 但文本本身是模板拼装的「替代品」。报告里必须如实标注这一点。
 *
 * v3 相对 v2 的变化（v2 / v3 指标不可比）：
 * 1. 正文改为接近真实网页的分段渲染：导航、面包屑、标题层级、代码块、页脚噪声，
 *    并让同主题多页共享模板句；正文锚点仍然逐单元唯一；
 * 2. 新增 60 篇「旧版归档」页：与现行页同主题、标题可区分、正文过时，
 *    专门用于测量 time / freshness 特征；归档页和镜像页一样折叠，不参与唯一性判定；
 * 3. 新增 updatedAt：评估用它合成 lastVisit，让「新页比旧页更新」成为语料事实。
 *
 * 不制造标注歧义：每条正向查询仍由构造保证唯一答案（见 buildQueries.ts 的 probe 口径）。
 *
 * 用法：
 *   npm run eval:build     # 生成 eval/corpus.jsonl 与 eval/queries.jsonl
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 语料版本号：语料或生成规则一变就必须改它，基线与报告都会写入 */
export const CORPUS_VERSION = 'corpus-v3-difficulty-2026-11-09';

/** <link rel="alternate" hreflang> 声明（真实网页自带的语言互指信号） */
export interface HreflangAlternate {
  hreflang: string;
  href: string;
}

export interface CorpusPage {
  /** 生成该页的语料版本（每页都写，便于从任意一行追溯） */
  corpusVersion: string;
  url: string;
  title: string;
  body: string;
  lang: 'en' | 'zh';
  /** <html lang> 属性值（真实网页自带；en → "en"，zh → "zh-CN"） */
  htmlLang: string;
  /**
   * 同内容的语言版本互指：primary 与 translated 各自页面都声明 en/zh 两个版本，
   * 镜像与论坛页不声明。与查询集、检索文本完全无关，只是网页元数据。
   */
  hreflang: HreflangAlternate[];
  /** 同内容分组 id：多语言版本、镜像地址共享同一个值；无兄弟页为 null */
  sameContent: string | null;
  subject: string;
  category: string;
  /** archive = 同一主题的旧版页面，参与索引竞争但不是独立检索目标（折叠） */
  kind: 'primary' | 'translated' | 'mirror' | 'forum' | 'archive';
  /**
   * 镜像页所镜像的规范页 URL；非镜像页为 null。
   * 镜像只是别名：标题与正文逐字复用规范页，不构成独立检索目标。
   */
  mirrorOf: string | null;
  /**
   * 页面最后更新时间（ISO 8601，UTC）。评估用它合成热表的 lastVisit，
   * 使「新页比旧页更新」成为语料事实，而不是按 URL 哈希抽签。
   */
  updatedAt: string;
  /** 归档页对应的现行页 URL；非归档页为 null */
  archivedFrom: string | null;
}

interface Phrase {
  text: string;
  pinyin: string;
  initials: string;
}

interface Subject {
  slug: string;
  en: string;
  zh: Phrase;
  enKeywords: string[];
  zhKeywords: string[];
}

interface Category {
  slug: string;
  en: string;
  zh: Phrase;
  /** 形态专属的一句话，让不同形态的正文有实质差异（不是靠魔数标记） */
  enFocus: string;
  zhFocus: string;
}

/** 讨论帖的形态词：标题里靠前出现，与正文页形成主体词差异 */
const FORUM_WORD: Phrase = {
  text: '讨论帖',
  pinyin: 'tao lun tie',
  initials: 'tlt',
};

/** 主题库：20 个技术主题，覆盖前端 / 后端 / 数据库 / 运维 / 安全 */
const SUBJECTS: Subject[] = [
  {
    slug: 'react-ssr',
    en: 'React Server-Side Rendering',
    zh: { text: 'React 服务端渲染', pinyin: 'react fu wu duan xuan ran', initials: 'react fwdxr' },
    enKeywords: ['react', 'ssr', 'hydration', 'streaming', 'suspense'],
    zhKeywords: ['服务端渲染', '水合', '首屏', '流式输出'],
  },
  {
    slug: 'typescript-generics',
    en: 'TypeScript Generics in Depth',
    zh: {
      text: 'TypeScript 泛型详解',
      pinyin: 'typescript fan xing xiang jie',
      initials: 'typescript fxxj',
    },
    enKeywords: ['typescript', 'generics', 'inference', 'constraints', 'variance'],
    zhKeywords: ['泛型', '类型推导', '约束', '协变'],
  },
  {
    slug: 'sql-index',
    en: 'SQL Index Design',
    zh: { text: 'SQL 索引设计', pinyin: 'sql suo yin she ji', initials: 'sql sysj' },
    enKeywords: ['sql', 'index', 'b-tree', 'covering', 'statistics'],
    zhKeywords: ['索引', '回表', '覆盖索引', '执行计划'],
  },
  {
    slug: 'browser-cache',
    en: 'HTTP Browser Caching',
    zh: { text: '浏览器缓存策略', pinyin: 'liu lan qi huan cun ce lue', initials: 'llqhccl' },
    enKeywords: ['http', 'cache-control', 'etag', 'revalidate', 'cdn'],
    zhKeywords: ['缓存', '协商缓存', '过期策略', '回源'],
  },
  {
    slug: 'css-grid',
    en: 'CSS Grid Layout',
    zh: { text: 'CSS 网格布局', pinyin: 'css wang ge bu ju', initials: 'css wgbj' },
    enKeywords: ['css', 'grid', 'template-areas', 'auto-fit', 'subgrid'],
    zhKeywords: ['网格', '布局', '响应式', '对齐'],
  },
  {
    slug: 'docker-layers',
    en: 'Docker Image Layers',
    zh: { text: 'Docker 镜像分层', pinyin: 'docker jing xiang fen ceng', initials: 'docker jxfc' },
    enKeywords: ['docker', 'layer', 'cache', 'multi-stage', 'squash'],
    zhKeywords: ['镜像', '分层', '构建缓存', '多阶段'],
  },
  {
    slug: 'pg-transactions',
    en: 'PostgreSQL Transaction Isolation',
    zh: {
      text: 'PostgreSQL 事务隔离',
      pinyin: 'postgresql shi wu ge li',
      initials: 'postgresql swgl',
    },
    enKeywords: ['postgresql', 'transaction', 'isolation', 'mvcc', 'locking'],
    zhKeywords: ['事务', '隔离级别', '版本并发', '锁'],
  },
  {
    slug: 'http2-push',
    en: 'HTTP/2 Server Push',
    zh: { text: 'HTTP/2 服务器推送', pinyin: 'http/2 fu wu qi tui song', initials: 'http/2 fwqts' },
    enKeywords: ['http2', 'server push', 'preload', 'hpack', 'multiplexing'],
    zhKeywords: ['服务器推送', '多路复用', '预加载', '压缩'],
  },
  {
    slug: 'js-event-loop',
    en: 'JavaScript Event Loop',
    zh: {
      text: 'JavaScript 事件循环',
      pinyin: 'javascript shi jian xun huan',
      initials: 'javascript sjxh',
    },
    enKeywords: ['javascript', 'event loop', 'microtask', 'macrotask', 'starvation'],
    zhKeywords: ['事件循环', '微任务', '宏任务', '饥饿'],
  },
  {
    slug: 'react-hooks',
    en: 'React Hooks Patterns',
    zh: {
      text: 'React Hooks 实践模式',
      pinyin: 'react hooks shi jian mo shi',
      initials: 'react hooks sjms',
    },
    enKeywords: ['react', 'hooks', 'use-effect', 'dependency', 'cleanup'],
    zhKeywords: ['钩子', '副作用', '依赖数组', '清理'],
  },
  {
    slug: 'py-asyncio',
    en: 'Python Asyncio Concurrency',
    zh: { text: 'Python 异步并发', pinyin: 'python yi bu bing fa', initials: 'python ybbf' },
    enKeywords: ['python', 'asyncio', 'coroutine', 'backpressure', 'cancellation'],
    zhKeywords: ['协程', '异步', '并发', '背压'],
  },
  {
    slug: 'k8s-scheduling',
    en: 'Kubernetes Pod Scheduling',
    zh: { text: 'Kubernetes 调度器', pinyin: 'kubernetes diao du qi', initials: 'kubernetes ddq' },
    enKeywords: ['kubernetes', 'scheduler', 'affinity', 'taint', 'eviction'],
    zhKeywords: ['调度', '亲和性', '污点', '驱逐'],
  },
  {
    slug: 'git-rebase',
    en: 'Git Rebase Workflow',
    zh: { text: 'Git 变基工作流', pinyin: 'git bian ji gong zuo liu', initials: 'git bjgzl' },
    enKeywords: ['git', 'rebase', 'interactive', 'conflict', 'bisect'],
    zhKeywords: ['变基', '冲突', '提交历史', '回溯'],
  },
  {
    slug: 'web-vitals',
    en: 'Core Web Vitals Guide',
    zh: {
      text: 'Core Web Vitals 指南',
      pinyin: 'core web vitals zhi nan',
      initials: 'core web vitals zn',
    },
    enKeywords: ['web vitals', 'lcp', 'cls', 'inp', 'rum'],
    zhKeywords: ['性能指标', '加载', '偏移', '真实监控'],
  },
  {
    slug: 'redis-persistence',
    en: 'Redis Persistence Modes',
    zh: { text: 'Redis 持久化模式', pinyin: 'redis chi jiu hua mo shi', initials: 'redis cjhms' },
    enKeywords: ['redis', 'rdb', 'aof', 'fsync', 'replica'],
    zhKeywords: ['持久化', '快照', '追加日志', '主从'],
  },
  {
    slug: 'nginx-tls',
    en: 'Nginx TLS Hardening',
    zh: { text: 'Nginx TLS 加固', pinyin: 'nginx tls jia gu', initials: 'nginx tls jg' },
    enKeywords: ['nginx', 'tls', 'cipher', 'ocsp', 'hsts'],
    zhKeywords: ['证书', '加密套件', '握手', '安全头'],
  },
  {
    slug: 'graphql-schema',
    en: 'GraphQL Schema Design',
    zh: {
      text: 'GraphQL Schema 设计',
      pinyin: 'graphql schema she ji',
      initials: 'graphql schema sj',
    },
    enKeywords: ['graphql', 'schema', 'resolver', 'federation', 'n-plus-one'],
    zhKeywords: ['模式', '解析器', '联邦', '查询深度'],
  },
  {
    slug: 'webassembly',
    en: 'WebAssembly Modules',
    zh: { text: 'WebAssembly 模块', pinyin: 'webassembly mo kuai', initials: 'webassembly mk' },
    enKeywords: ['webassembly', 'wasm', 'memory', 'instantiate', 'toolchain'],
    zhKeywords: ['模块', '内存', '编译', '工具链'],
  },
  {
    slug: 'oauth-flow',
    en: 'OAuth 2.0 Authorization Flow',
    zh: {
      text: 'OAuth 2.0 授权流程',
      pinyin: 'oauth 2.0 shou quan liu cheng',
      initials: 'oauth 2.0 sqlc',
    },
    enKeywords: ['oauth', 'authorization', 'token', 'redirect', 'pkce'],
    zhKeywords: ['授权', '令牌', '回调', '刷新'],
  },
  {
    slug: 'observability',
    en: 'Service Observability',
    zh: { text: '服务可观测性', pinyin: 'fu wu ke guan ce xing', initials: 'fwkgcx' },
    enKeywords: ['observability', 'tracing', 'metrics', 'logging', 'sampling'],
    zhKeywords: ['可观测性', '链路追踪', '指标', '采样'],
  },
];

/** 12 类文章形态；focus 句让同类目之间也有可检索差异 */
const CATEGORIES: Category[] = [
  {
    slug: 'quickstart',
    en: 'Quickstart',
    zh: { text: '快速入门', pinyin: 'kuai su ru men', initials: 'ksrm' },
    enFocus:
      'The quickstart stops at the first working request and leaves every optional flag unset.',
    zhFocus: '快速入门只走到第一个可用的请求，其余可选开关一律留空。',
  },
  {
    slug: 'deep-dive',
    en: 'Deep Dive',
    zh: { text: '深入指南', pinyin: 'shen ru zhi nan', initials: 'srzn' },
    enFocus:
      'The deep dive unfolds the call stack layer by layer and records inputs and outputs in comments.',
    zhFocus: '深入指南把调用栈逐层展开，每一层的输入输出都写进注释。',
  },
  {
    slug: 'best-practice',
    en: 'Best Practices',
    zh: { text: '最佳实践', pinyin: 'zui jia shi jian', initials: 'zjsj' },
    enFocus:
      'The best practices section turns defaults the team keeps re-learning into written defaults.',
    zhFocus: '最佳实践把团队反复踩坑的做法固化成默认值，而不是写在末尾。',
  },
  {
    slug: 'faq',
    en: 'FAQ',
    zh: { text: '常见问题', pinyin: 'chang jian wen ti', initials: 'cjwt' },
    enFocus:
      'The FAQ sorts recurring questions by frequency and answers the most common one first.',
    zhFocus: '常见问题按出现频率排序，先回答最高频的那一个。',
  },
  {
    slug: 'performance',
    en: 'Performance Tuning',
    zh: { text: '性能优化', pinyin: 'xing neng you hua', initials: 'xnyh' },
    enFocus:
      'Performance tuning changes one variable at a time and compares median and p95 against the baseline.',
    zhFocus: '性能优化每次只改一个变量，把中位耗时与 p95 和基线对照。',
  },
  {
    slug: 'architecture',
    en: 'Architecture',
    zh: { text: '架构设计', pinyin: 'jia gou she ji', initials: 'jgsj' },
    enFocus: 'The architecture notes draw the data flow before the service boundaries.',
    zhFocus: '架构设计先画数据流，再决定服务边界。',
  },
  {
    slug: 'migration',
    en: 'Migration Guide',
    zh: { text: '迁移手册', pinyin: 'qian yi shou ce', initials: 'qysc' },
    enFocus:
      'The migration guide runs old and new configuration side by side and moves traffic gradually.',
    zhFocus: '迁移手册让新旧两套配置并行一段时间，用流量切分验证而不是靠推断。',
  },
  {
    slug: 'configuration',
    en: 'Configuration Reference',
    zh: { text: '配置参考', pinyin: 'pei zhi can kao', initials: 'pzck' },
    enFocus: 'The configuration reference keeps defaults, limits, and fallback paths in one table.',
    zhFocus: '配置参考把默认值、上限与回退路径写在同一张表里。',
  },
  {
    slug: 'security',
    en: 'Security Notes',
    zh: { text: '安全指南', pinyin: 'an quan zhi nan', initials: 'aqzn' },
    enFocus: 'The security notes tighten entry points first and add logging second.',
    zhFocus: '安全指南先收紧入口，再补日志；顺序反了会留下无人看守的窗口。',
  },
  {
    slug: 'debugging',
    en: 'Debugging Notes',
    zh: { text: '调试技巧', pinyin: 'tiao shi ji qiao', initials: 'tsjq' },
    enFocus:
      'The debugging notes reproduce the issue first and narrow the range only when the repro is stable.',
    zhFocus: '调试技巧先复现，再缩小范围；没有稳定复现就不改代码。',
  },
  {
    slug: 'case-study',
    en: 'Case Study',
    zh: { text: '实战案例', pinyin: 'shi zhan an li', initials: 'szal' },
    enFocus: 'The case study walks through one incident timeline to justify each trade-off.',
    zhFocus: '实战案例用一次真实故障的完整时间线说明取舍，而不是只给结论。',
  },
  {
    slug: 'internals',
    en: 'Internals',
    zh: { text: '原理剖析', pinyin: 'yuan li pou xi', initials: 'ylpx' },
    enFocus:
      'The internals chapter follows the source from entry point to return value without skipping branches.',
    zhFocus: '原理剖析从源码入口跟到最后一个返回值，中间不跳过任何分支。',
  },
];

const EN_SITES = [
  'developer.mozilla.org',
  'nodejs.org',
  'docs.python.org',
  'go.dev',
  'overreacted.io',
  'jvns.ca',
];

const ZH_SITES = [
  'developer.mozilla.org',
  'www.ruanyifeng.com',
  'juejin.cn',
  'zhuanlan.zhihu.com',
  'segmentfault.com',
];

const FORUM_HOSTS = { en: 'stackoverflow.com', zh: 'segmentfault.com' } as const;

/** 确定性 PRNG（mulberry32），保证每次生成的语料完全相同 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pathFor(slug: string, cat: string, lang: 'en' | 'zh', unit: number): string {
  const doc = unit % 3 === 0;
  if (lang === 'en') return doc ? `/en-us/docs/${slug}/${cat}` : `/guides/${cat}/${slug}`;
  return doc ? `/zh-cn/docs/${slug}/${cat}` : `/zh/${cat}/${slug}`;
}

/** 按 PRNG 旋转句子顺序：正文结构不再固定，但内容仍是同一组自然句 */
function rotate<T>(items: readonly T[], rand: () => number): T[] {
  if (items.length === 0) return [];
  const start = Math.floor(rand() * items.length);
  return [...items.slice(start), ...items.slice(0, start)];
}

/** 2026-09-01 / 2023-06-01（UTC）；按单元偏移，保证同一语料每次生成完全一致 */
const RECENT_BASE_MS = Date.UTC(2026, 8, 1);
const ARCHIVE_BASE_MS = Date.UTC(2023, 5, 1);
const DAY_MS = 86_400_000;

function isoAfter(baseMs: number, offsetDays: number): string {
  return new Date(baseMs + offsetDays * DAY_MS).toISOString();
}

/**
 * 新旧版本共享句：同一主题的现行页与归档页逐字包含它。
 * stale 变体用它作为查询（答案唯一性由「归档页折叠」保证）。
 */
function staleSentence(subj: Subject, cat: Category, lang: 'en' | 'zh'): string {
  if (lang === 'en') {
    return `This article discusses ${subj.en} ${cat.en.toLowerCase()} and focuses on ${subj.enKeywords[1]}.`;
  }
  return `本文讨论${subj.zh.text}中的${cat.zh.text}问题，重点看${subj.zhKeywords[0]}。`;
}

/**
 * 现行中文正文：导航 / 面包屑 / 四级标题 / 代码块 / 页脚。
 * 锚点句固定在第一节，保证跨块查询的锚点块下标稳定。
 */
function zhBody(subj: Subject, cat: Category, code: string, rand: () => number): string {
  const k = subj.zhKeywords;
  const middle = rotate(
    [
      `在${cat.zh.text}里对${k[2]}做一次实验，只改一个变量，日志按十秒采样。`,
      `如果${k[3]}在${cat.zh.text}过程中出现抖动，先确认采样窗口覆盖了整段发布。`,
      `当超过两个服务依赖${subj.zh.text}时，${cat.zh.text}就值得单独成文。`,
      `每次${cat.zh.text}的请求量、错误率与回滚耗时都记在同一张表里，避免事后回忆。`,
      `如果文档与线上配置冲突，以线上配置为准，并在下一次${cat.zh.text}中修正文档。`,
    ],
    rand,
  );
  return [
    '首页 > 文档 > 技术专题',
    '产品 定价 文档 博客 关于',
    '',
    '## 一、背景',
    `这篇${cat.zh.text}以${subj.zh.text}为主线，整理自一次真实发布的复盘记录。`,
    `这篇${cat.zh.text}关注${k[0]}，并用${subj.zh.text}做对照示例。`,
    '',
    '## 二、实践要点',
    cat.zhFocus,
    middle.slice(0, 3).join(''),
    '```bash',
    `./tools/run --case ${code} --window 10s`,
    'curl -sS https://example.com/healthz | jq .status',
    '```',
    middle.slice(3).join(''),
    '',
    '## 三、上线与回滚',
    staleSentence(subj, cat, 'zh'),
    '上线前把旧配置留在同一个变更里，回滚时只切流量，不改参数。',
    `文中的示例函数 ${code} 返回带类型的结果，而不是直接抛异常。`,
    `本文属于「${subj.zh.text}」系列，系列内术语与示例保持一致。`,
    '',
    '## 四、延伸阅读',
    `相关内容：${subj.zh.text}的迁移手册与常见问题。`,
    '页脚：© 2026 示例站点 版权所有 · 京ICP备2026000000号 · 隐私政策 · 服务条款',
  ].join('\n');
}

/** 现行英文正文：结构与中文一致，噪声句共享，锚点句固定在第一节 */
function enBody(subj: Subject, cat: Category, code: string, rand: () => number): string {
  const k = subj.enKeywords;
  const middle = rotate(
    [
      `Inside the ${cat.en.toLowerCase()} we run one controlled experiment around ${k[2]}, change a single variable, and sample logs every ten seconds.`,
      `If ${k[3]} starts to jitter during the ${cat.en.toLowerCase()}, check whether the sampling window covers the whole rollout.`,
      `Once two services depend on ${subj.en}, ${cat.en} deserves its own page.`,
      `We record requests, error rate, and rollback time for this ${cat.en.toLowerCase()} in one table.`,
      `When the document and the live configuration disagree, the live configuration wins until the next change fixes the document.`,
    ],
    rand,
  );
  return [
    'Home > Docs > Engineering',
    'Product Pricing Docs Blog About',
    '',
    '## 1. Background',
    `This ${cat.en.toLowerCase()} follows ${subj.en} through one real release and the rollback that came with it.`,
    `This ${cat.en.toLowerCase()} keeps ${k[1]} in the first step and uses ${subj.en} as the worked example.`,
    '',
    '## 2. Practice',
    cat.enFocus,
    middle.slice(0, 3).join(' '),
    '```bash',
    `./tools/run --case ${code} --window 10s`,
    'curl -sS https://example.com/healthz | jq .status',
    '```',
    middle.slice(3).join(' '),
    '',
    '## 3. Rollout and rollback',
    staleSentence(subj, cat, 'en'),
    'Keep the previous configuration in the same change so a rollback only switches traffic.',
    `The sample helper ${code} returns a typed result instead of throwing.`,
    `This page belongs to the ${subj.en} series; terminology and examples stay consistent across the series.`,
    '',
    '## 4. Further reading',
    `Related: the migration guide and the FAQ for ${subj.en}.`,
    'Footer: © 2026 Example Docs. All rights reserved. Privacy Policy Terms of Service.',
  ].join('\n');
}

/**
 * 归档页正文：2023 年的旧做法 + 过时结论。
 * 逐字包含 stale 共享句，但其余文本与现行页差异明显（避免被落盘索引当成同内容合并）。
 */
function archiveBody(subj: Subject, cat: Category, lang: 'en' | 'zh'): string {
  if (lang === 'en') {
    return [
      'Home > Docs > Archive',
      '',
      '## Archived in 2023',
      staleSentence(subj, cat, 'en'),
      'This page records the 2023 practice: persistent connections were off by default, the version stayed pinned to 3.2, and any jitter was handled by restarting the whole fleet.',
      'There was no sampling dashboard at the time; debugging relied on manual log copies and email threads, so the conclusions below are out of date.',
      '',
      '## Legacy configuration',
      '```yaml',
      'legacy: true',
      'version: "3.2"',
      '```',
      '',
      '## Footer',
      'This page is an archived copy kept for reference only; use the current page instead.',
      '© 2023 Example Docs.',
    ].join('\n');
  }
  return [
    '首页 > 文档 > 归档',
    '',
    '## 2023 年存档说明',
    staleSentence(subj, cat, 'zh'),
    '本页记录 2023 年的做法：长连接默认关闭，版本停在 3.2，遇到抖动就整体重启。',
    '当时没有采样面板，排障依赖人工拷贝日志与邮件同步，下面的结论已经过时。',
    '',
    '## 历史配置',
    '```yaml',
    'legacy: true',
    'version: "3.2"',
    '```',
    '',
    '## 页脚',
    '本页为旧版存档，仅用于追溯；请以现行页面为准。',
    '© 2023 示例站点。',
  ].join('\n');
}

/** 论坛讨论帖：短、像提问，且使用与正文页不同的形态词与词汇 */
function forumBody(subj: Subject, cat: Category, code: string, lang: 'en' | 'zh'): string {
  const k = subj.zhKeywords;
  const e = subj.enKeywords;
  if (lang === 'en') {
    return [
      `Discussion: ${e[1]} regressed after the ${cat.en.toLowerCase()} change.`,
      `The minimal repro is ${code}_thread, and a ten-second window hides the long tail.`,
      `Should we look at ${e[0]} or ${e[2]} first? Has anyone shipped this without a staging cluster?`,
    ].join(' ');
  }
  return [
    `讨论帖：${cat.zh.text}里的${k[0]}在升级后回退了。`,
    `最小复现见 ${code}_thread，采样窗口只有十秒，看不出长尾。`,
    `应该先看${k[1]}还是${k[2]}？有没有人在没有预发集群的情况下直接上线过？`,
  ].join('');
}

/** 正文页标题：主题在前、形态在后；同一 (主题, 形态) 在全语料只有一份 */
function primaryTitle(subj: Subject, cat: Category, lang: 'en' | 'zh'): string {
  return lang === 'en' ? `${subj.en} — ${cat.en}` : `${subj.zh.text} · ${cat.zh.text}`;
}

/** 讨论帖标题：形态词在主体靠前位置，与正文页不会互为前缀 */
function forumTitle(subj: Subject, cat: Category, lang: 'en' | 'zh'): string {
  return lang === 'en'
    ? `${cat.en} Discussion: ${subj.en}`
    : `${cat.zh.text}讨论帖：${subj.zh.text}`;
}

/**
 * 归档页标题：与现行页同主题、可区分、互不为前后缀。
 * 故意不使用「 · 」分隔符，避免标题类哨兵查询把它当成同标题页面。
 */
function archiveTitle(subj: Subject, cat: Category, lang: 'en' | 'zh', unit: number): string {
  return lang === 'en'
    ? `${subj.en} ${cat.en} — Archived 2023 (Rev ${unit})`
    : // 「的」把主题与类目两段汉字隔开：归档页的拼音首字母序列因此与现行页不同，
      // 避免拼音哨兵查询在 FTS 里把归档页当成同标题页面
      `${subj.zh.text} 的 ${cat.zh.text} 旧版存档（2023 第 ${unit} 号）`;
}

/** 页面标题片段（仅用于拼音派生，必须与真实标题的词序一致） */
function titleParts(page: CorpusPage): { subj: Subject; cat: Category; forum: boolean } {
  const subj = SUBJECTS.find((s) => s.slug === page.subject) ?? SUBJECTS[0];
  const cat = CATEGORIES.find((c) => c.slug === page.category) ?? CATEGORIES[0];
  return { subj, cat, forum: page.kind === 'forum' };
}

/** 中文页面的拼音全拼与首字母；英文 / 镜像 / 归档页面返回 null */
export function pinyinOfPage(page: CorpusPage): { full: string; initials: string } | null {
  if (page.lang !== 'zh') return null;
  // 镜像与归档不是独立检索目标，标题也不是「主题 · 形态」结构
  if (page.kind === 'mirror' || page.kind === 'archive') return null;
  const { subj, cat, forum } = titleParts(page);
  const parts = forum ? [cat.zh, FORUM_WORD, subj.zh] : [subj.zh, cat.zh];
  return {
    full: parts.map((p) => p.pinyin).join(' '),
    initials: parts.map((p) => p.initials).join(' '),
  };
}

/**
 * 正文里的「自然唯一锚点」：由主题 + 形态 + 类目组成的完整短语。
 *
 * 它同时出现在该页正文中，且只在这一页出现（同单元的正文页与讨论帖用了不同的
 * 形态词）。查询生成用它取正文片段，不依赖任何页级魔数标记。
 */
export function anchorOfPage(page: CorpusPage): string | null {
  const { subj, cat, forum } = titleParts(page);
  if (page.lang === 'zh') {
    return forum
      ? `讨论帖：${cat.zh.text}里的${subj.zhKeywords[0]}`
      : `${cat.zh.text}关注${subj.zhKeywords[0]}`;
  }
  return forum
    ? `${subj.enKeywords[1]} regressed after the ${cat.en.toLowerCase()}`
    : `${cat.en.toLowerCase()} keeps ${subj.enKeywords[1]}`;
}

/** 供查询生成使用的主题词与类目词 */
export function termsOfPage(page: CorpusPage): {
  enKeywords: string[];
  zhKeywords: string[];
  categoryEn: string;
  categoryZh: string;
} {
  const { subj, cat } = titleParts(page);
  return {
    enKeywords: subj.enKeywords,
    zhKeywords: subj.zhKeywords,
    categoryEn: cat.en,
    categoryZh: cat.zh.text,
  };
}

/**
 * 新旧版本共享句（现行页与归档页逐字一致）。
 * stale 变体用它作为查询：查询本身同时出现在两页，答案唯一性由「归档页折叠」保证。
 */
export function staleSentenceOf(page: CorpusPage): string | null {
  if (page.kind === 'mirror' || page.kind === 'archive') return null;
  const { subj, cat } = titleParts(page);
  return staleSentence(subj, cat, page.lang);
}

/** 找到某篇现行页对应的归档页（没有则返回 null） */
export function archiveOf(pages: readonly CorpusPage[], page: CorpusPage): CorpusPage | null {
  return pages.find((p) => p.kind === 'archive' && p.archivedFrom === page.url) ?? null;
}

/**
 * 生成全部语料页面。
 *
 * 结构：20 主题 × 12 类目 = 240 个内容单元，每个单元：
 * - 1 篇正文页（语言按单元序号交替）；
 * - 每 5 个单元里的 1 个额外生成另一种语言版本（48 篇，与正文页 sameContent + 互声明 hreflang）；
 * - 每 20 个单元里的 1 个额外生成移动端镜像（12 篇，标题/正文逐字复用被镜像页）；
 * - 每个单元 1 篇论坛讨论帖（240 篇，独立内容，不参与 sameContent）；
 * - 每 8 个单元里的 2 个额外生成旧版归档页（60 篇，与现行页同主题、正文过时）。
 * 合计 600 篇；镜像 + 归档折叠后 528 个独立检索目标（与 v2 相同）。
 */
export function buildCorpusPages(): CorpusPage[] {
  const pages: CorpusPage[] = [];
  let unit = 0;

  for (const subj of SUBJECTS) {
    for (const cat of CATEGORIES) {
      const lang: 'en' | 'zh' = unit % 2 === 0 ? 'en' : 'zh';
      const enHost = EN_SITES[unit % EN_SITES.length];
      const zhHost = ZH_SITES[unit % ZH_SITES.length];
      const code = `${subj.slug.replace(/-/g, '_')}_${cat.slug.replace(/-/g, '_')}_${String(unit).padStart(3, '0')}`;
      const translated = unit % 5 === 0;
      const mirrored = translated && unit % 20 === 0;
      const archived = unit % 8 === 0 || unit % 8 === 3;
      const groupId = `g-${subj.slug}-${cat.slug}`;
      const rand = mulberry32(0x9e3779b9 ^ (unit * 2654435761));
      const recentAt = isoAfter(RECENT_BASE_MS, unit % 40);
      const archivedAt = isoAfter(ARCHIVE_BASE_MS, unit % 40);

      const enUrl = `https://${enHost}${pathFor(subj.slug, cat.slug, 'en', unit)}`;
      const zhUrl = `https://${zhHost}${pathFor(subj.slug, cat.slug, 'zh', unit)}`;
      /**
       * 真实网页的语言互指：同一内容的 en / zh 版本在两个页面上都声明彼此
       * （含自身）。镜像页是移动端副本，不是「语言版本」，不参与声明。
       */
      const languageAlternates: HreflangAlternate[] = translated
        ? [
            { hreflang: 'en', href: enUrl },
            { hreflang: 'zh-CN', href: zhUrl },
          ]
        : [];

      pages.push({
        corpusVersion: CORPUS_VERSION,
        url: lang === 'en' ? enUrl : zhUrl,
        title: primaryTitle(subj, cat, lang),
        body: lang === 'en' ? enBody(subj, cat, code, rand) : zhBody(subj, cat, code, rand),
        lang,
        htmlLang: lang === 'en' ? 'en' : 'zh-CN',
        hreflang: languageAlternates,
        sameContent: translated ? groupId : null,
        subject: subj.slug,
        category: cat.slug,
        kind: 'primary',
        mirrorOf: null,
        updatedAt: recentAt,
        archivedFrom: null,
      });

      if (translated) {
        const other = lang === 'en' ? 'zh' : 'en';
        pages.push({
          corpusVersion: CORPUS_VERSION,
          url: other === 'en' ? enUrl : zhUrl,
          title: primaryTitle(subj, cat, other),
          body:
            other === 'en'
              ? enBody(subj, cat, code, mulberry32(0x85ebca6b ^ unit))
              : zhBody(subj, cat, code, mulberry32(0x85ebca6b ^ unit)),
          lang: other,
          htmlLang: other === 'en' ? 'en' : 'zh-CN',
          hreflang: languageAlternates,
          sameContent: groupId,
          subject: subj.slug,
          category: cat.slug,
          kind: 'translated',
          mirrorOf: null,
          updatedAt: recentAt,
          archivedFrom: null,
        });
      }

      if (mirrored) {
        /**
         * 镜像只镜像中文版本（zhUrl）。标题与正文逐字复用，绝不插入任何页级标记，
         * 否则「同内容」与「正文不同」会同时成立。
         */
        const source = pages.find((p) => p.url === zhUrl);
        if (!source) throw new Error(`镜像找不到被镜像页：${zhUrl}`);
        const host = zhHost.startsWith('www.') ? `m.${zhHost.slice(4)}` : `m.${zhHost}`;
        pages.push({
          corpusVersion: CORPUS_VERSION,
          url: `https://${host}${pathFor(subj.slug, cat.slug, 'zh', unit)}?utm_source=share`,
          title: source.title,
          body: source.body,
          lang: source.lang,
          htmlLang: source.htmlLang,
          hreflang: [],
          sameContent: groupId,
          subject: subj.slug,
          category: cat.slug,
          kind: 'mirror',
          mirrorOf: source.url,
          updatedAt: source.updatedAt,
          archivedFrom: null,
        });
      }

      // 讨论帖：每个单元一篇，独立于 sameContent 分组
      const forumHost = FORUM_HOSTS[lang];
      pages.push({
        corpusVersion: CORPUS_VERSION,
        url: `https://${forumHost}/questions/${unit}/${cat.slug}-${subj.slug}`,
        title: forumTitle(subj, cat, lang),
        body: forumBody(subj, cat, `${code}_thread`, lang),
        lang,
        htmlLang: lang === 'en' ? 'en' : 'zh-CN',
        hreflang: [],
        sameContent: null,
        subject: subj.slug,
        category: cat.slug,
        kind: 'forum',
        mirrorOf: null,
        updatedAt: recentAt,
        archivedFrom: null,
      });

      /**
       * 旧版归档：与现行页同主题，参与索引竞争，但不是独立检索目标。
       * 标题可区分且不使用「 · 」；正文过时但逐字包含 stale 共享句。
       */
      if (archived) {
        const host = lang === 'en' ? enHost : zhHost;
        pages.push({
          corpusVersion: CORPUS_VERSION,
          url: `https://${host}/archive/2023/${subj.slug}-${cat.slug}`,
          title: archiveTitle(subj, cat, lang, unit),
          body: archiveBody(subj, cat, lang),
          lang,
          htmlLang: lang === 'en' ? 'en' : 'zh-CN',
          hreflang: [],
          sameContent: null,
          subject: subj.slug,
          category: cat.slug,
          kind: 'archive',
          mirrorOf: null,
          updatedAt: archivedAt,
          archivedFrom: lang === 'en' ? enUrl : zhUrl,
        });
      }

      unit += 1;
    }
  }

  return pages;
}

function main(): void {
  const dir = dirname(fileURLToPath(import.meta.url));
  const outPath = join(dir, 'corpus.jsonl');
  const pages = buildCorpusPages();

  const lines = pages.map((p) => JSON.stringify(p)).join('\n');
  writeFileSync(outPath, `${lines}\n`, 'utf8');

  const groups = new Map<string, number>();
  for (const p of pages)
    if (p.sameContent) groups.set(p.sameContent, (groups.get(p.sameContent) ?? 0) + 1);
  const zh = pages.filter((p) => p.lang === 'zh').length;
  const mirrors = pages.filter((p) => p.kind === 'mirror').length;
  const archives = pages.filter((p) => p.kind === 'archive').length;

  console.log(`已写入 ${pages.length} 篇语料 -> ${outPath}`);
  console.log(
    `版本 ${CORPUS_VERSION}；语言 en=${pages.length - zh}, zh=${zh}；同内容分组 ${groups.size} 个；镜像 ${mirrors} 篇；归档 ${archives} 篇（折叠后 ${pages.length - mirrors - archives} 个独立目标）`,
  );
}

if (process.argv[1] && /buildCorpus\.[tj]s$/.test(process.argv[1])) {
  main();
}
