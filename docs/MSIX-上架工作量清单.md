# Mini Browser → Microsoft Store（MSIX）工作量清单

> 2026-11-27 基于当前仓库（main @ 4a38421，0.1.76）实读代码 + 官方文档核对。
> 目标：列出「把现有 Electron NSIS 工程改成可提交商店的 MSIX 包」的全部工作项、涉及文件、验收标准与风险。

## 0. 结论先行

**可行，但需要一次双轨改造**：保留 NSIS 版自用/官网分发，新增独立的商店版构建开关。代码改造约 **10–14 人时**，外加用户本人完成开发者账号与材料（约 30 分钟 + 审核 1–2 工作日），以及微软认证 1–3 工作日。

三个必须先解决的代码点：
1. **自更新闭环**（下载 exe + `spawn /S`）在商店版必须彻底关闭；
2. **`setAsDefaultProtocolClient`** 在 MSIX 下不可靠，要改为 manifest 声明；
3. **userData 路径变化**（MSIX 目录虚拟化 + 重定向）会让商店版与 NSIS 版数据隔离，需要验证或迁移方案。

一个最大的审核不确定点：商店对「Electron 桌面浏览器」的认证尺度（政策允许，但需按浏览器类目审）。

---

## 1. 已核实的事实（决定方案的约束）

| 项目 | 现状 | 影响 |
|---|---|---|
| Electron / Chromium | `^45.3.2`，Chromium **156** | 满足商店政策 **10.2.1**：浏览器须用 Chromium/Gecko，且落后不超过 2 个大版本。无需升级引擎。 |
| electron-builder | `^26.18.0` | 原生支持 `appx`/MSIX target（`node_modules/app-builder-lib/out/targets/AppxTarget.js` 已确认）。 |
| Windows SDK | 本机**未安装** | electron-builder 自动下载 `winCodeSign-2.6.0` 工具包（含 `makeappx.exe`、`makepri.exe`、`signtool.exe`），本机缓存为空，首次构建需联网下载。无需手动装 SDK。 |
| 能力声明 | `runFullTrust` 必需 | 唯一必需的受限能力，提交时须在 Partner Center 提供用途说明。`internetClient` / `privateNetworkClientServer` 对 full trust / mediumIL 桌面应用通常不需要；`broadFileSystemAccess` 应避免（受限审批且难以说明必要性）。 |
| 版本号 | `package.json` 为 0.0.1，`scripts/build.mjs` 构建期临时改写为 `0.1.<buildSeq>` | appx 版本由 package.json 派生 → 自动得到 `0.1.76.0` 四段格式，随 buildSeq 递增。**不要绕过 build.mjs 直接调 builder**。 |
| 签名 | 已有本地自签证书；`sign-installer.ps1` 只处理 EXE | 本地测试需给 `.appx` 签名（`Set-AuthenticodeSignature` 可用现有证书）；**商店提交由微软重签**，不需要 OV 证书。 |
| 包内容 | `asar: false`，`engine/**/*` 含约 2900 个散列文件，NSIS 包约 149 MB | MakeAppx 会逐文件生成 mapping，首次构建耗时需实测；商店包体积无硬红线，但认证时间会随体积增长。 |
| 自更新 | `electron/update-center.mjs` 拉 `latest.json` → 下载 exe → `spawn(exe, ["/S"])`；UI 有「检查更新/立即更新」 | electron-builder 明确：AppX 更新只能走商店，`electron-updater`/自写更新器不支持。政策 **10.2.2** 也禁止下载代码改变功能。商店版必须关闭。 |
| 政策 10.2.5 | 原文约束对象是**游戏与 Xbox 产品**，不是所有 PC 应用 | 关闭自更新的主要依据是技术限制 + 10.2.2 + 商店惯例，引用政策时不要错引 10.2.5。 |
| 隐私政策 | 政策 10.5.1 | Desktop Bridge / Win32 产品**必须**有隐私政策并在 Partner Center 填 URL。项目有匿名崩溃上报、账号档案、联网建议源，需在政策中逐项说明（含默认关闭状态与 opt-in）。 |

---

## 2. 工作分解（W1–W10）

