#!/usr/bin/env node
/**
 * 宣传页构建脚本（纯静态，无运行时依赖）。
 *
 * 做四件事：
 *  1. 用 esbuild 从 src/queryParser.ts 打一份站用意图内核（IIFE → window.MiniQuery）
 *  2. 把根目录 liquid-start.js 原样同步到站点（单一上游，check-site 校验哈希）
 *  3. 把当前版本的安装包以硬链接放进 site/downloads/，并生成 evidence.js
 *  4. 输出体积与哈希摘要
 *
 * 运行：npm run site:build
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SITE = join(ROOT, 'site');
const JS_DIR = join(SITE, 'assets', 'js');
const DOWNLOAD_DIR = join(SITE, 'downloads');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const rel = (p) => relative(ROOT, p).replace(/\\/g, '/');
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/* 读取 PNG / JPEG 实际像素尺寸，写进 width / height 避免布局抖动 */
function imageSize(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) break;
      const m = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xc3) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  throw new Error('无法解析图片尺寸');
}

/* 用标记包裹的区域做整段替换；标记缺失时明确报错 */
function replaceRegion(html, startMarker, endMarker, inner) {
  const a = html.indexOf(startMarker);
  const b = html.indexOf(endMarker);
  if (a < 0 || b < 0 || b < a) throw new Error(`index.html 缺少标记 ${startMarker} / ${endMarker}`);
  return html.slice(0, a + startMarker.length) + inner + html.slice(b);
}

mkdirSync(JS_DIR, { recursive: true });
mkdirSync(DOWNLOAD_DIR, { recursive: true });

