//
// AI Chat 额度用尽醒目提醒（P1-E）：命中额度类错误时对话区顶部显示横幅条。
// 抽取 app.js 里 isQuotaErrorCode / showAiQuotaBanner / hideAiQuotaBanner 的真实源码，
// 注入 $ 桩用 happy-dom 跑；另做 handleAiChatEvent 的静态接线断言。
//
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');

/** 精确切出一个顶层函数（按括号配平），与 aiChatPauseUI.test.ts 同款。 */
function extractFn(name: string): string {
  const sig = 'function ' + name + '(';
  const start = appSrc.indexOf(sig);
  if (start < 0) throw new Error('app.js 找不到 ' + sig);
  const braceStart = appSrc.indexOf('{', start);
  let depth = 0;
  let i = braceStart;
  for (; i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') {
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
    }
  }
  return appSrc.slice(start, i);
}

function makeHarness() {
  const win = new Window({ url: 'http://localhost/' });
  const doc = win.document;
  const bar = doc.createElement('div');
  bar.id = 'aiQuotaBanner';
  bar.hidden = true;
  const body = doc.createElement('span');
  body.id = 'aiQuotaBannerText';
  doc.body.appendChild(bar);
  bar.appendChild(body);
  const $ = (id: string) => doc.getElementById(id);
  const make = new Function(
    '$',
    `${extractFn('isQuotaErrorCode')}\n${extractFn('showAiQuotaBanner')}\n${extractFn('hideAiQuotaBanner')}\n` +
      'return { isQuotaErrorCode, showAiQuotaBanner, hideAiQuotaBanner };',
  ) as (...args: unknown[]) => {
    isQuotaErrorCode: (code: string, text: string) => boolean;
    showAiQuotaBanner: (text: string) => void;
    hideAiQuotaBanner: () => void;
  };
  const api = make($);
  return { bar, body, $,
    isQuota: api.isQuotaErrorCode,
    show: api.showAiQuotaBanner,
    hide: api.hideAiQuotaBanner,
  };
}

describe('AI Chat 额度用尽醒目提醒（P1-E）', () => {
  it('结构化 code 优先：QUOTA_EXHAUSTED / 1302 / 1303 判为额度类', () => {
    const h = makeHarness();
    expect(h.isQuota('QUOTA_EXHAUSTED', '')).toBe(true);
    expect(h.isQuota('1302', '')).toBe(true);
    expect(h.isQuota('1303', '')).toBe(true);
  });

  it('文案兜底：SetLimitExceeded / 额度用尽 / 欠费也识别', () => {
    const h = makeHarness();
    expect(h.isQuota('', 'SetLimitExceeded: usage limit')).toBe(true);
    expect(h.isQuota('', '模型额度已用尽')).toBe(true);
    expect(h.isQuota('', '账户欠费')).toBe(true);
  });

  it('非额度类不误报', () => {
    const h = makeHarness();
    expect(h.isQuota('RATE_LIMITED', '访问量过大，请稍后重试')).toBe(false);
    expect(h.isQuota('', 'API Key 无效')).toBe(false);
    expect(h.isQuota('SERVER_ERROR', '服务内部错误')).toBe(false);
  });

  it('show 显示横幅并写入指引文案，hide 收起', () => {
    const h = makeHarness();
    h.show('模型额度已用尽');
    expect(h.bar.hidden).toBe(false);
    expect(h.body.textContent).toContain('模型额度已用尽');
    expect(h.body.textContent).toContain('换一个还有免费额度的模型');
    h.hide();
    expect(h.bar.hidden).toBe(true);
  });

  it('error 分支接了额度横幅、done 分支自动收起（静态接线）', () => {
    expect(appSrc).toContain('isQuotaErrorCode(ev.code, ev.text)');
    expect(appSrc).toContain('showAiQuotaBanner(ev.text)');
    expect(appSrc).toContain("ev.type === 'done' && typeof hideAiQuotaBanner === 'function'");
    // 关闭按钮有绑定
    expect(appSrc).toContain("quotaClose.addEventListener('click', hideAiQuotaBanner)");
    // 面板里有横幅 DOM
    expect(appSrc).toContain('id="aiQuotaBanner"');
  });
});
