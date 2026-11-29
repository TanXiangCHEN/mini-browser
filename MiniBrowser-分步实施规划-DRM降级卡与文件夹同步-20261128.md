# MiniBrowser 分步实施规划：DRM 降级卡 + 端到端文件夹同步

> 性质：**实施规划**。决策依据见《MiniBrowser-方向决策-DRM与端到端同步-20261128.md》。
> 规划日期：2026-11-28　｜　基线版本：0.1.76　｜　本轮只规划，未改代码。
> 口径：`源码存在 ≠ 门禁通过 ≠ 已打包 ≠ 已安装验证`；每步带门禁与回退，任何一步红了不进下一步。

---

## 0. 总览

两条工作流，**互不阻塞、可并行**；总计 2–3 个工作日。

| 工作流 | 内容 | 步数 | 预估 | 风险面 |
|---|---|---|---|---|
| 一（DRM-C） | EME 检测 + 中文解释卡 + 按站点记忆 | 4 步 | 0.5–1 天 | 低（只读包装 + UI 卡片） |
| 二（同步-A） | E2E 加密文件夹同步（零后端） | 6 步 | 1–2 天 | 中（涉及数据写盘，全程本地） |

**执行顺序建议**：工作流一先做完（当天可见成果），工作流二随后严格按 S1→S6 顺序。
若两条并行，工作流二的 S1/S2（纯函数层）与工作流一不共享文件，无冲突。

---

## 1. 工作流一：DRM-C（4 步）

### D1　DRM 识别纯函数 + 单测 ✅ 已完成（2026-11-28）

> 落地：`electron/drm/detect.cjs`（isDrmKeySystem / drmVendorLabel / drmCardText）+
> `test/drmDetect.test.ts`（11 用例）。门禁实测：`npm test` 全绿（vitest 含新增 11 例 + android 89 例）、
> prettier 干净、eslint 0 error。设计微调：分类逻辑收敛为「ClearKey 除外皆 DRM」，
> 已知家族列表只用于厂商标签；点边界匹配防 `com.widevinescam` 误标（有专例守住）。

| 项 | 内容 |
|---|---|
| 改动 | `electron/privacy/inject.cjs`（或新建 `electron/drm/detect.cjs`）：`isDrmKeySystem(ks)` 识别 `com.widevine.*` / `com.microsoft.playready` / `org.w3.clearkey` 之外的加密体系即视为 DRM 提示对象；`drmCardText(keySystem)` 生成卡片文案 |
| 为什么先它 | 纯函数先进 vitest，后续注入层只做接线 |
| 门禁 | `npm test` 新增用例：宽匹配 Widevine 各子版本串；**ClearKey 不触发卡片**（它是明文调试体系，误报会骚扰正常站点） |
| 回退 | 纯新增，无回退成本 |

### D2　主世界 EME 包装

| 项 | 内容 |
|---|---|
| 改动面 | `electron/privacy/inject.cjs` 的 `buildMainWorldSource()` 增加一段：包装 `navigator.requestMediaKeySystemAccess`，**先调原始实现**，仅当 reject 且识别为 DRM 体系时 `postMessage` 通知隔离世界，然后**原样 rethrow 同一个错误对象** |
| 铁律 | 站点脚本可见行为与原生**逐字一致**——只许追加通知，不许吞错、改错、延迟 |
| 依据 | 主世界注入已有成熟先例：`engine.mjs:50` 引 `buildMainWorldSource`，由主进程 `WebFrameMain.executeJavaScript` 注入每个子 frame（`content-preload.cjs:2204` 注释即此机制） |
| 门禁 | `privacy:test` 通过；新增用例：mock `requestMediaKeySystemAccess` reject → 断言 postMessage 发出 **且** reject 对象 identity 不变 |
| 回退 | 注入源码内以开关包裹，默认开；关闭即回到现状 |

### D3　IPC 链路 + UI 卡片 + 按站点记忆

| 项 | 内容 |
|---|---|
| 改动面 | ① 隔离世界（`content-preload.cjs`）监听 postMessage → `ipcRenderer.send('drm:detected', {url, keySystem})`（沿用 `grabber:set-dock-pos` 同款通道模式）；② 主进程 `ipcMain.on` 收到后按 webContents 反查标签，转发 UI 窗；③ `app.js` 内容区顶部出**非阻断卡片**：文案 + 「知道了」+ 「不再提示此站点」；④ 记忆落 `userData/drm-muted.json`（沿用 `proxy.json`/`grabber.json` 的 userData JSON 先例），按 origin 存 |
| 安全 | 主进程对 `drm:detected` **不做信任校验以外的任何动作**——它只触发 UI 提示，不触达文件/网络；URL 仅用于 origin 提取与展示，展示前过 `escapeHtml` |
| 门禁 | 新增断言：构造 reject 的测试页 → 卡片出现；正常视频站（无 EME 调用）→ 无卡片（防回归） |
| 回退 | 卡片纯增量 UI；记忆文件缺失时视为空表，行为即现状 |