### W1 · 开发者账号与名称预留（用户本人）
- 动作：从 `https://storedeveloper.microsoft.com` 入口注册（个人账号现在免费）；准备微软账号、政府证件、自拍；预留应用名称（建议备选名：Mini Browser / MiniBrowser / 迷你浏览器，主名可能已被占用）。
- 验收：Partner Center 能看到应用列表且名称已预留。
- 工作量：用户约 30 分钟 + 审核 1–2 工作日。阻塞 W8/W10。
- **助手侧准备已完成**：`docs/MSIX-W1-开发者账号与名称预留.md` 列出逐步操作、名称优先级与回填字段；实名注册/预留仍须用户本人执行（见第 5 节）。

### W2 · MSIX 图标与商店素材
- 动作：新增 `build/appx/` 目录，提供 4 张**必需**图标：`StoreLogo.png` 50×50、`Square44x44Logo.png` 44×44、`Square150x150Logo.png` 150×150、`Wide310x150Logo.png` 310×150（可选 scale-200 变体）；项目当前无 `build/` 目录，只有 `.screenshots/`，必须从现有视觉体系导出。商店截图建议 1366×768（`.screenshots/` 已有 3 张真实素材：01-隐私面板-开启态.jpg、02-真实网页浏览.png、03-AI模式起始页.jpg，详见提交元数据第 7 节）。
- 验收：不打图标时 electron-builder 会用示例占位图——**必须替换**，否则认证会判为占位素材。
- 工作量：1–2 小时。

### W3 · 双轨构建配置（核心）
- 文件：`electron-builder.store.yml`（新增）、`scripts/build-store.mjs`（新增）、`package.json`。
- 动作：
  - `electron-builder.store.yml` 通过 `extends: ./electron-builder.yml` 继承白名单与 `asar: false`，只覆盖 `win.target: [appx]`、`appx.applicationId` / `identityName` / `publisher` / `publisherDisplayName` / `languages` / `capabilities: [runFullTrust]`。`publisher` 当前对齐本机自签名证书 Subject，仅用于打样；正式提交改为 Partner Center 身份（W8），扩展 `customExtensionsPath` 留到 W5 协议改造。
  - 实现时选择**独立脚本** `scripts/build-store.mjs` 而不是给 `scripts/build.mjs` 加分支：NSIS 构建脚本深度耦合 manifest / latest / buildSeq / 回滚清单，独立脚本更容易静态证明「商店构建不触碰发布链」。它复用同一套版本注入与前置安全门禁，产物写入 `release/store-build.json`。
  - `package.json` 增加 `build:store` / `store:sign` / `msix:check` 脚本，静态门禁接入 `verify:all:fast`。
- 验收：`npm run build:store -- --dry-run` 通过；实际构建产出 `.appx`，版本 `0.1.N.0`；NSIS 路径不受影响。
- 工作量：2–3 小时。

### W4 · 商店版关闭自更新（必做）
- 文件：`electron/update-center.mjs`、`electron/p1/main-wire.mjs`（或对应 IPC 注册处）、`app.js`（约 6495–6560 行更新面板）、`index.html`、`electron/selftest/self-test.mjs`（约 663–686、890–918 行）。
- 动作：引入明确的构建期常量（例：`process.env.OMNIBOX_STORE_BUILD === '1'` 经构建脚本注入）。商店版：
  - `update:check` / `update:apply` 返回 `managedByStore: true`，不发起任何请求、不下载、不 spawn installer；
  - 设置面板隐藏「检查更新 / 立即更新 / 更新源」相关控件与角标，文案改为「更新由 Microsoft Store 管理」；
  - 自检断言商店版**不产生** `updates/latest.json` 写入，且无 `spawn(exe, ["/S"])` 调用路径。
- 验收：新增 `msix:check` 静态契约（禁止商店版出现自更新路径）+ 真机商店包里点击设置无任何下载行为。
- 工作量：2–3 小时。

### W5 · 协议注册与深链
- 文件：`electron/main.mjs`（约 6070–6071 行 `setAsDefaultProtocolClient`）、`build/appx-extensions.xml`（新增）。
- 动作：商店版跳过 `setAsDefaultProtocolClient`（HKCU 写入在 MSIX 下被虚拟化/回滚）；在 manifest extension 声明 `windows.protocol` 处理 `minibrowser://`（`CAPTURE_PROTOCOL` 实际值见 `electron/grabber/protocol.mjs`）。保持 NSIS 版原行为不变。
- 验收：商店版安装后 `start ms-browser:<protocol>://...` 能唤起应用并正确解析 `open-url`；NSIS 版回归自测通过。
- 工作量：1–2 小时（难点在真机验证）。

