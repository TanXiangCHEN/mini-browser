#!/usr/bin/env node
/**
 * 把分散在各处的自检合成一条命令：npm run verify:all
 *
 * 设计取舍：不引入测试框架，直接按固定顺序 spawn `npm run <name>`，
 * 成功只打一行，失败打印该脚本最后 40 行输出，避免刷屏又不丢诊断信息。
 * 全绿不代表可以发版：`--gate` 之外的部署动作仍需用户明确确认。
 *
 *   npm run verify:all           全套（含 Electron 端到端自检）
 *   npm run verify:all -- --fast 跳过耗时的 verify:kernel / app:check
 *   node scripts/verify-all.mjs --only privacy:test
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from './release-lib.mjs';

const argv = process.argv.slice(2);
const FAST = argv.includes('--fast');
const onlyIdx = argv.indexOf('--only');
const ONLY = onlyIdx >= 0 ? argv[onlyIdx + 1] : null;

/** 顺序即依赖顺序：纯函数自检 → 配置/静态 → 真实 Electron */
const STEPS = [
  { name: 'security:check', label: '安全底座门禁', slow: false },
  { name: 'typecheck', label: 'TypeScript 类型', slow: false },
  { name: 'test', label: '单元 / 召回测试', slow: false },
  // 硬例留出集：地址栏评测已全 1.0，无法回答「换模型亏多少」；这条用绝对红线兜住
  { name: 'eval:hard:gate', label: '难例留出集未劣化', slow: true },
  // 第二留出集：样本更大、语种更均衡，守分语种的绝对红线（尤其 ko / ru / fr）。
  // 口径：hard#1 与 holdout2 都参与过分语种选点，真正独立的验证要等第三份留出集。
  { name: 'eval:holdout2:gate', label: '第二留出集未劣化', slow: true },
  // 第三留出集：没参与过任何选点，第一次测量才是「换模型值不值」的独立答案
  { name: 'eval:holdout3:gate', label: '第三留出集未劣化（独立）', slow: true },
  // 第四留出集：正文深处专项（标题锚点 + 1000 字之后的细节）。
  // 这里只跑回归模式；「深处档达标」的验收要用 eval:holdout4:targets 单独跑，
  // 因为它在 P1 落地前本来就是红的。
  { name: 'eval:holdout4:gate', label: '第四留出集未劣化（深处专项）', slow: true },
  // 第五留出集：块覆盖标定集。它参与过「短文 16 / 长文 32」的选点，
  // 所以这里只守回归，不把「锚点 ≥90%」当成新验收线。
  { name: 'eval:holdout5:gate', label: '第五留出集未劣化（块覆盖标定）', slow: true },
  // 第六留出集：短查询精确排序卷。Recall@10 天然饱和，故用 Top1 / MRR 判读。
  { name: 'eval:holdout6:gate', label: '第六留出集未劣化（短查询排序）', slow: true },
  { name: 'eval:sanitize:check', label: '公开语料脱敏（零真实域名/邮箱/路径）', slow: false },
  { name: 'open:check', label: '开源目录自洽（零依赖桥 + 数据一致）', slow: false },
  { name: 'eval:public', label: '公开评测（JSON + Markdown）', slow: true },
  { name: 'verify:kernel', label: 'Web 内核验证', slow: true },
  { name: 'adblock:test', label: '去广告引擎', slow: false },
  { name: 'adblock:check', label: '去广告接线', slow: false },
  { name: 'privacy:test', label: '隐私策略与接线', slow: false },
  // GitHub 登录可达性：反指纹/请求头改写不得把登录 POST 的 422 再引回来
  { name: 'github:login:check', label: 'GitHub 登录友好站点豁免', slow: false },
  { name: 'privacy:decoy:check', label: '本地引擎真假库分流', slow: true },
  // 网站侧轨迹：必须真起 Electron 对比「HTTP Referer 头 vs 页内 document.referrer」
  { name: 'privacy:trail:check', label: '网站侧 referrer/history 伪装', slow: true },
  // 请求头 vs 页内的自相矛盾门禁（Cloudflare Turnstile 判定伪装客户端的主要手段）
  { name: 'clienthints:check', label: 'UA-CH 头与页内一致性', slow: true },
  { name: 'omni:test', label: '地址栏本地引擎', slow: false },
  // 起始页意图预览：ParseConfig 三字段缺一个，网址直达就会退化成搜索（V1a 回归点）
  {
    name: 'intent:preview:check',
    label: '起始页意图预览（config 完整性 + 提交路由零改动）',
    slow: false,
  },
  // 最近工作卡：只读聚合三源、就地 patch、不进骨架缓存（V2a 契约）
  { name: 'recent:work:check', label: '起始页最近工作卡（只读聚合 + 不重建）', slow: false },
  // 本地搜索优先：层 1 零 IPC、层 2 复用既有通道、先本地再远程、提交零改动（V5a 契约）
  { name: 'local:first:check', label: '起始页本地搜索优先（两源 + 两通道）', slow: false },
  // AI 侧栏三态 + 多页对比（V5c 契约：不占用 data-ai-state、复用既有发送）
  { name: 'ai:side:check', label: 'AI 侧栏三态与多页对比（V5c 契约）', slow: false },
  // 工作区聚合视图：第三视图 + 只读五桶，零新 IPC（V5d 契约）
  { name: 'ws:view:check', label: '工作区聚合视图（只读五桶）', slow: false },
  { name: 'app:line:check', label: '渲染层 app.js 行数棘轮', slow: false },
  { name: 'skins:check', label: '29 套主题按需加载', slow: false },
  // 页面状态标签 + 自动分组建议（V2b 契约）
  {
    name: 'page:status:check',
    label: '页面状态与自动分组建议（不迁移 + 确认后建组）',
    slow: false,
  },
  // V3 隐私三栏 + 动效三档 + 双态（零 fetch / 零新 rAF / 不进签名）
  { name: 'v3:ui:check', label: 'V3 隐私三栏与动效档位（零 fetch / 不进签名）', slow: false },
  // V4 Task 数据模型（方案 C：复用会话 + task_steps，零新域 / 零 main 接线）
  { name: 'task:model:check', label: 'V4 Task 数据模型（复用会话 + 步骤结构化）', slow: false },
  // V5a 跨源搜索：渲染层直筛历史/书签，复用文献与 AI 搜索，笔记与主进程零改动
  { name: 'v5a:search:check', label: 'V5a 跨源搜索合流（零新 IPC / 超时降级）', slow: false },
  { name: 'v5a:ui:check', label: 'V5a 跨源搜索真机 UI（合流 / 页签 / 降级）', slow: false },
  { name: 'a11y:check', label: '导航收敛与可访问性契约', slow: false },
  { name: 'a11y:ui:check', label: '可访问性真机 UI（焦点 / 键盘 / 确认卡）', slow: true },
  { name: 'engine:check', label: '装机版引擎预编译产物', slow: false },
  { name: 'update:check', label: '自动更新闭环产物', slow: false },
  { name: 'update:channel:check', label: '更新通道去绝对路径', slow: false },
  // 毕设包云后端：零存储计数 + 直发护栏（临时端口，不访问外网，纳入 fast）
  { name: 'cloud:check', label: '毕设包云后端（零存储计数 + 直发护栏）', slow: false },
  { name: 'reputation:check', label: '本地信誉防护', slow: false },
  { name: 'p1:check', label: 'P1 日常可用项', slow: false },
  { name: 'shortcuts:check', label: '快捷键注册表（双焦点路径一致）', slow: false },
  { name: 'settings:check', label: '设置栏分类与搜索', slow: false },
  { name: 'ui:tokens:check', label: '设计 token 收敛（字号/圆角/状态）', slow: false },
  { name: 'color:contrast:check', label: 'K1–K3 配色对比度护栏（WCAG + 用途约束）', slow: false },
  { name: 'quality:check', label: 'Q1–Q2 质感护栏（elevation 阶梯 + 玻璃范围）', slow: false },
  { name: 'motion:check', label: 'Q3–Q4 编排与排版护栏（stagger + 数字/标题精度）', slow: false },
  {
    name: 'image:hints:check',
    label: 'P2 图片属性提示（首屏保护 + 回退开关 + 不改站点属性）',
    slow: false,
  },
  {
    name: 'md:render:check',
    label: '回答 Markdown 安全渲染护栏（零 innerHTML + 恶意样本）',
    slow: false,
  },
  {
    name: 'search:guide:check',
    label: 'GS1 进入搜索粒子引导护栏（attractTo 契约 + 零 innerHTML + 块边界）',
    slow: false,
  },
  {
    name: 'char:glyph:check',
    label: 'GS2 逐字字形描边护栏（字形轮廓采样 + 贝塞尔 + 退格清理 + 零 innerHTML）',
    slow: false,
  },
  { name: 'account:check', label: '账号与档案（离线优先 + 令牌边界）', slow: false },
  { name: 'crash:check', label: '崩溃上报（白名单 + 默认零外发）', slow: false },
  // 匿名使用统计：默认关闭、关闭态零写盘、开启后只落白名单字段（次数 / 活跃天数 / 模块频次）
  { name: 'stats:check', label: '匿名使用统计（默认关闭 + 零外发）', slow: false },
  // 反馈闭环：清单结构合规 + P0 清零 + 每条已修复 P0 必须有真实存在的门禁断言
  { name: 'feedback:check', label: '反馈闭环（P0 清零 + 门禁断言）', slow: false },
  { name: 'flags:check', label: '灰度开关（确定性分桶 + 优先级）', slow: false },
  { name: 'proxy:check', label: '代理与分流', slow: false },
  { name: 'grabber:test', label: '资源拷贝', slow: false },
  { name: 'download:check', label: '下载进度与取消', slow: false },
  { name: 'stream:check', label: '媒体字节防线', slow: false },
  { name: 'paste:ui:check', label: '粘贴地址整片拷贝 UI', slow: false },
  { name: 'failed:check', label: '下载失败原因与候选过滤', slow: false },
  { name: 'diag:check', label: '失败诊断与地址新鲜度', slow: false },
  { name: 'crypto:check', label: '标准 AES-128 HLS 解密', slow: false },
  { name: 'fresh:check', label: '签名地址重放与实时会话', slow: false },
  { name: 'cache:check', label: '播放期字节缓存与断点续传', slow: false },
  { name: 'relay:check', label: 'B站媒体中继与重定向白名单', slow: false },
  { name: 'relay:e2e', label: '页面内重定向中继端到端', slow: true },
  { name: 'long:check', label: '长视频磁盘分段', slow: false },
  { name: 'frame:test', label: '跨域 iframe 桥接', slow: false },
  { name: 'frame:e2e', label: 'iframe 拷贝端到端', slow: false },
  { name: 'frame:drag', label: '跨 frame 真实拖动手势', slow: true },
  { name: 'agent:check', label: 'AI 驾驶模式接线与桥', slow: false },
  // AI 项目群自动化编排器：纯逻辑状态机 / 倒计时 / 回炉 / 失败分类边界（M1 不跑模型）
  { name: 'manager:check', label: 'AI 项目群自动化编排器', slow: false },
  // AI 工作准则：通用底座 + 场景包，两个 AI 面的注入接线与 fail-closed 边界
  { name: 'creed:check', label: 'AI 工作准则与场景包', slow: false },
  // C2 硬闸：准则从提示词落成代码事实（目录隔离 / 逐条验收 / 终检 pending）
  { name: 'creed:hardgate:check', label: '准则硬闸与终检不谎报', slow: false },
  // 内置 AI 对话：端点校验 / SSE 与工具循环 / 密钥不落盘 / 接线与 CSP
  { name: 'aichat:check', label: '内置 AI 对话与工作模式', slow: false },
  // 工作模式 V2：配置 / 路径 / 权限 / 工具契约；三个能力开关默认关闭
  { name: 'work:p0:check', label: '工作模式 P0 契约与权限底座', slow: false },
  // P1 工作运行时：工具目录 / 注册表 / 审批 / 持久化 / Session 双路径
  { name: 'work:p1:check', label: '工作模式 P1 统一运行时', slow: false },
  // P2 工作区 / 补丁事务 / 进程护栏 / 投影与兼容面
  { name: 'work:p2:check', label: '工作模式 P2 工作区、补丁与进程门禁', slow: false },
  // P3 AppContainer + Job Object：协议、负向隔离与树终止（无宿主时 SKIP 78）
  { name: 'work:p3:check', label: '工作模式 P3 原生沙箱门禁', slow: false },
  // P4 语义桌面：每运行引用 / 写后验证 / 人工接管 / 全局急停
  { name: 'work:p4:check', label: '工作模式 P4 语义桌面包络', slow: false },
  // P5 推理档位：保守能力声明 / 请求体白名单 / 运行预算与故障切换
  { name: 'work:p5:check', label: '工作模式 P5 推理能力适配', slow: false },
  // 阶段1 资产索引：跨对话只读投影，正文/路径/令牌不外泄（纯函数，零模型零网络）
  { name: 'assets:check', label: '我的内容 · 资产索引投影边界', slow: false },
  // 阶段2 常驻工具架：妙招 / 技能 / 用量的露出层，只复用既有能力，不新增通道
  { name: 'toolrail:check', label: '侧栏常驻工具架与用量卡', slow: false },
  // P0 网页截图 → 3D 面板：几何/GLB/OBJ/路径越界/零出网/接线（纯 Node，零网络）
  { name: 'model3d:check', label: '网页截图导出 3D 模型 P0', slow: false },
  // P2 网页真实 3D 模型抓取：候选观察/meshopt 解码/OBJ 转换/路径安全（纯 Node，下载用 mock）
  { name: 'model3d:capture:check', label: '网页真实 3D 模型抓取 P2', slow: false },
  // P2-C 对话行为回归卷：92 个确定性场景（零模型 / 零网络），锁住去重、预算、
  // 计划、风险闸、暂停续跑与档位持久化的工程链路；约 2 秒，纳入 fast 门禁。
  { name: 'eval:chat:gate', label: '对话行为评测（P2-C）', slow: false },
  // CLI-Anything：按需命令目录 / 4 个通用工具 / 语义动作映射与回滚开关
  { name: 'cli:check', label: 'CLI-Anything 按需调用', slow: false },
  // S 线学术增强：隐私门三负例 / fetchers 白名单 / 卡片三态（纯模块，零网络）
  { name: 'scholar:check', label: '学术增强隐私门与卡片', slow: false },
  { name: 'scholar:citation:check', label: '学术句级引用核验', slow: false },
  // A 线工作台 + S5-1/3/4：四模板 / 交付物区 / 协作轨迹 / 综述流水线全链路负例
  { name: 'workbench:check', label: '学生工作台与综述流水线', slow: false },
  // S6-1 学术指令路由卷：纯函数零模型，锁定四前缀/零误召回/意图五键红线
  { name: 'eval:scholar:gate', label: '学术指令路由评测（S6-1）', slow: false },
  // 本地文件打开：内容标签页放行本机 file://，UI 窗口导航锁仍严格
  { name: 'local:file:check', label: '本地 index.html 打开守卫', slow: false },
  // AI 接线：动作层→受控桌面控制器（假执行器，不开窗口）
  { name: 'agent:desktop', label: 'AI 动作层桌面接线贯通', slow: false },
  // MCP 工具发现：假 bridge 验证三工具与令牌不外泄（不开窗口）
  { name: 'agent:mcp', label: 'MCP 桌面工具发现与边界', slow: false },
  // 真 MCP 子进程 → 真 AI 驾驶桥 → 受控控制器（只调只读，不写文件）
  { name: 'agent:mcp:real', label: 'MCP 桌面工具真实链路', slow: false },
  // 接入信息片段可用性：同一个 env 结构能真的拉起服务并调用
  { name: 'agent:mcp:snippet', label: 'MCP 接入信息片段可用', slow: false },
  // 安装产物验收：必须先进 R-03 打包，再跑本节；slow 是因为要跑安装版 Electron 子进程。
  { name: 'installed:check', label: '安装包零 node_modules 与存档回读', slow: true },
  { name: 'installed:desktop', label: '安装版桌面与 AI 接线', slow: true },
  { name: 'installed:mcp', label: '安装版 MCP 工具可发现', slow: true },
  // GUI 级确认点与急停：真的驱动渲染层按钮并截图（需 ffmpeg 拼视频）
  { name: 'd06:gui', label: 'GUI 确认点与急停实录', slow: true },
  { name: 'roundtable:check', label: '多 AI 圆桌调度内核与桥', slow: false },
  { name: 'roundtable:e2e', label: '多 AI 协作全链路端到端', slow: false },
  { name: 'roundtable:long', label: '多 Agent 并发长稳压测', slow: true },
  { name: 'desktop:uia', label: '桌面执行层 UIA 协议与安全边界', slow: false },
  // AI 接线：只验适配器与控制器契约（假执行器，不开窗口），因此可进 fast。
  { name: 'desktop:controller', label: '桌面受控控制器队列与确认', slow: false },
  { name: 'desktop:agent', label: 'AI 桌面适配器与权限边界', slow: false },
  // 会真的开关记事本窗口，放在 fast 之外避免打断本机操作
  { name: 'desktop:notepad', label: '桌面执行层记事本闭环（真实窗口）', slow: true },
  // 会真的开资源管理器、建目录、拷文件，同样放到 fast 之外
  { name: 'desktop:explorer', label: '桌面执行层资源管理器闭环（真实窗口）', slow: true },
  { name: 'agent:e2e', label: 'AI 驾驶模式真实浏览器', slow: true },
  { name: 'perf:check', label: '性能埋点与 P0 优化', slow: false },
  // 启动预算：连测 5 次真实启动，与 perf/startup-budget.json 的红线比对。
  // 放 slow 档：要拉起 Electron N 次（约 6–10s），不该在每次 fast 门禁都占这么久。
  { name: 'startup:check', label: '启动耗时未超预算', slow: true },
  // 安装版冷启动单独一项：测的是打包后的 exe，会先关掉正在运行的实例
  { name: 'startup:check:installed', label: '安装版冷启动 ≤ 2s', slow: true },
  { name: 'startup:real:installed', label: '安装版真实启动（外部 CDP 计时）', slow: true },
  { name: 'perf:memory', label: '内存预算（10/50/100 标签）', slow: true },
  { name: 'perf:speedometer', label: 'Speedometer 3（需联网，缺网即 SKIP）', slow: true },
  { name: 'perf:e2e', label: '性能链路真实浏览器', slow: true },
  { name: 'translate:check', label: '自建翻译端点接线与安全', slow: false },
  { name: 'translate:e2e', label: '自建翻译端点真实浏览器', slow: true },
  { name: 'download:cleanup:check', label: '下载清理纯函数自检', slow: false },
  { name: 'download:cleanup:e2e', label: '删除未完成拷贝真实浏览器', slow: true },
  { name: 'build:check', label: '打包配置 dry-run', slow: false },
  { name: 'icons:check', label: '商店 / NSIS 图标真实素材', slow: false },
  { name: 'msix:check', label: 'MSIX 打样静态契约', slow: false },
  { name: 'first-run:check', label: '新机器首启（全落盘点创建/回读/隔离）', slow: false },
  { name: 'store:meta:check', label: 'W8 隐私政策与提交元数据', slow: false },
  { name: 'app:check', label: 'Electron 端到端', slow: true },
];

