# P2 · 视觉兜底真机验证记录（2026-12-03）

## 一句话结论

**通道可用，闭环已证实**：真实 Electron WebContents 上 `wc.capturePage()` 稳定出图，`wc.debugger` 的 `Input.dispatchMouseEvent` 坐标点击确实触发页面事件并可回读；视觉模型从标注图给出的图像坐标，经 `dpr×zoom` 换算后点击命中目标。探针两轮均 **PASS（5/5 + 6/6）**。

## 通道纠错（与复刻分析不同）

复刻分析建议「复用 `Page.screencastFrame` 取帧 + `Input.dispatchMouseEvent` 坐标点击」。真机核对后：

- `Page.screencastFrame` 属于 **headless 内核子进程的 CDP**（`engine/kernelServer.mjs:753`），而 AI 驾驶模式操作的是 Electron `WebContentsView`——和 P1 的 AX 通道是同一个错位。这条通道在这里用不上。
- 真实取帧走 **`wc.capturePage()`**（项目 d06 GUI 验收已在用，`scripts/d06-gui-real-child.mjs:125-153` 有 `UnknownVizError` 重试范式）；
- 真实坐标点击走 **`wc.debugger.sendCommand('Input.dispatchMouseEvent', …)`**（与 P1 AX 共用 debugger，`isAttached()` 复用、不 detach）；
- 页面内网格标注用 `executeJavaScript` 注入 pointer-events:none 的 overlay，不需要引入任何图像库（项目当前无 sharp/jimp/canvas 依赖）。

## 真机实测数据（Electron 45.3.2 / Chromium）

```
CSS 视口       850 x 592
截图图像       2125 x 1423（PNG 46998 字节）
devicePixelRatio 2.5, zoomFactor 1
scaleX = 2.5, scaleY = 2.4037     ← 不相等
目标真值       CSS (220,208) / 图像 (550,520)
```

**关键坑：`scaleX ≠ scaleY`。** 截图高度（1423）小于 `CSS 高度 × dpr`（592×2.5=1480），差 57 像素；宽度则严格吻合。因此：

- 换算必须用 **`scale = dpr × zoom`（此处 2.5）统一换算 X/Y**，不能用 `image.height / cssHeight` 单独算 Y；
- 视觉模型给的图像像素坐标 `(px,py)` → CDP 坐标 `(px/scale, py/scale)`；
- 这个偏差来自真实窗口/合成器的截图尺寸与布局视口不完全一致，不是探针计算错——真值点击与模型点击都命中，证明该换算规则成立。

## 模型选点闭环（真实跑通）

1. 探针在页面上注入 CSS 网格标注，截图留在 `release/agent-vision-evidence/annotated.png`；
2. 视觉模型读图给出红色按钮中心 **图像坐标 (552,540)**；
3. 按 scale=2.5 换算成 **CSS (220.8,216.0)**；
4. `wc.debugger` 连发 `mouseMoved / mousePressed / mouseReleased`；
5. `executeJavaScript` 回读 `out.textContent === 'TARGET_CLICKED'`（蓝色干扰项未被误点）。

判据全绿：`screenshotNonEmpty / scaleMeasured / debuggerAttachable / coordinateClickWorks / noWrongClick / modelPickRoundTrip`。

## 边界场景实测（滚动 / iframe / 真实站点）

用户要求先摸边界，遂新增 `agent:vision:boundary` 四场景探针。**四场景真值坐标全部 PASS**，其中三个场景额外做了模型选点闭环（看图给坐标 → 点击命中）：

| 场景 |  setups | 真值坐标点击 | 模型选点闭环 | 关键结论 |
|---|---|---|---|---|
| `scroll` | 长页滚到 y≈727 | ✅ `TARGET_CLICKED` | ✅ 图像 (728,1350) → CSS (291.2,540) 命中 | `getBoundingClientRect()` 返回的就是视口坐标，与截图/`Input.dispatchMouseEvent` 同一坐标系；滚动不需要额外偏移补偿。 |
| `iframe-same` | 同端口不同路径 | ✅ `TARGET_CLICKED` | — | CDP 浏览器级输入能穿透 iframe 命中内部按钮；P1 的 `IN_FRAME` 限制只存在于 AX 数字 ref 路径，视觉路径不受影响。 |
| `iframe-cross` | 两个本地端口 | ✅ `TARGET_CLICKED`（postMessage 回传） | ✅ 图像 (1028,728) → CSS (411.2,291.2) 命中 | **跨域 iframe 也能点**——这正是视觉兜底相对 AX 的核心价值。 |
| `live` | `example.com` | ✅ 导航到 `www.iana.org/help/example-domains` | ✅ 图像 (1030,1320) → CSS (412,528) 命中 | 真实复杂站点可用；但目标链接在首屏之下，**必须先滚动到可见**再截图选点。 |