### D4　门禁纳入 + 真站人工验证

| 项 | 内容 |
|---|---|
| 改动 | 新增 `scripts/check-drm-card.mjs` 进 `verify:all:fast`；README/能力清单补一行 |
| 人工验证 | 已装版访问 Netflix 试播页（或本地构造 EME 测试页）→ 截图取证 |
| 验收口径 | 解释卡出现；控制台无新增错误；「不再提示」重启后保留；`perf:e2e` 无回归 |

---

## 2. 工作流二：端到端文件夹同步（6 步，严格顺序）

### S1　加密层 + 单测

| 项 | 内容 |
|---|---|
| 改动 | `electron/account/syncCrypto.mjs`（新）：`deriveKey(passphrase, salt)`（**复用 vault 的 scrypt 参数与模式**，`engine.mjs:70` 先例）、`encryptSnapshot(snapshot, key)` → `{v:1, kdf:{salt}, iv, ct}`、`decryptSnapshot(box, key)` |
| 铁律 | 口令**不出设备、不落盘**；口令只活在设置页输入框 → 主进程内存，进程退出即消失（首期不支持免密常驻，刻意取舍） |
| 门禁 | vitest 用例：① 加密→解密往返一致；② **密文 JSON 全文不含明文 URL/标题**（防回归成明文落盘的关键断言）；③ 错口令解密明确报错而非静默；④ tamper 一个字节 → GCM 校验失败 |
| 回退 | 纯新增模块 |

### S2　`createFolderAdapter` + 双设备模拟单测

| 项 | 内容 |
|---|---|
| 改动 | `electron/account/sync.mjs` 追加导出 `createFolderAdapter(dir, deviceId)`：<br>· `push`：只写 `snapshot-<本deviceId>.enc.json`，**write-then-rename** 保证单文件原子；<br>· `pull`：读目录下**所有** `snapshot-*.enc.json`，逐个解密后交上层 `mergeSnapshots` 折叠；<br>· 单个文件 JSON 损坏/密文不完整 → **跳过该文件并记日志**，不让网盘同步到一半的半成品毁掉整轮同步 |
| 为什么不复用单文件 rev 语义 | 文件层面没有原子的 check-then-write，两设备同时写单文件会竞态；每设备一文件后**写无竞态**，收敛由墓碑 + 逻辑时钟保证 |
| 门禁 | vitest：两个临时目录互拷模拟双设备——A 增书签 → B 可见；B 删除 → A 同步后消失**且不复活**（墓碑）；A、B 并发各写 → 收敛到同一结果；混入一个半截文件 → 同步仍完成 |
| 回退 | 纯新增导出，不被接线则无行为变化 |

### S3　主进程接线 + 配置持久化

| 项 | 内容 |
|---|---|
| 改动 | `register.mjs`：`cfg.mode` 增加 `"folder"` 分支，`ensureAdapter()` 构造 folder 适配器；新增 `account:setSyncDir`（经 `assertTrustedSender` 守卫，沿用现有 `wrap` 模式）；配置落 `userData/sync.json`（目录路径 + mode），**口令不落盘** |
| 安全 | `setSyncDir` 校验：路径必须存在且可写；拒绝系统目录（`C:\Windows` 等）——只允许用户显式选择的目录 |
| 门禁 | `account:check` 扩展：folder 模式端到端走一遍 `account:sync`（pull→merge→push） |

### S4　设置页 UI

| 项 | 内容 |
|---|---|
| 改动 | 设置 → 账号区（`account:status` 已控制入口显隐）：①「选择同步目录」按钮 → `dialog.showOpenDialog`（`main.mjs:4192` 有先例）建议指向网盘目录；② 口令输入框（type=password，**含强警告文案**：口令丢失 = 同步数据不可恢复）；③「立即同步」按钮 + 状态行（上次同步时间 / 设备数 / 结果） |
| 文案红线 | 必须明示：同步内容是**密文**；历史**永不**同步（守住 `SYNC_KINDS` 边界）；目录里看到一堆 `.enc.json` 是正常现象 |
| 门禁 | `app:check` 增加设置区渲染断言 |

