# Mini Browser「网页截图 → 3D 面板」P0 实施报告（2026-12-17）

## 1. 结论

P0 最小闭环已落地：**当前网页截图 → 账号面板「导出 3D」→ WebGL 旋转/缩放预览 → 导出 GLB 或 OBJ+MTL**，全程零联网，只写用户选定的 AI 工作空间。
这是**本地贴图到参数化几何体**，不是 AI 图生 3D；UI 首屏已明确写出边界。

## 2. 架构与数据流

```
[渲染层] 账号面板 [导出 3D]
  → model3d-panel.cjs 打开面板（独立脚本，不撑大 app.js）
  → omni.screenshot(tabId) 拿当前视图 PNG
  → model3dExport({ preview:true }) 取几何 → model3d-viewer.js 手写 WebGL 预览
  → model3dExport({ format:'glb'|'obj' }) 落盘
[IPC] aichat/wire.mjs 的 registerUiHandler + uiHandler（assertTrustedSender）
[域] electron/model3d/：geometry → glb / obj → service（路径安全 + 审计）→ privacy
[存储] AI 工作空间：GLB 或 OBJ + MTL + 贴图，同名自动 -1/-2，不覆盖
```

- `main.mjs` **零改动**；接线全在 `aichat/wire.mjs`。
- 顶层 IPC 门面仍是 **12 键（4 元信息 + 7 域 + legacy）**；新通道落在 `workspace` 域（`model3dStatus` / `model3dExport`），没有新增独立顶层域，避免破坏 IPC 契约棘轮。规划文档里的独立 `model3d` 域因此未采用，功能等价。
- 预览几何和导出几何共用 `buildPanel()`，通过 `preview:true` 走同一条 IPC，避免「预览对、导出错」。
- 无 WebGL 环境自动显示 2D 贴图，仍可导出。

## 3. 文件清单

**新增**
- `electron/model3d/{geometry,glb,obj,service,privacy,index}.mjs` + `index.d.mts`
- `model3d-viewer.js`（手写 WebGL：着色器 / 拖拽旋转 / 滚轮缩放 / 重置 / 2D 降级）
- `model3d-panel.cjs`（面板 UI：截图、厚度/边框、格式选择、导出）
- `scripts/check-model3d.mjs`（35 项自检）
- 本报告

**修改**
- `electron/aichat/wire.mjs`：注册 `model3d:status` / `model3d:export`
- `electron/preload.cjs`：workspace 域暴露两个白名单通道
- `app.js`：账号动作分发 `model3d` + 8 行薄接线
- `index.html`：账号面板入口、两个独立脚本、CSP 注释
- `app.css`：`.model3d*` 样式（全部走 `var(--*)` token）
- `demo/server.ts`：Web 完整模式静态资源路由
- `package.json`：`model3d:check`；`scripts/verify-all.mjs`：并入 fast 门禁
- `test/ipcFacade.test.ts`、`scripts/check-security.mjs`：旧平铺键 391 → 393
- `docs/MiniBrowser-未完成任务规划-20261216.md`：U14 标记 P0 已实施

## 4. 验证结果（已实测）

| 检查 | 结果 |
| --- | --- |
| `node scripts/check-model3d.mjs` | **35/35 PASS**：几何 24 顶点/12 三角、UV/法线合法、GLB chunk 与内嵌贴图回读、OBJ/MTL 引用一致、路径越界清洗、同名不覆盖、NO_WORKSPACE、零网络调用、审计字段最小化、预览/导出同源、接线与 UI 静态核对 |
| `node scripts/app-line-budget.mjs` | PASS 28488 < 28532（面板逻辑迁出后） |
| `node scripts/check-ui-tokens.mjs` | **194/194 PASS**（新增样式全部用 token） |
| `node scripts/check-security.mjs` | 24 PASS / 3 WARN / 0 FAIL（WARN 为旧安装包哈希未同步，未打包属正常） |
| `npx tsc --noEmit` | PASS |
| `vitest test/ipcFacade.test.ts test/ipcSenderGuard.test.ts` | 14/14 PASS |
| `node scripts/verify-all.mjs --only test` | PASS（补上 Web 演示资源路由后） |
| `node scripts/verify-all.mjs --fast` | **91/96**；本次相关项全 PASS（含 `model3d:check`、`test`、`ui:tokens:check`、`assets:check`、`toolrail:check`、`build:check` 等） |

**未清零的 5 项红灯**：`work:p1:check` / `work:p2:check` / `work:p3:check` / `work:p4:check` / `work:p5:check`。
原因是这四个脚本把 `preload.cjs / app.js / app.css / index.html` 的 SHA-256 钉在旧基线，而工作区在本次任务开始前已有并行会话改动（HEAD 版本哈希也不等于钉值），属**先于本次改造存在的漂移**；本次只额外让 `preload.cjs` 再多 2 个通道。按「不改无关基线」约定未动这 5 个门禁的钉值，需用户决定是否统一刷新基线。

**环境注意**：WorkBuddy 内置 Node 目录里 `node.exe` 被升级移走，`npm run verify:all:fast` 会批量 ENOENT；本报告用系统 Node 直接运行 `node scripts/verify-all.mjs --fast` 得到上述结果。

## 5. 真机验收步骤（未执行，需用户在桌面会话完成）

1. 打开任意网页 → 账号面板 →「导出 3D」。
2. 面板自动截取当前页；拖动旋转 / 滚轮缩放 / 重置视角；调厚度与边框。
3. 分别导出 GLB 与 OBJ+MTL，确认文件落在 AI 工作空间、同名文件未被覆盖。
4. 用 Blender / Unity / 任意 glTF 查看器打开，确认贴图与几何可见。
5. 断网重复一次，确认零出网（抓包无请求）。

> 打包安装前须按 `AGENTS.md` 第 9 条换入 R3 融合版 UI 产物；本次未打包、未安装，避免覆盖用户当前版本。

## 6. 后续阶段

- P1：立方体 / 卡牌 / 书页几何，参数面板扩展，导出产物挂进阶段 1 资产中心。
- P2：深度图视差浮雕、批量导出；仍不接云端 API。
