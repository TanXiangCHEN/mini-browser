/**
 * V2b 门禁：页面状态标签 + 自动分组建议契约。
 *
 * 状态标签的价值在「旧数据天然兼容、不写盘迁移、不外发」；
 * 自动分组的价值在「先建议后执行、用户确认才建组、暂不处理抑制 24h」。
 * 任何一条走偏都会变成数据迁移、静默写用户标签组织或反复骚扰，故逐条钉住。
 *
 * 纯静态、零网络、零 Electron。
 */
import { readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');
const app = read('app.js');
const css = read('app.css');

const failures = [];
let total = 0;
function check(name, fn) {
  total += 1;
  try {
    if (fn() === false) throw new Error('断言为 false');
  } catch (err) {
    failures.push(`${name} → ${err.message}`);
  }
}

/** 按函数名截取一段源码（到下一个顶层 function 声明为止） */
function fnBody(name) {
  const at = app.indexOf(`function ${name}(`);
  if (at < 0) throw new Error(`缺少函数 ${name}`);
  const next = app.indexOf('\nfunction ', at + 8);
  return next < 0 ? app.slice(at) : app.slice(at, next);
}

check('app.js：五态常量与中文标签齐备', () => {
  if (!/const PAGE_STATUSES = \['unread', 'reading', 'summarized', 'cited', 'archived'\]/.test(app))
    throw new Error('五态常量不符');
  for (const k of ['unread', 'reading', 'summarized', 'cited', 'archived']) {
    if (!app.includes(k + ':') && !app.includes(`'${k}'`)) throw new Error('缺状态 ' + k);
  }
  return true;
});

check('app.js：读取历史补默认 unread（不写盘迁移）', () => {
  const at = app.indexOf('state.history = Array.isArray(data.history)');
  if (at < 0) throw new Error('未找到历史恢复处');
  const block = app.slice(at, at + 520);
  if (!block.includes('normalizePageStatus(h.status)')) throw new Error('恢复时未补默认状态');
  if (!/status: normalizePageStatus\(h\.status\), \/\/ 旧条目无字段 → unread，不写盘迁移/.test(block))
    throw new Error('缺不写盘迁移注释契约');
  return true;
});

check('app.js：normalizePageStatus 对未知值回落 unread', () => {
  const at = app.indexOf('const normalizePageStatus =');
  const line = app.slice(at, app.indexOf('\n', at));
  if (!line.includes("PAGE_STATUSES.includes(s) ? s : 'unread'")) throw new Error('未知状态未回落 unread');
  return true;
});

check('app.js：recordHistory 新条目标 reading', () => {
  const body = fnBody('recordHistory');
  if (!body.includes("status: 'reading'")) throw new Error('新条目未标 reading');
  return true;
});

check('app.js：markPageStatus 用活动标签 URL 关联、未命中静默跳过', () => {
  const body = fnBody('markPageStatus');
  if (!body.includes('activeTab()')) throw new Error('未用 activeTab 关联');
  if (!body.includes('/^https?:\\/\\//i.test(target)')) throw new Error('未校验 http(s) URL');
  if (!body.includes('if (!entry) return false;')) throw new Error('未命中时未静默跳过');
  if (/push\(|unshift\(/.test(body)) throw new Error('不得新建历史条目');
  return true;
});

check('app.js：四态写入点各自接现成事件', () => {
  if (!/typeof markPageStatus === 'function'/.test(app))
    throw new Error('done 分支缺 typeof 守卫（new Function 沙箱无此函数会抛错）');
  if (!/markPageStatus\('summarized'\)/.test(app)) throw new Error('AI done 未标 summarized');
  if (!/markPageStatus\('cited'\); \/\/ V2b：学术引用登记/.test(app)) throw new Error('引用点击未标 cited');
  const at = app.indexOf("data-status-cycle=\"${escapeHtml(item.url)}\"");
  if (at < 0) throw new Error('历史行缺状态切换按钮（archived 写入路径）');
  const bind = fnBody('renderPanel');
  if (!bind.includes("body.querySelectorAll('[data-status-cycle]')")) throw new Error('状态切换未绑定');
  if (!bind.includes('state.history.find(')) throw new Error('状态切换未关联历史条目');
  if (!bind.includes('saveState()')) throw new Error('状态切换未落盘');
  if (!bind.includes('PAGE_STATUSES.indexOf(')) throw new Error('状态未按五态循环');
  return true;
});

check('app.js：状态字段不进 startPageSig', () => {
  const at = app.indexOf('const startPageSig = JSON.stringify([');
  const block = app.slice(at, at + 620);
  for (const k of ['status', 'PAGE_STATUS', 'groupHint', 'recentWork']) {
    if (block.includes(k)) throw new Error('签名混入 ' + k);
  }
  return true;
});

check('app.js：签名早退也就地刷新分组建议（真机回归点）', () => {
  const at = app.indexOf("if (page.dataset.built === '1' && page.dataset.sig === startPageSig)");
  const block = app.slice(at, at + 460);
  if (!block.includes('renderGroupHint(')) throw new Error('早退分支未刷新分组建议');
  if (!block.includes('bindGroupHint(')) throw new Error('早退分支未重绑建议按钮');
  return true;
});

check('app.js：自动分组是同域名≥5且未分组（纯渲染层统计）', () => {
  const body = fnBody('groupHintCandidates');
  if (!body.includes('t.groupId')) throw new Error('未排除已分组标签');
  if (!body.includes('ids.length >= 5')) throw new Error('阈值不是 5');
  if (!body.includes('hostOf(t.url)')) throw new Error('未用 hostOf 归一域名');
  return true;
});

check('app.js：自动分组须用户确认才真建组', () => {
  const body = fnBody('bindGroupHint');
  const apply = body.slice(body.indexOf("action === 'apply'"));
  if (!apply.includes('createTabGroup(')) throw new Error('apply 分支未建组');
  if (!apply.includes('setTabGroup(')) throw new Error('apply 分支未逐个设组');
  if (!app.includes('data-group-hint="apply"')) throw new Error('UI 缺确认按钮');
  const dismiss = body.slice(body.indexOf("action === 'dismiss'"), body.indexOf("action === 'apply'"));
  if (dismiss.includes('createTabGroup(')) throw new Error('暂不处理不得建组');
  return true;
});

check('app.js：暂不处理抑制 24h 且无新 IPC', () => {
  const body = fnBody('bindGroupHint');
  if (!body.includes('GROUP_HINT_SUPPRESS_MS')) throw new Error('未用抑制时长');
  if (!/24 \* 60 \* 60 \* 1000/.test(app)) throw new Error('抑制时长不是 24h');
  if (!body.includes('localStorage.setItem(GROUP_HINT_KEY')) throw new Error('未写抑制标记');
  if (/omnibox\.(group|tabGroup|automationRun)/.test(body)) throw new Error('分组建议引入了新 IPC');
  return true;
});

check('app.css：状态点与建议条复用现有变量，无独立主题体系', () => {
  if (!css.includes('.rr-status') || !css.includes('.dr-status')) throw new Error('状态点样式缺失');
  if (!css.includes('.lb__group-hint')) throw new Error('建议条样式缺失');
  if (/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/.test(css.slice(css.indexOf('.rr-status'), css.indexOf('.lb__group-hint')))) {
    // 状态点允许 2 个固定色相（绿/棕）作语义区分，但不得铺开成新配色体系
    const seg = css.slice(css.indexOf('.rr-status'), css.indexOf('.lb__group-hint'));
    const hex = seg.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/g) || [];
    if (hex.length > 3) throw new Error('状态点硬编码颜色过多：' + hex.length);
  }
  return true;
});

if (failures.length) {
  console.error(`[page-status] ${total - failures.length}/${total} 通过`);
  for (const f of failures) console.error('  FAIL  ' + f);
  process.exit(1);
}
console.log(`[page-status] ${total}/${total} 通过`);
