import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

/**
 * 从 app.js 抠出纯函数 buildAiFollowUps（无 DOM 依赖）到沙箱执行，
 * 与项目既有的 new Function 抠函数惯例一致，不引入 jsdom。
 */
function extractFollowUps(): (q: string, a: string) => string[] {
  const src = read('app.js');
  const start = src.indexOf('function buildAiFollowUps(question, answer) {');
  expect(start).toBeGreaterThan(-1);
  // 括号配平找到函数结尾
  let depth = 0;
  let end = -1;
  for (let i = start; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  expect(end).toBeGreaterThan(start);
  const body = src.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function(`return (${body});`)() as (q: string, a: string) => string[];
}

describe('V1 增强版移植：语音转写代码属性', () => {
  it('离线 + base 优先回退 + 中文锁定 + VAD + 繁转简，全部就位', async () => {
    // 动态路径导入：mjs 无 .d.mts，避免 TS 要求声明文件（项目既有惯例）
    const mod: any = await import(`${root}/electron/cli/deps.mjs`);
    const code = mod.TRANSCRIBE_CODE as string;
    expect(code).toContain("os.environ['HF_HUB_OFFLINE']='1'");
    expect(code).toContain('HF_HUB_DISABLE_TELEMETRY');
    expect(code).toContain("base=os.path.join(root,'model-base')");
    expect(code).toContain("model_dir=base if os.path.exists(os.path.join(base,'model.bin')) else os.path.join(root,'model')");
    expect(code).not.toContain('model-small');
    expect(code).toContain("language='zh'");
    // 幻觉修复：initial_prompt 会被 base 模型当续写文本幻觉输出，必须移除
    expect(code).not.toContain('initial_prompt=');
    expect(code).toContain('no_speech_threshold=0.9');
    expect(code).toContain('condition_on_previous_text=False');
    expect(code).toContain('vad_filter=True');
    expect(code).toContain("OpenCC('t2s').convert(text)");
    // 不含任意路径拼接执行：代码是常量，模型目录只从 sys.prefix 推导
    expect(code).not.toContain('sys.argv[2]');
  });
});

describe('V1 增强版移植：三条追问本地生成', () => {
  const build = extractFollowUps();

  it('普通回答给三条、带主体、不烧 token（纯字符串规则）', () => {
    const qs = build('怎么备考四级？给我一份能执行的备考计划。', '先背单词，再做真题。');
    expect(qs).toHaveLength(3);
    expect(qs[0]).toContain('备考四级');
    expect(qs.every((q) => typeof q === 'string' && q.length > 4)).toBe(true);
    expect(qs.join('')).not.toContain('undefined');
  });

  it('列表型回答走「整理成清单」分支', () => {
    const qs = build('如何做计划', '1. 定目标\n2. 拆步骤');
    expect(qs[1]).toContain('清单');
  });

  it('空问题也能产出稳定的兜底追问', () => {
    const qs = build('', '答');
    expect(qs).toHaveLength(3);
    expect(qs[0]).toContain('这个问题');
  });
});