### W6 · 外部进程依赖审查（审核风险）
- 文件：`electron/roundtable/adapters.mjs`（约 227 行 `spawn(command)`，默认示例 `rea / codex / opencode`）、`electron/desktop/agent-notepad-runner.mjs`（约 35 行 `spawn("notepad.exe")`）、`electron/main.mjs`（`shell.openExternal` / `shell.openPath` 约 3367、4036、4225、4378 行）。
- 动作：商店版默认禁用/隐藏「命令行模型适配器」配置入口（需要用户自行安装未随包分发的 CLI，政策 10.2.4 要求在元数据开头披露依赖）；或保留但在商店描述中明确披露依赖。notepad 打开属于系统应用调用，风险较低，但需要实测认证是否接受。
- 验收：认证注意事项中列出所有外部依赖；商店版截图/描述与功能一致。
- 工作量：1–2 小时 + 认证反馈迭代。
- **已完成**：商店版 CLI 适配器从 UI、配置层、调度层三层禁用；逐项披露文档 `docs/MSIX-外部依赖披露.md`（含中英双语元数据，见第 5 节）。

### W7 · userData 路径、数据隔离与迁移
- 文件：`electron/main.mjs`（约 30 处 `app.getPath("userData")`）、`app/account-profiles.cjs`、`electron/account/vault.mjs`、`electron/update-center.mjs`。
- 动作：MSIX 下 AppData 新建文件重定向到 per-user/per-package 私有位置，且写包内文件被禁止。逐项验证：标签快照、档案注册表、DPAPI vault、去广告/隐私/信誉规则、播放缓存、崩溃队列能否读写；确认商店版与 NSIS 版数据不互通（微软文档说打包版可读到未打包版已有数据，但必须实测）。决定是否提供一次性导入向导；若不做，在商店描述中说明「商店版为独立数据目录」。
- 验收：真机安装商店版 → 首启 → 写入设置 → 关闭重开回读；与 NSIS 版数据互不干扰（或导入成功）。
- 工作量：3–4 小时。

### W8 · 隐私政策与提交元数据
- 动作：撰写隐私政策（建议托管在 GitHub Pages 或项目站点），逐项说明：崩溃上报（默认关、字段白名单、需用户显式同意 + 配置 endpoint）、账号档案（localStorage 快照、可选云同步默认 offline）、联网建议源/翻译（默认离线、可配置 endpoint）、AI 侧栏只读当前页摘要、下载与媒体缓存本地存储。准备 Partner Center 素材：描述、功能声明、年龄分级问卷、`runFullTrust` 用途说明、截图、支持 URL。
- 验收：政策 URL 可公开访问；所有默认关闭项与 opt-in 机制在政策与 UI 中一致。
- 工作量：2–3 小时（用户需确认文案与主体信息）。

### W9 · 本地打包、签名与真机验证
- 文件：新增 `scripts/sign-appx.ps1`（或扩展 `scripts/sign-installer.ps1`）、`scripts/check-security.mjs`、`scripts/verify-all.mjs`。
- 动作：用本机自签证书给测试 `.appx` 签名（`Set-AuthenticodeSignature` 已验证可用于 EXE，appx 需实测），加入当前用户 TrustedPeople/Root 后 `Add-AppxPackage` 安装；跑一次改造版 `app:check`（自检契约在商店包中需认可新的数据路径与模式）。新增 `msix:check` 静态门禁并入 `verify:all:fast`。
- 验收：真机 `Add-AppxPackage` 成功、启动无错误、自检 PASS、卸载干净；`verify:all:fast` 全绿。
- 工作量：2–3 小时（首次工具包下载另计）。

### W10 · 提交与认证迭代
- 动作：Partner Center 上传 `.appx`（商店会用自己的证书重签）；填写 10.2.1 引擎说明（Chromium 156，随 Electron 45 升级维护）、`runFullTrust` 说明、外部依赖披露；审核反馈按需整改。
- 验收：应用上架；商店版检查更新入口显示「由商店管理」。
- 工作量：人工 1–2 小时 + 认证 1–3 工作日/轮。

