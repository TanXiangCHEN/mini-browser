# MiniBrowser 0.1.148 语音识别对照与模型回退打包验证报告

日期：2026-12-07
版本：0.1.148（buildSeq=148）
产物：`release/MiniBrowser-0.1.148-20261207100151-nsis.exe`，150.0 MB
SHA-256：`fb3b594d562b7eb21cf14d0be74941c7b255f9b8920c08cfd8ae8fe9bfb0aef5`

## 背景

0.1.147 修复了语音转写的编码问题（Windows 用户环境 Python stdout 回退 GBK，Node 按 UTF-8 读导致中文乱码）。用户重启后反馈中文仍识别不对，且说的是「C语言」这类短词。本轮做真实录音对照，验证「升级大模型能否改善短词识别」这一假设。

## 排查过程与关键结论

### 1. 排除编码问题
- 0.1.147 的编码修复已验证有效：诊断录音里不再出现菱形问号乱码。
- 真实 worker 端到端中文解析通过。

### 2. 定位「幻觉提示词」bug（已在源码修复）
- 原代码写入 `initial_prompt='以下是普通话句子，请用简体中文书写。'`，base 模型把它当续写文本，幻觉出「请用简体中文书写」。
- 已移除该提示词，并加 `no_speech_threshold=0.9` + `condition_on_previous_text=False` + VAD 静音过滤。

### 3. 决定性对照：升级 small 模型无效且更糟
抓取用户在应用里实际说「C语言」的两段真实录音（2.6s / 2.9s，电平峰值 -20.8dB / -11.9dB，正常），用相同参数、只切换模型与语言模式跑对照：

| 识别配置 | 录音 1 | 录音 2 |
|---|---|---|
| small · 锁中文 | 生育人 | 下礼拜见 |
| small · 自动语言 | 鲜鱼人 | 下礼拜见 |
| base · 锁中文 | Stay here | see you again |
| base · 自动语言 | See you again | See you again! |

**结论**：四组都没有输出「C语言」。464MB 的 small 模型不但没改善，反而幻觉出「生育人」「下礼拜见」这类看似合理的中文短句，比 base 的 "See you again"（谐音接近「C语」但意思不对）更有迷惑性。此前「升级模型能救短词」的判断被实测推翻。

「C语言」属超短中英混合词，是 base/small 级 Whisper 的物理限制。唯一能稳定输出「C语言」的是 `prefix='C语言'` 强制前缀，但那会让所有话都变成「C语言」开头，不可通用。

### 4. 用户决策：回退 small
用户选择「回退 small，只打包幻觉修复」。据此本版：

- 模型优先级链从 `model-small → model-base → model` 改回 `model-base → model(tiny)`；
- 安装逻辑恢复只下载 tiny（75MB），不再下载 small（464MB）——新机器首次安装少下载约 320MB；
- 本机已下载的 `model-small` 目录（464MB）为诊断残留，不进安装包；若有 `model-base` 则代码仍优先用它；
- 保留 0.1.147 的全部编码修复与幻觉修复。

## 改动文件

- `electron/cli/deps.mjs`：回退 small 优先链与安装下载逻辑，更新注释与 hint；保留编码/幻觉修复。
- `test/voiceWorker.test.ts`、`test/voiceEnhancements.test.ts`：模型链断言改为 base 优先，并断言不含 `model-small`。

## 验证结果

| 项目 | 结果 |
|---|---|
| 语音针对性测试 | 10/10 通过 |
| 完整快速门禁 `verify:all:fast` | 60/60 ALL_GREEN |
| TypeScript 类型检查 | 0 error |
| 包内哈希 `package:hash` | 200/200 与源码一致 |
| 更新通道 `update:check` | 9/9 闭环自洽（buildSeq=148）|
| 安装版 `installed:check` | PASS |
| 安装版 `installed:desktop` | PASS |
| 安装版 `installed:mcp` | PASS |
| 安装目录代码回读 | base 优先链 + 幻觉修复 + 编码修复全部落地，无 `model-small` |
| 主进程行数 | 6060/6157（未增长）|

## 交付与前提

- 已静默安装 0.1.148；重启后语音输入生效。
- Windows「让桌面应用访问麦克风」需保持「开」（用户已打开）。
- 保留说明：普通中文长句的识别质量取决于本地是否有 `model-base`；新机器走 tiny 兜底，短词识别仍可能不准，这是模型能力限制而非缺陷。
- 未签名（本机自用已知取舍；对外分发需 OV 证书）。
- 本轮未提交、未 push、未对外发布。
