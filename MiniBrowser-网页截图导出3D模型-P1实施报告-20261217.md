# Mini Browser「网页截图 → 3D 模型」P1 实施报告（2026-12-17）

## 1. 结论

P1 在 P0 最小闭环之上完成三件事：**① 几何体扩展到四种**（屏幕面板 / 立方体 / 圆角卡牌 / 对开书页）；**② 参数面板支持材质**（边框色、粗糙度、单双面、透明背景）并贯穿 WebGL 预览与 GLB/OBJ 导出；**③ 导出产物挂接阶段 1「我的内容」**，可从资产库回溯。全程仍零联网、只写用户选定的 AI 工作空间，`main.mjs` 零改动。

仍是**本地贴图到参数化几何体**，不是 AI 图生 3D；边界说明保留在面板首屏。

## 2. 架构与数据流

```
[渲染层] model3d-panel.cjs：几何选择 / 厚度 / 边框 / 边框色 / 粗糙度 / 透明 / 单双面
  → omni.screenshot(tabId) → 当前视图 PNG
  → model3dExport({ preview:true, params:{ kind, material } }) → 同一几何 + 材质给预览
  → model3d-viewer.js：双 program（正面贴图 + 侧边纯色），拖拽旋转 / 滚轮缩放 / 重置
  → model3dExport({ format:'glb'|'obj' }) → 落盘
[IPC] aichat/wire.mjs 的 registerUiHandler（P1 未新增顶层键）
[域] electron/model3d/：
  geometry（buildPanel/Cube/Card/Book + buildGeometry 分派 + validateWinding）
  → glb（按 groups 输出多 primitive + 材质）/ obj（按 groups 输出 usemtl）
  → service（路径安全 + onExported 登记回调）→ privacy → registry（导出登记）
[存储] AI 工作空间：模型文件；userData/model3d/exports.jsonl：仅归因登记（无路径/无正文）
[回溯] createAssetIndex({ listModel3D }) → source:'model3d' → 「我的内容」筛选「3D 模型」
```

- P0 的 `buildPanel`、`status()`、两条 IPC 通道、preload 契约**完全未动**；P1 全部是增量。
- **预览与导出同源**：`preview:true` 与导出走同一个 `buildFromArgs`，几何和材质参数一致，杜绝「预览对、导出错」。
- **零出网**：`assertNoNetwork` 仍在预览/导出入口；`registry.mjs` 只用注入的 `node:fs`，无网络 API。
- **隐私**：登记 JSONL 只含 `id/name/kind/format/bytes/files/createdAt`，不含截图正文、贴图内容或工作空间绝对路径；资产投影再剥一层，只回归因。

## 3. 文件清单

**新增**
- `electron/model3d/registry.mjs`：零依赖导出登记（JSONL 追加、200 条有界、fail-soft、`listPublic()` 无路径投影）

**修改**
- `electron/model3d/geometry.mjs`：新增 `buildCube`（六面贴图）/`buildCard`（圆角倒角 + 材质分组）/`buildBook`（对开双页）/`buildGeometry` 分派/`GEOMETRY_KINDS`/`validateWinding`；`validateGeometry` 接入朝向自检；`buildPanel` 仅补 `groups` 字段（顶点顺序不变）
- `electron/model3d/glb.mjs`：`buildGlb` 新增 `material`；按 `groups` 输出多 primitive / 多材质（正面贴图 + 侧边纯色）；`hexToFactor`；粗糙度/双面/透明写入 GLB。不传 material 时保持 P0 单材质结构
- `electron/model3d/obj.mjs`：`buildObj`/`buildMtl` 支持材质参数与分组 usemtl，MTL 输出 Kd/Ns/d
- `electron/model3d/service.mjs`：`buildFromArgs` 按 `kind` 分派；材质白名单收敛 `normalizeMaterial`；成功回调 `onExported`
- `electron/model3d/index.mjs` / `index.d.mts`：导出新 API 与类型
- `model3d-panel.cjs`：几何选择 + 材质控件 + `setMaterial` 接线
- `model3d-viewer.js`：双 program 绘制（固定 attribute 槽位）、`uBorder/uAlpha` 材质 uniform、`setMaterial`、透明混合、销毁清理
- `app.css`：`.model3d-field input[type=color]` / `.model3d-check`（全走 `var(--*)` token）
- `app.js`：资产来源筛选加「3D 模型」；收藏/置顶白名单前缀加 `m3d:`（让 3D 条目可收藏置顶）
- `electron/aichat/assets.mjs`：`ASSET_SOURCES` 加 `model3d`；`createAssetIndex` 新增 `listModel3D` 数据源与投影
- `electron/aichat/wire.mjs`：创建 registry、注入 `onExported` 与 `listModel3D`
- `scripts/check-model3d.mjs`：从 35 项扩到 **59 项**
- `scripts/check-assets.mjs`：收藏白名单同步 + 3D 条目收藏测试
- 本报告；`.workbuddy/memory/2026-12-17.md`：追加 P1 工作记录

