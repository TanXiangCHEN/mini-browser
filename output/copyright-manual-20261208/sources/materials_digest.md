# 软著登记材料事实摘要

## 来源 1：README.md（项目根目录）

- 软件名称：Mini Browser（omnibox-queryparser），本机优先的迷你浏览器，Electron 外壳 + 原生内容视图，地址栏具备本地检索与意图识别。
- 版本口径：打包产物为 `0.1.<buildSeq>`，源码树 package.json 恒为 0.0.1，打包时临时注入。
- 运行环境：Windows，Node.js >= 22，磁盘约 2 GB；核心逻辑不依赖 Win32 API。
- 架构：主进程纯 ESM JS，仅依赖 electron 与 node 内置模块；内容视图用原生 View；IPC 经 registerUiHandler 与 assertTrustedSender；不打 asar；preload 为 .cjs。
- 验证：快速门禁有 PASS/SKIP/FAIL 三态；安装包构建时对包内每个文件计算 sha256，安装后回读校验。

## 来源 2：北京信息科技大学第二十一届创新杯-作品信息-20261205.md（桌面材料目录）

- 作品名称：Mini Browser（迷你浏览器）——本地优先的智能桌面浏览器。
- 版本基线：0.1.149（buildSeq 149，2026-12-07 构建，stable 通道）。
- 实名信息：天枢学院、谭向晨（学号 2026040198）、侯霞（院长/计算机学院）来自用户已确认的报名表真相源。
- 主要技术指标：主进程 main.mjs 6,060 行（上限 6,157）；渲染层 app.js 21,921 行；34 个正式域目录 / 247 个 electron 文件；115 个测试文件；快速门禁 60/60（2026-12-07）；vitest + node --test 106/106；docgen 自检 12/12；CI 五个 job。
- 检索评测：真实语料 MRR 0.863、Recall@10 0.872、Top1 0.855、零结果率 8.9%、p95 25.7 ms；holdout6 MRR 0.996、Recall@10 1.0、Top1 0.992、零结果率 0、p95 15.4 ms；真实语料与 v3 合成语料口径不可直接比较。
- 主要模块：检索式地址栏、AI 对话与工作模式、五层防错 AI 工作准则、文档导出、多模型项目群、学术工作台、语音输入、多 AI 圆桌、媒体与页面工具、扩展体系、隐私防护、账号与档案。

## 来源 3：发明专利技术交底书-草稿.md（output/patent）

- 技术主题一：本地优先的多通道并行召回融合检索，hot/trie/fts/vec 四通道，30 ms 本地预算，120 ms 远程预算，canonicalUrl 去重，中文向量门槛 0.75、相对裕度 0.12，navigate 0.98。
- 技术主题二：面向 AI 助手的受控执行与链式审计，mutating 命令强制可信 UI 确认，一次性令牌，5 分钟有效期，chainHash=SHA256(prev|canonical fields)，turn-files 最多 200 轮，回退只隔离不删除。
- 交底书明确：数值均取自 0.1.149 真实源码与评测产物；交底书不是正式专利申请文件。

## 来源 4：核心源码文件（只读核对）

- `engine/server.mjs`：3,717 行，本地检索引擎服务与 API。
- `electron/main.mjs`：6,060 行，主进程窗口、视图、IPC 注册。
- `electron/cli/gate.mjs`：534 行，命令确认闸与 mutating 判定。
- `electron/cli/security.mjs`：737 行，白名单、审计与来源隔离。
- `electron/aichat/turn-files.mjs`：201 行，按 turnId 记账文件变更与回退。
- `electron/aichat/docgen/docx.mjs`：370 行，零依赖手写 OOXML + STORE ZIP 生成 docx。
- `electron/aichat/docgen/service.mjs`：191 行，文档生成服务与路径边界校验。
- 以上核心文件合计 11,810 行；仓库整体源码规模按作品信息材料约 13.1 万行 / 217 文件（2026-11-30 口径）。

## 待用户确认字段（不可编造）

- 著作权人证件号码、联系电话、通讯地址、邮编。
- 开发完成日期是否采用 2026-12-07（以 0.1.149 构建日为准）；首次发表状态是否按“未发表”填报。
- 开发方式是否为“单独开发”、权利归属是否为个人所有；若为职务作品或合作开发须据实调整。
- 申请类型是否选择加急（系统内选择，费用以版权中心当时标准为准）。