---

## 3. 风险与红线

| 风险 | 说明 | 处理 |
|---|---|---|
| 自更新被商店判为动态下载代码 | 政策 10.2.2；electron-builder 明确 AppX 不支持外部更新器 | W4 彻底关闭，并用静态门禁证明 |
| 协议注册失败 | MSIX 注册表虚拟化，`setAsDefaultProtocolClient` 有效性不保证 | W5 manifest extension + 真机深链测试 |
| 外部 CLI 依赖未披露 | 政策 10.2.4 要求披露非集成软件 | W6 隐藏入口或披露 |
| 隐私政策缺失 | 政策 10.5.1：Desktop Bridge/Win32 必须有 | W8 |
| 数据目录不互通 | 用户从 NSIS 版升级到商店版可能「设置丢失」 | W7 明确迁移或公告 |
| 引擎版本落后 | 政策 10.2.1 要求落后不超过 2 个大版本 | 建立 Electron 大版本升级节奏（当前 Chromium 156，余量充足） |
| 审核节奏不匹配 | 项目当前每两天一版，商店审核 1–3 工作日 | 商店版降频；NSIS 版继续快速迭代 |
| 占位图标 / 描述与功能不符 | 常见认证失败原因 | W2、W6 对照截图与描述逐项核对 |

**不要做**：提交 NSIS/EXE 到商店；在商店版内引导官网下载 exe；申请 `broadFileSystemAccess`；签名后再改包；绕过 `build.mjs` 直接调 builder 导致版本变成 0.0.1。

---

## 4. 推荐执行顺序

1. **先打样（去风险）**：W3 + W9 的最小版本——不改 UI，只让 `.appx` 能构建、签名、安装、启动。若工具链或认证前置卡住，后面的代码改造就不用做。
2. **再做合规改造**：W4（自更新）→ W5（协议）→ W7（数据）→ W6（外部依赖）。
3. **并行准备外部材料**：W1（用户本人）+ W2 + W8。
4. **最后提交**：W10。

下一步若要动手，我建议从打样开始：新增 `electron-builder.store.yml` 与 `--store` 构建路径，先产出可安装的测试包；这一步不涉及用户隐私/政策承诺，可独立验证。

## 5. W3+W9 打样实测结果（2026-11-27）

**已完成**：`electron-builder.store.yml`、`scripts/build-store.mjs`、`scripts/sign-appx.ps1`、`scripts/check-msix.mjs`，以及 `package.json` / `scripts/verify-all.mjs` 接线。

- 构建：`npm run build:store` 产出 `release/store/0.1.77/MiniBrowser-0.1.77-Store.appx`（194.2 MB），版本四段 `0.1.77.0`；未写 `manifest.json` / `latest.json` / `buildSeq.json`，NSIS 发布链未动。
- 工具链：本机无 SDK 也能打 appx——electron-builder 自动下载 `winCodeSign-2.6.0`（含 MakeAppx）。但该包自带的 signtool 在本机 Windows build 26200 签 AppX 会报 `A required function is not present`；PowerShell `Set-AuthenticodeSignature` 则报 `SIP_SUBJECTINFO` 错误。最终从 NuGet 获取 **Windows SDK BuildTools 10.0.26100.1**（22 MB，放在 `%USERPROFILE%\.minibrowser-signing\sdk-tools`，不进仓库），用其 x64 signtool 签名成功，验证状态 `Valid`。
- 安装：自签证书需加入 **LocalMachine\Root** 才能通过 `Add-AppxPackage`（仅 CurrentUser Root + TrustedPeople 不够，报 `0x800B0109`）。按用户确认，临时导入 → 安装成功（`com.workbuddy.minibrowser.store_0.1.77.0_x64__5dyakqtnmssnm`）→ 启动出现窗口「迷你浏览器 · Mini Browser」→ 卸载 → 撤销机器根与用户 TrustedPeople；`CU_ROOT` 等原有条目保持不动。
- **数据路径的重要修正**：full trust 打包桌面应用并没有把 `%APPDATA%\omnibox-queryparser` 隔离——实测 MSIX 版启动后直接读写了 NSIS 版已有的同一目录（DIPS-wal 时间戳更新）。因此 W7 的重点从「数据迁移」变成「验证新机器上首次创建的 userData 位置与权限」，工作量可下调。
- 安全钩子：electron-builder 默认写 `release/win-unpacked`，会因清空 64 个文件触发本机批量删除保护。构建脚本改为按版本输出到 `release/store/<version>/`，避免删除任何既有目录；没有绕过安全钩子。
- 已知遗留：默认图标是 electron-builder 示例占位图（W2 已替换，见下）；`package:hash` 当前报 94/104，是此前 git 按 `.gitattributes` 把工作区源码行尾规范成 LF、而 0.1.76 产物仍是 CRLF 造成的历史漂移，与本次 MSIX 改动无关。

