# Mini Browser「网页截图 → 本地 3D 模型并导出」功能规划（2026-12-17）

> 需求来源：用户提供 Tripo Studio 生成页（https://studio.tripo3d.com/workspace/generate/… ），
> 问能否用于优化迷你浏览器。经确认路线为 **本地预览 + 导出**、输入源为 **当前网页截图**、**全程零联网**。
> 本文只做规划，不含代码实现；确认后再按阶段落地。

## 0. 结论与能力边界（先说实话）

**能做**：把当前网页截图作为贴图，贴到参数化的基础 3D 几何体（带厚度的相框 / 屏幕面板 / 立方体 / 卡牌），
在浏览器内用 WebGL 实时旋转预览，调厚度、边框、材质，导出 **GLB（glTF 2.0）** 与 **OBJ + MTL**
到本地 AI 工作空间。导出的模型可被任意 3D 软件（Blender / Unity / Tripo 上传入口）打开。

**不能做（必须写进 UI，避免期望错位）**：纯本地没有 AI 推理，**无法从一张图重建出任意 3D 几何**——
那是 Tripo 云端付费服务的核心价值（它要上传图片到服务器、要账号和额度）。本项目是 local-first、
未登录全功能可用、云同步默认关，不引入任何出网依赖。

| 用户想要 | 本地能做到 | 对应形态 |
| --- | --- | --- |
| 网页变 3D | 截图贴到带厚度的 3D 面板/立方体 | P0 默认「屏幕面板」模型 |
| 导出给 3D 软件 | 手写 glTF 2.0 二进制 + OBJ/MTL | P0 导出 |
| AI 图生 3D 模型 | 不能，除非接云端（用户未选） | 明确告知，留接口不接线 |
| 后处理（重拓扑/贴图/PBR/动画） | 不能 | 导出后交给外部软件 |

## 1. 参考对象拆解（Tripo 可借鉴的部分）

Tripo Studio 生成页的信息架构值得借鉴的是**工作流分层**，不是它的云端内核：

```
上传图片 → 生成模型 → [智能拆分/部件补全] → [重拓扑/智能UV] → [贴图生成/PBR/放大] → [动画] → 发送至3D软件
```

可映射到本地版：

```
网页截图 → 选基础几何体 → 贴图/参数调节 → WebGL 预览 → 导出 GLB/OBJ → 外部软件或 Tripo 再加工
```

借鉴点：①「一步一阶段」的清晰流程条；②每个阶段可跳过/回退；③导出是显式终点。
不借鉴：会员横幅、积分墙、云端配额话术（与 local-first 定位冲突，与 AskGo 借鉴时的判断一致）。

## 2. 架构设计（遵守项目红线）

### 2.1 分层与数据流

```
[渲染层] app.js 导出按钮
   ↓ window.omnibox.model3d.*（preload 白名单通道）
[IPC 层] electron/aichat/wire.mjs 内 registerUiHandler（assertTrustedSender）
   ↓
[域模块] electron/model3d/（零 electron 依赖、依赖注入、纯函数优先）
   ├─ screenshot-source.mjs  把 tab:screenshot 结果规范化为贴图（格式/尺寸/大小上限）
   ├─ geometry.mjs           参数化基础网格（平面带厚度/立方体/卡牌），顶点+UV+法线
   ├─ glb.mjs                手写 glTF 2.0 binary：JSON chunk + BIN chunk，贴图内嵌
   ├─ obj.mjs                OBJ + MTL 文本导出
   ├─ service.mjs            统一门面：路径安全 + 格式分派 + 落盘（仿 docgen）
   └─ privacy.mjs            assertNoNetwork：本地路线禁止任何出网，调用即抛
   ↓
[存储] 用户选定的 AI 工作空间目录（realpath 越界拒 + 同名不覆盖）
```

渲染层另加独立文件 `model3d-viewer.js`（仿 `liquid-start.js` 独立引入，不撑大 app.js）：
手写 WebGL 顶点/片元着色器，加载本地几何体 + 贴图，支持拖拽旋转 / 滚轮缩放 / 重置视角。
**不引入 three.js**（项目 14 个依赖无图形库，红线"不擅自引入重型库"）。

### 2.2 为什么这样分层

- **main.mjs 零改动**：当前已 6175 行（超棘轮上限 6157，系并行会话所致，不属本规划修复范围）。
  接线全部放进已被 main 一行 import 的 `electron/aichat/wire.mjs`，与阶段 1 资产中心同一模式。
- **零 electron 依赖**：域模块用 fs/path/几何计算注入，Node 直接可跑自检，符合 S/A 线既有纪律。
- **导出安全复用 docgen 范式**：只写用户选过的 AI 工作空间，`realpath` 越界一律拒，同名自动加 `-1/-2`，
  渲染层拿不到任意路径写能力。
- **隐私比学术更严**：本地路线根本不需要出网，`assertNoNetwork` 在任何 fetch/http 前抛错，
  审计只记归因（格式/字节数/时间），不记截图正文或路径。

### 2.3 截图来源（已确认落点）

- `electron/preload.cjs:204`：`screenshot: (tabId) => ipcRenderer.invoke('tab:screenshot', { tabId })`
- `electron/main.mjs:4635`：注册 `tab:screenshot`
- 规划复用此通道拿当前视图截图，落为贴图；**不做整页 DOM 抓取**（避免抓到登录态/个人数据）。

## 3. 分阶段实施

### P0 — 最小闭环（可验证）