### 边界测试中踩到并修掉的三个测试侧问题

1. **"同源"场景最初用了两个不同端口** —— 端口不同即跨域，子页 `parent.document` 被 SecurityError 拦掉，误判为"点击失败"。改成同端口不同路径后 PASS。这也是同源策略的真机提醒。
2. **真实站点目标在视口外**（`Learn more` 的 y=689 > 视口高 569），首轮 `targetInsideViewport=false` 属于场景设计错，不是通道问题；滚动 260px 后 PASS。
3. **导航销毁执行上下文**：点击链接后 `executeJavaScript` 可能抛错，回退到主进程 `wc.getURL()` 读回结果。

### 缩放比的补充实测

四个场景里 `scaleX=2.5`、`scaleY=2.5009`（首轮基础探针曾出现 2.4037）——说明 Y 偏差随窗口/内容区尺寸变化，**不是固定系数**。再次印证换算必须统一用 `dpr × zoom`，不能从截图高度反推。

### 对抗场景：遮挡层与动态重排（真机回归 PASS）

用户要求补上失败模式。两个场景**不是验证「点击成功」，而是验证「失败可被检出、不会静默误点」**：

| 场景 | 实测数据 | 判据 | 结论 |
|---|---|---|---|
| `overlay` | 目标中心 CSS(290,208) 上 `elementFromPoint` = `veil`；点击回读 `BLOCKED_CLICK`；干净按钮回读 `CLEAR_CLICKED` | `occlusionDetected / occludedClickMisrouted / cleanPointStillWorks` 全 true | 半透明遮罩下的红色按钮**看得见但点不到**——模型必然选错；但点击前用 `elementFromPoint(x,y)` 就能检出遮挡，干净区域仍可正常点击。 |
| `reflow` | 旧点 CSS(290,208)：重排前命中 `target`、重排后命中空；旧坐标点击回读 `init`（点空）；重新截图取新点 (290,358) 后回读 `TARGET_CLICKED` | `reflowDetected / staleClickMissed / freshSnapshotRecovers` 全 true | 截图与点击之间的布局变化会让坐标静默失效；**重新截图取新坐标可恢复**——与 P1 的 `AX_STALE` 语义一致。 |

**失败分类统一契约（已落地到代码，不再是"启示"）**：

P1 的 `AX_STALE` 与 P2 的 `PICK_OCCLUDED` / `VIEW_CHANGED` 归为同一个显式语义族 `RESNAPSHOT_CODES`（`electron/agent/failure.mjs`）：

| code | 来源 | 触发 | retry | hint（按通道分流） |
|---|---|---|---|---|
| `AX_STALE` | P1 真机 | 导航后旧 `eN` 解析失效 | `true` | `{action:"observe", mode:"ax"}` |
| `PICK_OCCLUDED` | P2 overlay | 选点被遮挡层覆盖（`elementFromPoint` 命中 `veil`） | `true` | `{action:"observe"}` |
| `VIEW_CHANGED` | P2 reflow | 截图后布局重排，旧坐标点空且 CDP 不报错 | `true` | `{action:"observe"}` |

- 三者语义一致：**重新取快照即可恢复**，不是死路；差别只在通道——AX 必须回 AX 快照，否则重取的是数字 ref 与 `eN` 不兼容。
- `recoverFrom()` 统一输出 `resnapshot: true`，AI 据此判断下一步重取，而不是换目标硬试。
- `AX_UNAVAILABLE`（读不到语义树）刻意**不在**这个族里：它不是"快照过期"，恢复路径是退回数字 ref。
- 三者都沿用现有 `err` 码体系 + 人工确认闸，不新增独立执行入口；视觉分类在产品化模块 `vision.mjs` 真正落地前只作为失败契约存在，尚无动作触发它们。
- 识别手段仍是真机得出的结论：`PICK_OCCLUDED` 靠点击前 `document.elementFromPoint(cssX,cssY)` 校验；`VIEW_CHANGED` 靠点击前后 `elementFromPoint` 对比或「回读无变化」，**不能只看 CDP 命令 `ok:true`**。

