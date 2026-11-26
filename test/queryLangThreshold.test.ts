import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MIN_VEC_SCORE,
  MIN_VEC_SCORE_BY_LANG,
  detectQueryLang,
  minVecScoreForQuery,
} from '../src/recall/vecConfig';

describe('查询语种判定', () => {
  it('按文字区分 ko / ru / ja / zh', () => {
    expect(detectQueryLang('자바스크립트 배열 메서드')).toBe('ko');
    expect(detectQueryLang('политика безопасности контента')).toBe('ru');
    expect(detectQueryLang('オブジェクトの日付部分から時刻情報を除去')).toBe('ja');
    expect(detectQueryLang('跨域 iframe 拷贝')).toBe('zh');
  });

  it('拉丁语系靠虚词与变音符号区分', () => {
    expect(detectQueryLang('les fonctions de rappel pour les tableaux')).toBe('fr');
    expect(detectQueryLang('die Funktionen der Arrays und ihre Methoden')).toBe('de');
    expect(detectQueryLang('las funciones de los arrays para el navegador')).toBe('es');
    expect(detectQueryLang('as funções dos arrays para o navegador não')).toBe('pt');
    expect(detectQueryLang('array functions for the browser and the runtime')).toBe('en');
    expect(detectQueryLang('funções e métodos')).toBe('pt');
    expect(detectQueryLang('Straße und Größe')).toBe('de');
  });

  it('没有虚词的短拉丁查询回落 en，空串走 other', () => {
    expect(detectQueryLang('plaindatetime plaindate')).toBe('en');
    expect(detectQueryLang('')).toBe('other');
    expect(detectQueryLang('   ')).toBe('other');
  });
});

describe('分语种阈值', () => {
  it('表里的值都在生产可接受区间 [0.60, 0.85]', () => {
    for (const [lang, v] of Object.entries(MIN_VEC_SCORE_BY_LANG)) {
      expect(v, lang).toBeGreaterThanOrEqual(0.6);
      expect(v, lang).toBeLessThanOrEqual(0.85);
    }
    expect(MIN_VEC_SCORE_BY_LANG.other).toBe(MIN_VEC_SCORE);
  });

  it('按查询语言取到不同的下限（不是全局一刀切）', () => {
    expect(minVecScoreForQuery('자바스크립트 배열')).toBe(MIN_VEC_SCORE_BY_LANG.ko);
    expect(minVecScoreForQuery('политика безопасности')).toBe(MIN_VEC_SCORE_BY_LANG.ru);
    expect(minVecScoreForQuery('数组方法')).toBe(MIN_VEC_SCORE_BY_LANG.zh);
    expect(MIN_VEC_SCORE_BY_LANG.ko).not.toBe(MIN_VEC_SCORE_BY_LANG.ru);
  });

  it('OMNIBOX_VEC_MIN_MAP 只覆盖列出的语种，非法值忽略', () => {
    const prev = process.env.OMNIBOX_VEC_MIN_MAP;
    try {
      process.env.OMNIBOX_VEC_MIN_MAP = '{"ko":0.61,"ru":"bad","xx":2}';
      expect(minVecScoreForQuery('자바스크립트')).toBe(0.61);
      expect(minVecScoreForQuery('политика')).toBe(MIN_VEC_SCORE_BY_LANG.ru);
      expect(minVecScoreForQuery('数组')).toBe(MIN_VEC_SCORE_BY_LANG.zh);
      process.env.OMNIBOX_VEC_MIN_MAP = 'not-json';
      expect(minVecScoreForQuery('자바스크립트')).toBe(MIN_VEC_SCORE_BY_LANG.ko);
    } finally {
      if (prev === undefined) delete process.env.OMNIBOX_VEC_MIN_MAP;
      else process.env.OMNIBOX_VEC_MIN_MAP = prev;
    }
  });

  it('长查询按长度折减 0.05，下限 0.65；短查询口径不变', () => {
    const prev = process.env.OMNIBOX_VEC_MIN_MAP;
    delete process.env.OMNIBOX_VEC_MIN_MAP;
    try {
      const shortEn = 'array functions';
      const longEn = 'array functions '.repeat(6).trim();
      const longRu = 'политика безопасности контента '.repeat(4).trim();
      const longPt = 'funções e métodos para o navegador '.repeat(4).trim();
      expect(longEn.length).toBeGreaterThanOrEqual(64);
      expect(longRu.length).toBeGreaterThanOrEqual(64);
      expect(longPt.length).toBeGreaterThanOrEqual(64);
      expect(minVecScoreForQuery(shortEn)).toBe(MIN_VEC_SCORE_BY_LANG.en);
      expect(minVecScoreForQuery(longEn)).toBeCloseTo(MIN_VEC_SCORE_BY_LANG.en - 0.05, 10);
      expect(minVecScoreForQuery(longRu)).toBeCloseTo(MIN_VEC_SCORE_BY_LANG.ru - 0.05, 10);
      expect(minVecScoreForQuery(longPt)).toBeCloseTo(MIN_VEC_SCORE_BY_LANG.pt - 0.05, 10);
    } finally {
      if (prev === undefined) delete process.env.OMNIBOX_VEC_MIN_MAP;
      else process.env.OMNIBOX_VEC_MIN_MAP = prev;
    }
  });

  it('代码里的表与标定产物一致（改阈值必须同步两份，否则门禁数字对不上）', () => {
    const raw = readFileSync('eval/thresholds.bge-small-zh-v1.5.json', 'utf8');
    const calibrated = JSON.parse(raw) as { model: string; map: Record<string, number> };
    expect(calibrated.model).toBe('bge-small-zh-v1.5');
    for (const [lang, value] of Object.entries(calibrated.map)) {
      expect(MIN_VEC_SCORE_BY_LANG[lang as keyof typeof MIN_VEC_SCORE_BY_LANG], lang).toBe(value);
    }
  });
});
