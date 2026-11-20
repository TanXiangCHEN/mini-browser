/**
 * 评估查询集生成器（难度版 v3）。
 *
 * 硬约束：每条正向查询在「页面 + 别名 + 镜像/归档折叠」之后必须唯一命中 1 页。
 * 生成时先取基础形态（标题前缀 / 正文片段 / URL 前缀等），若命中 ≥2 页就继续延长；
 * 延长后仍不唯一则丢弃该条。每条查询都会写入：
 * - extraChars：为达到唯一性额外延长的字符数（0 = 基础形态已唯一）；
 * - candidateCount：折叠后的候选页数（正向必须为 1，负例为 0）；
 * - uniquenessProbe：唯一性判定用的锚点/原文（与 query 不同时才写）。
 *
 * v3 的去歧义口径（重要）：
 * - typoFuzzy 的 query 是错拼串，字面上不可能唯一命中；答案唯一性由 probe（纠正前的原文）保证。
 * - naturalQuery / mixedLang 的 query 含自然语言填充词，probe 取其中的唯一锚点/标题前缀。
 * - stale 的共享句同时出现在现行页与归档页；归档页按与镜像相同的规则折叠，
 *   因此 probe 在折叠后仍唯一。答案是不是「新页」由排序（freshness）决定。
 * 这样既不制造标注歧义，也能测出系统真正缺的能力。
 *
 * 镜像 / 归档页不生成任何查询（它们不是独立检索目标）。domain 变体已移除：
 * 裸域名表达站点级导航意图，答案天然不唯一，与「每条查询唯一命中 1 页」冲突。
 *
 * - eval/queries.jsonl：从 eval/corpus.jsonl 派生的正向查询 + 150 条负例
 * - eval/queries.smoke.jsonl：旧的 545 条 demo 种子合成集，保留用于快速回归
 *
 * 与语料一样，这里的一切都是合成的：没有真实用户查询日志。
 *
 * 用法：
 *   npm run eval:build
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  anchorOfPage,
  archiveOf,
  buildCorpusPages,
  pinyinOfPage,
  staleSentenceOf,
  termsOfPage,
  type CorpusPage,
} from './buildCorpus';
import { chunkBody } from '../src/recall/chunking';
import { SEED_ENTRIES, type SeedEntry } from '../demo/seedData';

export interface EvalQuery {
  query: string;
  /** 负例没有期望 URL，用 null 表示 */
  expectedUrl: string | null;
  variant: string;
  /** 期望 URL 存在同内容兄弟页（多语言 / 镜像）时为 true */
  ambiguous: boolean;
  /** 细分组标签：同一 variant 下按来源再拆分（如 bodyFragment.en / bodyFragment.zh） */
  subset?: string;
  /**
   * 字面通道（块级 FTS）在本语料上必然无法命中该查询：
   * 查询词分散在同一文档的不同块里，任何单块都不含全部词，命中只能来自其他通道。
   */
  literalUnreachable?: boolean;
  /** 为达到唯一答案额外延长的字符数（0 = 基础形态已唯一） */
  extraChars?: number;
  /** 折叠后的候选页数；正向查询必须为 1，负例为 0 */
  candidateCount?: number;
  /**
   * 唯一性判定用的锚点/原文。缺省时用 query 自身。
   * typoFuzzy 写纠正前的原文，naturalQuery/mixedLang 写查询里的唯一锚点，
   * stale 写新旧两页共享的句子。
   */
  uniquenessProbe?: string;
  /** crossBlock：两个目标词所在块的下标差（必须 ≥ 2） */
  blockGap?: number;
}

// ---------------------------------------------------------------------------
// 通用文本变换
// ---------------------------------------------------------------------------

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function toFullWidth(text: string): string {
  return text.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
}

/** 逐字母交替大小写（下标奇偶决定），用于构造大小写混合变体 */
function mixedCase(text: string): string {
  let i = 0;
  return Array.from(text)
    .map((ch) => {
      if (/[a-z]/i.test(ch)) {
        const out = i % 2 === 0 ? ch.toUpperCase() : ch.toLowerCase();
        i += 1;
        return out;
      }
      return ch;
    })
    .join('');
}

/** 确定性 PRNG，保证查询集每次生成一致 */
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

function chars(text: string): string[] {
  return Array.from(text);
}

function urlPrefixOf(url: string): string {
  try {
    const u = new URL(url);
    const segments = u.pathname.split('/').filter(Boolean);
    if (segments.length <= 1) return `${u.origin}${u.pathname}`;
    return `${u.origin}/${segments.slice(0, -1).join('/')}`;
  } catch {
    return url;
  }
}