## 4. 验证结果（已实测）

| 检查 | 结果 |
| --- | --- |
| `node scripts/check-model3d.mjs` | **59/59 PASS**：四种几何 UV/法线/朝向合法（面板 24v/12t、立方 24v/12t、卡牌 282v/160t、书页 48v/24t）、白名单分派回落、卡牌圆角分组、书页双页、GLB 双 primitive/材质/粗糙度/双面/透明/baseColorFactor、OBJ 双 usemtl、MTL 双材质+Nd/d+Ns、P0 兼容、登记回调只回归因、JSONL 有界无路径、资产投影、接线与 UI 静态核对 |
| `node scripts/check-assets.mjs` | **10/10 组 PASS**：含 3D 条目收藏白名单 |
| `node scripts/check-assets.mjs`（assets:check） | PASS |
| `node scripts/check-security.mjs` | **24 PASS / 3 WARN / 0 FAIL**：WARN 为发版前需重打包的哈希提示 + 未签名（本机自用取舍） |
| `node scripts/app-line-budget.mjs` | **PASS 28489 < 28532** |
| `node scripts/check-ui-tokens.mjs` | **194/194 PASS**，未收敛字号/圆角 0 处 |
| `node node_modules/typescript/bin/tsc --noEmit` | PASS，0 错 |
| `node scripts/verify-all.mjs --fast` | 新增/相关项全 PASS；**91/96**，5 项红灯为 `work:p1/p2/p4/p5` 的 `electron/preload.cjs` 哈希钉值漂移（期望 `527f0be8…`、实际 `b2e5e22c…`） |

### 关于 5 项 fast 红灯（非本次引入）

`work:p1/p2/p4/p5`（及 verify 汇总里的 p3）全部失败在同一条断言：`preload and UI remain unchanged` → `electron/preload.cjs` 哈希不匹配。该哈希变化来自 **P0 阶段**在 `preload.cjs` 暴露 `model3dStatus`/`model3dExport` 两个通道；**P1 完全没有修改 `preload.cjs`**。钉值 `527f0be8…` 是改造前的旧版哈希，任务开始前 HEAD 的实际哈希即已不等于钉值——与 P0 报告记录的结论一致。按项目约定「不改无关基线」，本次未改这些钉值。需要 cleared 时应由发版流程统一重钉，而非在功能 PR 里顺手改。

## 5. 真机验收步骤（待用户执行，本轮未打包未安装）

> 按 AGENTS.md 第 9 条，R3 融合版 UI 是已装版本的真相源，直接 `npm run build` 会覆盖。本轮按约定**不打包、不安装**，避免覆盖当前桌面版本。以下步骤供装新版后验证：

1. 打开任意网页 → 账号面板点「导出 3D」。
2. 面板依次切换四种几何：面板 / 立方体 / 圆角卡牌 / 对开书页，WebGL 应可拖拽旋转、滚轮缩放、重置视角。
3. 调侧边色 / 粗糙度 / 单双面 / 透明背景，预览即时反映（透明背景应看到画布底色透出）。
4. 选 GLB 导出 → 用 Blender / 3D 查看器打开：正面是截图，侧边是设定色，单双面/粗糙度/透明生效。
5. 选 OBJ+MTL 导出 → 三件套齐全，MTL 引用正确贴图与两个材质。
6. 打开「我的内容」→ 筛「3D 模型」，可见刚才的导出条目；可收藏/置顶（只存本机）。
7. 断网状态重复 1–6，确认零联网仍可用。

## 6. 隐私与红线自查

| 项 | 状态 |
| --- | --- |
| 零出网 | `assertNoNetwork` 保留；域模块（含 registry）源码静态扫描无网络调用 |
| 截图 | 只用当前视图 `tab:screenshot`，不抓 DOM/Cookie/表单 |
| 落盘 | 只写 AI 工作空间 + userData 登记；realpath 越界拒、同名不覆盖 |
| 审计/登记 | 只记归因字段；JSONL 与资产投影均无路径、无正文、无令牌 |
| 主进程 | `main.mjs` 零改动 |
| IPC | 全部 `registerUiHandler` + `assertTrustedSender`，未新增顶层键 |
| 依赖 | 无第三方图形库，WebGL/GLB/OBJ 全手写 |
| 视觉 | 新增样式复用 `var(--*)` token，ui-tokens 194/194，兼容 29 主题与 reduced-motion |
| 防错 | 每类几何加法线朝向 + UV 自检；非法参数夹紧/回落；登记写失败 fail-soft 不阻断导出 |
