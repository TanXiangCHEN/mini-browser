/**
 * 汉字转拼音的唯一实现。
 *
 * 索引侧（落盘 FTS 的 pinyin_full / pinyin_initials 列）与查询侧
 * （queryParser 的拼音变体、FTS 的拼音 MATCH 表达式）都只调用本模块，
 * 避免两套转换逻辑产生不一致。
 *
 * 策略说明：
 * - 汉字转写使用纯 JS 库 `pinyin-pro`（无原生依赖），按「连续汉字片段」
 *   整段转写，因此多音字取该库给出的上下文常用读音（例如「重庆」→ chong qing、
 *   「银行」→ yin hang），不做额外的人工消歧。
 * - 韵母 ü 统一折叠成 u（如 lüe → lue），与评估语料中手写的拼音一致；
 *   这会带来少量同音合并（女 nu / 努 nu），属于可接受的召回代价。
 * - 拉丁字母 / 数字片段（如 React、2.0）原样小写保留为一个 token，
 *   不做拼音转写，也不会被当成拼音去匹配汉字。
 * - 不在汉字或拉丁数字字符集内的字符（标点、空白、emoji）仅作分隔符。
 */
import { pinyin } from 'pinyin-pro';

export interface PinyinFields {
  /** 音节以空格分隔，如 "zhi hu wang" */
  full: string;
  /** 每个音节的首字母，如 "zhw" */
  initials: string;
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
/** 视为一个整体 token 的拉丁/数字片段（保留 2.0 这类小数） */
const WORD_CHAR_RE = /[a-z0-9.+\-_]/i;

/** 合法拼音音节表（不带声调；v/ü 一律折叠为 u，故此处不含 v） */
const PINYIN_SYLLABLES = new Set(
  (
    'a ai an ang ao ' +
    'ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo bu ' +
    'ca cai can cang cao ce cen ceng cha chai chan chang chao che chen cheng chi chong chou chu chua chuai chuan chuang chui chun chuo ci cong cou cu cuan cui cun cuo ' +
    'da dai dan dang dao de dei deng di dian diao die ding diu dong dou du duan dui dun duo ' +
    'e ei en eng er ' +
    'fa fan fang fei fen feng fo fou fu ' +
    'ga gai gan gang gao ge gei gen geng gong gou gu gua guai guan guang gui gun guo ' +
    'ha hai han hang hao he hei hen heng hong hou hu hua huai huan huang hui hun huo ' +
    'ji jia jian jiang jiao jie jin jing jiong jiu ju juan jue jun ' +
    'ka kai kan kang kao ke ken keng kong kou ku kua kuai kuan kuang kui kun kuo ' +
    'la lai lan lang lao le lei leng li lia lian liang liao lie lin ling liu lo long lou lu luan lue lun luo ' +
    'ma mai man mang mao me mei men meng mi mian miao mie min ming miu mo mou mu ' +
    'na nai nan nang nao ne nei nen neng ni nian niang niao nie nin ning niu nong nou nu nuan nue nun nuo ' +
    'o ou ' +
    'pa pai pan pang pao pei pen peng pi pian piao pie pin ping po pou pu ' +
    'qi qia qian qiang qiao qie qin qing qiong qiu qu quan que qun ' +
    'ran rang rao re ren reng ri rong rou ru rua ruan rui run ruo ' +
    'sa sai san sang sao se sen seng sha shai shan shang shao she shei shen sheng shi shou shu shua shuai shuan shuang shui shun shuo si song sou su suan sui sun suo ' +
    'ta tai tan tang tao te teng ti tian tiao tie ting tong tou tu tuan tui tun tuo ' +
    'wa wai wan wang wei wen weng wo wu ' +
    'xi xia xian xiang xiao xie xin xing xiong xiu xu xuan xue xun ' +
    'ya yan yang yao ye yi yin ying yo yong you yu yuan yue yun ' +
    'za zai zan zang zao ze zei zen zeng zha zhai zhan zhang zhao zhe zhei zhen zheng zhi zhong zhou zhu zhua zhuai zhuan zhuang zhui zhun zhuo zi zong zou zu zuan zui zun zuo'
  ).split(' '),
);

const MAX_SYLLABLE_LEN = 6;
/** 合法声母首字母（zh/ch/sh 按 z/c/s 计） */
const INITIAL_LETTERS = new Set([
  'b',
  'p',
  'm',
  'f',
  'd',
  't',
  'n',
  'l',
  'g',
  'k',
  'h',
  'j',
  'q',
  'x',
  'r',
  'z',
  'c',
  's',
  'y',
  'w',
]);

function isCjk(ch: string): boolean {
  return CJK_RE.test(ch);
}

/** 音节统一小写，并把 ü/v 折叠成 u */
function normalizeSyllable(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[üǖǘǚǜ]/g, 'u')
    .replace(/v/g, 'u')
    .replace(/[^a-z]/g, '');
}