### S5　自动同步时机

| 项 | 内容 |
|---|---|
| 改动 | 两个触发点：① 启动完成且配置了目录 → 延时 10s 同步一次；② 书签/设置变更 → **debounce 30s** 后同步（沿用 UI 侧既有防抖先例） |
| 克制 | 不做实时监听目录变化（网盘写回时会触发抖动，收益不抵复杂度）；失败静默记日志，UI 状态行显示「上次失败」不弹窗 |
| 门禁 | 单测断言 debounce 合并（连续 5 次变更只触发 1 次同步） |

### S6　门禁纳入 + 真机验证

| 项 | 内容 |
|---|---|
| 改动 | 新增 `scripts/check-sync-folder.mjs` 进 `verify:all:fast`（双临时目录全流程 + 密文检查）；文档同步（README 能力清单 + 决策文档状态回写「已落地」） |
| 真机验证 | 本机指定一个真实网盘目录 → 打包安装 → 加书签 → 等网盘回写 → 用**便携模式第二实例**（或另一台机器）验证拉取 |
| 验收口径 | §3.5 决策文档五条全过；`verify:all:fast` 全绿 |

---

## 3. 依赖与顺序图

```text
工作流一（DRM-C）          工作流二（同步-A）
                                       
D1 纯函数                   S1 加密层 ──┐
   │                        │          │ 纯函数层互不依赖，
D2 主世界包装               S2 文件夹适配器 ┘ 可与 D1–D3 并行
   │                        │
D3 IPC+卡片+记忆            S3 主进程接线
   │                        │
D4 门禁+真站验证            S4 设置页 UI（可与 S5 换序）
                            S5 自动同步时机
                               │
                            S6 门禁+真机验证

汇合点：两条都完成后跑一次完整 verify:all + 打包 + 覆盖安装验收，
        然后回写决策文档状态（「已决策」→「已落地 0.1.77」）。
```

**硬性顺序约束**：S1→S2→S3 不可乱（每层依赖上一层的导出）；S4 依赖 S3 的 IPC；S6 依赖全部。
**无共享文件**：工作流一改 `inject.cjs` / `content-preload.cjs` / `app.js` 卡片段；
工作流二改 `account/*` / `app.js` 设置段——`app.js` 两处不相邻，冲突风险低。

---

## 4. 风险登记与回退

| 风险 | 等级 | 缓解 | 回退 |
|---|---|---|---|
| 主世界包装改变站点可见行为 | 高（若发生） | D2 铁律 + reject identity 断言 + 真站验证 | 注入开关关闭即现状 |
| 网盘半成品文件被读取 | 中 | write-then-rename + 坏文件跳过（S2 内置） | 坏文件只影响该文件，不扩散 |
| 用户忘口令 | 中 | 口令不可恢复是 E2E 的固有属性；UI 强警告 + 建议抄录 | 无技术回退（设计使然），文案必须讲清 |
| 同步把旧数据合并回来 | 中 | 墓碑机制 + 90 天清理窗口（`pruneTombstones` 已有） | S2 单测锁住「删除不复活」 |
| 同步目录误选系统目录 | 低 | S3 路径校验白名单思路 | `setSyncDir` 拒绝即无写入 |
| 两工作流同时改 `app.js` | 低 | 改动区域不相邻；先合并先到的那条 | git 层面正常解决 |

---

## 5. 验收总表（做完打勾用）

**DRM-C**：

- [ ] EME 测试页请求 Widevine → 中文解释卡出现
- [ ] 页面脚本收到的 reject 与原生行为逐字一致（含错误名与 message）
- [ ] 普通视频站无卡片、无控制台新错误
- [ ] 「不再提示」按 origin 记忆，重启保留
- [ ] `check-drm-card.mjs` 进 `verify:all:fast` 且全绿

**同步-A**：

- [ ] 双设备模拟：增、删、并发写三种场景收敛正确，删除不复活
- [ ] 同步目录内文件人工打开：无明文 URL/标题
- [ ] 错口令：明确报错，本地数据无损
- [ ] 无目录/目录不可写：静默降级 offline，UI 有状态提示
- [ ] 历史未出现在任何同步载荷里（抓 push 内容核对）
- [ ] `check-sync-folder.mjs` 进 `verify:all:fast` 且全绿

**汇合**：

- [ ] `verify:all` 完整档全绿 → 打包 0.1.77 → 覆盖安装 → 真实安装路径回读
- [ ] 决策文档状态回写「已落地」
