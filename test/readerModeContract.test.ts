import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 阅读模式契约。
 *
 * 背景：11-20 的优化清单提过「没有阅读模式」，此前后 `reader` 一词只出现在
 * 书签导入的 `FileReader` 里。一个主打「干净、可控、隐私」的浏览器缺阅读模式，
 * 逻辑上是绕的——阅读模式本质就是把页面剥到正文，正好契合这个定位，
 * 而且**不需要联网、不违背隐私立场**。
 *
 * 四条必须守住的性质（这组测试逐条锁）：
 *   1. 纯本地：脚本里不得出现任何外发请求；
 *   2. 可逆：还原后原 DOM 结构、导航条都要回来；
 *   3. 宁缺毋滥：判不出正文要明确失败，不能把整页硬套样式；
 *   4. 按标签独立：引擎不持有"当前页"，避免还原到错误的页面。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');

const extract = read('electron/reader/extract.mjs');
const engine = read('electron/reader/engine.mjs');
const main = read('electron/main.mjs');
const preload = read('electron/preload.cjs');

describe('纯本地：不联网、不外发', () => {
  it('抽取脚本里没有任何网络调用', () => {
    // 阅读模式的价值一半在"正文不出本机"，任何 fetch/xhr/sendBeacon 都是违约
    expect(extract).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|WebSocket/);
  });

  it('不依赖外部库（无 import 第三方）', () => {
    expect(extract).not.toMatch(/from\s+["'][^./]/); // 只允许相对路径
    expect(engine).not.toMatch(/from\s+["'][^.]/);
  });
});

describe('抽取：语义优先 + 密度兜底 + 宁缺毋滥', () => {
  it('优先 <article>/<main>/[role=main]', () => {
    expect(extract).toContain('article, main, [role="main"]');
  });

  it('有最低正文量门槛（否则不算文章）', () => {
    expect(extract).toMatch(/MIN_TEXT\s*=\s*500/);
    expect(extract).toMatch(/MIN_DENSITY/);
  });

  it('判不出正文时明确失败，而不是套样式', () => {
    expect(extract).toContain("reason: 'no-content'");
    // 必须真的 return 早退
    expect(extract).toMatch(/else return \{ ok: false, reason: 'no-content' \}/);
  });

  it('长段落加权：区分「文章」与「一堆链接」', () => {
    expect(extract).toContain('longParas');
  });
});

describe('可逆：还原必须彻底', () => {
  it('记账原父节点（否则正文回不去原位）', () => {
    expect(extract).toMatch(/origParent:\s*target\.parentElement/);
    expect(extract).toContain('store.origParent.appendChild(store.target)');
  });

  it('隐藏的兄弟节点要逐个恢复 display', () => {
    expect(extract).toMatch(/hidden\.push/);
    expect(extract).toMatch(/h\.el\.style\.display = h\.prev/);
  });

  it('移除注入的容器与样式，并清掉根属性', () => {
    expect(extract).toContain("querySelector('[data-mb-reader-root]')");
    expect(extract).toContain("querySelector('[data-mb-reader-style]')");
    expect(extract).toContain("removeAttribute('data-mb-reader')");
  });
});

describe('排版：不是只加 class，而是真的生效', () => {
  it('限宽 + 衬线字体 + 行高（阅读体感的三要素）', () => {
    expect(extract).toMatch(/max-width: 46em/);
    expect(extract).toMatch(/Georgia/);
    expect(extract).toMatch(/line-height: 1\.85/);
  });

  it('图片不溢出；深色模式与打印各有适配', () => {
    expect(extract).toMatch(/max-width: 100% !important/);
    expect(extract).toContain('prefers-color-scheme: dark');
    expect(extract).toContain('@media print');
  });
});

describe('按标签独立：引擎不持有当前页', () => {
  it('enter/exit/probe 都显式接收 wc 参数', () => {
    expect(engine).toMatch(/async function enter\(wc\)/);
    expect(engine).toMatch(/async function exit\(wc\)/);
    expect(engine).toMatch(/async function probe\(wc\)/);
  });

  it('目标已销毁时不抛异常，返回可诊断结果', () => {
    expect(engine).toContain('isDestroyed');
    // electron/**/*.mjs 被 prettier 规定为双引号
    expect(engine).toContain('reason: "target-gone"');
  });

  it('执行失败也走结构化返回（不把异常抛给上层）', () => {
    expect(engine).toContain('reason: "exec-failed"');
  });
});

describe('Task 9：显式标签正文读取', () => {
  it('上下文脚本只读 clone，不改原页面 DOM', () => {
    expect(extract).toContain('buildTabContextScript');
    expect(extract).toContain('cloneNode(true)');
    expect(extract).not.toMatch(/buildTabContextScript[\s\S]*document\.body\.appendChild/);
    expect(extract).toContain('TAB_CONTEXT_CHAR_LIMIT = 12000');
  });

  it('引擎对目标页做 URL 与销毁态二次校验', () => {
    expect(engine).toContain('async function extractContext(');
    expect(engine).toContain('expectedUrl');
    expect(engine).toContain('url-mismatch');
    expect(engine).toContain('isDestroyed');
  });

  it('读取通道经 registerUiHandler，preload 只收 tabId / url / 长度', () => {
    expect(main).toMatch(/registerUiHandler\(\s*\n\s*"reader:tab-context"/);
    expect(main).toContain('entry?.incognito');
    expect(preload).toContain('extractTabContext:');
  });
});

describe('接线：IPC 走可信来源守卫', () => {
  it('reader:toggle / reader:state 用 registerUiHandler', () => {
    expect(main).toMatch(/registerUiHandler\(\s*\n?\s*"reader:toggle"/);
    expect(main).toMatch(/registerUiHandler\(\s*\n?\s*"reader:state"/);
  });

  it('按 tabId 定位目标视图（不依赖"当前活动标签"）', () => {
    expect(main).toMatch(/tabViews\.get\(String\(tabId/);
  });

  it('preload 暴露 readerToggle / readerState', () => {
    expect(preload).toContain('readerToggle:');
    expect(preload).toContain('readerState:');
  });
});

describe('真机自检已覆盖（app:check）', () => {
  const selfTest = read('electron/selftest/self-test.mjs');

  it('有进入 / 排版 / 还原 / 拒绝四段断言', () => {
    expect(selfTest).toContain('阅读模式进入');
    expect(selfTest).toContain('阅读排版');
    expect(selfTest).toContain('阅读模式还原');
    expect(selfTest).toContain('无正文页面正确拒绝');
  });

  it('断言的是计算后的样式，不是类名', () => {
    expect(selfTest).toContain('getComputedStyle(root).maxWidth');
    expect(selfTest).toContain('getComputedStyle(root).fontFamily');
  });
});
