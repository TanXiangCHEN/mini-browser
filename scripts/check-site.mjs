#!/usr/bin/env node
/**
 * 宣传页静态自检（零依赖，秒级）。
 * 运行：npm run site:check
 *
 * 校验：
 *  1. 站点副本与根目录 liquid-start.js 逐字节一致（单一上游）
 *  2. 意图内核可执行，关键样例判定符合预期
 *  3. 页面版本 / 安装包 / SHA-256 与 release 实际产物一致
 *  4. 无外部脚本 / 样式 / 字体 / 图片请求
 *  5. 页内锚点、关键挂载点、真机截图存在
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SITE = join(ROOT, 'site');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    pass++;
    console.log(`  [PASS] ${name}`);
  } else {
    fail++;
    failures.push(name + (detail ? ` — ${detail}` : ''));
    console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`);
  }
}

const read = (p) => readFileSync(p, 'utf8');

console.log('\n[site:check] 1. 单一上游与构建产物');
const rootLiquid = readFileSync(join(ROOT, 'liquid-start.js'));
const siteLiquid = join(SITE, 'assets', 'js', 'liquid-start.js');
check('site 副本 liquid-start.js 存在', existsSync(siteLiquid));
if (existsSync(siteLiquid)) {
  const h1 = sha256(rootLiquid);
  const h2 = sha256(readFileSync(siteLiquid));
  check('liquid-start.js 与根目录逐字节一致', h1 === h2, `${h1.slice(0, 12)} vs ${h2.slice(0, 12)}`);
}

const enginePath = join(SITE, 'assets', 'js', 'omnibox-engine.js');
const evidencePath = join(SITE, 'assets', 'js', 'evidence.js');
check('站用意图内核已生成', existsSync(enginePath));
check('evidence.js 已生成', existsSync(evidencePath));

let ev = null;
if (existsSync(evidencePath)) {
  try {
    const ctx = { window: {} };
    vm.runInNewContext(read(evidencePath), ctx);
    ev = ctx.window.MB_EVIDENCE;
  } catch (err) {
    check('evidence.js 可解析', false, err.message);
  }
}

console.log('\n[site:check] 2. 意图内核样例');
if (existsSync(enginePath)) {
  try {
    const ctx = { console, Intl, URL, TextDecoder, TextEncoder, Set, Map, Array, Object, Math, JSON };
    vm.createContext(ctx);
    vm.runInContext(read(enginePath), ctx);
    const MQ = ctx.MiniQuery;
    check('内核暴露 parseQuery', !!(MQ && typeof MQ.parseQuery === 'function'));
    const cfg = { enableCalculator: true, intranetNames: new Set(), brandSet: new Set(['douban', 'github']) };
    const parse = (raw) => MQ.parseQuery({ raw, now: 0, locale: 'zh-CN', config: cfg });
    const nav = parse('www.douban.com');
    check('www.douban.com → navigate=1', nav.intents.navigate === 1);
    const ask = parse('怎么准备四级？');
    check('怎么准备四级？→ search=1', ask.intents.search === 1);
    const scholar = parse('论文: 检索评估');
    check(
      '论文: 检索评估 → scholar 指令',
      (scholar.directives || []).some((d) => d.type === 'scholar')
    );
    const calc = parse('2+3*4');
    check('2+3*4 → command=1', calc.intents.command === 1);
  } catch (err) {
    check('内核可在沙箱执行', false, err.message);
  }
}

console.log('\n[site:check] 2b. 本机校验内核（sha256.js）');
const shaPath = join(SITE, 'assets', 'js', 'sha256.js');
check('sha256.js 已生成', existsSync(shaPath));
let shaJs = '';
if (existsSync(shaPath)) {
  shaJs = read(shaPath);
  try {
    const ctx = { window: {} };
    vm.runInNewContext(shaJs, ctx);
    const S = ctx.window.MBSha256;
    check('sha256.js 暴露 MBSha256.create', !!(S && typeof S.create === 'function'));
    const hex = (bytes) => {
      const h = S.create();
      if (bytes.length) h.update(bytes);
      return h.digestHex();
    };
    const enc = new TextEncoder();
    check('SHA-256 空串向量', hex(new Uint8Array(0)) === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    check('SHA-256 abc 向量', hex(enc.encode('abc')) === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    check(
      'SHA-256 448-bit 向量',
      hex(enc.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')) ===
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    );
    const sample = Buffer.from(Array.from({ length: 200003 }, (_, i) => (i * 131 + 7) & 0xff));
    const h = S.create();
    for (let off = 0; off < sample.length; off += 7777) {
      h.update(new Uint8Array(sample.subarray(off, Math.min(sample.length, off + 7777))));
    }
    const inc = h.digestHex();
    const nodeHex = sha256(sample);
    check('SHA-256 增量分块与 Node crypto 一致', inc === nodeHex, `${inc.slice(0, 12)} vs ${nodeHex.slice(0, 12)}`);
  } catch (err) {
    check('sha256.js 可在沙箱执行', false, err.message);
  }
}

console.log('\n[site:check] 3. 版本 / 安装包 / 哈希一致');
const meta = JSON.parse(read(join(ROOT, 'electron', 'version-meta.json')));
const indexHtml = read(join(SITE, 'index.html'));
const css = read(join(SITE, 'assets', 'css', 'site.css'));
const js = read(join(SITE, 'assets', 'js', 'site.js'));
check('evidence.version 与 version-meta 一致', !!ev && ev.version === meta.version, ev ? `${ev.version} vs ${meta.version}` : 'no evidence');
check('页面包含当前版本号', indexHtml.includes(`data-evidence="version">${meta.version}<`) || indexHtml.includes(meta.version));
if (ev) {
  const exe = join(ROOT, 'release', ev.installer.file);
  check('release 安装包存在', existsSync(exe), ev.installer.file);
  if (existsSync(exe)) {
    const buf = readFileSync(exe);
    const h = sha256(buf);
    check('安装包 SHA-256 与 evidence 一致', h === ev.installer.sha256, `${h.slice(0, 12)} vs ${ev.installer.sha256.slice(0, 12)}`);
    check('安装包体积与 evidence 一致', buf.length === ev.installer.size);
  }
  check('页面展示的 SHA-256 与 evidence 一致', indexHtml.includes(`data-evidence="sha256">${ev.installer.sha256}<`));
  const dl = join(SITE, ev.installer.href);
  check('site/downloads 下存在可下载安装包', existsSync(dl));
  if (existsSync(dl)) {
    check('下载目录中的安装包与 release 哈希一致', sha256(readFileSync(dl)) === ev.installer.sha256);
    check('下载文件非空', statSync(dl).size > 100 * 1024 * 1024);
  }
}

/* P0-5：分享与收录 */
const ldMatch = indexHtml.match(/<script type="application\/ld\+json" id="ldJson">([\s\S]*?)<\/script>/);
let ld = null;
if (ldMatch) {
  try {
    ld = JSON.parse(ldMatch[1]);
  } catch (_) {
    ld = null;
  }
}
check('JSON-LD 可解析且为 SoftwareApplication', !!(ld && ld['@type'] === 'SoftwareApplication'));
if (ev && ld) {
  check('JSON-LD softwareVersion 与 evidence 一致', ld.softwareVersion === ev.version, `${ld.softwareVersion} vs ${ev.version}`);
  check('JSON-LD sha256 与 evidence 一致', ld.sha256 === ev.installer.sha256);
  check('JSON-LD downloadUrl 与 evidence 一致', ld.downloadUrl === ev.installer.href);
  check('JSON-LD fileSize 与 evidence 一致', ld.fileSize === ev.installer.sizeText);
  check('JSON-LD offers.price 为 0', !!(ld.offers && String(ld.offers.price) === '0'));
}
check(
  'og:image / og:url / og:site_name 齐全',
  /property="og:image" content="assets\/og\.jpg"/.test(indexHtml) &&
    /property="og:url"/.test(indexHtml) &&
    /property="og:site_name"/.test(indexHtml) &&
    /property="og:image:width" content="1200"/.test(indexHtml) &&
    /property="og:image:height" content="630"/.test(indexHtml)
);
check(
  'twitter:card=summary_large_image 与 twitter:image 齐全',
  /name="twitter:card" content="summary_large_image"/.test(indexHtml) && /name="twitter:image"/.test(indexHtml)
);
check('canonical 链接存在', /<link rel="canonical"/.test(indexHtml));
const ogPath = join(SITE, 'assets', 'og.jpg');
check('og.jpg 存在且 ≥ 30 KB', existsSync(ogPath) && statSync(ogPath).size >= 30 * 1024, existsSync(ogPath) ? `${Math.round(statSync(ogPath).size / 1024)} KB` : '缺失');
if (existsSync(ogPath)) {
  const jb = readFileSync(ogPath);
  let dim = null;
  let i = 2;
  while (i < jb.length - 9 && jb[i] === 0xff) {
    const m = jb[i + 1];
    const len = (jb[i + 2] << 8) | jb[i + 3];
    if (m >= 0xc0 && m <= 0xc3) {
      dim = { h: (jb[i + 5] << 8) | jb[i + 6], w: (jb[i + 7] << 8) | jb[i + 8] };
      break;
    }
    i += 2 + len;
  }
  check('og.jpg 尺寸为 1200×630', !!dim && dim.w === 1200 && dim.h === 630, dim ? `${dim.w}×${dim.h}` : '无法解析');
}

