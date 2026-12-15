# MiniBrowser V3 — 隐私可验证 + 动效档位 + 双态 实施报告

- 日期：2026-12-15
- 依据：《MiniBrowser-首页方案落地判定-20261215.md》§4 V3 / §5 红线
- 范围：纯展示层，不碰数据模型、不新增 IPC、不新增 rAF 循环
- 状态：**源码态，未打包、未安装、未提交**（当前真机仍是 0.1.192）

## 一、落地内容

### 1. 隐私数据流向三栏（零 fetch）
`renderPrivacyPanel()` 在「能力边界」前新增一组：
- 三栏静态说明：**本地处理 / 联网仅搜索词 / 未处理（密码支付私密页）**，明确哪些数据只留本机、哪些只在主动搜索时出网、哪些由网站自身处理；
- 「数据流向说明（只读）」入口：`<details>` 展开纯文本，说明本机内/出网时/不出网/控制权四类流向；
- 零新增 `fetch`、零新 IPC，复用现有 `.set-group` / `.set-row` 样式，只加 `.privacy-flow-*` 最小 CSS（窄屏单列）。

### 2. 动效三档（零新 rAF）
- `mini-browser.motion.v1`：`full`（默认=现状）/ `lite` / `off`，写入 `html[data-motion]`；
- 设置页「外观」组加三档切换；
- `liquid-start.js` 加 `motionOff()` 闸门，在 `frame` / `start` / `resume` 三处生效；
- **切 off 立即 `__liquid.stop()`**，不等下一帧，且 `resume()` 在 off 下不放行；
- CSS 对 lite 收掉循环装饰动画、对 off 再收掉渐变滑块/面板淡入过渡，功能性 hover/focus 保留；
- `prefers-reduced-motion` 兜底仍在。

### 3. 品牌态 / 效率态（手动，不进签名）
- `mini-browser.vibe.v1`：`brand`（默认）/ `focus`，写入 `html[data-vibe]` 与 `page.dataset.vibe`；
- 设置页「外观」组加手动切换，**无频率/次数猜测**；
- CSS `html[data-vibe='focus']` 收敛起始页装饰层，不改尺寸与按钮位置；
- 与 `START_VIEW_KEY` 同为设备级 UI 偏好：**不进 `startPageSig`**，切换时就地改 data 属性、不重建 DOM、不重跑粒子场（守 R9）。

## 二、改动文件

| 文件 | 改动 |
|---|---|
| `app.js` | 新增 `MOTION_KEY/VIBE_KEY` 读写与 `applyUIPrefs/setMotionLevel/setVibe`；`init()` 调 `applyUIPrefs()`；隐私面板三栏 + details；设置页外观组加两组切换与事件绑定 |
| `liquid-start.js` | 新增 `motionOff()` 闸门，`frame/start/resume` 三处接入 |
| `app.css` | 新增 `.privacy-flow-*` 样式与 V3 动效/双态覆盖块（末尾） |
| `scripts/check-v3-ui.mjs` | 新增，12 项静态门禁 |
| `package.json` / `scripts/verify-all.mjs` | 接入 `v3:ui:check` |

## 三、验证

### 静态门禁
`v3:ui:check` **12/12**、`motion:check` **37/37**、`ui:tokens` **194/194**、`settings:check` **59/59**、`app:check` **PASS**、`verify:all:fast` **80/80 ALL_GREEN**（比 V2b 多一项即新门禁）。

### 真机 DOM 回读（隔离 userData）
证据 `.tmp/v3-out8.log` / `.tmp/v3*/v3-evidence.json`，7/7 通过：

| 检查 | 结果 |
|---|---|
| 初始偏好 | `htmlMotion=full` / `htmlVibe=brand` / `pageVibe=brand` |
| 落盘 | 切档后 `motion=vibe=off/focus` 写入 localStorage |
| 切 off 不重建 | `sigSame=true` / `builtSame=true` / `spNodeSame=true` |
| 液态场停帧 | `runningFull=true → 切 off → runningOff=false → resume 后仍 false` |
| 双态不重建 | `htmlVibe=focus` / `pageVibe=focus` / 同一 DOM 节点 |
| 隐私三栏 | 3 栏 + details + 三段文案齐全 |
| 零 fetch | 面板打开前后 `window.__fetches` 均为 0 |

## 四、过程中修掉的真问题

**off 档没有立即停帧**：初版只在 `frame()` 开头加闸门（等下一帧才 stop），且 `resume()` 因 `S.raf` 未清直接返回保留旧帧，导致同步回读 `running()=true`。真机探针抓到后，修为 `setMotionLevel('off')` 立即 `__liquid.stop()`，并加静态断言锁死。这正是「静态断言过了但真机行为不对」的典型——所以 V3 坚持做了真机回读。

## 五、状态与提醒

- 三子项**已实现、未打包、未安装、未提交**；真机仍是 0.1.192，需在下次打包统一入包。
- 工作区累计未提交规模进一步扩大（V1a/V1b/V2a/V2b + 红灯修复 + V3），建议尽快 commit 锁成果。
- `electron/version-meta.json`（buildSeq=192）需随源码一并 `git add`，否则下次 `update:check` 漂移。