/** 与索引侧一致的匹配归一化：全角转半角、大小写折叠、空白折叠 */
export function normalizeForMatch(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// 旧 smoke 集：545 条，来自 demo 种子数据
// ---------------------------------------------------------------------------

/** 种子数据标题里出现的汉字 -> 拼音首字母（不在表里的汉字原样保留） */
const PINYIN_INITIALS: Record<string, string> = {
  快: 'k',
  速: 's',
  入: 'r',
  门: 'm',
  中: 'z',
  文: 'w',
  网: 'w',
  格: 'g',
  布: 'b',
  局: 'j',
  弹: 't',
  性: 'x',
  件: 'j',
  系: 'x',
  统: 't',
  官: 'g',
  方: 'f',
  档: 'd',
  组: 'z',
  合: 'h',
  式: 's',
  构: 'g',
  建: 'j',
  工: 'g',
  具: 'j',
  指: 'z',
  南: 'n',
  手: 's',
  册: 'c',
  泛: 'f',
  型: 'x',
  程: 'c',
  序: 'x',
  设: 's',
  计: 'j',
  语: 'y',
  言: 'y',
  全: 'q',
  检: 'j',
  索: 's',
  概: 'g',
  念: 'n',
  容: 'r',
  器: 'q',
  与: 'y',
  镜: 'j',
  像: 'x',
  反: 'f',
  向: 'x',
  代: 'd',
  理: 'l',
  配: 'p',
  置: 'z',
  如: 'r',
  何: 'h',
  评: 'p',
  价: 'j',
  原: 'y',
  生: 's',
  编: 'b',
  译: 'y',
  知: 'z',
  乎: 'h',
  分: 'f',
  享: 'x',
  链: 'l',
  接: 'j',
  移: 'y',
  动: 'd',
  版: 'b',
  高: 'g',
  赞: 'z',
  回: 'h',
  答: 'd',
  专: 'z',
  栏: 'l',
  前: 'q',
  端: 'd',
  化: 'h',
  实: 's',
  践: 'j',
  掘: 'j',
  金: 'j',
  能: 'n',
  优: 'y',
  战: 'z',
  多: 'd',
  线: 'x',
  并: 'b',
  发: 'f',
  浏: 'l',
  览: 'l',
  地: 'd',
  址: 'z',
  是: 's',
  怎: 'z',
  么: 'm',
  作: 'z',
  的: 'd',
  硬: 'y',
  核: 'h',
  少: 's',
  数: 's',
  派: 'p',
  我: 'w',
  使: 's',
  用: 'y',
  技: 'j',
  巧: 'q',
  大: 'd',
  家: 'j',
  平: 'p',
  时: 's',
  写: 'x',
  搜: 's',
  科: 'k',
  爱: 'a',
  好: 'h',
  者: 'z',
  周: 'z',
  刊: 'k',
  百: 'b',
  度: 'd',
  一: 'y',
  下: 'x',
  你: 'n',
  就: 'j',
  道: 'd',
  京: 'j',
  东: 'd',
  省: 's',
  淘: 't',
  宝: 'b',
  喜: 'x',
  欢: 'h',
  易: 'y',
  云: 'y',
  音: 'y',
  乐: 'y',
  豆: 'd',
  瓣: 'b',
  电: 'd',
  影: 'y',
  微: 'w',
  博: 'b',
  热: 'r',
  榜: 'b',
  小: 'x',
  红: 'h',
  书: 's',
  活: 'h',
  业: 'y',
  识: 's',
  库: 'k',
  图: 't',
  标: 'b',
  户: 'h',
  主: 'z',
  题: 't',
};

function pinyinInitials(text: string): string {
  return Array.from(text)
    .map((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp >= 0x4e00 && cp <= 0x9fff) return PINYIN_INITIALS[ch] ?? ch;
      return ch;
    })
    .join('');
}

function prefixOf(text: string, ratio: number): string {
  const list = chars(text);
  const n = Math.max(3, Math.ceil(list.length * ratio));
  return list.slice(0, Math.min(n, list.length)).join('');
}

function tailOf(text: string, ratio: number): string {
  const list = chars(text);
  const n = Math.max(4, Math.ceil(list.length * ratio));
  return list.slice(Math.max(0, list.length - n)).join('');
}