### W4+W5 实测结果（2026-11-27）

**已完成**：商店构建标记烘焙、运行时关闭自更新、UI 隐藏更新入口、AppX manifest 协议声明。

- **构建标记**：`scripts/build.mjs` 写 `storeBuild: false`，`scripts/build-store.mjs` 临时写 `true` 并在打包后还原；运行时 `electron/store-mode.mjs` 只读包内 `version-meta.json`，不依赖构建机环境变量（用户启动时没有构建机 env）。
- **W4 自更新**：`update:check` 在请求前短路返回 `{ managedByStore: true, updateAvailable: false }`，`update:apply` 在 spawn 前拒绝，`getSourceUrl` / `setSourceUrl` 返回空且不写 `update.json`。设置面板隐藏「自检更新 / 立即更新 / 更新源 / 角标 / 启动自检 / 提醒设置」，显示「更新由 Microsoft Store 管理」。自检在商店版断言 `managedByStore`。
- **W5 协议**：`main.mjs` 的 `setAsDefaultProtocolClient` 加 `isStoreBuild()` 守卫（行数仍受 <6150 棘轮契约约束）；`build/appx-extensions.xml` 声明 `windows.protocol Name="minibrowser"`（与 `CAPTURE_PROTOCOL` 常量一致），经 `customExtensionsPath` 接入商店配置；`second-instance` / `open-url` / 首启 `argv` 三入口保留不变，NSIS 版行为零改动。
- **契约**：`msix:check` 从 6 项扩到 11 项，锁住构建标记双轨写入、请求/spawn 短路顺序、UI 隐藏、manifest 协议名一致性；`verify:all:fast` 46/46，真机自检 PASS。
- **真实构建验证**：产出 `release/store/0.1.78/MiniBrowser-0.1.78-Store.appx`（194.2 MB），解包确认 `AppxManifest.xml` 含协议扩展、包内 `electron/version-meta.json` 为 `storeBuild: true`。验证用临时提序的 `buildSeq.json` 与 `store-build.json` 已还原，0.1.76 更新通道未动。

### W2 实测结果（2026-11-28）

**已完成**：用真实品牌图标替换 electron-builder 示例占位图，商店与 NSIS 双轨同时受益。

- **视觉源**：项目无现成桌面品牌图标（Android 那份是 Android Studio 默认机器人模板，不可用）。改为从 `app.css` 的品牌色（深墨 `--bg` #0b0e13、蓝 `--accent` #4da3ff、青绿 `--accent-2` #2ee6b6）程序化生成：深墨圆角底 + 蓝青渐变的抽象「M / 页角」折线 + 青绿速度线。
- **生成脚本**：`scripts/build-icons.mjs` 零外部依赖（自带 PNG 编码器 + CRC32 + ICO 容器），4× 超采样抗锯齿。产出 `build/icon.png`(256²)、`build/icon.ico`(16/32/48/64/128/256)、`build/appx/{StoreLogo 50², Square44x44Logo 44², Square150x150Logo 150², Wide310x150Logo 310×150}`。`--check` 只校验不重写，`npm run icons:check` 已接入 fast 门禁。
- **踩坑**：① 首版 `coverage()` 用 `0.5 - d` 固定尺度，线宽 0.046 时中心覆盖率仅 0.55，主形半透明与渐变背景糊成一片——改为「二值判定 + 4× 超采样」后折线清晰；② 宽幅版右侧装饰线被 `mainBox` 边界提前 return 掉，把装饰线绘制移到裁剪之前修复。
- **接线**：无需改构建配置——electron-builder 默认从 `build/icon.*` 取 NSIS 图标、从 `build/appx/` 取 AppX 资源。`check-msix` 增加图标静态契约（12 项），锁住尺寸、ICON 结构，并禁止引用 `SampleAppx` 占位图。
- **真实构建验证**：产出 `release/store/0.1.79/MiniBrowser-0.1.79-Store.appx`（194.1 MB），构建日志不再出现 “default Electron icon is used / placeholder” 警告；解包比对 4 张 `assets/*.png` 哈希与本地生成源图全部一致，manifest 的 Logo 引用正确。验证用临时提序的构建状态已还原，0.1.76 更新通道未动。

