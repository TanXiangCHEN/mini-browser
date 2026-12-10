# MiniBrowser 0.1.138 打包验证报告（C2 准则硬闸）

日期：2026-12-06
范围：把 AI 工作准则 C2（第一层工作空间隔离、第二层自检清单逐条验收、第三/四层审美与风格规则沉淀、第五层终检 pending）连同 C1 一起打包为 0.1.138，产物级校验通过后，**经用户确认已静默安装到本机并回读确认**。基线 0.1.137 → 目标 0.1.138。

## 1. 打包

- 打包前只读核对：版本三处一致（buildSeq=137 / version-meta 0.1.137 / latest.json 0.1.137）；工作树含 C1+C2 及此前全部未提交改动。
- 旧产物同盘归档（零删除）：`engine/` → `_archive/engine-before-0.1.138-20261206234341`，`release/win-unpacked/` → `_archive/win-unpacked-before-0.1.138-20261206234341`。
- `npm run build` 成功：版本 `0.1.138`，buildSeq 137 → 138；前置安全门禁 14 PASS / 1 WARN / 0 FAIL（WARN 为上游 Electron 版本巡检网络不可达，改跑 security:check 手动确认）。
- 产物：`release/MiniBrowser-0.1.138-20261206154436-nsis.exe`，150.0 MB。
- SHA-256：`311c3df0b44b9a868f9ba4129ea373ae3b01d84d58a614baac32e837b016673a`
- 包清单：**195/195** 文件与源码一致（191 → 195，新增 creed 的 workspace-store / style-rules / final-check 三个模块及其声明）。
- 自动更新闭环：latest.json 已写入 `release/` + 本机两个更新通道（buildSeq=138），安装包稳定副本 2 份，版本标记 2 份。
- 构建噪声：`blocklist.json` 的 `updatedAt` 由 build 重新生成，包内与源码按包内版本对齐（见第 3 节哈希说明）。

## 2. 安装

- 安装前发现 4 个运行中的 `omnibox-queryparser.exe`（PID 14528 / 17548 / 29256 / 33760）；按项目惯例 `taskkill //PID` **不加 /F** 优雅关闭，分两批确认进程表清空。
- 安装方式：直接执行 `MiniBrowser-0.1.138-...-nsis.exe /S`（不用 `START /WAIT`，避免假成功），退出码 0。
- 安装**确实落地**（回读已装目录，非只看退出码）：
  - 已装 `resources/app/electron/version-meta.json` = `0.1.138` / buildSeq 138；
  - `omnibox-queryparser.exe` mtime 更新为 2026-12-06 23:44（+0800）；
  - 已装 `electron/creed/` 含 `workspace-store.mjs` / `style-rules.mjs` / `final-check.mjs`；
  - 已装 `app.js` 含「终检待确认」，`electron/preload.cjs` 含 `managerCreed`。

## 3. C2 实现清单（主进程 `main.mjs` 一行未动，仍 6060/6157）

| 层 | 落点 | 硬闸行为 |
|---|---|---|
| 第一层 工作空间 | 新 `electron/creed/workspace-store.mjs` + `.d.mts`；wire 注入 `userData/manager/workspace` | 目录固定拆 `可用/` 与 `旧稿-不要用/`，命名 `<主题>-可用.md`；同主题只留一份，旧件 `rename` 隔离不删除；隔离失败/写入异常 fail-closed |
| 第二层 自检清单 | `reviewer.mjs` 按 `selfCheckItems()` 逐条判定 | 模型回传 `checks:[{id,reason}]`，未过项 id 白名单校验；有未过项即使模型写 pass 也强制 fail；缺 checks 走机械兜底并标 `complete:false` |
| 第三/四层 审美与风格 | 新 `style-rules.mjs` + `.d.mts`；`agentCreed(role, scene, rules)` 第三参 | 规则按 kind/scene 白名单归一化、去重、上限 12 条，按场景注入；`manager:creed` IPC 只读查看 / 显式 add 写 `userData/creed/rules.json` |
| 第五层 终检 | 新 `final-check.mjs` + `.d.mts`；编排器 / 总结器 / UI 联动 | 交付前跑确定性清单（任务终态 / 成果非空 / 逐条判定 / 归因 / 凭据形态 / 同主题唯一件），任一未过 `delivery.status=pending`，报告 + 群汇报 + 面板都标待确认，不谎报完成 |

## 4. 校验（已实测）

| 校验 | 结果 |
|---|---|
| `npm run creed:hardgate:check` | **11/11 ALL_GREEN**（新门禁，内存 fs 真跑目录隔离与逐条判定） |
| `npm run creed:check` | **15/15 ALL_GREEN**（静态断言已同步到新签名） |
| `npm run verify:all:fast` | **60/60 ALL_GREEN**（原 59，新增 C2 硬闸门禁；192.0s） |
| `npm run test` | vitest **915/915**（94 文件；新增 `test/creedHardgate.test.ts` 13 项） |
| `npm run typecheck` | 0 error |
| `npm run manager:check` | 38/38（IPC 白名单加入 `manager:creed`） |
| `npm run package:hash` | **15 PASS / 2 WARN / 0 FAIL**，包内 **195/195** 哈希一致；WARN 为 Electron 上游版本与安装包未签名 |
| `npm run update:check` | **9/9**，buildSeq=138 四处一致 |
| `npm run installed:check` / `installed:desktop` / `installed:mcp` | 三项 PASS（对 `release/win-unpacked` 产物回读） |
| 包内 C2 回读 | `resources/app/electron/creed/` 含 `workspace-store.mjs` / `style-rules.mjs` / `final-check.mjs`；`app.js` 含「终检待确认」；`preload.cjs` 含 `managerCreed` |

哈希说明：首次 `package:hash` 报 1 FAIL，原因是打包后把 build 生成的 `blocklist.json` 时间戳还原成 HEAD 版本，导致源码与包内不一致；改为以包内版本对齐源码后复跑 **195/195 全部一致**。没有改安装包，也没有降级通道。

## 5. 状态与边界

- **已静默安装**：本机已从 0.1.137 升级到 0.1.138，已装目录回读确认 C2 模块落地（见第 2 节）。
- 所有改动（M7、Tab、自动化第一/二期、C1、C2）仍未提交、未 push（远端 ahead=2）。
- 未签名、未对外发布；未上报崩溃 / 同步后端（URL + token 待提供）。
- C3（驳回理由自动归类回写规则 + 面板编辑入口）尚未实现；本轮 `manager:creed` 只提供只读查看与显式 add，不做自动回写。
- 终检的「逐条判定通过」依赖验收模型按新提示词回传 `checks`；模型不回时走机械兜底并标 `complete:false`，交付会保持 pending，不会误报可交付。
