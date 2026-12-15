# MiniBrowser 0.1.192 — V1a/V1b/V2a/V2b 统一打包与真机验证报告

- 日期：2026-12-15
- 安装包：`release/MiniBrowser-0.1.192-20261215025717-nsis.exe`
- 大小：150.2 MB，未签名（本机自用）
- SHA-256：`ca3b811471d9336c49a91d7a1c36525eae420c9a0cfef79c0c851b95d29c39fc`
- 版本：0.1.192 / buildSeq=192（源码与安装态一致，无漂移）

## 一、本包纳入的四轮源码改动

此前 V1a/V1b/V2a/V2b 四轮改动全部停留在源码态，本包是它们第一次进入安装包：

| 轮次 | 内容 |
|---|---|
| V1a | 起始页意图预览：`intentParseConfig()` 完整 ParseConfig + 签名缓存，`detectIntent()` 五键最高分，学术前缀角标前置 |
| V1b | 提交按意图分流（问答→AI 侧栏预填不自动发）、placeholder 改写、角标 AI 别名、brandSet 从最近访问派生 |
| V2a | 最近工作卡三源合流（history/会话/定时任务）取 6 条、空闲调度+60s 缓存、只 patch 容器不重建 |
| V2b | 页面状态五态标签（reading/summarized/cited/archived/unread）、历史状态筛选、自动分组建议（真建组+24h 抑制） |

同批还含红灯修复：窗口三键让位（`--winctl-safe-w` + z-index 60）、固定标签宽度锁、主题导航语义定宽。

## 二、构建与包校验

| 项 | 结果 |
|---|---|
| 同盘归档 | engine → `D:/engine-backup-pre191-1797303373`；win-unpacked → `D:/win-unpacked-backup-pre191-1797303373`（零删除，可回滚） |
| build:engine | 引擎 77.5 MB，依赖闭包 48 包 |
| build.mjs | 版本 0.1.192，包清单 240/240 与源码一致，安全门禁 14 PASS / 1 WARN（上游 npm 巡检不可达，改跑 security:check 确认） |
| package:hash | 240/240 逐文件哈希一致；security 15 PASS / 2 WARN / 0 FAIL |
| update:check | 9/9，buildSeq=192 全链路自洽（latest.json/稳定副本/本机双通道/版本标记） |

## 三、静默安装与安装态回读

- `installer.exe /S` exit 0；安装目录版本 0.1.192 / buildSeq=192。
- 源码 vs 安装态关键文件哈希逐字节一致：`app.js` `1e8bbcf6…e61be`、`app.css` `c810e378…e59cb`、`self-test.mjs` `6e424633…ea33`。
- `installed:check` / `installed:desktop` / `installed:mcp` 全 PASS。
- 真机主窗口已启动可见：PID 26700，标题「迷你浏览器 · Mini Browser」。

## 四、统一真机 DOM 回读（安装版 app-root，各探针隔离 userData）

| 探针 | 结果 |
|---|---|
| V1b 提交分流 | 问答/任务→AI 侧栏预填原文、角标 AI 问答；网址→直达地址、搜索→关键词搜索、学术→学术研究；**`sentCount=0`，全程零次 AI 发送，未烧 token** |
| V2b 状态与分组 | 起始页可见、工作卡容器存在；6 个同域名标签触发建议条；dismiss 写 24h 抑制；apply 真建 1 组 6 标签入组；历史状态点 reading→summarized 循环、状态筛选生效（可见行 1） |
| 主题导航溢出 | 9 套主题 × 6 按钮 = 54 枚，`scrollWidth ≤ clientWidth` 全部成立，zero 溢出；宽度 68/60/72/62/133/62 |
| L10 窗口三键 | 三键 `keyReachable=true`，`.win-controls` z-index 60 高于抽屉 40；抬头 em 命中 `.EM`、不压键区 |

证据：`.tmp/unified-*-v1b/v2b/theme/cap` 与 `.tmp/unified-*.log`。

## 五、全量门禁

`verify:all:fast` **79/79 ALL_GREEN**（含新增 page:status 12 项、recent:work 11 项、intent:preview 20 项）。门禁后源码与安装态版本均无漂移，仍是 0.1.192。

## 六、状态与提醒

- 所有 V1a/V1b/V2a/V2b + 红灯修复改动**已打包、已安装、未提交、未推送**。
- `electron/version-meta.json`（buildSeq=192）需随源码一并 `git add`，否则源码版本停旧、`update:check` 会漂移。
- 旧产物同盘归档可回滚（见第二节）。
