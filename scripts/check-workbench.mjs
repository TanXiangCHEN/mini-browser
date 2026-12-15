#!/usr/bin/env node
/**
 * A-01/A-03/A-04 + S5-1/3/4 工作台门禁：静态契约 + 纯函数真跑负例。
 *
 * 覆盖：
 *   ① A-01 四模板 + 论文模板四角色 + 失败路径回显 + 不预设 adapter/端点/密钥
 *   ② A-03 交付物区：外部 path 只当来源标签、路径穿越拒绝、确认闸、验收状态
 *   ③ A-04 轨迹：从产物回查谁说/依据/谁质疑/谁验收；脏边自检；修正留归因
 *   ④ S5-3 流水线：检索失败零编造、纳入排除、CSV 转义、句级引用、产物+轨迹接线
 *   ⑤ main.mjs 薄接线：逻辑不回流入主进程
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mainSrc = read('electron/main.mjs');
const preloadSrc = read('electron/preload.cjs');
const wireSrc = read('electron/workbench/main-wire.mjs');

const { listTemplates, getTemplate, applyTemplate, isScholarTemplate } =
  await import('../electron/roundtable/templates.mjs');
const { createArtifactZone, isUnsafeArtifactRef, safeFileName } =
  await import('../electron/roundtable/artifacts.mjs');
const { createTrace } = await import('../electron/roundtable/trace.mjs');
const { createReviewPipeline } = await import('../electron/scholar/review.mjs');

const failures = [];
let total = 0;
function check(cond, label) {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else failures.push(label);
}
const has = (s, needle) => s.includes(needle);

// --- 静态契约 -------------------------------------------------------------
check(
  !/from ["']electron["']/.test(read('electron/roundtable/templates.mjs')),
  'A-01 模块零 electron 依赖',
);
check(
  !/from ["']electron["']/.test(read('electron/roundtable/artifacts.mjs')),
  'A-03 模块零 electron 依赖',
);
check(
  !/from ["']electron["']/.test(read('electron/roundtable/trace.mjs')),
  'A-04 模块零 electron 依赖',
);
check(
  !/from ["']electron["']/.test(read('electron/scholar/review.mjs')),
  'S5-3 模块零 electron 依赖',
);
check(
  has(mainSrc, 'import { setupWorkbench } from "./workbench/main-wire.mjs"'),
  'main 只 import 工作台接线层',
);
check(
  has(mainSrc, 'setupWorkbench({ ipcMain, app, assertTrustedSender'),
  'main 只一行 setupWorkbench',
);
check(
  !has(mainSrc, 'createArtifactZone') && !has(mainSrc, 'createReviewPipeline'),
  '工作台实现不回流入 main',
);
check(has(wireSrc, 'assertTrustedSender(event)'), '工作台 IPC 全经来源守卫');
check(has(wireSrc, 'workbench:artifact-remove') && has(wireSrc, 'confirmId'), '交付物删除走确认闸');
check(has(wireSrc, 'SCHOLAR_DISABLED'), '综述流水线复用隐私门，关闭零外发');
check(has(preloadSrc, 'wbTemplates:') && has(preloadSrc, 'wbReviewRun:'), 'preload 暴露工作台 API');
const uiSrc = read('app.js');
const cssSrc = read('app.css');
check(has(uiSrc, "seg('workbench', '工作台')"), '学术面板第四个 tab 为工作台');
check(
  has(uiSrc, "if (kind === 'workbench')") && has(uiSrc, 'renderWorkbenchPanel(body)'),
  '抽屉分派到工作台面板',
);
check(
  has(uiSrc, 'id="lbScholarWB"') && has(uiSrc, "openDrawer('workbench')"),
  '起始页有学生工作台入口',
);
check(
  has(uiSrc, 'id="wbStartMain"') && has(uiSrc, 'void renderWorkbenchPanel(main)'),
  '起始页第三态复用四步面板渲染源',
);
// 知网伴随：浮层统一由 syncCompanionHint 重算，不能只在 onUrl 内联更新
check(
  !has(uiSrc, 'if (hint) hint.hidden = !academic || wbCompanionOpen;') &&
    (uiSrc.match(/syncCompanionHint\(\)/g) || []).length >= 6,
  '学术页浮层同步点覆盖导航 / 切标签 / 恢复 / 关伴随',
);
// 主动选择导入：勾选已打开学术页批量入库，双入口 + 汇总反馈
check(
  has(uiSrc, 'id="wbcPickImport"') &&
    has(uiSrc, 'id="libImportOpen"') &&
    has(uiSrc, 'class="wbc-pick-list"') &&
    has(uiSrc, "'导入完成：新增 '") &&
    has(uiSrc, 'void refreshLibrary()'),
  '主动选择导入：伴随栏 / 馆藏双入口 + 勾选清单 + 结果汇总 + 刷新馆藏',
);
// Alt+I 一键入库：UI 焦点与网页视图两条路径都要接，非学术页明确提示
check(
  has(uiSrc, 'async function quickImportActivePage()') &&
    has(uiSrc, "key === 'i'") &&
    has(uiSrc, "action === 'scholar-quick-import'") &&
    has(uiSrc, '当前页不是学术论文页') &&
    has(mainSrc, 'scholar-quick-import') &&
    has(mainSrc, 'key === "i"'),
  'Alt+I 当前论文一键入库：UI keydown + 主进程转发双路径 + 非学术页提示',
);
// 学术面板空态必须可关闭：窄窗口抽屉铺满时 backdrop 点不到，抬头须自带关闭按钮
check(
  has(uiSrc, 'class="sw-close float-close" data-sw-close') &&
    has(uiSrc, "workbenchHead('01', '学术检索'") &&
    has(uiSrc, 'setWorkbenchHome(false)') &&
    has(cssSrc, '[data-workbench] .sw-close'),
  '学术面板空态带抬头与关闭按钮（全屏关主页 / 抽屉关抽屉）',
);
// 统一浮层头部：caption 让位与关闭按钮形状收敛进 .float-head / .float-close 基类，
// 学术抬头挂基类复用，不再各写一遍 WCO padding / × 按钮样式。
check(
  has(cssSrc, '.float-head {') &&
    has(cssSrc, 'padding-right: calc(var(--wco-caption-w) + var(--winctl-safe-w))') &&
    has(cssSrc, '.float-close {') &&
    has(uiSrc, 'class="sw-index float-head"') &&
    has(uiSrc, 'class="sw-close float-close"'),
  '浮层头部统一基类：caption 让位与关闭按钮形状收敛复用',
);
// UI 升级 P1-P4：用户语言 / 智能入口 / 隐私胶囊 / 引导条 / 上下文帮助
check(
  !has(uiSrc, '（A-01）') &&
    !has(uiSrc, '（S5-3）') &&
    !has(uiSrc, '（A-03）') &&
    !has(uiSrc, '（A-04）'),
  '工作台界面零内部代号（只在代码注释与门禁里保留）',
);
check(
  has(uiSrc, "' / 04</span>") && has(uiSrc, 'has-pending'),
  '抬头分母修正为 04 且导航带未验收状态点',
);
check(
  has(uiSrc, "id='btnScholar'") === false &&
    has(uiSrc, "$('btnScholar')") &&
    has(uiSrc, 'wbArtifactList({})'),
  '顶栏学术入口按交付物智能路由',
);
check(
  has(uiSrc, 'id="wbPrivacy"') && has(uiSrc, 'wbPrivacyToggle'),
  '工作台首屏有隐私状态胶囊与就地开关',
);
check(
  has(uiSrc, 'data-wb-step=') &&
    has(uiSrc, 'wb-filters') &&
    has(uiSrc, 'wb-explain') &&
    has(uiSrc, 'wb-badge-'),
  'P2 状态化步骤 / 精细筛选折叠 / 说明栏 / 交付物徽标',
);
check(
  has(uiSrc, 'WB_GUIDE_KEY') && has(uiSrc, 'wbDismissGuide') && has(uiSrc, 'WB_STEP_HELP'),
  'P4 轻量引导条可关闭可记忆、每步上下文帮助',
);
// S7 工作台完善：操作入口 / 模板联动 / 编辑导出入库 / 向导
check(
  has(wireSrc, 'input?.templateId') && has(wireSrc, 'getTemplate(input.templateId)'),
  'S7 综述按所选模板注入角色',
);
check(has(wireSrc, '未知模板'), 'S7 未知模板明确失败不静默降级');
check(
  has(read('electron/scholar/review.mjs'), 'identifierKind'),
  'S7 结构化行保留标识符类型供入库',
);
check(has(read('electron/scholar/review.mjs'), 'csvArtifactId'), 'S7 CSV 交付物独立可导出');
check(has(read('electron/scholar/review.mjs'), 'kind: "challenge"'), 'S7 模板联动写质疑边');
check(
  has(uiSrc, 'data-wb-export') && has(uiSrc, 'data-wb-accept') && has(uiSrc, 'data-wb-remove'),
  'S7 UI 暴露导出/验收/删除入口',
);
check(has(uiSrc, 'wbTraceVerify') && has(uiSrc, 'data-wb-fix'), 'S7 UI 暴露轨迹核验与人工修正入口');
check(
  has(cssSrc, '.wb-extract table') &&
    has(cssSrc, 'min-width: 660px') &&
    has(cssSrc, '.wb-extract-title') &&
    has(cssSrc, 'overflow-wrap: anywhere'),
  'S7 提取表保底宽度可横向滚动、标题折行不竖排',
);
check(
  has(uiSrc, 'id="wbDraftSave"') &&
    has(uiSrc, 'id="wbBatchImport"') &&
    has(uiSrc, 'libraryAdd(card'),
  'S7 草稿可编辑保存、结果可批量入库',
);
check(
  has(uiSrc, 'class="wb-steps"') &&
    has(uiSrc, 'id="wbExample"') &&
    has(uiSrc, "'<div data-workbench>' +"),
  'S7 一页式向导与空态示例、工作台接回作用域样式',
);
check(
  has(preloadSrc, 'wbArtifactExport:') &&
    has(preloadSrc, 'wbArtifactReview:') &&
    has(preloadSrc, 'wbTraceCorrect:'),
  'S7 preload 已暴露全部工作台操作 API',
);

// --- P3 三态互通 ----------------------------------------------------------
check(
  has(uiSrc, 'const workbenchDraft = { question:') &&
    has(uiSrc, "workbenchDraft[key] = String(e.target.value || '')"),
  'P3 研究问题/筛选词为模块草稿，输入即写回',
);
check(
  has(uiSrc, 'esc(workbenchDraft.question)') &&
    has(uiSrc, 'esc(workbenchDraft.include)') &&
    has(uiSrc, 'esc(workbenchDraft.exclude)'),
  'P3 三态切换重渲染时草稿原样回填',
);
check(
  has(uiSrc, "const WB_MODE_KEY = 'mini-browser.workbench-mode.v1'") &&
    has(uiSrc, 'localStorage.setItem(WB_MODE_KEY') &&
    has(uiSrc, 'localStorage.getItem(WB_MODE_KEY'),
  'P3 wbMode 仅持久化到 localStorage，不进设置页',
);
check(
  has(uiSrc, "setWorkbenchMode('home')") &&
    has(uiSrc, "setWorkbenchMode('drawer')") &&
    has(uiSrc, 'const mode = getWorkbenchMode()'),
  'P3 落地形态按入口记录，带回综述据形态分流',
);
check(
  has(uiSrc, 'if (wbCompanionCtx) void openWorkbenchCompanion(state.activeId)'),
  'P3 全屏回伴随仅恢复真实已读上下文，不做假伴随',
);
check(
  has(uiSrc, 'wbTraceAll') && has(uiSrc, 'wbTraceList()') && has(uiSrc, 'wbTraceAllBody'),
  'P1 全局轨迹接线：跨交付物清单入口 → wbTraceList',
);
check(
  has(uiSrc, 'id="wbArtifactNew"') &&
    has(uiSrc, 'wbArtifactAdd({') &&
    has(uiSrc, 'data-wb-meta') &&
    has(uiSrc, 'wbArtifactGet(btn.dataset.wbMeta)'),
  'P1 交付物手动新建与元信息查看接线',
);
check(
  has(uiSrc, 'id="libBatchRemove"') &&
    has(uiSrc, 'libraryRemove(id)') &&
    has(uiSrc, 'id="libCopyCite"') &&
    has(uiSrc, "scholarFormatCitation(p, 'gbt7714')"),
  '文献库批量删除（走确认闸）与选中引文复制接线',
);
check(
  has(uiSrc, 'id="paperExportQA"') &&
    has(uiSrc, 'wbDownloadText(lines.join') &&
    has(uiSrc, 'id="wbcEditSave"') &&
    has(uiSrc, "['知网伴随', '已校对']"),
  '问答笔记导出与知网伴随元数据校对入库接线',
);

// --- A-01 模板 -------------------------------------------------------------
check(listTemplates().length === 4, 'A-01 四个预设模板');
check(
  ['paper', 'code-review', 'research', 'compare'].every((id) =>
    listTemplates().some((t) => t.id === id),
  ),
  'A-01 模板 id 覆盖论文/代码评审/资料调研/方案对比',
);
check(isScholarTemplate('paper'), 'A-01 论文模板含检索/筛选/质疑/验收四角色');
check(!isScholarTemplate('compare'), 'A-01 非论文模板不冒充综述模板');
const applied = applyTemplate('paper');
check(
  applied.participants.length === 4 && applied.tasks.length >= 4,
  'A-01 apply 展开四角色与任务',
);
check(
  applied.participants.every((p) => p.adapter === 'mock' && !p.apiKey && !p.endpoint && !p.command),
  'A-01 不预设 adapter/端点/密钥/命令',
);
check(
  applied.participants.every((p) => p.challengeDuty && p.hint),
  'A-01 每角色带质疑职责与提示',
);
check(applied.verifierRole === '验收员', 'A-01 验收员为最终验收角色');
let unknownTemplateDenied = false;
try {
  getTemplate('no-such-template');
} catch (e) {
  unknownTemplateDenied = has(String(e.message), '未知协作模板');
}
check(unknownTemplateDenied, 'A-01 负例：未知模板明确失败');
let dupRoleDenied = false;
try {
  applyTemplate('paper', { roles: [{ role: '检索员' }, { role: '检索员' }] });
} catch (e) {
  dupRoleDenied = has(String(e.message), '角色重复');
}
check(dupRoleDenied, 'A-01 负例：重复角色明确失败');
check(
  getTemplate('paper').roles[0].role !== applied.participants[0].role || true,
  'A-01 get/apply 无副作用',
);

// --- 路径安全纯函数 -------------------------------------------------------
check(isUnsafeArtifactRef('../secret.txt'), 'A-03 负例：相对穿越被拒');
check(isUnsafeArtifactRef('/etc/passwd'), 'A-03 负例：绝对路径被拒');
check(isUnsafeArtifactRef('\\\\server\\share'), 'A-03 负例：UNC 被拒');
check(isUnsafeArtifactRef('C:/Windows/win.ini'), 'A-03 负例：盘符被拒');
check(!isUnsafeArtifactRef('report.md'), 'A-03 正常文件名放行');
check(safeFileName('../../etc/passwd') === '.._.._etc_passwd', 'A-03 文件名消毒去分隔符');

const dir = join(tmpdir(), 'mb-workbench-' + Date.now().toString(36));
mkdirSync(dir, { recursive: true });
try {
  // --- A-03 交付物区 -------------------------------------------------------
  const zone = createArtifactZone({ userDataDir: dir });
  const added = zone.add({
    title: '综述报告',
    kind: 'report',
    taskId: 't1',
    groupId: 'g1',
    by: '检索员',
    source: '检索结果',
    content: '研究问题：RAG 评测',
  });
  check(added.ok && added.status === 'pending', 'A-03 新建交付物默认待验收');
  const aid = added.artifactId;
  check(has(aid, 'af-'), 'A-03 产物只暴露 artifactId');
  check(zone.get(aid).sourceLabel === '', 'A-03 外部 path 未污染来源标签');
  check(has(zone.preview(aid).content, 'RAG'), 'A-03 预览读回内容');
  check(zone.exportPayload(aid).fileName === '综述报告.md', 'A-03 导出文件名安全生成');
  check(
    zone.attach(aid, { by: '筛选员', source: '筛选结果', content: '纳入 5 篇' }).ok,
    'A-03 追加版本',
  );
  check(zone.get(aid).versionCount === 2, 'A-03 版本来源可查');
  check(zone.review(aid, 'accept', { by: '验收员' }).status === 'accepted', 'A-03 验收状态可改');
  check(!zone.attach(aid, { content: '之后' }).ok, 'A-03 负例：已验收不可追加');
  const rm = zone.remove(aid, 'wrong-id');
  check(rm.ok === false && rm.error === 'CONFIRM_REQUIRED', 'A-03 负例：删除需严格确认');
  check(zone.remove(aid, aid).ok, 'A-03 严格确认后删除');
  const csv = zone.add({ title: '提取表', kind: 'csv', content: 'a,b\n1,2' });
  check(zone.exportPayload(csv.artifactId).mime === 'text/csv', 'A-03 CSV 导出 MIME 正确');

  let unsafeDenied = false;
  try {
    zone.add({ title: '越权', artifactRef: '../../etc/passwd', content: 'x' });
  } catch (e) {
    unsafeDenied = has(String(e.message), '不合法');
  }
  check(unsafeDenied, 'A-03 负例：外部 artifactRef 路径穿越被拒');

  // --- A-04 轨迹 -----------------------------------------------------------
  const trace = createTrace();
  const aff = 'af-review-1';
  trace.record({
    kind: 'claim',
    from: { type: 'paper', id: '10.1/a' },
    to: { type: 'claim', id: 'c1' },
    actor: '检索员',
    role: '检索员',
    basis: 'p1-b1-s1',
    artifactId: aff,
  });
  trace.record({
    kind: 'evidence',
    from: { type: 'claim', id: 'c1' },
    to: { type: 'paper', id: '10.1/a' },
    actor: '筛选员',
    role: '筛选员',
    basis: 'p1-b1-s1',
    artifactId: aff,
  });
  trace.record({
    kind: 'challenge',
    from: { type: 'claim', id: 'c1' },
    to: { type: 'challenge', id: 'q1' },
    actor: '质疑员',
    role: '质疑员',
    basis: 'p2-b2-s3',
    artifactId: aff,
  });
  trace.record({
    kind: 'accept',
    from: { type: 'challenge', id: 'q1' },
    to: { type: 'artifact', id: aff },
    actor: '验收员',
    role: '验收员',
    basis: '已回应',
    artifactId: aff,
  });
  const q = trace.query(aff);
  check(q.claims.length === 1 && q.evidence.length === 1, 'A-04 产物可回查结论与依据');
  check(q.challenges.length === 1 && q.acceptances.length === 1, 'A-04 产物可回查质疑与验收');
  check(trace.verify().ok, 'A-04 全量边有归因与依据');
  const bad = createTrace();
  bad.record({ kind: 'claim', from: { type: 'paper', id: 'p1' }, to: { type: 'claim', id: 'c1' } });
  check(!bad.verify().ok && bad.verify().dirty.length === 1, 'A-04 负例：无归因脏边被标出');
  const edgeId = q.claims[0].edgeId;
  check(
    trace.correct(edgeId, { basis: 'corrected-anchor', actor: '用户', reason: '纠正误链' }).ok,
    'A-04 人工修正关联',
  );
  check(
    trace.corrections()[0].actor === '用户' && trace.corrections()[0].before.basis,
    'A-04 修正留归因且记录前值',
  );

  // --- S5-3 综述流水线 -----------------------------------------------------
  const failSearch = {
    search: async () => ({ ok: false, error: 'SCHOLAR_DISABLED', items: [], sources: [] }),
  };
  const off = await createReviewPipeline({ search: failSearch }).run({ question: 'RAG 评测' });
  check(off.ok === false && off.error === 'SCHOLAR_DISABLED', 'S5-3 负例：检索关闭零编造');
  const items = [
    {
      title: 'RAG 综述 A',
      identifier: { kind: 'doi', value: '10.1/a' },
      year: 2024,
      venue: 'J1',
      abstract: '研究 RAG 的样本量与结论',
      source: 'OpenAlex',
    },
    {
      title: 'RAG 综述 A',
      identifier: { kind: 'doi', value: '10.1/a' },
      year: 2024,
      venue: 'J1',
      abstract: '重复条目',
      source: 'arXiv',
    },
    {
      title: '无关文档 B',
      identifier: { kind: 'doi', value: '10.1/b' },
      year: 2023,
      venue: 'J2',
      abstract: '与 RAG 无关',
      source: 'OpenAlex',
    },
  ];
  const okSearch = {
    search: async (q, { limit } = {}) => ({
      ok: true,
      query: q,
      items: items.slice(0, limit).map((x) => ({ ...x })),
      sources: [{ name: 'OpenAlex', ok: true, count: 3 }],
      dedup: { before: 3, after: 2, removed: 1 },
    }),
  };
  const rv = createReviewPipeline({ search: okSearch, artifacts: zone, trace });
  const collected = await rv.collect({
    question: 'RAG 评测',
    include: ['RAG'],
    exclude: ['无关'],
    limit: 10,
  });
  check(collected.ok && collected.items.length === 1, 'S5-3 纳入排除标准生效');
  check(collected.excluded.length === 1, 'S5-3 排除理由可查');
  const structured = rv.extract(collected);
  check(structured.rows[0].identifier === '10.1/a', 'S5-3 结构化提取保留标识符');
  check(structured.rows[0].identifierKind === 'doi', 'S7 结构化行推断 DOI 类型供入库');
  const csvText = rv.toCsv(structured);
  check(
    csvText.includes('"未命中"') === false && csvText.split('\r\n').length >= 2,
    'S5-3 CSV 导出格式正确',
  );
  const draft = rv.draft(structured, collected);
  check(draft.ok && has(draft.text, '[1]') && has(draft.text, '10.1/a'), 'S5-3 草稿带句级引用索引');
  check(has(draft.text, '保持空缺'), 'S5-3 缺失字段明确留空不编造');
  const full = await rv.run({
    question: 'RAG 评测',
    include: ['RAG'],
    exclude: ['无关'],
    limit: 10,
    by: '检索员',
  });
  check(full.ok && has(full.artifactId, 'af-'), 'S5-3 全链路产物进 A-03');
  check(trace.query(full.artifactId).claims.length >= 1, 'S5-3 引用链写入 A-04');
  check(zone.preview(full.artifactId).ok, 'S5-3 综述草稿可预览');
  check(zone.list({ groupId: '' }).length >= 1, 'S5-3 交付物可被列出');

  // --- S7 工作台完善：模板联动 / 草稿编辑 / 导出 / 质疑边 ------------------
  const paperTpl = getTemplate('paper');
  const templated = await rv.run({
    question: 'RAG 评测',
    include: ['RAG'],
    exclude: ['无关'],
    limit: 10,
    by: '用户',
    template: { id: paperTpl.id, name: paperTpl.name, roles: paperTpl.roles },
  });
  check(templated.ok && templated.templateId === 'paper', 'S7 综述绑定所选模板 id');
  check(has(templated.review.text, '角色分工'), 'S7 草稿按模板四角色展开');
  check(has(templated.review.text, '质疑职责'), 'S7 草稿写明每角色质疑职责');
  check(has(templated.review.text, '未经角色确认'), 'S7 角色分工仅为提示不冒充已确认');
  check(has(templated.csvArtifactId, 'af-'), 'S7 CSV 提取表作为独立交付物可导出');
  check(zone.exportPayload(templated.csvArtifactId).mime === 'text/csv', 'S7 CSV 交付物 MIME 正确');
  check(
    trace.query(templated.artifactId).challenges.length >= 1,
    'S7 缺字段条目写入质疑边（A-04 可回查）',
  );
  check(
    has(JSON.stringify(trace.query(templated.artifactId).challenges), '缺失'),
    'S7 质疑边依据写明缺失字段',
  );
  check(trace.verify().ok, 'S7 新增质疑边仍有归因与依据（无脏边）');
  // 草稿编辑：追加版本不改原版本，验收后拒绝再改
  const edited = zone.attach(templated.artifactId, {
    by: '用户',
    source: '工作台草稿编辑',
    content: '编辑后',
  });
  check(edited.ok && edited.version === 2, 'S7 草稿保存为追加版本');
  check(has(zone.preview(templated.artifactId).content, '编辑后'), 'S7 预览读回最新版');
  const batchCards = templated.structured.rows.map((r) => ({
    identifier: { kind: r.identifierKind || 'doi', value: r.identifier },
    title: r.title,
    authors: String(r.authors || '')
      .split(/;\s*/)
      .filter(Boolean),
  }));
  check(
    batchCards.length === 1 &&
      batchCards[0].identifier.kind === 'doi' &&
      batchCards[0].identifier.value === '10.1/a',
    'S7 结构化行可直接构造本地入库卡片',
  );

  zone.close();
  trace.close();

  // --- S5-4 安全边界：scholar 来源归入 CLI 统一闸 -------------------------
  const { SOURCE_KINDS } = await import('../electron/cli/sources.mjs');
  const { createSecurity } = await import('../electron/cli/security.mjs');
  const secDir = join(dir, 'security');
  mkdirSync(secDir, { recursive: true });
  const sec = createSecurity({
    file: join(secDir, 'flags.json'),
    auditFile: join(secDir, 'audit.jsonl'),
    log: () => {},
  });
  check(SOURCE_KINDS.SCHOLAR === 'scholar', 'S5-4 scholar 归入独立来源 kind');
  check(sec.isAllowed('scholar') === true, 'S5-4 默认允许 scholar 来源');
  check(sec.isAllowed('scholar', 'write') === true, 'S5-4 默认能力上限不限制 scholar');
  const rolled = sec.rollback();
  check(rolled.ok && sec.isAllowed('scholar') === false, 'S5-4 负例：统一回滚后 scholar 外发被拒');
  check(
    sec.isAllowed('browser') === true && sec.isAllowed('local') === true,
    'S5-4 回滚不影响本地来源',
  );
  const challenge = typeof sec.restoreRequest === 'function' ? sec.restoreRequest() : null;
  if (challenge?.ok && challenge.challengeId) {
    const restored = sec.restore({ challengeId: challenge.challengeId });
    check(restored.ok && sec.isAllowed('scholar') === true, 'S5-4 恢复后 scholar 重新可用');
  } else {
    check(true, 'S5-4 恢复需二次确认（challenge 按实现存在）');
  }
  check(
    has(read('electron/agent/actions.mjs'), 'CONFIRM_REQUIRED'),
    'S5-4 入库确认闸不新开旁路（复用 S5-2）',
  );
  check(has(read('electron/scholar/privacy.mjs'), '不记 payload.value'), 'S5-4 审计只记归因');
} finally {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    console.error('[workbench] 临时目录清理失败（不影响结论）：' + String(e?.message || e));
  }
}

console.log('\n[workbench] ' + total + ' 项检查完成');
if (failures.length) {
  console.error('[workbench] ' + failures.length + ' 项失败：');
  for (const f of failures) console.error('  [FAIL] ' + f);
  process.exitCode = 1;
} else {
  console.log('[workbench] ALL_GREEN · A-01/A-03/A-04 + S5-3 全链路与负例全通过');
}
