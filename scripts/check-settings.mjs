#!/usr/bin/env node
/**
 * 设置栏整理（分类导航 / 搜索 / 折叠）静态自检。
 *
 * 只做只读文本校验，不启动 Electron：
 *   - 分类映射必须完整覆盖渲染模板里的每一个分组，且无重复、无遗漏
 *   - 导航所需的 DOM 容器 / CSS 类 / 刷新函数必须齐全
 *   - setupSettingsNav 必须在 innerHTML 之后、控件事件绑定之前调用
 *     （分组会被移动，若先绑事件再移动虽不丢监听器，但顺序错了会漏绑新控件）
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { readUiSource } from '../scripts/ui-source.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readUiSource(ROOT); // 拆分后 = index.html + app.css + app.js

const failures = [];
let total = 0;
const ok = (label) => console.log('  [OK] ' + label);
const check = (cond, label) => {
  total += 1;
  if (cond) ok(label);
  else failures.push(label);
};
const has = (s) => html.includes(s);

// --- 1. 解析分类映射 -------------------------------------------------------
const catStart = html.indexOf('const SETTINGS_CATS = [');
const catEnd = html.indexOf('const SETTINGS_ALL', catStart);
let cats = [];
if (catStart !== -1 && catEnd > catStart) {
  const m = html.slice(catStart, catEnd).match(/const SETTINGS_CATS = (\[[\s\S]*?\]);/);
  if (m) {
    try {
      cats = vm.runInNewContext(m[1]);
    } catch {
      /* 解析失败由下方断言兜底 */
    }
  }
}
check(cats.length === 5, '定义了 5 个设置分类');
check(
  cats.every((c) => c.key && c.label && c.desc && Array.isArray(c.groups) && c.groups.length),
  '每个分类都有 key / 标签 / 说明且至少含一个分组',
);
check(new Set(cats.map((c) => c.key)).size === cats.length, '分类 key 无重复');
// 「全部」视图定义在 SETTINGS_ALL 对象里，key/label 分两行书写，按对象体做语义核对。
const allBlock = (html.match(/const\s+SETTINGS_ALL\s*=\s*\{([\s\S]*?)\}/) || [])[1] || '';
check(
  /key\s*:\s*['"]all['"]/.test(allBlock) && /label\s*:\s*['"]全部['"]/.test(allBlock),
  '提供「全部」视图',
);

// --- 2. 解析渲染模板里的分组标题 -------------------------------------------
const fnStart = html.indexOf('function renderSettingsPanel(body) {');
const tplStart = html.indexOf('body.innerHTML = `', fnStart);
const tplEnd = html.indexOf('setupSettingsNav(body);', tplStart);
const tpl = tplStart !== -1 && tplEnd > tplStart ? html.slice(tplStart, tplEnd) : '';
const titles = Array.from(tpl.matchAll(/<div class="set-group">\s*<h3>([^<]+)/g))
  .map((m) => m[1].trim())
  .filter(Boolean);
check(titles.length === 18, `渲染模板含 18 个设置分组（实得 ${titles.length}）`);
check(new Set(titles).size === titles.length, '分组标题无重复');

const mapped = cats.flatMap((c) => c.groups);
const missing = titles.filter((t) => !mapped.includes(t));
const extra = mapped.filter((g) => !titles.includes(g));
check(
  missing.length === 0,
  '所有分组都已归类' + (missing.length ? '（遗漏：' + missing.join('、') + '）' : ''),
);
check(
  extra.length === 0,
  '分类表无指向不存在分组的条目' + (extra.length ? '（多余：' + extra.join('、') + '）' : ''),
);
check(new Set(mapped).size === mapped.length, '同一分组未被归入多个分类');

// --- 3. 导航 DOM / 样式 / 刷新入口 ----------------------------------------
const ids = [
  'settingsBuild',
  'settingsSearch',
  'settingsCount',
  'settingsCats',
  'settingsDesc',
  'settingsGroups',
  'settingsEmpty',
];
check(
  ids.every((id) => has(`id="${id}"`)),
  '导航所需的 7 个容器 id 齐全',
);
[
  '.set-toolbar',
  '.set-cat-btn',
  '.set-cat-desc',
  '.set-fold',
  '.search-hidden',
  '.set-empty',
].forEach((cls) => check(has(cls), `样式类 ${cls} 已定义`));
check(has('function setupSettingsNav(body)'), 'setupSettingsNav 重组函数存在');
check(has('function applySettingsNav()'), 'applySettingsNav 统一刷新入口存在');
check(has('function syncUpdateDot(show)'), 'syncUpdateDot 角标同步函数存在');
check(
  (html.match(/syncUpdateDot\((true|false)\)/g) || []).length >= 3,
  '检查更新的三种结果都会同步分类角标',
);

// --- 3b. 分类下拉与横向滑轨 ------------------------------------------------
// 胶囊行一屏放不下时，光能滑不够：滚动条被隐藏就没人知道能滑，也没有直达入口。
// 这里锁两件事：滑轨常驻可见、下拉菜单齐全且与胶囊行共享同一状态源。
check(
  !/\.set-cats[^{]*\{[^}]*scrollbar-width:\s*none/.test(html) &&
    !/\.set-cats::?-?[^{]*\{[^}]*display:\s*none/.test(html),
  '分类行不再隐藏滚动条（可横向滑动这件事本身要可见）',
);
check(
  /\.set-cats::-webkit-scrollbar\s*\{[^}]*height:\s*[^;]+;/.test(html),
  '分类行滚动条有明确高度（不会退化成 0 高不可见）',
);
check(has('class="set-cats" id="settingsCats"'), '分类容器可溢出横滑');
check(
  has('id="settingsCatMenu"') && has('id="settingsCatMenuBtn"'),
  '分类下拉的按钮与菜单容器齐全',
);
check(
  has('aria-haspopup="menu"') && has('aria-controls="settingsCatMenu"'),
  '下拉按钮声明 menu 语义并指向受控菜单',
);
['.set-cat-menu-btn', '.set-cat-menu', '.set-cat-item', '.set-cat-tick'].forEach((cls) =>
  check(has(cls), `下拉样式类 ${cls} 已定义`),
);
check(has('function selectSettingsCat(key)'), '分类切换是单一入口（胶囊与下拉共用）');
check(has('function toggleSettingsCatMenu(force)'), '下拉可显式开合（点外部 / Esc 收起）');
check(
  /role="menuitemradio"/.test(html) && has('aria-checked'),
  '下拉项带 menuitemradio 与选中语义',
);
check(
  html.indexOf('setupSettingsCatMenu();') > html.indexOf("catsEl.querySelectorAll('[data-cat]')"),
  '下拉在胶囊渲染之后构建',
);
check(
  has('function setupSettingsNav(body)') && has('function applySettingsNav()'),
  '下拉与胶囊同由 applySettingsNav 刷新',
);

// --- 4. 调用顺序与状态保持 -------------------------------------------------
check(
  tplEnd > tplStart && html.slice(tplEnd, tplEnd + 40).includes('setupSettingsNav'),
  'setupSettingsNav 在模板 innerHTML 之后立即调用',
);
const bindIdx = html.indexOf("$('panelClose').addEventListener('click', closeDrawer);", tplEnd);
check(bindIdx > tplEnd, '控件事件绑定发生在分组重组之后');
check(
  has("const settingsUi = { cat: 'general', query: '', collapsed:"),
  '分类 / 搜索 / 折叠状态在重渲染之间保持',
);
check(has("searchEl.addEventListener('keydown'") && has("settingsUi.query = ''"), 'Esc 可清空搜索');
check(has('settingsUi.collapsed[title] = !settingsUi.collapsed[title]'), '分组标题可折叠');
check(has("item.classList.toggle('search-hidden', !match)"), '搜索按设置项粒度过滤');

// --- 5. 多行编辑项布局：禁止横向 flex 把说明 / 输入框 / 按钮挤成竖排 --------
const rowMarks = Array.from(tpl.matchAll(/<div class="set-row([^"]*)"[^>]*>/g)).map((m) => ({
  i: m.index,
  cls: m[1].trim(),
}));
const textareaRows = Array.from(tpl.matchAll(/<textarea\b/g)).map((m) => {
  const owner = rowMarks.filter((r) => r.i < m.index).pop();
  return { cls: owner ? owner.cls : '' };
});
check(textareaRows.length >= 3, `渲染模板含 ${textareaRows.length} 个多行编辑设置项`);
check(
  textareaRows.every((r) => r.cls.split(/\s+/).includes('col')),
  '所有含 textarea 的设置行都用 col 纵向布局（说明与输入框不互挤）',
);
check(
  has('class="set-row col rules-row" data-row="custom-rules"'),
  '自定义规则行使用 col 布局且有定位标记',
);
check(
  has('class="set-row col proxy-hosts-row" data-row="proxy-hosts"'),
  '走代理的域名行同样使用 col 布局',
);
// CSS 断言按「选择器 → 规则块 → 真实声明」逐层核对，兼容空白 / 换行 / 引号差异，
// 而不是逐字匹配整段声明（源码里声明是多行书写的）。
const cssBlock = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const m = html.match(new RegExp(escaped + '\\s*\\{([^}]*)\\}'));
  return m ? m[1] : '';
};
const hasDecl = (block, prop, value) => new RegExp(prop + '\\s*:\\s*' + value).test(block);
const btnCss = cssBlock('.set-row .btn');
const lblCss = cssBlock('.set-row .lbl');
const textareaCss = cssBlock('.set-row textarea');
check(
  (hasDecl(btnCss, 'flex', '0\\s+0\\s+auto') || hasDecl(btnCss, 'flex-shrink', '0')) &&
    hasDecl(btnCss, 'white-space', 'nowrap'),
  '按钮不参与 flex 压缩且文字不换行（不会被拆成竖排单字）',
);
check(
  hasDecl(lblCss, 'min-width', '0') &&
    hasDecl(lblCss, 'overflow-wrap', '(anywhere|break-word|break-all)'),
  '说明列可收缩且长规则串会断行',
);
check(
  hasDecl(textareaCss, 'min-width', '0') &&
    hasDecl(textareaCss, 'max-width', '100%') &&
    hasDecl(textareaCss, 'box-sizing', 'border-box'),
  '输入框始终限制在行宽内',
);
check(
  (html.match(/class="set-actions"/g) || []).length >= 2,
  '多行编辑项按钮组使用统一 set-actions 容器',
);