function stripPunct(text: string): string {
  return text
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface SeedCorpus {
  entries: readonly SeedEntry[];
  texts: string[];
  hostCounts: Map<string, number>;
}

function buildSeedCorpus(entries: readonly SeedEntry[]): SeedCorpus {
  const texts = entries.map((e) => `${e.title} ${e.body}`.toLowerCase());
  const hostCounts = new Map<string, number>();
  for (const e of entries) {
    const host = hostOf(e.url);
    if (host) hostCounts.set(host, (hostCounts.get(host) ?? 0) + 1);
  }
  return { entries, texts, hostCounts };
}

function docCountOf(token: string, corpus: SeedCorpus): number {
  const t = token.toLowerCase();
  let n = 0;
  for (const text of corpus.texts) if (text.includes(t)) n += 1;
  return n;
}

function pickTitleToken(title: string, corpus: SeedCorpus): string | null {
  const latin = [...title.toLowerCase().matchAll(/[a-z][a-z0-9+._-]{2,}/g)]
    .map((m) => m[0])
    .sort((a, b) => b.length - a.length);
  for (const token of latin) {
    if (docCountOf(token, corpus) <= 1) return token;
  }
  for (const run of title.match(/[\p{Script=Han}]+/gu) ?? []) {
    for (let i = 0; i + 1 < run.length; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (docCountOf(bigram, corpus) <= 1) return bigram;
    }
  }
  return null;
}

function pickBodyToken(title: string, body: string, corpus: SeedCorpus): string | null {
  const titleLower = title.toLowerCase();
  const tokens = [...body.toLowerCase().matchAll(/[a-z][a-z0-9+._-]{2,}/g)]
    .map((m) => m[0])
    .filter((t) => !titleLower.includes(t))
    .sort((a, b) => b.length - a.length);
  for (const token of tokens) {
    if (docCountOf(token, corpus) <= 1) return token;
  }
  return null;
}

/** 旧的 545 条 smoke 查询（保持原有变体语义） */
export function buildSmokeQueries(entries: readonly SeedEntry[]): EvalQuery[] {
  const corpus = buildSeedCorpus(entries);
  const out: EvalQuery[] = [];
  const seen = new Set<string>();

  const push = (query: string, expectedUrl: string, variant: string): void => {
    const q = query.trim();
    if (q === '' || q.length > 200) return;
    if (seen.has(q)) return;
    seen.add(q);
    out.push({ query: q, expectedUrl, variant, ambiguous: false });
  };

  for (const e of entries) {
    const host = hostOf(e.url);
    let hostPath = host;
    try {
      const u = new URL(e.url);
      hostPath = `${u.hostname}${u.pathname}${u.search}`;
    } catch {
      hostPath = e.url.replace(/^https?:\/\//i, '');
    }

    push(e.title, e.url, 'title');
    push(e.title.toLowerCase(), e.url, 'lower');
    push(mixedCase(e.title), e.url, 'mixedCase');
    push(prefixOf(e.title, 0.6), e.url, 'prefix60');
    push(tailOf(e.title, 0.4), e.url, 'tail40');
    push(`  ${e.title.replace(/\s+/g, '   ')}  `, e.url, 'paddedSpaces');
    push(toFullWidth(e.title), e.url, 'fullwidth');
    push(pinyinInitials(e.title), e.url, 'pinyinInitials');
    if ((corpus.hostCounts.get(host) ?? 0) === 1) push(host, e.url, 'host');
    push(hostPath, e.url, 'hostPath');
    push(e.url, e.url, 'fullUrl');
    push(stripPunct(e.title), e.url, 'titleNoPunct');

    const titleToken = pickTitleToken(e.title, corpus);
    if (titleToken) push(titleToken, e.url, 'titleToken');
    const bodyToken = pickBodyToken(e.title, e.body, corpus);
    if (bodyToken) push(bodyToken, e.url, 'bodyToken');
  }

  return out;
}

// ---------------------------------------------------------------------------
// 唯一性判定：页面 + 别名 + 镜像折叠
// ---------------------------------------------------------------------------

export interface CorpusMatcher {
  /** 镜像折叠后的独立检索目标 */
  canonical: CorpusPage[];
  /** 该查询在折叠后的语料里命中多少页（0 / 1 / ≥2；≥2 时提前返回 2） */
  countHits(query: string): number;
  /** 命中页的规范 URL 列表（用于检查期望页就是唯一命中页） */
  hitUrls(query: string): string[];
}

/**
 * 构建语料索引。命中判定只依赖语料文本本身：
 * 标题、正文、URL（含镜像别名 URL）、中文页的拼音全拼与首字母。
 * 镜像页不单独计数，它的 URL 作为别名并入被镜像页。
 * 归档页与镜像同理折叠：它是同一主题的旧版本，不是独立检索目标。
 */
export function createCorpusMatcher(pages: readonly CorpusPage[]): CorpusMatcher {
  const canonical = pages.filter((p) => p.kind !== 'mirror' && p.kind !== 'archive');
  const aliases = new Map<string, string[]>();
  for (const page of pages) {
    if (page.kind !== 'mirror' || !page.mirrorOf) continue;
    const list = aliases.get(page.mirrorOf) ?? [];
    list.push(page.url);
    aliases.set(page.mirrorOf, list);
  }

  const haystacks = canonical.map((page) => {
    const parts = [page.title, page.body, page.url, ...(aliases.get(page.url) ?? [])];
    if (page.lang === 'zh') {
      const py = pinyinOfPage(page);
      if (py) parts.push(py.full, py.initials);
    }
    return normalizeForMatch(parts.join('\n'));
  });

  const countHits = (query: string): number => {
    const normalized = normalizeForMatch(query);
    if (normalized === '') return 0;
    const tokens = normalized.split(' ').filter((t) => t.length >= 2);
    let hits = 0;
    for (const hay of haystacks) {
      if (hay.includes(normalized)) {
        hits += 1;
        if (hits >= 2) return 2;
        continue;
      }
      if (tokens.length >= 2 && tokens.every((t) => hay.includes(t))) {
        hits += 1;
        if (hits >= 2) return 2;
      }
    }
    return hits;
  };

  const hitUrls = (query: string): string[] => {
    const normalized = normalizeForMatch(query);
    if (normalized === '') return [];
    const tokens = normalized.split(' ').filter((t) => t.length >= 2);
    const urls: string[] = [];
    canonical.forEach((page, i) => {
      const hay = haystacks[i];
      if (hay.includes(normalized)) {
        urls.push(page.url);
        return;
      }
      if (tokens.length >= 2 && tokens.every((t) => hay.includes(t))) urls.push(page.url);
    });
    return urls;
  };

  return { canonical, countHits, hitUrls };
}

// ---------------------------------------------------------------------------
// 新集：从语料派生正向查询 + 150 条负例
// ---------------------------------------------------------------------------

/**
 * 各变体目标条数。text 类变体在基础形态不唯一时会继续延长；
 * 延长仍不唯一则丢弃，因此这里的目标值必须留有余量。
 * 前 9 个变体的构造与 v2 相同：它们是回归哨兵，任何一项跌破 100% 都是回退信号。
 */
const TARGETS: Record<string, number> = {
  titlePrefix: 150,
  titleSubstr: 150,
  bodyFragment: 150,
  urlPrefix: 100,
  fullwidth: 90,
  mixedCase: 90,
  pinyinInitials: 80,
  pinyinFull: 70,
  crossBlock: 120,
};

/** v3 新增的四类能力探针：分数如实报，不为了让分数好看而反复改构造 */
const NEW_TARGETS = {
  typoFuzzy: 80,
  naturalQuery: 80,
  mixedLang: 60,
  stale: 60,
} as const;

const BODY_FRAGMENT_PER_LANG = 75;
const NEGATIVE_TARGET = 150;
/** 与索引侧完全一致的分块参数（用于跨块查询） */
const CHUNK_MIN = 200;
const CHUNK_MAX = 300;

/**
 * 负例候选池：手写「词面撞技术词汇但主题不同」的查询 + 领域词 × 技术限定词的组合。
 * 真正的负例由 corpusQueries 过滤出 countHits === 0 的前 NEGATIVE_TARGET 条。
 */
const NEGATIVE_HANDWRITTEN = [
  '量子纠缠 编程入门',
  'kubernetes operator 入门 2026 版',
  'rust borrow checker 第七版',
  'flutter 渲染管线 源码剖析',
  '向量数据库 选型 实录',
  'swiftui 动画 曲线 调试',
  'deno 权限模型 迁移',
  'elixir 并发 模型 实战',
  'graalvm 原生镜像 调优',
  '浏览器 渲染 引擎 对比',
  'wasm 边缘计算 网关',
  '低代码 平台 架构 拆解',
  '时序数据库 压缩 算法',
  '图神经网络 推荐 系统',
  'kubernetes 网关 配置 2025',
  '零知识证明 工程 实践',
  '服务网格 数据面 对比',
  'harmonyos 分布式 软总线',
  'rsc payload 缓存 细节',
  '小程序 分包 加载 优化',
  '分布式 事务 补偿 模式',
  'okhttp 连接池 复盘',
  'frida 脚本 逆向 入门',
  '机器人 操作系统 调度',
  'raft 成员 变更 演练',
  'sqlite 并发 写 优化',
  'chrome 扩展 mv4 迁移',
  'nix 包管理 初探',
  'webgpu 计算 管线',
  '虚拟线程 调度 实测',
  '安卓 渲染 线程 剖析',
  'kafka 事务 消息 语义',
  '前端 埋点 采样 策略',
  'contentlayer 构建 流程',
  '边缘 函数 冷启动',
  'passkey 无密码 登录',
  'arm 服务器 编译 优化',
  'postgres logical replication 延迟',
  'css anchor 定位 兼容',
  'grpc 流控 窗口',
  '服务端 渲染 缓存 键 设计',
  'turbo 构建 缓存 命中',
  '消息 队列 积压 排查',
  '大模型 推理 显存 优化',
  '代码 生成 单元 测试',
  '物联网 固件 更新 方案',
  '电子 表格 公式 引擎',
  '音频 编解码 延迟',
  '地理 围栏 索引 结构',
  '数据库 分片 扩容 方案',
  '自动驾驶 感知 融合',
  '卫星 遥感 目标 检测',
  '蛋白质 结构 预测',
  '脑机 接口 信号 处理',
  '量子 退火 组合 优化',
  '数字 孪生 城市 仿真',
  '联邦 学习 隐私 预算',
  '同态 加密 性能 开销',
  '差分 隐私 数据 发布',
  '区块链 零知识 汇总',
  '机械臂 轨迹 规划',
  '无人机 集群 编队',
  '医学 影像 分割 标注',
  '基因 序列 比对 加速',
  '气象 模式 并行 计算',
  '地震 波 反演 成像',
  '股票 高频 撮合 引擎',
  '期权 定价 蒙特卡洛',
  '供应链 库存 优化',
  '航班 机组 排班',
  '港口 泊位 调度',
  '电网 潮流 计算',
  '核聚变 等离子体 控制',
  '材料 分子 动力学',
  '催化剂 活性 预测',
  '光谱 数据 降噪',
  '激光 雷达 点云 配准',
  '语音 分离 回声 消除',
  '音乐 生成 和弦 进行',
  '电影 剪辑 镜头 匹配',
  '游戏 关卡 程序 生成',
  '体育 动作 捕捉 分析',
  '法律 判例 检索 匹配',
  '保险 理赔 欺诈 识别',
  '招聘 简历 语义 匹配',
  '旅游 路线 多点 规划',
  '餐饮 配方 成本 核算',
  '农业 病虫害 识别',
  '海洋 洋流 数值 模拟',
  '文物 三维 重建',
  '考古 地层 年代 测定',
];

/** 领域词 × 技术限定词：词面像技术查询，但语料里不存在这些主题 */
function generatedNegativePool(): string[] {
  const domains = [
    '量子计算',
    '基因测序',
    '金融风控',
    '气象预测',
    '法律检索',
    '医学影像',
    '农业物联网',
    '航空调度',
    '物流路径',
    '地震预警',
    '文物修复',
    '海洋监测',
    '城市规划',
    '能源调度',
    '体育训练',
    '音乐生成',
    '电影剪辑',
    '旅游推荐',
    '招聘匹配',
    '保险理赔',
  ];
  const qualifiers = [
    '索引 结构',
    '缓存 失效',
    '权限 模型',
    '增量 同步',
    '压测 报告',
    '灰度 方案',
    '容灾 演练',
    '审计 日志',
    '冷启动 优化',
    '容量 规划',
    '限流 策略',
    '回滚 预案',
    '采样 面板',
    '血缘 追踪',
    '指标 口径',
    '告警 收敛',
  ];
  const out: string[] = [];
  for (const d of domains) {
    for (const q of qualifiers) out.push(`${d} ${q}`);
  }
  return out;
}

interface UniqueQuery {
  query: string;
  extra: number;
  /** 唯一性判定用的锚点/原文；缺省用 query 自身 */
  probe?: string;
  /** crossBlock 两词所在块的下标差 */
  blockGap?: number;
}

function titlePrefixUnique(title: string, matcher: CorpusMatcher): UniqueQuery | null {
  const list = chars(title);
  const baseLen = Math.min(list.length, Math.max(8, Math.ceil(list.length * 0.6)));
  for (let len = baseLen; len <= list.length; len += 1) {
    const query = list.slice(0, len).join('');
    if (matcher.countHits(query) === 1) return { query, extra: len - baseLen };
  }
  return null;
}

/**
 * 标题中段片段：固定 12–16 字符的窗口，不延长。
 *
 * 旧实现会一路延长到唯一，最终 query 变成接近整条标题的长串，Top-1 直接饱和，
 * 这个变体就失去了意义。这里只在标题上滑动固定窗口，取第一个已经唯一的窗口；
 * 找不到就丢弃该页（宁可少几条，也不要制造「超长唯一前缀」的假难度）。
 */
function titleSubstrUnique(title: string, matcher: CorpusMatcher): UniqueQuery | null {
  const list = chars(title);
  for (const len of [12, 14, 16]) {
    for (let start = 0; start + len <= list.length; start += 1) {
      const query = list.slice(start, start + len).join('');
      if (matcher.countHits(query) === 1) return { query, extra: 0 };
    }
  }
  return null;
}

/**
 * 从正文的自然锚点取唯一片段：从锚点起点开始逐字延长，直到只命中本页。
 * 锚点由主题 + 形态 + 类目组成，因此最多延长到锚点末尾即可唯一。
 */
function bodyAnchorUnique(
  page: CorpusPage,
  matcher: CorpusMatcher,
  baseLen: number,
  maxLen: number,
): UniqueQuery | null {
  const anchor = anchorOfPage(page);
  if (!anchor) return null;
  const at = page.body.indexOf(anchor);
  if (at < 0) return null;
  const rest = page.body.slice(at);
  const limit = Math.min(maxLen, rest.length);
  for (let len = baseLen; len <= limit; len += 1) {
    const query = rest.slice(0, len).trim();
    if (query === '' || page.title.includes(query)) continue;
    if (matcher.countHits(query) === 1) return { query, extra: len - baseLen };
  }
  for (let len = limit + 1; len <= rest.length; len += 1) {
    const query = rest.slice(0, len).trim();
    if (query === '' || page.title.includes(query)) continue;
    if (matcher.countHits(query) === 1) return { query, extra: len - baseLen };
  }
  return null;
}

function urlPrefixUnique(page: CorpusPage, matcher: CorpusMatcher): UniqueQuery | null {
  const base = urlPrefixOf(page.url);
  for (let len = base.length; len <= page.url.length; len += 1) {
    const query = page.url.slice(0, len);
    if (matcher.countHits(query) === 1) return { query, extra: len - base.length };
  }
  return null;
}

/**
 * 跨块多词：锚点片段在 A 块、另一个词在 B 块，且两块下标差 ≥ 2。
 * 这样两个词既不共享块，也不相邻，任何单块都不含全部词。
 */
function crossBlockUnique(page: CorpusPage, matcher: CorpusMatcher): UniqueQuery | null {
  const zh = page.lang === 'zh';
  const anchor = bodyAnchorUnique(page, matcher, zh ? 8 : 12, zh ? 40 : 80);
  if (!anchor) return null;
  const chunks = chunkBody(page.body, { min: CHUNK_MIN, max: CHUNK_MAX });
  if (chunks.length < 3) return null;
  const anchorChunk = chunks.findIndex((c) => c.text.includes(anchor.query));
  if (anchorChunk < 0) return null;

  const terms = termsOfPage(page);
  const candidates = zh
    ? [...terms.zhKeywords, '采样', '请求量', '回滚', '长尾', '隐私政策']
    : [...terms.enKeywords, 'rollout', 'requests', 'rollback', 'baseline', 'privacy'];
  for (const term of candidates) {
    const termChunk = chunks.findIndex((c) =>
      normalizeForMatch(c.text).includes(normalizeForMatch(term)),
    );
    if (termChunk < 0) continue;
    const gap = Math.abs(termChunk - anchorChunk);
    if (gap < 2) continue;
    if (normalizeForMatch(anchor.query).includes(normalizeForMatch(term))) continue;
    const query = `${anchor.query} ${term}`;
    if (matcher.countHits(query) !== 1) continue;
    return { query, extra: anchor.extra, blockGap: gap };
  }
  return null;
}

/** 去掉锚点末尾的标点，便于嵌入自然语言句式 */
function trimProbe(text: string): string {
  return text.replace(/[，。、；：！？\s]+$/u, '');
}

/**
 * 单字符拼写错误：优先对最长的拉丁词做相邻字符换位，否则对最长汉字段删 1 字。
 * 返回的 probe 是纠正前的原文，由它保证答案唯一。
 */
function typoUnique(page: CorpusPage, matcher: CorpusMatcher): UniqueQuery | null {
  const pref = titlePrefixUnique(page.title, matcher);
  if (!pref) return null;
  const base = pref.query.trim();
  const latin = [...base.matchAll(/[A-Za-z][A-Za-z0-9+._-]{3,}/g)].sort(
    (a, b) => b[0].length - a[0].length,
  )[0];
  if (latin) {
    const word = latin[0];
    const start = latin.index ?? 0;
    for (let k = Math.floor(word.length / 2); k > 0; k -= 1) {
      if (word[k] !== word[k + 1]) {
        const typo = word.slice(0, k) + word[k + 1] + word[k] + word.slice(k + 2);
        return {
          query: base.slice(0, start) + typo + base.slice(start + word.length),
          extra: pref.extra,
          probe: base,
        };
      }
    }
  }
  const cjk = [...base.matchAll(/[\p{Script=Han}]{4,}/gu)].sort(
    (a, b) => b[0].length - a[0].length,
  )[0];
  if (cjk) {
    const word = cjk[0];
    const start = cjk.index ?? 0;
    const k = Math.floor(word.length / 2);
    return {
      query:
        base.slice(0, start) +
        word.slice(0, k) +
        word.slice(k + 1) +
        base.slice(start + word.length),
      extra: pref.extra,
      probe: base,
    };
  }
  return null;
}

/** 自然语言长查询：唯一锚点 + 意图填充词 */
function naturalUnique(page: CorpusPage, matcher: CorpusMatcher): UniqueQuery | null {
  const zh = page.lang === 'zh';
  const anchor = bodyAnchorUnique(page, matcher, zh ? 8 : 12, zh ? 40 : 80);
  if (!anchor) return null;
  const probe = trimProbe(anchor.query).replace(/\s+/g, ' ').trim();
  if (probe.length < 6) return null;
  const query = zh
    ? `关于${probe}，实际项目里怎么做比较稳妥？`
    : `In practice, ${probe}. What should I change first?`;
  return { query, extra: anchor.extra, probe };
}

/** 中英混杂：中文标题前缀（必须含拉丁词）+ 中文意图后缀 */
function mixedLangUnique(page: CorpusPage, matcher: CorpusMatcher): UniqueQuery | null {
  if (page.lang !== 'zh') return null;
  const pref = titlePrefixUnique(page.title, matcher);
  if (!pref || !/[A-Za-z]/.test(pref.query)) return null;
  const probe = trimProbe(pref.query);
  return {
    query: `${probe} 到底怎么配置`,
    extra: pref.extra,
    probe,
  };
}

/** stale：新旧两页共享句；归档页折叠后 probe 唯一，答案是否为新页交给排序 */
function staleUnique(
  pages: readonly CorpusPage[],
  page: CorpusPage,
  matcher: CorpusMatcher,
): UniqueQuery | null {
  if (page.kind !== 'primary') return null;
  if (!archiveOf(pages, page)) return null;
  const sentence = staleSentenceOf(page);
  if (!sentence) return null;
  if (matcher.countHits(sentence) !== 1) return null;
  return { query: sentence, extra: 0, probe: sentence };
}

function corpusQueries(pages: readonly CorpusPage[]): EvalQuery[] {
  const matcher = createCorpusMatcher(pages);
  const out: EvalQuery[] = [];
  const seen = new Set<string>();

  const push = (
    item: UniqueQuery,
    page: CorpusPage,
    variant: string,
    extra: Pick<EvalQuery, 'subset' | 'literalUnreachable'> = {},
  ): boolean => {
    const q = item.query.trim().replace(/\s+/g, ' ');
    if (q === '' || q.length > 220) return false;
    if (seen.has(q)) return false;
    // 唯一性用 probe 判定：typo 的 query 本身必然 0 命中，stale 的 query 同时出现在新旧两页
    const probe = item.probe ?? q;
    const candidateCount = matcher.countHits(probe);
    if (candidateCount !== 1) return false;
    seen.add(q);
    out.push({
      query: q,
      expectedUrl: page.url,
      variant,
      ambiguous: page.sameContent !== null,
      extraChars: item.extra,
      candidateCount,
      ...(probe !== q ? { uniquenessProbe: probe } : {}),
      ...(item.blockGap !== undefined ? { blockGap: item.blockGap } : {}),
      ...extra,
    });
    return true;
  };

  // 打乱页面顺序，避免某一类目独占某个变体；镜像已被 matcher 折叠
  const rand = mulberry32(0x1f123bb5);
  const shuffled = [...matcher.canonical];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const derive = (page: CorpusPage, variant: string): UniqueQuery | null => {
    switch (variant) {
      case 'titlePrefix':
        return titlePrefixUnique(page.title, matcher);
      case 'titleSubstr':
        return titleSubstrUnique(page.title, matcher);
      case 'urlPrefix':
        return urlPrefixUnique(page, matcher);
      case 'fullwidth': {
        const pref = titlePrefixUnique(page.title, matcher);
        if (!pref) return null;
        return { query: toFullWidth(pref.query), extra: pref.extra };
      }
      case 'mixedCase': {
        const query = mixedCase(page.title);
        if (matcher.countHits(query) !== 1) return null;
        return { query, extra: 0 };
      }
      case 'pinyinInitials':
      case 'pinyinFull': {
        const py = pinyinOfPage(page);
        if (!py) return null;
        const query = variant === 'pinyinInitials' ? py.initials : py.full;
        if (matcher.countHits(query) !== 1) return null;
        return { query, extra: 0 };
      }
      default:
        return null;
    }
  };

  for (const [variant, target] of Object.entries(TARGETS)) {
    if (variant === 'bodyFragment' || variant === 'crossBlock') continue;
    let count = 0;
    for (const page of shuffled) {
      if (count >= target) break;
      const item = derive(page, variant);
      if (!item) continue;
      if (push(item, page, variant)) count += 1;
    }
    if (count < target) {
      throw new Error(`变体 ${variant} 只生成了 ${count}/${target} 条唯一查询`);
    }
  }

  // 正文片段：正文自然锚点（主题 + 形态 + 类目），中英文各一半
  let bodyZh = 0;
  let bodyEn = 0;
  for (const page of shuffled) {
    if (bodyZh >= BODY_FRAGMENT_PER_LANG && bodyEn >= BODY_FRAGMENT_PER_LANG) break;
    const zh = page.lang === 'zh';
    if (zh && bodyZh >= BODY_FRAGMENT_PER_LANG) continue;
    if (!zh && bodyEn >= BODY_FRAGMENT_PER_LANG) continue;
    const item = bodyAnchorUnique(page, matcher, zh ? 8 : 12, zh ? 40 : 80);
    if (!item) continue;
    if (
      push(item, page, 'bodyFragment', { subset: zh ? 'bodyFragment.zh' : 'bodyFragment.latin' })
    ) {
      if (zh) bodyZh += 1;
      else bodyEn += 1;
    }
  }
  if (bodyZh < BODY_FRAGMENT_PER_LANG || bodyEn < BODY_FRAGMENT_PER_LANG) {
    throw new Error(
      `bodyFragment 只生成了 zh=${bodyZh}, en=${bodyEn}（各需 ${BODY_FRAGMENT_PER_LANG}）`,
    );
  }

  // 跨块多词：锚点与第二个词分属不同块，字面通道必然不可命中
  let crossCount = 0;
  for (const page of shuffled) {
    if (crossCount >= TARGETS.crossBlock) break;
    const item = crossBlockUnique(page, matcher);
    if (!item) continue;
    if (
      push(item, page, 'crossBlock', {
        subset: page.lang === 'zh' ? 'crossBlock.zh' : 'crossBlock.en',
        literalUnreachable: true,
      })
    ) {
      crossCount += 1;
    }
  }
  if (crossCount < TARGETS.crossBlock) {
    throw new Error(`crossBlock 只生成了 ${crossCount}/${TARGETS.crossBlock} 条唯一查询`);
  }

  // 新变体 1：拼写错误（单字符换位 / 漏字）
  let typoCount = 0;
  for (const page of shuffled) {
    if (typoCount >= NEW_TARGETS.typoFuzzy) break;
    const item = typoUnique(page, matcher);
    if (!item) continue;
    if (
      push(item, page, 'typoFuzzy', {
        subset: page.lang === 'zh' ? 'typoFuzzy.zh' : 'typoFuzzy.latin',
      })
    ) {
      typoCount += 1;
    }
  }
  if (typoCount < NEW_TARGETS.typoFuzzy) {
    throw new Error(`typoFuzzy 只生成了 ${typoCount}/${NEW_TARGETS.typoFuzzy} 条唯一查询`);
  }

  // 新变体 2：自然语言长查询（唯一锚点 + 意图填充）
  let naturalCount = 0;
  for (const page of shuffled) {
    if (naturalCount >= NEW_TARGETS.naturalQuery) break;
    const item = naturalUnique(page, matcher);
    if (!item) continue;
    if (
      push(item, page, 'naturalQuery', {
        subset: page.lang === 'zh' ? 'naturalQuery.zh' : 'naturalQuery.en',
      })
    ) {
      naturalCount += 1;
    }
  }
  if (naturalCount < NEW_TARGETS.naturalQuery) {
    throw new Error(`naturalQuery 只生成了 ${naturalCount}/${NEW_TARGETS.naturalQuery} 条唯一查询`);
  }

  // 新变体 3：中英混杂（中文标题前缀含拉丁词 + 中文意图）
  let mixedCount = 0;
  for (const page of shuffled) {
    if (mixedCount >= NEW_TARGETS.mixedLang) break;
    const item = mixedLangUnique(page, matcher);
    if (!item) continue;
    if (push(item, page, 'mixedLang', { subset: 'mixedLang.zh' })) mixedCount += 1;
  }
  if (mixedCount < NEW_TARGETS.mixedLang) {
    throw new Error(`mixedLang 只生成了 ${mixedCount}/${NEW_TARGETS.mixedLang} 条唯一查询`);
  }

  // 新变体 4：新旧版本（查询是两页共享句，答案是现行页）
  let staleCount = 0;
  for (const page of shuffled) {
    if (staleCount >= NEW_TARGETS.stale) break;
    const item = staleUnique(pages, page, matcher);
    if (!item) continue;
    if (
      push(item, page, 'stale', {
        subset: page.lang === 'zh' ? 'stale.zh' : 'stale.en',
      })
    ) {
      staleCount += 1;
    }
  }
  if (staleCount < NEW_TARGETS.stale) {
    throw new Error(`stale 只生成了 ${staleCount}/${NEW_TARGETS.stale} 条唯一查询`);
  }

  // 负例：从候选池里取语料中确实 0 命中的前 150 条（不做「第 N 版」凑数）
  const negativePool = [...NEGATIVE_HANDWRITTEN, ...generatedNegativePool()];
  let negativeCount = 0;
  for (const candidate of negativePool) {
    if (negativeCount >= NEGATIVE_TARGET) break;
    const query = candidate.trim().replace(/\s+/g, ' ');
    if (query === '' || query.length > 220) continue;
    if (seen.has(query)) continue;
    if (matcher.countHits(query) !== 0) continue;
    seen.add(query);
    out.push({
      query,
      expectedUrl: null,
      variant: 'negative',
      ambiguous: false,
      candidateCount: 0,
    });
    negativeCount += 1;
  }
  if (negativeCount < NEGATIVE_TARGET) {
    throw new Error(`负例只生成了 ${negativeCount}/${NEGATIVE_TARGET} 条`);
  }

  return out;
}

/** 从语料生成完整查询集 */
export function buildCorpusQueries(pages: readonly CorpusPage[]): EvalQuery[] {
  return corpusQueries(pages);
}

// ---------------------------------------------------------------------------

function writeJsonl(path: string, rows: readonly EvalQuery[]): void {
  writeFileSync(path, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
}

function summarize(rows: readonly EvalQuery[], label: string): void {
  const byVariant = new Map<string, number>();
  const bySubset = new Map<string, number>();
  for (const r of rows) {
    byVariant.set(r.variant, (byVariant.get(r.variant) ?? 0) + 1);
    if (r.subset) bySubset.set(r.subset, (bySubset.get(r.subset) ?? 0) + 1);
  }
  const ambiguous = rows.filter((r) => r.ambiguous).length;
  const negatives = rows.filter((r) => r.variant === 'negative').length;
  const unreachable = rows.filter((r) => r.literalUnreachable).length;
  const positives = rows.filter((r) => r.expectedUrl !== null);
  const multi = positives.filter((r) => (r.candidateCount ?? 0) !== 1).length;
  const extra = positives.map((r) => r.extraChars ?? 0).filter((v) => v > 0);
  const summary = [...byVariant.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([v, n]) => `${v}=${n}`)
    .join(', ');
  console.log(
    `${label}: ${rows.length} 条（其中 ${ambiguous} 条标 ambiguous，${negatives} 条负例，${unreachable} 条标字面不可达）`,
  );
  console.log(`  变体：${summary}`);
  console.log(
    `  候选数≠1 的正向查询：${multi} 条；为唯一性延长过的查询：${extra.length} 条，平均多敲 ${extra.length === 0 ? 0 : (extra.reduce((a, b) => a + b, 0) / extra.length).toFixed(2)} 字符`,
  );
  if (bySubset.size > 0) {
    console.log(`  子集：${[...bySubset.entries()].map(([v, n]) => `${v}=${n}`).join(', ')}`);
  }
}

function main(): void {
  const dir = dirname(fileURLToPath(import.meta.url));
  const pages = buildCorpusPages();
  const mainQueries = buildCorpusQueries(pages);
  const smoke = buildSmokeQueries(SEED_ENTRIES);

  writeJsonl(join(dir, 'queries.jsonl'), mainQueries);
  writeJsonl(join(dir, 'queries.smoke.jsonl'), smoke);

  summarize(mainQueries, 'eval/queries.jsonl');
  summarize(smoke, 'eval/queries.smoke.jsonl');
}

if (process.argv[1] && /buildQueries\.[tj]s$/.test(process.argv[1])) {
  main();
}