/* ---------- 1. 站用意图内核 ---------- */
const engineOut = join(JS_DIR, 'omnibox-engine.js');
await build({
  entryPoints: [join(ROOT, 'src', 'queryParser.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'MiniQuery',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  outfile: engineOut,
  logLevel: 'warning',
});
const engineSize = statSync(engineOut).size;
const engineHash = sha256(readFileSync(engineOut));

/* ---------- 2. 同步主页墨迹条带（单一上游） ---------- */
const liquidSrc = join(ROOT, 'liquid-start.js');
const liquidDst = join(JS_DIR, 'liquid-start.js');
copyFileSync(liquidSrc, liquidDst);
const liquidHash = sha256(readFileSync(liquidDst));

/* ---------- 3. 版本 / 安装包 / evidence.js ---------- */
const meta = JSON.parse(readFileSync(join(ROOT, 'electron', 'version-meta.json'), 'utf8'));
const version = String(meta.version || '').trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version-meta.json 版本号异常: ${version}`);

const releaseDir = join(ROOT, 'release');
const candidates = existsSync(releaseDir)
  ? readdirSync(releaseDir)
      .filter((n) => n.startsWith(`MiniBrowser-${version}-`) && n.endsWith('-nsis.exe'))
      .sort()
  : [];
if (candidates.length === 0) {
  throw new Error(`release/ 下找不到 ${version} 的 NSIS 安装包，请先 npm run build`);
}
const exeName = candidates[candidates.length - 1];
const exeSrc = join(releaseDir, exeName);
const exeBytes = readFileSync(exeSrc);
const exeHash = sha256(exeBytes);
const exeSize = exeBytes.length;

for (const name of readdirSync(DOWNLOAD_DIR)) {
  if (/^MiniBrowser-.*\.exe$/i.test(name) && name !== exeName) {
    try {
      unlinkSync(join(DOWNLOAD_DIR, name));
    } catch (_) {
      /* 旧硬链接被占用时忽略，不影响本次构建 */
    }
  }
}
const exeDst = join(DOWNLOAD_DIR, exeName);
if (existsSync(exeDst)) {
  try {
    unlinkSync(exeDst);
  } catch (_) {
    /* 已存在且被占用：只要大小一致就继续 */
  }
}
if (!existsSync(exeDst)) {
  try {
    linkSync(exeSrc, exeDst);
  } catch (_) {
    copyFileSync(exeSrc, exeDst);
  }
}

const evidence = {
  version,
  builtAt: meta.builtAt || '',
  installer: {
    file: exeName,
    href: `downloads/${exeName}`,
    size: exeSize,
    sizeText: `${(exeSize / 1024 / 1024).toFixed(1)} MB`,
    sha256: exeHash,
    signed: false,
  },
  engine: { file: 'assets/js/omnibox-engine.js', bytes: engineSize, sha256: engineHash },
  liquid: { file: 'assets/js/liquid-start.js', bytes: statSync(liquidDst).size, sha256: liquidHash },
  generatedAt: new Date().toISOString(),
};
writeFileSync(
  join(JS_DIR, 'evidence.js'),
  '/* 由 scripts/build-site.mjs 生成，请勿手改 */\nwindow.MB_EVIDENCE = ' +
    JSON.stringify(evidence, null, 2) +
    ';\n'
);

/* ---------- 4. 29 套主题索引数据（从主题目录解析，页面只渲染） ---------- */
const THEMES_SRC = join(ROOT, 'MiniBrowser-29Themes-0.1.180', 'MiniBrowser-29Themes-DeAI-UI10-0.1.180', '29套主题目录.md');
if (!existsSync(THEMES_SRC)) {
  throw new Error(`找不到 29 套主题目录：${rel(THEMES_SRC)}（P1-1 主题索引墙数据源）`);
}
const THEME_GROUPS = [
  { key: 'origin', label: '原版', en: 'ORIGIN', expect: 5, heading: /原有\s*5\s*套/ },
  { key: 'design', label: '设计风格', en: 'DESIGN', expect: 8, heading: /原有\s*8\s*套/ },
  { key: 'art', label: '艺术', en: 'ART', expect: 6, heading: /原有\s*6\s*套/ },
  { key: 'ui', label: 'UI 设计语言', en: 'UI LANGUAGE', expect: 10, heading: /新增\s*10\s*套/ },
];
const parsedThemes = {};
let curGroup = null;
for (const line of readFileSync(THEMES_SRC, 'utf8').split(/\r?\n/)) {
  if (/^##\s+/.test(line)) {
    const hit = THEME_GROUPS.find((g) => g.heading.test(line));
    curGroup = hit ? hit.key : null;
    if (curGroup) parsedThemes[curGroup] = [];
    continue;
  }
  if (!curGroup) continue;
  const m = line.match(/^\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*$/);
  if (m) parsedThemes[curGroup].push({ key: m[1].trim(), name: m[2].trim(), tagline: m[3].trim() });
}

function findThemeShot(key) {
  const dir = join(SITE, 'assets', 'shots', 'v195');
  const out = {};
  for (const mode of ['light', 'dark']) {
    for (const ext of ['jpg', 'png']) {
      const f = `v195-theme-${key}-${mode}.${ext}`;
      if (existsSync(join(dir, f))) {
        out[mode] = `assets/shots/v195/${f}`;
        break;
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

const seenThemeKeys = new Set();
let themeNo = 0;
const themeGroups = THEME_GROUPS.map((g) => {
  const rows = parsedThemes[g.key] || [];
  if (rows.length !== g.expect) {
    throw new Error(`29 套主题目录解析异常：${g.label} 期望 ${g.expect} 条，实际 ${rows.length} 条`);
  }
  return {
    key: g.key,
    label: g.label,
    items: rows.map((r) => {
      if (seenThemeKeys.has(r.key)) throw new Error(`主题 key 重复：${r.key}`);
      seenThemeKeys.add(r.key);
      themeNo += 1;
      return { no: themeNo, key: r.key, name: r.name, tagline: r.tagline, shots: findThemeShot(r.key) };
    }),
  };
});
const themeData = {
  generatedAt: new Date().toISOString(),
  source: rel(THEMES_SRC),
  total: themeNo,
  groups: themeGroups,
};
const themesJsonPath = join(SITE, 'assets', 'data', 'themes.json');
mkdirSync(dirname(themesJsonPath), { recursive: true });
writeFileSync(themesJsonPath, JSON.stringify(themeData, null, 2) + '\n');

const themesListHtml =
  '\n' +
  themeGroups
    .map(
      (g) =>
        `              <div class="twall__group">\n` +
        `                <h3 class="twall__gt"><span>${esc(g.label)}</span><small>${g.items.length} 套</small></h3>\n` +
        `                <ol class="twall__list">\n` +
        g.items
          .map(
            (it) =>
              `                  <li class="twall__item twall__item--static"><span class="twall__no">${String(it.no).padStart(2, '0')}</span><span class="twall__name">${esc(it.name)}</span><code class="twall__key">${esc(it.key)}</code><span class="twall__tag">${esc(it.tagline)}</span></li>`
          )
          .join('\n') +
        `\n                </ol>\n              </div>`
    )
    .join('\n') +
  '\n            ';

/* ---------- 5. 画廊镜头集（只收实际存在的 0.1.195 真机图，按实际张数生成） ---------- */
const GALLERY_GROUPS = [
  { key: 'home', label: '主页' },
  { key: 'ai', label: 'AI' },
  { key: 'research', label: '研究' },
  { key: 'theme', label: '主题' },
  { key: 'drive', label: '驾驶' },
];
const GALLERY_DEF = [
  {
    key: 'home',
    group: 'home',
    title: '主页',
    sub: '纸面、彩带与编辑式版面',
    light: {
      src: 'assets/shots/home-light.jpg',
      alt: 'Mini Browser 0.1.195 主页浅色主题截图：纸面底色、彩色墨迹条带与 Everything you need, answered. 大标题',
    },
    dark: {
      src: 'assets/shots/home-dark.jpg',
      alt: 'Mini Browser 0.1.195 主页深色主题截图：暗底上的彩带与浅色大标题',
    },
  },
  {
    key: 'localsearch',
    group: 'home',
    title: '本地搜索',
    sub: '输入即出书签 / 历史 / 对话 / 文献分层结果',
    light: {
      src: 'assets/shots/v195/v195-localsearch-light.jpg',
      alt: 'Mini Browser 0.1.195 真机截图：浏览模式首页输入「检索」后的本地结果列表，含书签、历史、对话与文献条目',
    },
    dark: {
      src: 'assets/shots/v195/v195-localsearch-dark.jpg',
      alt: 'Mini Browser 0.1.195 真机截图（深色）：浏览模式首页的本地搜索结果列表',
    },
  },
  {
    key: 'browse',
    group: 'home',
    title: '真实网页浏览',
    sub: '标签、地址栏与网页内容',
    light: {
      src: 'assets/shots/real-browse.png',
      alt: 'Mini Browser 0.1.195 浏览真实网页的截图：深色标签栏、地址栏与网页内容',
    },
  },
  {
    key: 'ai',
    group: 'ai',
    title: 'AI 模式',
    sub: '曜环、全屏对话与工作模式',
    light: {
      src: 'assets/shots/ai-start.jpg',
      alt: 'Mini Browser 0.1.195 AI 模式起始页截图：橙色曜环与全屏 AI 输入区',
    },
  },
  {
    key: 'workspace',
    group: 'ai',
    title: '工作区聚合',
    sub: '标签组 / 资料 / 笔记 / 任务 / 输出 五桶只读汇总',
    light: {
      src: 'assets/shots/v195/v195-workspace-light.jpg',
      alt: 'Mini Browser 0.1.195 真机截图：工作区只读汇总，含标签组、资料、笔记、任务与输出五桶',
    },
    dark: {
      src: 'assets/shots/v195/v195-workspace-dark.jpg',
      alt: 'Mini Browser 0.1.195 真机截图（深色）：工作区只读汇总五桶',
    },
  },
  {
    key: 'library',
    group: 'research',
    title: '文献库',
    sub: '馆藏卡片、标签与 BibTeX / CSL-JSON 导出',
    light: {
      src: 'assets/shots/v195/v195-library-light.jpg',
      alt: 'Mini Browser 0.1.195 真机截图：本地文献库抽屉，6 篇馆藏文献卡片、标签与 BibTeX / CSL-JSON 导出按钮',
    },
  },
  {
    key: 'paper',
    group: 'research',
    title: '论文阅读 · 页边批注',
    sub: '锚点问答卡片：引用已核验 3/3 与未标注原文锚点',
    light: {
      src: 'assets/shots/v195/v195-paper-light.jpg',
      alt: 'Mini Browser 0.1.195 真机截图：论文阅读页的锚点问答卡片，分别显示「引用已核验 3/3」与「未标注原文锚点」',
    },
  },
  {
    key: 'themes',
    group: 'theme',
    title: '配色主题面板',
    sub: '29 个按钮两列排布，按键位置恒定',
    light: {
      src: 'assets/shots/v195/v195-themes-light.jpg',
      alt: 'Mini Browser 0.1.195 真机截图：设置里的配色主题面板，29 个主题按钮两列排布',
    },
    dark: {
      src: 'assets/shots/v195/v195-themes-dark.jpg',
      alt: 'Mini Browser 0.1.195 真机截图（深色）：设置里的配色主题面板，29 个主题按钮两列排布',
    },
  },
  {
    key: 'confirm',
    group: 'drive',
    title: '驾驶模式 · 确认卡',
    sub: '外部 AI 经本机回环桥发来的网页操作，停在确认卡等你决定',
    light: {
      src: 'assets/shots/v195/v195-confirm-light.jpg',
      alt: 'Mini Browser 0.1.195 真机截图：AI 侧栏里的网页操作确认卡，显示高风险提示与「确认执行 / 拒绝」按钮',
    },
    dark: {
      src: 'assets/shots/v195/v195-confirm-dark.jpg',
      alt: 'Mini Browser 0.1.195 真机截图（深色）：AI 侧栏里的网页操作确认卡',
    },
  },
];

function resolveShot(def) {
  if (!def || !def.src) return null;
  const p = join(SITE, def.src);
  if (!existsSync(p)) return null;
  const dim = imageSize(readFileSync(p));
  return { src: def.src, alt: def.alt, w: dim.w, h: dim.h };
}

const galleryLenses = [];
for (const def of GALLERY_DEF) {
  const light = resolveShot(def.light);
  if (!light) continue;
  galleryLenses.push({
    key: def.key,
    group: def.group,
    title: def.title,
    sub: def.sub,
    light,
    dark: resolveShot(def.dark),
  });
}
const galleryTabs = [];
const galleryImgs = [];
let galNo = 0;
for (const g of GALLERY_GROUPS) {
  const lenses = galleryLenses.filter((l) => l.group === g.key);
  if (!lenses.length) continue;
  galleryTabs.push(`              <span class="gallery__group" aria-hidden="true">${esc(g.label)}</span>`);
  for (const l of lenses) {
    const first = galNo === 0;
    const tabId = 'galTab' + l.key.charAt(0).toUpperCase() + l.key.slice(1);
    galNo += 1;
    galleryTabs.push(
      `              <button class="gallery__tab${first ? ' is-on' : ''}" id="${tabId}" type="button" role="tab" aria-selected="${first}" aria-controls="galleryStage" data-shot="${l.key}"${first ? '' : ' tabindex="-1"'}>
                <span class="gallery__no">${String(galNo).padStart(2, '0')}</span>
                <span class="gallery__meta"><b>${esc(l.title)}</b><i>${esc(l.sub)}</i></span>
              </button>`
    );
    const darkAttrs = l.dark
      ? `\n                  data-src-dark="${l.dark.src}"\n                  data-alt-dark="${esc(l.dark.alt)}"`
      : '';
    galleryImgs.push(`                <img
                  class="gallery__img${first ? ' is-on' : ''}"
                  data-shot-img="${l.key}"
                  data-src-light="${l.light.src}"
                  data-alt-light="${esc(l.light.alt)}"${darkAttrs}
                  src="${l.light.src}"
                  alt="${esc(l.light.alt)}"
                  width="${l.light.w}"
                  height="${l.light.h}"${first ? '' : '\n                  loading="lazy"'}
                />`);
  }
}
const galleryTabsHtml = '\n' + galleryTabs.join('\n') + '\n            ';
const galleryImgsHtml = '\n' + galleryImgs.join('\n') + '\n              ';

/* ---------- 6. 分享图、JSON-LD、主题数据与画廊写入 index.html ---------- */
const ogPath = join(SITE, 'assets', 'og.jpg');
const ogExists = existsSync(ogPath);
if (!ogExists) {
  console.warn('[site] 警告：缺少 site/assets/og.jpg（1200×630 分享卡片图）');
}

const indexHtmlPath = join(SITE, 'index.html');
let html = existsSync(indexHtmlPath) ? readFileSync(indexHtmlPath, 'utf8') : null;
let ldSynced = false;
let themesSynced = false;
let gallerySynced = false;

if (html) {
  /* 6.1 JSON-LD：版本 / 体积 / 下载地址 / 哈希全部取自 evidence */
  const ldRe = /(<script type="application\/ld\+json" id="ldJson">)([\s\S]*?)(<\/script>)/;
  const ldM = html.match(ldRe);
  if (ldM) {
    let ld = {};
    try {
      ld = JSON.parse(ldM[2]);
    } catch (_) {
      ld = {};
    }
    ld['@context'] = 'https://schema.org';
    ld['@type'] = 'SoftwareApplication';
    ld.name = ld.name || 'Mini Browser';
    ld.operatingSystem = ld.operatingSystem || 'Windows x64';
    ld.applicationCategory = ld.applicationCategory || 'BrowserApplication';
    ld.softwareVersion = version;
    ld.fileSize = evidence.installer.sizeText;
    ld.downloadUrl = evidence.installer.href;
    ld.sha256 = evidence.installer.sha256;
    if (!ld.offers) ld.offers = { '@type': 'Offer', price: '0', priceCurrency: 'CNY' };
    ld.description =
      ld.description ||
      '本地优先的智能桌面浏览器：地址栏自己写内核，AI 动手前先问你，不登录也是完整版。';
    const block = ldM[1] + '\n      ' + JSON.stringify(ld, null, 2).replace(/\n/g, '\n      ') + '\n    ' + ldM[3];
    const next = html.slice(0, ldM.index) + block + html.slice(ldM.index + ldM[0].length);
    if (next !== html) {
      html = next;
      ldSynced = true;
    }
  }

  /* 6.2 主题数据（页面渲染用）+ noscript 静态列表 */
  let before = html;
  const themesDataRe = /(<script type="application\/json" id="themesData">)([\s\S]*?)(<\/script>)/;
  if (themesDataRe.test(html)) {
    html = html.replace(themesDataRe, (_m, a, _b, c) => {
      const payload = JSON.stringify({ total: themeData.total, groups: themeData.groups }, null, 2).replace(/\n/g, '\n            ');
      return `${a}\n            ${payload}\n          ${c}`;
    });
  }
  if (html.includes('<!-- themes-list:start -->') && html.includes('<!-- themes-list:end -->')) {
    html = replaceRegion(html, '<!-- themes-list:start -->', '<!-- themes-list:end -->', themesListHtml);
  }
  if (html !== before) themesSynced = true;

  /* 6.3 画廊镜头集 */
  before = html;
  if (html.includes('<!-- gallery-tabs:start -->') && html.includes('<!-- gallery-tabs:end -->')) {
    html = replaceRegion(html, '<!-- gallery-tabs:start -->', '<!-- gallery-tabs:end -->', galleryTabsHtml);
  }
  if (html.includes('<!-- gallery-imgs:start -->') && html.includes('<!-- gallery-imgs:end -->')) {
    html = replaceRegion(html, '<!-- gallery-imgs:start -->', '<!-- gallery-imgs:end -->', galleryImgsHtml);
  }
  if (html !== before) gallerySynced = true;

  const orig = readFileSync(indexHtmlPath, 'utf8');
  if (html !== orig) writeFileSync(indexHtmlPath, html);
}

console.log('[site] 版本        ' + version);
console.log('[site] 意图内核    ' + kb(engineSize) + '  sha256 ' + engineHash.slice(0, 12));
console.log('[site] 墨迹条带    ' + kb(statSync(liquidDst).size) + '  sha256 ' + liquidHash.slice(0, 12));
console.log('[site] 安装包      ' + exeName + '  ' + evidence.installer.sizeText);
console.log('[site] 安装包哈希  ' + exeHash);
console.log('[site] 主题索引    ' + themeNo + ' 条 / ' + themeGroups.map((g) => g.items.length).join('+') + '  → ' + rel(themesJsonPath));
console.log('[site] 画廊镜头    ' + galleryLenses.length + ' 个（明暗变体 ' + galleryLenses.filter((l) => l.dark).length + ' 组）');
console.log('[site] 分享图      ' + (ogExists ? kb(statSync(ogPath).size) : '缺失'));
console.log('[site] JSON-LD     ' + (ldSynced ? '已按 evidence 更新' : '已是最新'));
console.log('[site] 主题数据    ' + (themesSynced ? '已注入 index.html' : '已是最新'));
console.log('[site] 画廊镜头集  ' + (gallerySynced ? '已注入 index.html' : '已是最新'));
console.log('[site] 已写入      ' + rel(join(JS_DIR, 'evidence.js')));