function romanizeRun(run: string): string[] {
  const parts = pinyin(run, { toneType: 'none', type: 'array' });
  const out: string[] = [];
  for (const part of parts) {
    const syllable = normalizeSyllable(part);
    if (syllable !== '') out.push(syllable);
  }
  return out;
}

/** 汉字串 → 拼音字段；拉丁/数字片段原样保留 */
export function pinyinFields(text: string): PinyinFields {
  const input = typeof text === 'string' ? text : '';
  const full: string[] = [];
  const initials: string[] = [];
  const chars = Array.from(input);

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (isCjk(ch)) {
      let j = i;
      let run = '';
      while (j < chars.length && isCjk(chars[j])) {
        run += chars[j];
        j += 1;
      }
      const syllables = romanizeRun(run);
      for (const syllable of syllables) {
        full.push(syllable);
      }
      // 同一段汉字的首字母拼成一个 token（知乎网 → zhw），段与段之间才用空格
      initials.push(syllables.map((s) => s[0]).join(''));
      i = j;
      continue;
    }
    if (WORD_CHAR_RE.test(ch)) {
      let j = i;
      let word = '';
      while (j < chars.length && !isCjk(chars[j]) && WORD_CHAR_RE.test(chars[j])) {
        word += chars[j];
        j += 1;
      }
      const token = word.toLowerCase();
      full.push(token);
      initials.push(token);
      i = j;
      continue;
    }
    i += 1;
  }

  return { full: full.join(' '), initials: initials.join(' ') };
}

/**
 * pinyin_full 的 FTS 列值：音节串之外再追加一个「无空格拼接 token」，
 * 这样单串部分输入（zhiw）可以用前缀命中 zhi hu wang。
 * 返回值仍需交给 ftsIndexText 分词。
 */
export function pinyinFullIndexText(full: string): string {
  const syllables = (typeof full === 'string' ? full : '').trim();
  if (syllables === '') return '';
  return `${syllables} ${syllables.replace(/\s+/g, '')}`;
}

/** 某个片段是否是合法拼音字节前缀（zh、zhw 中的 w、zhiw 中的 w 都算） */
function isSyllablePrefix(text: string): boolean {
  if (text === '') return true;
  for (const syllable of PINYIN_SYLLABLES) {
    if (syllable.startsWith(text)) return true;
  }
  return false;
}

/**
 * 纯小写字母串是否像「全拼」：整串由完整音节组成，
 * 或前面是完整音节、末尾是尚未打完的音节前缀。
 */
export function isFullPinyinLike(text: string): boolean {
  const word = typeof text === 'string' ? text : '';
  if (!/^[a-z]+$/.test(word)) return false;
  let i = 0;
  while (i < word.length) {
    let matched = 0;
    for (let len = Math.min(MAX_SYLLABLE_LEN, word.length - i); len >= 1; len -= 1) {
      if (PINYIN_SYLLABLES.has(word.slice(i, i + len))) {
        matched = len;
        break;
      }
    }
    if (matched === 0) return isSyllablePrefix(word.slice(i));
    i += matched;
  }
  return true;
}

/** 纯小写字母串是否像「首字母串」（zhw / fwdxr） */
export function isInitialsLike(text: string): boolean {
  const word = typeof text === 'string' ? text : '';
  if (!/^[a-z]+$/.test(word)) return false;
  for (const ch of word) {
    if (!INITIAL_LETTERS.has(ch)) return false;
  }
  return true;
}

/**
 * 拼音查询串的字符集：去掉标点与空白后，剩下的必须是拉丁字母 / 数字
 * （允许音节内部的 . + - _ /）。因此 `bdyx，njzd`、`bdyx、njzd` 这类
 * 带中文标点的首字母串同样可以生成拼音查询。
 */
const PINYIN_STRIPPED_RE = /^[a-z0-9.+\-_/]+$/i;
/** 标点（含中文逗号、顿号）、符号与空白都只作分隔符 */
const PINYIN_SEPARATOR_RE = /[\s\p{P}\p{S}]+/u;

/**
 * 把单词切成音节；末尾允许一个尚未打完的音节前缀。
 * 返回 null 表示不像拼音（例如 hello、github）。
 */
