# MiniBrowser 0.1.143 · 微信补丁增强移植打包验证报告

日期：2026-12-07　范围：从用户提供的「0.1.136 增强版升级补丁」中，按用户选择移植四组增强到当前 0.1.142 工程，打包为 0.1.143 并做产物级校验。**静默安装会替换本机已装的 0.1.142，需用户明确确认后执行。**

## 1. 补丁包性质与取舍

- 补丁包：`MiniBrowser-0.1.136-增强版-升级补丁-20261207.zip`，5253 文件 / 584MB，是「0.1.136 基线源码 + 7 项增强 + 离线语音依赖」的整套副本。
- **不能整包覆盖**：补丁的 `session/manager/*/orchestrator` 等是 0.1.136 旧版，覆盖会冲掉当前 0.1.142 的 C1–C4、S10 对话/文件回退、经验蒸馏等全部后续功能。
- 真正的时间戳 12-07 源码改动只有 4 个：`app.js`、`app.css`、`aichat/wire.mjs`、`cli/deps.mjs`；其余 DIFF 均为当前工程自演进。
- 用户选择：四组全移植（语音链路 / 回答操作栏与追问 / 视觉光晕 / 转场与思考气泡）。

## 2. 实现清单（主进程 `main.mjs` 一行未动，仍 6060/6157）

| 组 | 落点 | 改动 |
|---|---|---|
| A 语音 | `electron/cli/deps.mjs` | `TRANSCRIBE_CODE` 升级：base 模型优先回退 tiny、`HF_HUB_OFFLINE=1` + 遥测关闭、中文锁定 + 简体提示词、VAD 静音过滤、OpenCC 繁转简 |
| A 语音 | `electron/aichat/wire.mjs` | 新增 `aichat:voice-transcribe`：base64 格式/体积白名单、固定解释器+固定代码常量、离线、临时音频即用即删；导入 `execFile`/fs |
| A 语音 | `electron/preload.cjs` | 暴露 `aiChatVoiceTranscribe` |
| A 语音 | `app.js`/`app.css` | hero + chat 两处麦克风按钮、录音状态机、实时频谱波形、90s 上限、依赖未装优雅提示、独立呼吸关键帧 |
| B 回答 | `app.js`/`app.css` | `buildAiFollowUps`（三条本地追问、不烧 token）、`buildAiAnswerExtras`（复制/赞/踩/朗读）；`aiChatNode` 挂载（重建/回放保留）+ done 事件补挂（流式不挂） |
| C 视觉 | `app.css`/`app.js` | 搜索栏白胶囊+`lb-search-breathe`、回答气泡`ai-answer-breathe`、三模式渐变滑块`syncModeSwitchInk`+工作台白底黑字；主题变量收敛 |
| D 转场 | `app.js`/`app.css` | `morphHeroToChat` 一镜到底（reduced-motion/元素缺失降级到 `launchAiSpark`）、三个日常话题、thinking 三点气泡、侧栏「+」新建停留工作区 |

**语音依赖零联网落地**：从 zip 本地提取 `model-base`（145MB）+ 36 个 opencc 纯 Python 文件到应用私有 `deps/`，复用现有 venv（Python 3.13.14 / faster-whisper / av 16.1.0），不拷补丁里含 `C:\Users\26765` 绝对路径的 venv。实测：opencc 繁转简正常、base 模型加载成功、完整 `TRANSCRIBE_CODE` 经 `execFile(py,['-c',CODE,file])` 契约跑通（`VOICE_OK`）。

## 3. 验证（已实测）

- `verify:all:fast` **60/60 ALL_GREEN**；`aichat:check` **136/136**（新增 V1 接线断言：语音 base64 白名单/离线/即删、追问本地生成、四组 UI 接线、main 零增长）
- vitest **944/944**（新增 4 项：转写代码属性 + 追问规则）；`typecheck` 0 error；`check-ui-tokens` **53/53**（新增样式全部收敛到主题变量）
- `store:meta:check` 30/30（1 项公开 URL 实测待办为既有状态）；隐私政策新增语音输入行与段落，已重新生成公开页
- 安装包 `release/MiniBrowser-0.1.143-20261207050831-nsis.exe`，150.0 MB，SHA-256 `928a780f…ffb`；`package:hash` **199/199**、`update:check` **9/9**、`installed:check/desktop/mcp` 全 PASS
- 包内回读：语音 IPC/preload/转写代码、麦克风 UI、追问、呼吸光晕、一镜到底、thinking 气泡、话题、新建停留工作区全部落地

## 4. 状态与边界

- 语音是可选功能：不点麦克风不请求录音权限；音频临时落盘转写后即删，全程离线；模型与 venv 只在 `userData/deps`
- 视觉语言按用户要求移植，呼吸光晕色相（橙/蓝/青绿/紫）与既有蓝 `--brand`/橙 `--warm` 并存；三模式滑块工作台态白底黑字
- 一镜到底为纯视觉层，不改交互时序，失败/reduced-motion 降级到原光点叙事
- 安装包未签名、未对外发布；所有改动（含 M7、自动化一/二期、C1–C4、S10、S10b、V1）仍未提交、未 push
- **已静默安装**：用户确认后本机从 0.1.142 升级到 0.1.143，回读确认四组增强落地（见第 5 节）

## 5. 安装后回读（已执行）

- 已装版本 `version=0.1.143 / buildSeq=143`（`electron/version-meta.json`），exe mtime 2026-12-07 13:08，installer exit=0
- 四组增强落地（已装目录 `resources/app` 实测）：语音 IPC 1、preload `aiChatVoiceTranscribe` 1、base 转写代码 1、麦克风 UI 3、追问 2、呼吸光晕 2、一镜到底 2、thinking 气泡 1
- 语音依赖就地可用：`deps/model-base/model.bin` 就位；现有 venv 的 opencc 实测「測試 → 测试」，繁转简正常，全程离线