### W1 + W6 进展（2026-11-28）

**W6 已完成（代码侧）**：
- 三层禁用 CLI：① UI 过滤适配器下拉与两处预设按钮（`storeManagedUi` 来自 `appMeta().storeBuild`），旧存档里的 CLI 嘉宾只显示「不支持」提示；② `engine.mjs` 的 `setConfig` / `addParticipant` 拒绝 `cli`；③ `invokeAdapter` 在 `spawn` 前检查 `ctx.allowCli === false`，`groups.mjs` 由 `isStoreBuild()` 注入该策略。NSIS 版默认行为不变。
- 自检新增运行时反证：商店版用不存在的命令调用 CLI 适配器，必须被策略拒绝（`[selftest] 商店版外部 CLI：已禁止启动`）；商店版圆桌预设从 6 个变 5 个。
- 披露清单比原计划更全：除 CLI 外，还覆盖 ffmpeg（PATH 可选发现）、本机模型服务（回环、用户自装）、notepad.exe / 资源管理器 / 系统浏览器（Windows 自带）、PowerShell / icacls（内部权限处理，只走固定脚本）、NSIS 自更新（商店版已关闭）。`docs/MSIX-外部依赖披露.md` 含可直接粘贴到 Partner Center 的中英文描述开头。
- `msix:check` 从 12 项扩到 15 项，新增 CLI 三层禁用顺序、UI 过滤、披露文档覆盖度三组断言。
- **真实商店包验证**：产出 `release/store/0.1.80/MiniBrowser-0.1.80-Store.appx`（194.1 MB），包内 `version-meta.json` 为 `storeBuild: true`、CLI 守卫与三处 UI 过滤均已进包；直接以 Electron 运行包内 `electron/main.mjs` 自检，圆桌预设 `presets=5`、`cliUiBlocked=true`、日志出现 `[selftest] 商店版外部 CLI：已禁止启动` 与 `managedByStore=true`，`结论：PASS`。验证用临时提序状态已还原，0.1.76 更新通道未动。

**W1 已完成（助手侧材料）／待办（用户本人）**：
- 新增 `docs/MSIX-W1-开发者账号与名称预留.md`：免费个人账号注册入口、实名材料清单、Partner Center → 新建产品 → MSIX/PWA 应用 → 检查可用性 → 保留名称的逐步流程、4 个候选名与风险、回填字段。
- 核实约束：名称最多预留 3 个月，3 个月未发布会释放；可同时预留多个；商店搜索查不到不等于可预留（可能被他人预留未发布），以 Partner Center 绿勾为准。
- **仍未做**：用户本人注册账号、完成实名审核、预留名称并回填 Publisher / Identity 信息；在此之前 `electron-builder.store.yml` 的身份字段仍是打样用自签证书信息，不可用于正式提交。W8/W10 继续被阻塞。

### W7 实测结果（2026-11-28）

**已完成**：新机器首启验证脚本 + 数据隔离结论（工作量按 W3+W9 修正下调）。

