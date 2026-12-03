#!/usr/bin/env node
/**
 * S4-2 / S6-2 代理语义自检跑批器（用户 2026-12-03 明确授权改契约）。
 *
 * 这是 **agent 操作的代理自检**，不具备真人外部效度。回答生成器与判定者同为代理，
 * 只能证明「句级锚点 → 选块 → 引用 → 核验」链路自洽，不能替代真人语义抽检。
 *
 * 语料：eval/scholar-citation-proxy.papers.json 是此前经 scholar 隐私门
 * （白名单域名 + 查询词）检索后按句冻结的 6 领域论文摘要；本脚本全程离线，
 * 零外发、不碰用户设置，重跑结果可复现。
 * 题目与无依据探针跑批前固定（eval/scholar-citation-proxy.questions.json），跑后不回调。
 *
 * 用法：
 *   npm run scholar:citation:proxy                              # 冻结语料 + 代理作答
 *   node scripts/run-scholar-citation-proxy.mjs                # 抽取式兜底回答（用于对照）
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format as prettierFormat } from 'prettier';
import { createPaperChat, selectChunks } from '../electron/scholar/paperChat.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const write = async (p, text) => {
  const full = join(ROOT, p);
  mkdirSync(dirname(full), { recursive: true });
  const out = p.endsWith('.json') ? await prettierFormat(text, { parser: 'json' }) : text;
  writeFileSync(full, out, 'utf8');
};

const answersArg = process.argv.indexOf('--answers');
const authored = answersArg >= 0 ? JSON.parse(read(process.argv[answersArg + 1])) : null;
const spec = JSON.parse(read('eval/scholar-citation-proxy.questions.json'));
const corpus = JSON.parse(read('eval/scholar-citation-proxy.papers.json'));
for (const doc of [spec, corpus]) {
  if (doc.operator !== 'agent' || doc.humanExternalValidity !== false) {
    throw new Error('代理抽检协议必须显式声明 operator=agent 且 humanExternalValidity=false');
  }
}
const domains = new Map(spec.domains.map((d) => [d.id, d]));
const papers = new Map(corpus.papers.map((p) => [p.domain, p]));
const tasks = spec.tasks;
if (tasks.length !== 20 || new Set(tasks.map((t) => t.id)).size !== 20) {
  throw new Error('抽检题单必须恰好 20 条唯一题目');
}
if (papers.size !== 6) throw new Error('冻结语料必须覆盖 6 个领域');

/** 抽取式兜底回答：只逐字引用候选句；正式证据使用 --answers 的代理作答。 */
function surrogateAnswer({ question, chunks, mode }) {
  if (mode === 'no-mention') return '原文未提及。';
  const picked = selectChunks(chunks, question, { maxChunks: 2 }).slice(0, 2);
  if (!picked.length) return '原文未提及。';
  return (
    picked.map((c, i) => `${i === 0 ? '结论' : '依据'}：${c.text} [${c.id}]`).join('；') + '。'
  );
}

const chat = createPaperChat({
  getSecrets: () => ({
    endpoint: 'proxy://local-frozen-corpus',
    model: 'agent-authored-or-extractive',
    apiKey: '',
  }),
  chatCompletion: async ({ messages }) => {
    const userText = messages.find((m) => m.role === 'user')?.content || '';
    const q = userText.match(/【问题】([\s\S]*?)\n请逐句/)?.[1] || '';
    if (authored?.answers?.[current.id]) return { text: authored.answers[current.id] };
    return { text: surrogateAnswer({ question: q, chunks: current.chunks, mode: current.mode }) };
  },
});

let current = { id: '', mode: 'anchored', chunks: [] };
const items = [];

for (const task of tasks) {
  const domain = domains.get(task.domain);
  const paper = papers.get(task.domain);
  if (!domain || !paper) throw new Error(`${task.id} 无冻结语料（领域 ${task.domain}）`);
  const sentences = paper.sentences || [];
  if (sentences.length < 2) throw new Error(`${task.id} 冻结语料句数不足`);
  const abstract = sentences.map((s) => s.text).join(' ');
  const probeLeak = task.probe ? abstract.toLowerCase().includes(task.probe.toLowerCase()) : false;
  const anchors = sentences.map((s, n) => ({ id: `p1-b1-s${n + 1}`, text: s.text }));
  const chunks = anchors.map((a, n) => ({ ...a, index: n + 1, page: 1, block: 'p1-b1' }));
  current = {
    id: task.id,
    mode: task.type === 'T3' || task.type === 'T4' ? 'no-mention' : 'anchored',
    chunks,
  };
  const selectionQuery = `${task.question} ${domain.query}`;
  const answer = await chat.ask({ question: selectionQuery, chunks, anchors });
  items.push({
    id: task.id,
    domain: task.domain,
    domainName: domain.name,
    type: task.type,
    question: task.question,
    probe: task.probe,
    probeLeak,
    paper: {
      title: paper.title,
      source: paper.source,
      url: paper.url,
      abstractChars: abstract.length,
      sha256: paper.sha256,
    },
    anchorCount: anchors.length,
    anchors: anchors.map((a) => ({ id: a.id, text: a.text })),
    answerSource: authored ? 'agent-authored' : 'extractive-surrogate',
    answerMode: current.mode,
    answer: answer.answer || '',
    askOk: answer.ok === true,
    askError: answer.ok ? '' : String(answer.error || ''),
    citations: answer.citations,
    warned: answer.warned === true,
    selectedChunks: answer.chunks || [],
  });
  console.log(
    `${task.id} ${task.type} 锚点=${anchors.length} 引用=${answer.citations?.total ?? 0} ` +
      `核验=${answer.citations?.ok ?? false} 泄露=${probeLeak}`,
  );
}

const result = {
  schema: 1,
  protocol: 'agent-proxy-citation-spotcheck',
  operator: 'agent',
  humanExternalValidity: false,
  disclaimer:
    '回答生成器与判定者同为 agent，只验证引用链路自洽；不构成真人语义抽检，不可替代竞赛真人验收。',
  questionsRef: 'eval/scholar-citation-proxy.questions.json',
  corpusRef: 'eval/scholar-citation-proxy.papers.json',
  protocolRevision:
    'v3：语料冻结为本地离线句级证据（此前实时检索排名漂移导致样本不可复现）；回答按题预声明于 eval/scholar-citation-proxy.answers.json。',
  ranAt: new Date().toISOString(),
  domainsUsed: spec.domains.map((d) => d.name),
  audit: {
    outboundRecords: 0,
    reason: 'frozen-offline-corpus',
    userSettingsTouched: false,
  },
  items,
};
await write('eval/scholar-citation-proxy.json', JSON.stringify(result, null, 2) + '\n');
console.log(`\n[scholar-citation-proxy] 20 题证据已落盘；离线抽检零外发。`);
