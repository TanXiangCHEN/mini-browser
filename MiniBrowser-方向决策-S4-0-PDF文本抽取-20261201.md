# MiniBrowser 方向决策：S4-0 PDF 文本抽取选型

> 性质：**可行性 spike + 决策记录**。对应《MiniBrowser-科研能力增强规划-20261201.md》S4-0（可失败，不预设结论）。
> 决策日期：2026-12-01　｜　实测环境：Node v22.23.4、pdf.js 4.10.38 legacy build、本机两页可提取文本 PDF fixture
> 结论可推翻：若真机 Electron 45 验证不通过，按本文 §5 降级到 HTML 论文 + reader 路径。

---

## 0. 结论先行

| 决策 | 选项 | 一句话理由 |
|---|---|---|
| **S4-0 PDF 抽取** | **选 A：vendor pdf.js legacy build 到 `electron/scholar/vendor/`，主线程 `disableWorker` 运行** | 实测两页 PDF 逐项文本抽取成功，零 npm 运行依赖、零网络，打包白名单无需改动 |

**关键澄清**：这不是把 pdf.js 作为 npm 依赖装进 `node_modules`。`electron-builder.yml` 明确排除 `node_modules/**`，`scripts/check-security.mjs` 硬断言 `electron/` 下零裸模块导入。vendor 的两个预编译文件落在 `electron/**` 白名单内，是唯一不改打包基线的可行路径。

---

## 1. 判断框架

| 维度 | 含义 |
|---|---|
| 隐私 | 必须在本地完成，PDF 与抽取文本不出本机；不走学术外发门（学术门只管检索 API） |
| 打包 | 不能新增运行时 npm 依赖，不能改 `!node_modules/**`，不能破坏 `package:hash` 口径 |
| 可验证 | 抽取结果必须带页码/段落锚点，供 S4-2 句级引用与 S6-2 核验脚本机器检查 |
| 失败诚实 | 扫描版/加密 PDF 无文本时明确失败，不硬造、不返回空文本冒充成功 |

---

## 2. 实测数据

| 项目 | 结果 |
|---|---|
| 包版本 | `pdfjs-dist@4.10.38`（legacy build；主 build 在 Node 下告警"请用 legacy"） |
| vendor 文件 | `legacy/build/pdf.mjs` 784 KB + `legacy/build/pdf.worker.mjs` 2.3 MB（合计 3.1 MB） |
| 测试样本 | 两页最小 PDF（Helvetica、未压缩内容流），共 6 段可提取文本 |
| 抽取结果 | `getDocument({ data, disableWorker: true, isEvalSupported: false, useSystemFonts: true })` → 2 页、每页 3 个文本 item，`getTextContent()` 逐项拿到原文 |
| worker 必要性 | **只 vendor `pdf.mjs` 会失败**：`Setting up fake worker failed: Cannot find module 'pdf.worker.mjs'`；两文件必须同时在同目录 |
| 渲染告警 | 缺 `@napi-rs/canvas`/`DOMMatrix`/`Path2D` 时仅告警，不影响文本抽取；本方案不做渲染 |
| 标准字体告警 | `standardFontDataUrl` 缺失仅影响字形渲染，文本层抽取正常 |
| 打包影响 | 安装包 +3.1 MB（未压缩），`package:hash` 清单需从 143 增至 145 |

---

## 3. 三个选项对比

| | A. vendor pdf.js（选定） | B. npm 依赖 pdfjs-dist | C. 降级 reader/HTML |
|---|---|---|---|
| 隐私 | 完全本地 | 完全本地 | 完全本地 |
| 打包 | 改 `electron/**` 白名单内文件，无需改配置 | **被 `!node_modules/**` 排除，装机即缺模块** | 无需改 |
| 体积 | +3.1 MB | +3.1 MB 但装不进包 | 0 |
| 抽取质量 | 页码/坐标/逐项文本齐全 | 同 A | 仅 HTML 论文，PDF 无解 |
| 实施成本 | 中（模块 + 锚点聚合 + 单测） | 低但不可行 | 低但能力缺失 |

**否定 B**：打包配置与安全门禁双重排除，属于"源码能跑、装机必崩"的假方案。
**保留 C**：作为 §5 降级路径，不做删除；A 失败时 reader/extract 已能剥 HTML 论文正文。

---

## 4. 选定方案的边界

1. **不做渲染**：只调 `getDocument()` / `getPage()` / `getTextContent()`，不调 `render()`，因此不需要 canvas polyfill 与字体数据。
2. **不下载 PDF**：输入只能是用户从文献库关联的本地 PDF 或系统对话框亲手选中的文件；非 OA 不代下载，不绕过付费墙。
3. **限额**：单文件 ≤ 60 MB、页数 ≤ 120、锚点 ≤ 4000，超限明确失败，防卡死主进程。
4. **三态诚实**：成功 / 无文本（`no-text`，扫描版）/ 加密或损坏（`encrypted`/`invalid`），不把空文本当成功。
5. **锚点稳定**：块 id `p{page}-b{n}`、句 id `p{page}-b{n}-s{m}`，同一 PDF 两次抽取结果一致，供 S6-2 核验。
6. **主进程零增长**：实现全在 `electron/scholar/pdfExtract.mjs` + vendor，`main.mjs` 只在 `main-wire.mjs` 里加 IPC 注册。

---

## 5. 降级条件

以下任一成立即降级为"HTML 论文 + 阅读模式"路径（reader/extract 已具备衬线限宽与剥正文能力）：

- 真机 Electron 45 中 vendor pdf.js 触发 worker/DOMMatrix 致命错误；
- 中文 PDF（CID 字体）抽取乱码率 > 20% 且无法用 `useSystemFonts` 修正；
- 安装包体积增幅超出预算（> 5 MB）或 `package:hash` 门禁无法覆盖新增文件。

降级不回滚 S4-1/S4-2/S4-3：阅读视图改吃 reader/extract 的 HTML 正文，问答与术语表继续工作，只是 PDF 输入改为 HTML 论文。