- **结论：数据互通，不做导入向导**。full trust 打包应用读写真实 `%APPDATA%\omnibox-queryparser`，商店版与 NSIS 版共用同一份 userData 与同一套运行时代码（22 处 `app.getPath("userData")`）。W3+W9 的「未隔离」实测在本轮再次确认：真实 userData 下 `account/`、`adblock/`、`crash/`、`engine-data/` 等落盘点齐全。`check-first-run.mjs` 静态锁住「商店版不按构建类型改 userData 路径」，防止后续改造意外破坏该结论。
- **验证脚本**：新增 `scripts/check-first-run.mjs`，用 `mkdtempSync` 模拟一台全新机器（userData 不存在），逐项验证每个落盘点「首启从零创建 → 写入 → 关闭重开回读」：vault（DPAPI 密文、重开解密、0600）、flags（安装 ID 稳定 + 覆盖回读）、crash（队列回读 + 默认零外发）、adblock、privacy、reputation、permissions、roundtable（SQLite）、playback-cache。沙箱断言确保没有一处写入真实 userData 或仓库目录。
- **权限位说明**：Windows 上 Node `stat().mode` 恒报 666（NTFS 用 ACL 而非 POSIX 位），故运行期只断言「落盘存在且可读」，0600 收紧由源码静态检查（`store.mjs` / `vault.mjs` 的 `chmodSync 0o600`）+ 代码内 icacls 兜底保证，不在 Windows 上误报。
- **门禁**：`first-run:check` 接入 `verify:all:fast`（48 项）；`--built` 模式追加解包扫描（包内 8 个数据模块齐全）。
- **真机闭环**：构建 0.1.81 AppX（194.1 MB），用包内 Electron 运行时（`ELECTRON_RUN_AS_NODE`）加载包内 `electron/*` 模块，在全新临时目录里跑六类数据首启写入 → 重开回读全部一致，证明打包产物首启无缺模块、node:sqlite 后端可用。验证用临时提序的 `buildSeq.json` / `store-build.json` 已还原，0.1.76 更新通道未动。

### W8 进展（2026-11-28）

**助手侧材料与验证已完成；公开 URL 与主体信息仍由 W1 阻塞。**

- **隐私政策**：新增 `docs/MSIX-隐私政策.md`（中英双语逐项覆盖崩溃上报、档案与云同步、建议源、翻译、AI 侧栏、下载缓存、权限、儿童、删除权、联系方式），所有默认关闭项与 opt-in 顺序按代码实读写入；新增 `docs/privacy/index.html` 自包含静态页（零脚本、零外链、深浅色适配），由 `scripts/build-privacy-site.mjs` 从 Markdown 唯一真相源生成，`--check` 锁住产物一致性，公开页不含任何内部占位符。
- **提交元数据**：新增 `docs/MSIX-提交元数据.md`，含身份字段、中英短/长描述（W6 依赖披露段放在描述开头）、功能声明、`runFullTrust` 用途说明（中英）、年龄分级问卷建议答案、截图清单、类别/关键词/发布说明、提交前总检查清单。
- **门禁**：新增 `scripts/check-store-metadata.mjs` 共 26 项，覆盖政策双语覆盖度、政策↔代码默认值静态一致、运行时反证（未同意零请求、建议空配置离线）、元数据字段完整、披露段与 W6 文档逐字一致、截图存在性与尺寸、占位符不外泄、公开页自包含；`store:meta:check` 接入 `verify:all:fast`（49 项）。
- **W1 公开 URL 已闭环（2026-11-28）**：支持 URL 与政策 URL 已回填；仓库已设为 Public，Pages 从 `main / docs` 发布；政策页匿名 HTTP 200（18971 字节，与本地生成文件一致），`node scripts/check-store-metadata.mjs --url https://tanxiangchen.github.io/mini-browser/privacy/` **28/28 通过、0 待办**。不带 `--url` 运行时仍会 WARN「本轮未实测」，这是刻意设计，不是失败。
- **剩余阻塞**：W1 身份四项（显示名 / 发布者 / Identity / Publisher ID）只能由 Partner Center 分配。W10 提交前必须：替换剩余 `{{...}}` 身份占位符 → 用真实身份重打 AppX → 提交审核。
- **实测**：`npm run store:meta:check` 26/26 + 1 WARN；`npm run verify:all:fast` 49/49。

## 6. 参考出处

- Electron Windows Store Guide：https://www.electronjs.org/docs/latest/tutorial/windows-store-guide
- electron-builder appx 配置：https://www.electron.build/appx
- MSIX 打包应用的运行时行为（文件系统/注册表虚拟化）：https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes
- 应用能力声明（runFullTrust / 受限能力审批）：https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/app-capability-declarations
- Microsoft Store Policies 7.20（2026-09-15 发布，2026-10-22 生效；10.2.1 / 10.2.2 / 10.5.1）：https://learn.microsoft.com/en-us/windows/apps/publish/store-policies
- Electron 45 发布说明（Chromium 156.0.8078.48）：https://electronjs.org/blog/electron-45-0
