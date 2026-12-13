#!/usr/bin/env node
/**
 * 真实模型探针：读安装版同一份 userData 配置，验证密钥可用，发一条真实回答。
 * 安全：API Key 只从保险库在内存中解出，绝不打印/落盘；把脱敏配置与真实回答写入
 *       release/answer-evidence/real-answer.json 供截图探针消费。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, platform } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'release', 'answer-evidence');
const userData =
  process.env.OMNI_USERDATA ||
  (platform() === 'win32'
    ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'omnibox-queryparser')
    : join(homedir(), '.config', 'omnibox-queryparser'));
const cfgDir = join(userData, 'aichat');

const { createAiChatConfig } = await import(pathToFileURL(join(ROOT, 'electron', 'aichat', 'config.mjs')).href);
const { chatCompletion } = await import(pathToFileURL(join(ROOT, 'electron', 'aichat', 'client.mjs')).href);

const cfg = createAiChatConfig({ dir: cfgDir });
const state = cfg.publicState();
console.log('[real] userData=' + userData);
console.log('[real] activeId=' + state.activeId + ' model=' + state.model + ' ready=' + state.ready +
  ' hasKey=' + state.hasKey + ' masked=' + state.maskedKey);
if (!state.ready) {
  console.error('[real] 当前连接未就绪：endpoint/model/key 有缺项，终止（不改配置）');
  process.exit(2);
}

const secrets = cfg.secrets(); // 仅内存，绝不打印
const PROMPT = [
  '请给一段简短的中文训练建议示例，严格用下面格式输出，不要解释你的格式选择：',
  '1) 第一行用二级标题（## 开头）；',
  '2) 第二段必须含一处 **加粗**；',
  '3) 接着给一个 Markdown 表格，表头为 时间 / 内容 / 强度，至少两行数据；',
  '4) 再用短列表列两条要点；',
  '5) 最后一行用反引号包一句口诀。',
  '全篇不超过 150 字。',
].join('\n');

let text = '';
let usage = null;
const r = await chatCompletion(
  {
    endpoint: secrets.endpoint,
    model: secrets.model,
    apiKey: secrets.apiKey,
    messages: [{ role: 'user', content: PROMPT }],
    temperature: 0.3,
  },
  { onDelta: (d) => { text += d; }, onUsage: (u) => { usage = u; } },
).catch((e) => {
  console.error('[real] 请求失败：' + (e?.message || e));
  process.exit(3);
});

text = String(text || '').trim();
console.log('[real] 真实输出 ' + text.length + ' 字，usage=' + JSON.stringify(usage || {}));
console.log('--- 真实输出预览 ---\n' + text.slice(0, 600) + '\n--- 预览结束 ---');
if (!text.includes('**') || !text.includes('|')) {
  console.error('[real] 输出不含加粗/表格，无法用于渲染演示，终止');
  process.exit(4);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'real-answer.json'), JSON.stringify({
  at: new Date().toISOString(),
  provider: state.activeId,
  model: state.model,
  endpoint: state.endpoint,
  usage,
  answer: text,
  // 脱敏配置视图（绝无明文 key）：直接喂给截图探针，让底栏显示真实模型名
  configState: state,
}, null, 2), 'utf8');
console.log('[real] 已写入 ' + join(OUT, 'real-answer.json'));
