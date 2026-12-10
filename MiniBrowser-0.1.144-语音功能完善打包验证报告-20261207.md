# MiniBrowser 0.1.144 · 语音输入功能完善打包验证报告

日期：2026-12-07　范围：在 0.1.143 已落地的语音链路上，做 A 可靠性加固 + B 常驻 worker 提速 + C 录音体验三层完善，打包为 0.1.144 并做产物级校验。**静默安装会替换本机已装的 0.1.143，需用户明确确认后执行。**

## 1. 背景

用户在 0.1.143 已获得完整的语音输入（麦克风按钮 + 实时波形 + 本机离线转写：base 模型优先 / VAD / OpenCC 繁转简 / 中文锁定）。本轮针对实测和代码核对发现的三个缺口完善：

- **可靠性**：体积文案与代码不一致（代码 8MB、文案 6MB）；临时音频仅成功路径删除，崩溃/强杀会残留；主进程无并发锁，多窗口同时点麦克风会起多个 145MB 模型进程。
- **性能**：每次转写都冷启 Python 并重新加载 base 模型（约 145MB），点停止后要等数秒才出字。
- **体验**：录音硬上限 90 秒不可调；说完必须手动点停；麦克风被拒只弹通用 toast，无分类引导。

## 2. 实现清单（主进程 `main.mjs` 一行未动，仍 6060/6157）

### A 可靠性加固
| 项 | 落点 | 行为 |
|---|---|---|
| 体积文案一致 | `electron/aichat/wire.mjs` | 统一常量 `VOICE_MAX_B64 = 8 * 1024 * 1024`，错误文案改为「超过 8MB 上限」 |
| 启动清理残留 | `electron/aichat/wire.mjs` | `registerAiChat` 初始化时扫描 `voice-tmp`，删除超过 1 小时的 `voice-*` 文件 |
| 并发互斥 | `electron/aichat/wire.mjs` | `voiceBusy` 锁；校验通过后才上锁（前置校验失败不占锁）；忙时返回 `code: "VOICE_BUSY"`；finally 释放 |

### B 常驻 worker 提速
| 项 | 落点 | 行为 |
|---|---|---|
| 常驻协议代码 | `electron/cli/deps.mjs` | 新增 `VOICE_WORKER_CODE`：启动加载一次模型输出 `{"ready":true}`，之后按「一行 JSON 请求 → 一行 JSON 响应」复用；保持 HF_HUB_OFFLINE=1 / 中文锁定 / VAD / OpenCC |
| worker 内核 | 新增 `electron/aichat/voice-worker.mjs` + `.d.mts` | 零 Electron 依赖、spawn/now/onLog 全注入；惰性启动；崩溃/启动超时/请求超时 fail-closed 并允许下次自动重启；空闲 5 分钟回收；dispose 幂等 |
| wire 接线 | `electron/aichat/wire.mjs` | worker 单例 + 冷启动回退：worker 不可用时 `voiceColdTranscribe()` 走固定代码常量完成一次转写；返回值带 `engine: "worker"|"cold"` 便于诊断 |

**实测提速**：转写链路从「每次冷启 + 加载 145MB 模型」变为「首次加载后复用」，第二次起一次请求往返即出字。纯 Node 注入模拟验证：两次转写只 spawn 1 次进程。

### C 录音体验
| 项 | 落点 | 行为 |
|---|---|---|
| 时长可调 | `app.js` | localStorage key `mini-browser.voice-limit.v1`，档位 60/90/180/300 秒（默认 90）；右键麦克风按钮循环切换，按钮 title 实时显示当前上限 |
| 静音自动断句 | `app.js` | 检测到过声音后连续静音 2.2 秒自动转写；开头静音不误触；toast 提示「停顿 2 秒自动转写」 |
| 权限引导 | `app.js` | 按 `NotAllowedError` / `NotFoundError` / `NotReadableError` 分类给出「系统设置允许麦克风 / 接入设备 / 关闭占用程序」的明确引导 |

## 3. 验证（已实测）

- `verify:all:fast` **60/60 ALL_GREEN**（含 `aichat:check`、`cli:check` 等全部门禁）
- `aichat:check` **138/138**（原 136，新增 V2 接线断言 + V2 端到端：复用单次启动、崩溃自动重启、空闲回收与释放）
- vitest **949/949**（新增 `test/voiceWorker.test.ts` 5 项：协议常量、非协议输出与换行安全、请求超时、启动超时、dispose 幂等）
- `typecheck` 0 error；相关文件 prettier 通过
- 安装包 `release/MiniBrowser-0.1.144-20261207074539-nsis.exe`，150.0 MB，SHA-256 `fc7125e6…3032`
- `package:hash` **200/200**（全量包清单哈希一致）；`update:check` **9/9**；`installed:check` / `installed:desktop` / `installed:mcp` 三项全 PASS
- 包内 V2 回读：`voice-worker.mjs` 模块、`VOICE_WORKER_CODE`、`VOICE_BUSY` 锁、`createVoiceWorker` 接线、`cycleAiVoiceLimit`、静音断句阈值均落地

## 4. 状态与边界

- **已静默安装**：本机从 0.1.143 升级到 0.1.144，已装目录回读确认三层完善全部落地（见第 5 节）
- 语音仍完全离线：`HF_HUB_OFFLINE=1`、临时音频即用即删；worker 常驻仅占用本机内存，不联网、不留音频
- 空闲回收（5 分钟）后 worker 自动退出，长期不录音不常驻 145MB；冷启动回退保证 worker 异常时仍能完成一次转写
- 隐私政策无需改：未新增落盘类型，临时文件策略与清理反而更严格
- 安装包未签名、未对外发布；所有改动（M7、自动化一/二期、C1–C4、S10/S10b、V1、V2）仍未提交、未 push

## 5. 安装后回读（已执行）

用户确认后执行 `installer.exe /S`（exit=0），回读已装目录：

- 已装版本 `0.1.144`（buildSeq=144），exe 时间戳 2026-12-07 15:45
- V2 六处标识全部落地：`voice-worker.mjs` 模块存在、`VOICE_WORKER_CODE` 常驻协议、`VOICE_BUSY` 并发锁、`createVoiceWorker` 接线（wire 两处）、`cycleAiVoiceLimit` 时长切换（app 三处）、`silenceMs >= 2200` 静音断句
- 本机语音依赖（base 模型 + opencc + venv）沿用 0.1.143 就地安装成果，未改动、零联网
