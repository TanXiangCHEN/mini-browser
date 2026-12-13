# MiniBrowser 0.1.166 · L8 浮层态产物面板可拖动/关闭 打包验证报告

日期：2026-12-12　｜　基线：0.1.165（L7 预览浮层）　｜　状态：✅ 已打包 + 安装 + 验证

## 1. 诉求与对象
用户截图指出「产物与变更」**列表面板本身**「这个应该能我拖动和关闭」——指带「产物/变更」tab、预览/另存为按钮的那个面板（`#aiArtifactPanel`），**不是** L7 点预览后弹出的内容浮层。三选一确认后按推荐方案实施。

## 2. 根因与改动
- **根因**：浮层态下面板被 CSS 钉死右下角（`position:absolute; right/bottom`），只能靠底部工具栏 ▤ 再点一次关闭，面板自身无拖动、无 × 按钮。
- **改动**（`main.mjs` 零改动，不动产物渲染管道）：
  - 浮层态把 `.ai-ext-head` 当拖拽把手，pointer 事件**委托绑在静态容器** `#aiArtifactPanel`；拖动中只改 inline left/top，松手才落盘。
  - 关键坑：面板内容每次 render 重建、顶层 wire 时动态节点不存在 → 在 `renderAiArtifactPanel()` 末尾补绑 `aiArtifactWireFloat()`（幂等）。
  - 头部新增 × 按钮；抽 `closeAiArtifactFloat()` 让 ▤ / 结果区 × / 头部 × 三处收起口径统一。
  - localStorage `mini-browser.ai-artifact-float.v1` 存 `{left,top}`，视口钳制，双击头部复位。
  - **停靠三列态不变**：JS 守卫跳过拖拽、CSS 隐藏头部 × 并复位把手。
  - CSS 全走既有 token，带 reduced-motion 兜底，可整块回滚。

## 3. 验证结果（全部实测）
| 项目 | 结果 |
|---|---|
| `aichat:check` | 238/238（+1 条 L8 接线断言） |
| `ui:tokens:check` | 136/136（+4 条 L8 契约） |
| 真机 `l8:ui:check` | **11/11 ALL PASS**（源码态 + 打包态各一遍） |
| 回归 `l7:ui:check` / `l6:ui:check` | 15/15 / 7/7，未破坏 |
| `verify:all:fast` | 61/62；唯一 FAIL 为历史截图 `.screenshots/p3-hero-1366x768-veil.png`，与本次无关 |
| `package:hash` | 226/226 包内与源码一致，15 PASS/2 WARN |
| `update:check` | 9/9，buildSeq=166 通道自洽 |
| 安装哈希 | app.js / app.css / index.html 与解包逐字节一致 |
| `installed:check` / `installed:desktop` / `installed:mcp` | 全 PASS |

L8 真机 11 项：面板打开、头部 × 挂载、拖拽落盘、× 关闭、重开沿用记忆、越界钳制、双击复位、停靠态不拖（另含 panelMounted / floatMode / 位置记忆一致性）。口径：DOM / pointer 事件后状态回读，非真人观感。证据 `release/l8-ui-evidence/after.json` 与 `after-packed.json`。

## 4. 安装包
- 路径：`release/MiniBrowser-0.1.166-20261212044125-nsis.exe`
- 大小：150.1 MB　｜　sha256：`1b1567ceaa126ea19515d4a7d9972f7571346a3cfbe5afa91ad6ed9d1711581c`
- 签名：未签名（本机自用已知取舍；分发需 OV/EV 证书）
- buildSeq：166　｜　包清单 226/226，可回滚版本 3 个
- 静默安装 `/S` 退出码 0，安装版版本已核对为 0.1.166，已启动 4 进程供人工验证。

## 5. 人工验证指引
打开 AI 对话 → 点底部工具栏 `▤` 打开「产物与变更」面板（需处于浮层态：非全屏或窄窗口；宽屏全屏会停靠为第三列，此时面板本身不可拖，属预期）→
- 按住面板顶部标题栏拖动位置；
- 点标题栏右侧 × 关闭；
- 再点 `▤` 重开，应停在记下的位置；
- 双击标题栏回到右下角默认位置。

## 6. 说明
- 打包沿用历史坑预案：`engine/` 与 `win-unpacked/` 同盘归档到 `release/.old/`（零删除）后再构建，未触发批量删除保护。
- 本次改动**未提交、未推送**；`electron/version-meta.json`（buildSeq=166）待确认后随源码 commit。