验证：`test/agentFailures.test.ts` 4 项 + `scripts/check-agent.mjs` 1 项统一族断言，`agent:check` 65/65、vitest 15/15（含 P1 AX 11 项）。

### 仍未覆盖

嵌套滚动容器、需登录站点、跨域 iframe 内再滚动、动态内容自动重排（非显式触发）。这些留到产品化实现后按真机回归逐项补。

## 新增脚本

| 文件 | 作用 |
|---|---|
| `scripts/agent-vision-probe-child.mjs`（新增） | Electron 真机子进程：网格标注 → `capturePage()`（带重试）→ 几何测量 → `Input.dispatchMouseEvent` → 回读；支持图像坐标注入。 |
| `scripts/check-agent-vision-probe.mjs`（新增） | 驱动 + 判据，标注图固定留在 `release/agent-vision-evidence/annotated.png`；`--pick=x,y` 传模型坐标。 |
| `scripts/agent-vision-boundary-child.mjs`（新增） | 六场景真机子进程：scroll / iframe-same / iframe-cross / live / overlay / reflow，本地回环服务构造同源与跨域 iframe。 |
| `scripts/check-agent-vision-boundary.mjs`（新增） | 边界驱动 + 判据，截图按场景留档 `<scenario>.png` + `<scenario>-evidence.json`。 |
| `package.json` | 新增 `agent:vision:probe` / `agent:vision:boundary`；刻意不进 `verify:all:fast`（需 GUI）。 |

六个场景的完整用法见 `npm run agent:vision:boundary -- --scenario=<name>`（可追加 `--pick=x,y`）。

用法：

```bash
npm run agent:vision:probe                 # 真值坐标校验通道 + 产出标注图
npm run agent:vision:probe -- --pick=552,540  # 模型给的图像坐标 → 点击 → 回读
```

回归门禁：`npm run verify:all:fast` **57/57 ALL_GREEN**（165.4s），`main.mjs` 保持 6057/6157 行零改动；eslint 0 error、prettier PASS。

## 安全边界（探针与后续实现都必须保持）

1. 探针只用隔离临时 `file://` 页，不加载 `main.mjs`、不开 agent bridge、不碰用户文件；
2. 正式 P2 落地的坐标点击**仍走动作层同一条审计与人工确认闸**，不得新增独立执行入口；
3. 网格 overlay 是 `pointer-events:none` 的只读标注，不改变页面行为；截图不回传外网；
4. `main.mjs` 保持 6057/6157 行不动，新逻辑放 `electron/agent/vision.mjs` 域模块。

## 未覆盖 / 如实声明

- 只在隔离测试页验证；**真实站点、滚动后坐标、iframe、遮挡/动态内容未测**；
- 模型选点是「人工把坐标喂回探针」，**尚未接自动视觉模型 API**（本轮验证的是可行性链路，不是自动选点器）；
- 安装版仍 0.1.119，本轮未打包、未发布；
- 这是**真机可行性验证**，P2 的产品化模块（截图动作、标注、坐标动作、失败分类、门禁）尚未实现。

## 下一步（P2 实现落点）

1. 新建 `electron/agent/vision.mjs`：`capture()`（capturePage + 重试）、`annotate()`（网格 overlay）、`toCdpPoint(imageX,imageY,scale)`、`clickAt(point)`（CDP 鼠标事件）、`readback()`；
2. `actions.mjs` 增 `see`（回标注图 + 几何）与 `clickAt`（坐标动作，走人工确认闸）；
3. 失败分类沿用现有 `err` 码体系，补 `VISION_UNAVAILABLE` / `PICK_OUT_OF_VIEWPORT`；
4. 验收口径仍是「截图 → 标注 → 选点 → 坐标点击 → 回读」完整闭环，不只看 `ok:true`。