1. 域模块 `electron/model3d/`：`geometry.mjs`（屏幕面板：宽高比来自截图、可设厚度/边框）、
   `glb.mjs`、`obj.mjs`、`service.mjs`、`privacy.mjs`、`index.mjs` + `.d.mts`。
2. UI：账号面板/产物区新增「导出 3D」入口；`model3d-viewer.js` 手写 WebGL 预览（旋转/缩放/重置）。
3. 接线：`wire.mjs` 注册 `model3d:export` / `model3d:status`；`preload.cjs` 暴露白名单通道。
4. 导出：GLB（贴图内嵌 PNG/JPEG）+ OBJ+MTL，落用户选的 AI 工作空间，同名不覆盖。
5. 自检：`scripts/check-model3d.mjs`（几何顶点/UV 合法性、GLB chunk 结构、
   OBJ/MTL 语法、路径越界拒、同名不覆盖、零出网断言），并入 `verify:all:fast`。
6. **验收**：`model3d:check` 全绿；`verify:all:fast` ALL_GREEN；真机截图 → 预览 → 导出 GLB，
   用外部 3D 工具或 `node` 解析回读确认贴图与几何有效。

### P1 — 几何体扩展与体验

- 基础几何体增加：立方体（六面贴图）、卡牌（圆角倒角）、书页（对开）。
- 参数面板：厚度、边框色、粗糙度、双面/单面、背景透明。
- 产物挂接阶段 1 资产中心（`assets.mjs` 增加 `source: 'model3d'` 投影条目），可从「我的内容」回溯。
- 自检扩展：每种几何体的法线朝向、UV 不越界、导出往返一致。

### P2 — 深度/多图（可选，仍本地）

- 利用截图 + 用户提供的深度图做简易视差浮雕（位移贴图），不做 AI 重建。
- 批量导出：一次截图集 → 多个面板模型。
- **不做**：云端 API 对接、账号体系、额度/积分（除非用户未来明确改选云端路线）。

## 4. 隐私与红线清单（交付前逐条自查）

| 项 | 约束 |
| --- | --- |
| 出网 | 零请求；`assertNoNetwork` 在任何 fetch/http/websocket 前抛错 |
| 截图 | 只用当前视图 `tab:screenshot`，不抓整页 DOM / Cookie / 表单值 |
| 落盘 | 只写用户选的 AI 工作空间；realpath 越界拒；同名不覆盖 |
| 审计 | 只记 at/event/format/bytes/ok，不记截图正文、路径、标题 |
| 主进程 | `main.mjs` 零改动，逻辑拆 `electron/model3d/` 域模块 |
| IPC | 全部走 `registerUiHandler` + `assertTrustedSender`；不裸写 `ipcMain.handle` |
| 依赖 | 不新增第三方图形库；WebGL 手写，GLB/OBJ 手写（仿 docgen 手写 ZIP/OOXML） |
| 视觉 | 复用现有 CSS token（`var(--...)`），不写死颜色；兼容 29 主题与 reduced-motion |
| 防错 | 每修一次错误补一条自检项（第二层）；写盘失败 fail-closed；非法输入静默降级 |

## 5. 文件清单（规划，确认后实施）

**新增**

- `electron/model3d/{geometry,glb,obj,service,privacy,index}.mjs` + `index.d.mts`
- `electron/model3d/model3d.selftest.mjs`（node:test，注意不能叫 `*.test.mjs`，会被 vitest 扫到）
- `model3d-viewer.js`（渲染层独立 WebGL 查看器）
- `scripts/check-model3d.mjs`（门禁驱动）
- `MiniBrowser-网页截图导出3D模型-实施报告-YYYYMMDD.md`（实施后）

**修改**

- `electron/aichat/wire.mjs`（import + registerUiHandler，零改 main）
- `electron/preload.cjs`（暴露 `model3d:*` 白名单通道）
- `app.js` / `index.html` / `app.css`（入口 + 面板，最小改动）
- `package.json`（`model3d:check` script）
- `scripts/verify-all.mjs`（并入 fast 门禁）
- `docs/MiniBrowser-未完成任务规划-20261216.md`（追加 U14 条目，不造近似名文件）

## 6. 验收标准

1. `npm run model3d:check` 全绿（含零出网、路径越界、导出结构断言）。
2. `npm run verify:all:fast` ALL_GREEN，无回归。
3. 真机：打开任意网页 → 截图 → 选「屏幕面板」→ WebGL 可旋转预览 → 导出 GLB + OBJ。
4. 回读：用 Node 解析导出的 GLB（JSON+BIN chunk）与 OBJ/MTL，确认贴图内嵌、几何/UV 有效。
5. 隐私：断网状态下全流程可用；抓包确认零出网请求。
6. 若未来要接 Tripo 云端，另起规划，复用 `scholar/privacy.mjs` 的"默认关 + 双白名单 + 审计 + 回滚"模板。

## 7. 风险与未定项

- **期望管理**：最大风险是用户以为"本地能 AI 图生 3D"。UI 首屏必须一句话讲清"贴图到基础模型，非 AI 重建"。
- **GLB 手写复杂度**：贴图内嵌涉及 bufferView/accessor/image/sampler/material 关联，需对照 glTF 2.0 规范逐项自检；如 P0 做不完，可先只出 OBJ+MTL（更简单），GLB 作为 P0.5。
- **WebGL 在无 GPU 环境**：需提供 2D 降级（显示贴图预览 + 提示），不让功能白屏。
- **main.mjs 已超棘轮**：本规划不碰它；若并行会话继续增加，需在提交前统一处理（不属本功能范围）。