console.log('\n[site:check] 4. 无外部资源请求');
check('HTML 无外部 script', !/<script[^>]+src=["']https?:/i.test(indexHtml));
check('HTML 无外部 stylesheet / preload / img', !/<(?:link|img)[^>]+(?:href|src)=["']https?:/i.test(indexHtml));
check('CSS 无 @import / 外链 url()', !/@import\s/i.test(css) && !/url\(\s*["']?https?:/i.test(css));
check('JS 无 fetch / XMLHttpRequest / WebSocket', !/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(js));
check(
  'site.js 与 sha256.js 无 fetch / XHR / WebSocket / sendBeacon',
  !/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/.test(js + '\n' + shaJs)
);
check('HTML 无内联事件处理器', !/\son[a-z]+\s*=\s*["']/i.test(indexHtml));
check('HTML 无 Google Fonts / CDN 关键字', !/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|unpkg\.com|cdnjs/i.test(indexHtml + css + js));

console.log('\n[site:check] 5. 结构、锚点与素材');
const requiredIds = [
  'startPage',
  'lbCanvas',
  'lbHint',
  'themeToggle',
  'intentInput',
  'intentPanel',
  'intentVerb',
  'intentAction',
  'intentNote',
  'intentScores',
  'gate',
  'gateTitle',
  'gateResult',
  'gateCard',
  'gateTabWork',
  'gateTabDrive',
  'offlineCard',
  'offlineSwitch',
  'galleryCaption',
  'galleryStage',
  'galleryZoom',
  'galTabHome',
  'galTabLocalsearch',
  'galTabBrowse',
  'galTabAi',
  'galTabWorkspace',
  'galTabLibrary',
  'galTabPaper',
  'galTabThemes',
  'galTabConfirm',
  'themeWall',
  'themesData',
  'lightbox',
  'lbStage',
  'lbImg',
  'lbCap',
  'lbCount',
  'lbTitle',
  'lbZoom',
  'lbPrev',
  'lbNext',
  'lbClose',
  'shaCopy',
  'shaVal',
  'downloadLink',
  'threadLabel',
  'threadFill',
  'ldJson',
  'dirToggle',
  'dirMenu',
  'mobar',
  'mobarNum',
  'mobarLabel',
  'verify',
  'verifyDrop',
  'verifyFile',
  'verifyRun',
  'verifyBar',
  'verifyFill',
  'verifyPct',
  'verifyBytes',
  'verifyCancel',
  'verifyOut',
  'verifyVerdict',
  'verifyActual',
  'verifyAgain',
  'certutilCmd',
];
const missingIds = requiredIds.filter((id) => !new RegExp(`id=["']${id}["']`).test(indexHtml));
check('关键挂载点齐全', missingIds.length === 0, missingIds.join(', '));
check('liquid-start.js 由页面引入', /<script src="assets\/js\/liquid-start\.js"><\/script>/.test(indexHtml));
check('site.js 由页面引入', /<script src="assets\/js\/site\.js"><\/script>/.test(indexHtml));
check(
  'sha256.js 在 site.js 之前引入',
  /<script src="assets\/js\/sha256\.js"><\/script>\s*<script src="assets\/js\/site\.js"><\/script>/.test(indexHtml)
);

const anchorIds = new Set([...indexHtml.matchAll(/\sid=["']([^"']+)["']/g)].map((m) => m[1]));
const hrefAnchors = [...indexHtml.matchAll(/href=["']#([^"']+)["']/g)].map((m) => m[1]);
const deadAnchors = [...new Set(hrefAnchors.filter((a) => !anchorIds.has(a)))];
check('页内锚点全部有落点', deadAnchors.length === 0, deadAnchors.join(', '));

const shots = ['home-light.jpg', 'home-dark.jpg', 'ai-start.jpg', 'real-browse.png'];
const missingShots = shots.filter((f) => !existsSync(join(SITE, 'assets', 'shots', f)));
check('四张真机截图齐全', missingShots.length === 0, missingShots.join(', '));
check('品牌图存在', existsSync(join(SITE, 'assets', 'brand', 'brand.png')));
check('页面包含 noscript 降级', /<noscript>/.test(indexHtml));
check('页面声明 reduced-motion 降级', /prefers-reduced-motion/.test(css));

/* 文案事实：关键数字与仓库文档口径一致 */
check('评测数字 0.9981 出现', indexHtml.includes('0.9981'));
check('评测延迟 27.15 出现', indexHtml.includes('27.15'));
check('未签名提示在下载卡中出现', /未签名/.test(indexHtml) && /SmartScreen/.test(indexHtml));
check('页面未使用「第一 / 最强 / 100% 安全」类绝对化用语', !/第一名|最强|100%\s*安全|绝对安全|替代\s*Chrome/i.test(indexHtml));

/* ---------- P0-1 安装包本机校验 ---------- */
check('页面含 certutil 命令', /certutil -hashfile/.test(indexHtml) && indexHtml.includes('SHA256'));
check(
  '校验结论文案齐全（一致 / 请勿安装）',
  js.includes('与页面公布值一致') && js.includes('请勿安装') && js.includes('未计算') && js.includes('未完成')
);
check(
  'site.js 含分块校验与 Worker 降级',
  js.includes('MBSha256') && js.includes('Worker') && js.includes('arrayBuffer') && js.includes('MAX_BYTES') && js.includes('cancelled')
);
check('页面声明不上传、不联网', indexHtml.includes('不上传、不联网') && indexHtml.includes('文件不会离开这台设备'));

/* ---------- P0-2 三步开始用 ---------- */
check(
  '三步上手与 SmartScreen 指引齐全',
  indexHtml.includes('更多信息') &&
    indexHtml.includes('仍要运行') &&
    indexHtml.includes('127.0.0.1:17860') &&
    indexHtml.includes('browser-task.mjs') &&
    indexHtml.includes('agent-bridge.json') &&
    indexHtml.includes('data-copy=".cmd code"')
);
check('三步条共 3 步', (indexHtml.match(/class="step"/g) || []).length === 3);

/* ---------- P0-3 移动端目录 + 常驻下载条 ---------- */
check('目录共 8 章', (indexHtml.match(/data-dir-link=/g) || []).length === 8);
check('目录与常驻条交互已接线', js.includes('initDirMenu') && js.includes("a[data-dir-link]") && js.includes("$('#mobar')"));
check(
  'CSS 含目录 / 常驻条 / 校验区 / 三步样式',
  ['.dirbtn', '.dirmenu', '.mobar', '.verify__drop', '.verify__bar', '.steps', '.cmd__copy'].every((s) => css.includes(s))
);
check('≤1179px 媒体查询含目录与常驻条', /@media \(max-width: 1179px\)\s*\{[\s\S]*?\.dirbtn[\s\S]*?\.mobar:not\(\[hidden\]\)/.test(css));

/* ---------- P0-4 键盘与偏好 ---------- */
check('页面含键盘快捷键提示 kbd', /<kbd>\/<\/kbd>/.test(indexHtml) && indexHtml.includes('<kbd>Ctrl</kbd>'));
check('CSS 统一 focus-visible 2px 主题环', /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--brand\)/.test(css));
check('主题默认跟随 prefers-color-scheme', js.includes('prefers-color-scheme: dark') && js.includes('onSystemChange'));
check('键盘捷径 / 与 Ctrl+K 已实现', js.includes("key.toLowerCase() === 'k'") && js.includes("key === '/'"));
check('确认闸 / 画廊 tabs 关联面板', js.includes("setAttribute('aria-labelledby'") && indexHtml.includes('aria-controls="gateCard"') && indexHtml.includes('aria-controls="galleryStage"'));
check('浅色 --warm-text 达到 AA 对比度（#a84a0c）', css.includes('--warm-text: #a84a0c'));

/* ---------- 阶段 0：0.1.195 真机补拍素材 ---------- */
const v195Shots = [
  'v195-library-light.jpg',
  'v195-paper-light.jpg',
  'v195-themes-light.jpg',
  'v195-themes-dark.jpg',
  'v195-localsearch-light.jpg',
  'v195-localsearch-dark.jpg',
  'v195-confirm-light.jpg',
  'v195-confirm-dark.jpg',
  'v195-workspace-light.jpg',
  'v195-workspace-dark.jpg',
];
const v195Dir = join(SITE, 'assets', 'shots', 'v195');
const missingV195 = v195Shots.filter((f) => !existsSync(join(v195Dir, f)));
check('0.1.195 补拍素材齐全（10 张）', missingV195.length === 0, missingV195.join(', '));
check(
  '补拍素材体积合理（每张 ≥ 40 KB）',
  v195Shots.every((f) => {
    const p = join(v195Dir, f);
    return !existsSync(p) || statSync(p).size >= 40 * 1024;
  })
);
check('页面与脚本不引用旧版素材路径', !/docs\/preview|29Themes-0\.1\.180|real-185|real-186|s4-/.test(indexHtml + css + js));
const imgTags = indexHtml.match(/<img\b[^>]*>/g) || [];
const badImgs = imgTags.filter((t) => !/\balt="/.test(t) || !/\bwidth="/.test(t) || !/\bheight="/.test(t));
check('全部 <img> 带 alt / width / height', badImgs.length === 0, `${badImgs.length} 个缺属性`);

/* ---------- P1-1 主题索引墙 ---------- */
const themesJsonPath = join(SITE, 'assets', 'data', 'themes.json');
check('themes.json 已生成', existsSync(themesJsonPath));
let themesData = null;
if (existsSync(themesJsonPath)) {
  try {
    themesData = JSON.parse(read(themesJsonPath));
  } catch (_) {
    themesData = null;
  }
}
if (themesData) {
  const groups = themesData.groups || [];
  const flat = groups.flatMap((g) => g.items || []);
  const counts = groups.map((g) => (g.items || []).length);
  check('themes.json 共 29 条', themesData.total === 29 && flat.length === 29, `total ${themesData.total} / items ${flat.length}`);
  check('主题四组数量 5/8/6/10', counts.join('/') === '5/8/6/10', counts.join('/'));
  const themeKeys = flat.map((i) => i.key);
  check('主题 key 唯一（29 个）', new Set(themeKeys).size === 29, `${new Set(themeKeys).size} unique`);
  check(
    '页面含全部 29 个主题名与 key',
    flat.every((it) => indexHtml.includes(it.name) && indexHtml.includes(it.key)),
    flat.filter((it) => !indexHtml.includes(it.name)).map((it) => it.name).join(', ')
  );
  const themesInline = indexHtml.match(/<script type="application\/json" id="themesData">([\s\S]*?)<\/script>/);
  let inlineOk = false;
  if (themesInline) {
    try {
      const d = JSON.parse(themesInline[1]);
      inlineOk = d.total === 29 && (d.groups || []).flatMap((g) => g.items || []).length === 29;
    } catch (_) {
      inlineOk = false;
    }
  }
  check('页面内嵌 themesData 共 29 条', inlineOk);
  check('noscript 静态索引墙 29 条', (indexHtml.match(/twall__item--static/g) || []).length === 29);
}
check('主题索引墙渲染与展开已接线', js.includes('initThemeWall') && js.includes("$('#themeWall')") && js.includes('aria-expanded'));

/* ---------- P1-2 首屏收束与章节主题色 ---------- */
const accentSelectors = ['.section--omnibox', '.section--kernel', '.section--ai', '.section--local', '.section--work', '.section--themes', '.section--proof'];
check(
  '章节主题色 --sec-accent 覆盖 02–08',
  accentSelectors.every((sel) => new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{[^}]*--sec-accent:').test(css))
);
check(
  '当前章配色覆盖 00–08（圆点与导航同色）',
  ['00', '02', '03', '04', '05', '06', '07', '08'].every((n) => css.includes(`body[data-active-section='${n}']`))
);
check('导航激活项与细线圆点使用当前章配色', /\.navpill a\.is-active\s*\{[^}]*var\(--acc-bg/.test(css) && /\.thread__dot\s*\{[^}]*var\(--acc-dot/.test(css));
check('首屏收束 --hero-p 已接线', css.includes('calc(1 + var(--hero-p) * 0.06)') && css.includes('calc(var(--hero-p) * -40px)') && js.includes("'--hero-p'"));
check('reduced-motion / data-motion=off 关闭视差', /@media \(prefers-reduced-motion: reduce\)[\s\S]*--hero-p: 0 !important/.test(css) && css.includes("html[data-motion='off']"));
check('每章末尾「下一章」共 7 处', (indexHtml.match(/class="next(?:\s|")/g) || []).length === 7, String((indexHtml.match(/class="next(?:\s|")/g) || []).length));
check('章节大序号 02–08 共 7 个', (indexHtml.match(/class="sec-no"/g) || []).length === 7);

/* ---------- P1-3 学术研究配图 ---------- */
check(
  '学术研究双机位使用 0.1.195 真机素材',
  indexHtml.includes('assets/shots/v195/v195-library-light.jpg') &&
    indexHtml.includes('assets/shots/v195/v195-paper-light.jpg') &&
    indexHtml.includes('0.1.195 真机 · 文献库 / 论文阅读 · 页边批注')
);
check('特性悬停微交互已接线', css.includes('.feature:hover .feature__no') && css.includes('.feature:hover::before'));

/* ---------- P1-4 数字入场与深色章质感 ---------- */
check('count-up 挂载点 ≥ 9 个', (indexHtml.match(/data-count/g) || []).length >= 9, String((indexHtml.match(/data-count/g) || []).length));
check(
  'count-up 静态终值保留在 HTML',
  indexHtml.includes('>0.9981<') &&
    indexHtml.includes('>27.15<small>ms</small>') &&
    indexHtml.includes('>0.9971<') &&
    indexHtml.includes('>86<small>/86</small>') &&
    indexHtml.includes('>240<small>/240</small>') &&
    indexHtml.includes('>29<small>套</small>') &&
    indexHtml.includes('>5<small>个</small>')
);
check('count-up 900ms 且尊重 reduced-motion', js.includes("'[data-count]'") && js.includes('DUR = 900') && js.includes('if (!els.length || reduceMotion) return;'));
check('04 章反向慢环 60s 已加', indexHtml.includes('ai-orbit--b') && /\.ai-orbit--b\s*\{[^}]*orbit-spin 60s linear infinite reverse/.test(css));
check('HANDS 视差与确认卡高光边已加', css.includes('var(--ai-parallax') && js.includes("'--ai-parallax'") && css.includes('.gate__card::after'));
check('首屏提示 6 秒淡出一次', js.includes('}, 6000)') && js.includes("hint.classList.add('is-off')"));

/* ---------- P1-5 画廊镜头集与灯箱 ---------- */
const galImgs = [...indexHtml.matchAll(/<img\b[^>]*class="gallery__img[^"]*"[^>]*>/g)].map((m) => m[0]);
check('画廊镜头数 ≥ 9', galImgs.length >= 9, String(galImgs.length));
const galBad = galImgs.filter((t) => !/\balt="[^"]+"/.test(t) || !/\bwidth="\d+"/.test(t) || !/\bheight="\d+"/.test(t));
check('画廊图片 alt / width / height 齐全', galBad.length === 0, `${galBad.length} 个缺属性`);
const galSrcs = galImgs.flatMap((t) => [...t.matchAll(/data-(?:src-light|src-dark)="([^"]+)"/g)].map((x) => x[1]));
const missingGal = [...new Set(galSrcs)].filter((src) => !existsSync(join(SITE, src)));
check('画廊图片文件全部存在', galSrcs.length > 0 && missingGal.length === 0, missingGal.join(', '));
check(
  '画廊按五组标注（主页 / AI / 研究 / 主题 / 驾驶）',
  ['主页', 'AI', '研究', '主题', '驾驶'].every((g) => indexHtml.includes(`<span class="gallery__group" aria-hidden="true">${g}</span>`))
);
check('画廊深色模式取 dark 变体', js.includes('data-src-dark') && js.includes('data-alt-dark') && js.includes('MutationObserver'));
check(
  '灯箱交互齐全（90% 视口 / 2× / 翻页 / Esc / 焦点圈闭）',
  css.includes('width: 90vw') &&
    css.includes('.lb__stage.is-zoom .lb__img') &&
    js.includes('MBLightbox') &&
    js.includes("e.key === 'Escape'") &&
    js.includes("e.key === 'ArrowLeft'") &&
    js.includes("e.key === 'ArrowRight'") &&
    js.includes("e.key === 'Tab'") &&
    js.includes('is-lb-open')
);

console.log(`\n[site:check] 结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) {
  console.error('失败项：\n  - ' + failures.join('\n  - '));
  process.exit(1);
}
console.log('[site:check] ALL_GREEN');