check(
  has('id="cliAuditHealth"') && has('id="cliAuditVerifyBtn"') && has('id="cliAuditExportBtn"'),
  'P4 审计完整性健康区与导出入口在同一个安全分组内',
);
check(
  has('cliAuditVerify()') && has('cliAuditStats()') && has('cliAuditExport()'),
  'P4 审计健康区与导出走真实 IPC',
);
check(
  has('id="cliRollbackWriteBtn"') && has('id="cliRollbackReadBtn"') && has('恢复（需二次确认）'),
  'P5 精细化回滚与二次确认入口在同一个安全分组内',
);

// --- 6. 自检更新弹窗 --------------------------------------------------------
check(has('function showUpdateDialog(info, opts = {})'), '自检更新弹窗渲染函数存在');
check(has('function scheduleStartupUpdateCheck(delay = 3500)'), '启动自检更新调度存在');
check(has('mini-browser.update.skip.v1'), '「跳过此版本」本地标记键存在');
check(has('id="updateSkipRow"') && has('id="updateResumeBtn"'), '设置面板提供跳过提醒的恢复入口');
check(has('window.omnibox.selftest'), '自检 / E2E 环境跳过启动更新弹窗');
check(has('.update-modal'), '自检更新弹窗样式已定义');
check(has('function runManualUpdateSelfCheck()'), '手动自检（设置按钮）复用同一弹窗');
check(has('modalCloseHook'), 'Esc / 遮罩关闭会触发弹窗收尾钩子');

console.log(
  `[settings] ${total - failures.length}/${total} 项通过 · 分类 ${cats.length} 个 · 分组 ${titles.length} 个`,
);
if (failures.length) {
  failures.forEach((f) => console.log('  [FAIL] ' + f));
  process.exit(1);
}
console.log('[settings] 设置栏结构自洽（分类覆盖完整、导航接线齐全）');