function splitSyllables(word: string): string[] | null {
  if (!/^[a-z]+$/.test(word)) return null;
  const out: string[] = [];
  let i = 0;
  while (i < word.length) {
    let matched = 0;
    for (let len = Math.min(MAX_SYLLABLE_LEN, word.length - i); len >= 1; len -= 1) {
      if (PINYIN_SYLLABLES.has(word.slice(i, i + len))) {
        matched = len;
        break;
      }
    }
    if (matched === 0) {
      const tail = word.slice(i);
      if (!isSyllablePrefix(tail)) return null;
      out.push(tail);
      return out;
    }
    out.push(word.slice(i, i + matched));
    i += matched;
  }
  return out;
}

/**
 * 多词查询的「分词边界」枚举。
 *
 * 索引侧把一段连续汉字的首字母拼成一个 token（`配置参考讨论帖` → `pzcktlt`），
 * 而用户 / 上游查询可能按语义把它拆成 `pzck tlt`。查询词里并不携带标题的
 * 标点边界，因此这里枚举「相邻首字母词合并 / 不合并」的所有切分，作为多个
 * 字面短语 OR 出去；全拼词与拉丁词是硬边界，不参与合并。
 *
 * 词数很少（评估集最多 4 段），枚举规模可控；超过 8 段时放弃合并，避免爆炸。
 */
function boundaryVariants(words: readonly string[]): string[][] {
  if (words.length > 8) return [words.slice()];
  const seen = new Set<string>();
  const out: string[][] = [];
  const visit = (current: string[], idx: number): void => {
    if (out.length >= 32) return;
    if (idx >= current.length - 1) {
      const key = current.join('\u0001');
      if (!seen.has(key)) {
        seen.add(key);
        out.push(current.slice());
      }
      return;
    }
    // 不合并当前相邻两项
    visit(current, idx + 1);
    // 两项都是首字母词时才允许合并（全拼词 / 拉丁词之间是硬边界）
    if (isInitialsLike(current[idx]) && isInitialsLike(current[idx + 1])) {
      const merged = current
        .slice(0, idx)
        .concat([current[idx] + current[idx + 1]], current.slice(idx + 2));
      visit(merged, idx);
    }
  };
  visit(words.slice(), 0);
  return out;
}

/**
 * 查询侧：把拉丁输入翻译成面向 pinyin_full / pinyin_initials 的 MATCH 表达式。
 *
 * - 单词全拼：音节先按顺序做一个短语（精确度高），同时给一个逐音节前缀 AND
 *   的宽松形态，用于「不完全输入」或跨音节混输（zhiw → zhi + w*，可命中知乎网）。
 * - 单词首字母：走 pinyin_initials 前缀（zhw）。
 *   两种形态都成立时取 OR（zh → pinyin_full:zh* OR pinyin_initials:zh*）。
 * - 多词：按顺序做短语匹配（末词前缀），两种列各试一次；
 *   另外枚举相邻首字母词的合并切分（见 boundaryVariants），
 *   用于应对「查询按语义分词、标题里却是连续汉字段」的输入。
 * - hello / github 这类既不是合法音节序列、也不是首字母串的词直接返回 null，
 *   因此不会把英文单词误当拼音去召回中文标题。
 */
export function buildPinyinMatchQuery(query: string): string | null {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (q === '') return null;

  // 判定从「纯拉丁」放宽为「去掉标点与空白后是纯拉丁」：
  // 中文逗号 / 顿号 / 空格等只作分隔符，分隔出的每个词再按拼音校验。
  const stripped = q.replace(/[\s\p{P}\p{S}]+/gu, '');
  if (stripped === '' || !PINYIN_STRIPPED_RE.test(stripped)) return null;

  const words = q.split(PINYIN_SEPARATOR_RE).filter(Boolean);
  if (words.length === 0) return null;
  if (!words.some((w) => isFullPinyinLike(w) || isInitialsLike(w))) return null;

  if (words.length === 1) {
    const word = words[0];
    const forms: string[] = [];
    const tokens = splitSyllables(word);
    if (tokens !== null && tokens.length > 0) {
      const phrase = `pinyin_full:"${tokens.join(' ')}"*`;
      if (tokens.length === 1) {
        forms.push(phrase);
      } else {
        const loose = tokens.map((t) => `pinyin_full:"${t}"*`).join(' AND ');
        forms.push(phrase, `(${loose})`);
      }
    }
    if (isInitialsLike(word)) forms.push(`pinyin_initials:"${word}"*`);
    return forms.length > 0 ? `(${forms.join(' OR ')})` : null;
  }

  const forms = new Set<string>();
  const addPhrase = (ws: readonly string[]): void => {
    const phrase = `"${ws.join(' ')}"*`;
    forms.add(`pinyin_full:${phrase}`);
    forms.add(`pinyin_initials:${phrase}`);
  };
  addPhrase(words);
  for (const variant of boundaryVariants(words)) {
    if (variant.length !== words.length) addPhrase(variant);
  }
  return `(${[...forms].join(' OR ')})`;
}