const steps = STEPS.filter((s) => (!FAST || !s.slow) && (!ONLY || s.name === ONLY));
if (!steps.length) {
  console.error(`[verify] 没有匹配的自检项${ONLY ? `：${ONLY}` : ''}`);
  process.exit(1);
}

console.log(
  `[verify] ${steps.length} 项自检${FAST ? '（fast：跳过耗时项）' : ''} · ${new Date().toLocaleString('zh-CN')}`,
);
console.log('');

const t0 = Date.now();
const rows = [];
/**
 * 跳过专用退出码（与 scripts/installed-guard.mjs 约定一致）。
 * 0 = 通过，78 = 缺产物跳过，其他 = 失败。
 */
const SKIP_EXIT = 78;
for (const step of steps) {
  const t = Date.now();
  // ELECTRON_RUN_AS_NODE 会让 electron 二进制退化成普通 node 去解析 main（表现为
  // "electron does not provide an export named 'app'"），必须剥离；NODE_OPTIONS 的
  // WorkBuddy 语言 shim 对纯 node 自检无害，保留。
  const childEnv = { ...process.env, FORCE_COLOR: '0' };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  /**
   * 直接 exec npm 的入口脚本，不用 `shell: true`。
   *
   * 原来的写法 `spawnSync("npm", [...], { shell: true })` 有两个问题：
   *  1. DEP0190：shell 模式下参数是拼接而非转义，存在注入风险（Node 自带警告）；
   *  2. **更严重**：Windows 上经 cmd.exe 中转时，管道/退出码在个别情况下会丢，
   *     曾出现「stream:check 判 FAIL 但一行输出都没有」，单跑三次全过——
   *     这种假失败会让人开始忽略门禁，损失比真 bug 更大。
   * 改为直接调用 npm-cli.js（Node 进程到 Node 进程），退出码与输出都是确定的。
   */
  const npmCli = (() => {
    const cand =
      process.platform === 'win32'
        ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
        : '';
    // npm 在 Windows 上通常与 node 同级；找不到就回落到 npm.cmd 的绝对路径
    if (cand && existsSync(cand)) return cand;
    for (const p of [
      join(dirname(process.execPath), 'npm-cli.js'),
      join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ]) {
      if (existsSync(p)) return p;
    }
    return '';
  })();
  const r = npmCli
    ? spawnSync(process.execPath, [npmCli, 'run', step.name], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 300000,
        maxBuffer: 8 * 1024 * 1024,
        env: childEnv,
      })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', step.name], {
        // 兜底路径仍需 shell（npm.cmd 是批处理），但不再拼参数
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 300000,
        maxBuffer: 8 * 1024 * 1024,
        env: childEnv,
        shell: process.platform === 'win32',
      });
  const ms = Date.now() - t;
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  /**
   * 三态判定：PASS / SKIP / FAIL。
   *
   * SKIP 只用于「产物不在场」这类**环境前提缺失**（退出码 78），
   * 不是通过，也不是失败。之所以要单独一档：把缺产物判 FAIL，会让
   * CI 与干净 clone 永远红；判 PASS 又会变成「绿了但根本没验」。
   */
  const skipped = !r.error && !r.signal && r.status === SKIP_EXIT;
  const ok = r.status === 0 && !r.error && !r.signal;
  rows.push({ ...step, ok, skipped, ms });
  if (skipped) {
    console.log(
      `  [SKIP] ${step.label.padEnd(18, ' ')} ${step.name.padEnd(18, ' ')} ${(ms / 1000).toFixed(1)}s`,
    );
    // 跳过原因必须打出来，否则「为什么没验」又要靠猜
    const tail = out.trim().split(/\r?\n/).slice(-6).join('\n');
    if (tail) console.log(tail.replace(/^/gm, '  | '));
  } else {
    console.log(
      `  [${ok ? 'PASS' : 'FAIL'}] ${step.label.padEnd(18, ' ')} ${step.name.padEnd(18, ' ')} ${(ms / 1000).toFixed(1)}s`,
    );
  }
  if (!ok && !skipped) {
    const tail = out.trim().split(/\r?\n/).slice(-40).join('\n');
    console.log(`  ── ${step.name} 最后 40 行 ──`);
    // 关键：空输出也必须说清楚，否则「FAIL 但无任何信息」无法排查
    console.log(
      tail
        ? tail.replace(/^/gm, '  | ')
        : '  | （该步骤没有任何输出：退出码 ' + String(r.status) + '）',
    );
    if (r.error) console.log(`  | spawn error: ${r.error.message}`);
    if (r.signal) console.log(`  | terminated by ${r.signal}`);
    if (r.status !== 0 && r.status !== null) console.log(`  | exit code: ${r.status}`);
  }
}

// SKIP 既不算通过也不算失败：单独计数，避免「10 项里跳了 3 项」被读成 10/10
const skipped = rows.filter((r) => r.skipped);
const failed = rows.filter((r) => !r.ok && !r.skipped);
const passed = rows.filter((r) => r.ok);
console.log('');
console.log(
  `[verify] ${passed.length}/${rows.length} 通过` +
    (skipped.length ? ` · ${skipped.length} 跳过（环境前提缺失）` : '') +
    ` · 总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`,
);
if (skipped.length) {
  console.log(`[verify] 跳过项：${skipped.map((s) => s.name).join(', ')}（具体原因见各项 SKIP 说明）`);
}
if (failed.length) {
  console.log(`[verify] 失败项：${failed.map((f) => f.name).join(', ')}`);
  process.exitCode = 1;
} else if (skipped.length) {
  // 有跳过就不能喊「全通过」——这正是本项目反复强调的「别把没验的说成验过」
  console.log('[verify] ALL_PASS_WITH_SKIPS · 在场项全通过；跳过项未被验证（环境前提缺失）');
} else {
  console.log('[verify] ALL_GREEN · 源码与配置自检全通过（未打包、未安装）');
}
