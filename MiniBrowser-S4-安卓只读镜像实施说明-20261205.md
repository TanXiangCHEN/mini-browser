# MiniBrowser S4｜Android 只读镜像 v0.2.0 实施说明

日期：2026-12-05　基线：桌面 0.1.126（源码 HEAD 含 S1/S2/S3）　范围：`android-bridge/`、`android-stage0/MiniBrowser-Android/`、`android-dist/`

## 1. 目标与边界

**目标**：把桌面端的四类状态做成 Android 可直接查看的**只读镜像**，不追求与桌面 0.1.126 功能对等。

| 能力 | Android 端 | 写操作 |
| --- | --- | --- |
| failover 连接 | 查看已配置连接（id / 标签 / 模型），**不显示端点、keyRef、密钥** | 桌面确认 |
| 长期记忆 | 查看脱敏后的条目 | 桌面确认 |
| 定时任务 | 查看调度、启用状态、下次触发、最近状态 | 桌面确认 |
| 技能包 | 查看启用开关 | 桌面确认 |

**不做什么**：Android 端不接桌面数据库、不接受写 IPC、不复制确认闸、不暴露 `shell:run`。写操作一律回桌面端确认。

## 2. 数据流

```
桌面 userData（只读 SELECT / JSON.parse）
  ├─ memory/memories.db  → 记忆（text 二次脱敏）
  ├─ automation/jobs.db  → 任务（不 SELECT cmd / argv）
  ├─ aichat/config.json  → 连接（不读 endpoint / keyRef / vault）
  └─ skills/skill-packs.json → 启用 id
        ↓ buildSnapshot（白名单 + fail-closed）
  www/readonly-snapshot.json（静态、脱敏、带 SHA-256）
        ↓ fetch(..., {cache:'no-store'}) + validateSnapshot
  Android WebView 浮动「只读镜像」面板（textContent 渲染，无写按钮）
```

这是**镜像**不是同步：手机端的文件由桌面导出时定格，不随桌面变化自动更新。

## 3. 落地文件

| 文件 | 作用 |
| --- | --- |
| `android-bridge/readonly-snapshot.mjs` | 纯模块：快照 schema、脱敏、残留凭据 fail-closed、Android 侧校验 |
| `android-bridge/build-readonly.mjs` | 生成浏览器 IIFE（CSP `script-src 'self'`，不支持 inline） |
| `android-bridge/readonly-panel.global.js` / `.css` | 浮动只读面板；只 fetch 本地快照，不调用任何 `omnibox.*` |
| `scripts/export-android-snapshot.mjs` | 桌面侧导出：只读 SELECT，唯一写入是 `www/readonly-snapshot.json` |
| `android-bridge/integrate-frontend.mjs` | 注入资源到 `www/`，内容哈希防缓存；app.js 仍零改动 |
| `android-bridge/readonly-snapshot.test.mjs` | 5 组断言：白名单、脱敏、校验拒绝、面板只读、IIFE 导出 |
| `android-bridge/omnibox-shim.test.mjs` | 构建号正则纳入 `readonly-mirror` |
| `package.json` | 新增 `android:readonly:build` / `android:snapshot:export` / `android:integrate`，测试清单纳入新断言 |
| `android-stage0/MiniBrowser-Android/package.json` | 版本 0.2.0 |
| `android-stage0/MiniBrowser-Android/android/app/build.gradle` | versionCode 19 / versionName `0.2.0-readonly-mirror` |
| `android-bridge/omnibox-shim.mjs` | `MOBILE_BUILD` → `0.2.0-readonly-mirror` |

## 4. 安全不变量

1. **字段白名单**：连接只有 `id/label/provider/model/ready`；任务没有 `cmd/argv`；技能包只有 `id/enabled`。
2. **二次脱敏**：令牌/Cookie/Authorization/Bearer/身份证/私钥命中即替换；整条只剩脱敏标记的条目丢弃。
3. **校验前置**：面板先 `validateSnapshot`，额外字段、错版本、超限数组、残留凭据一律拒绝渲染。
4. **零写面**：面板脚本不含 `omnibox.`、`localStorage`、`indexedDB`、`XMLHttpRequest`，只有一个「重新读取」按钮。
5. **渲染安全**：所有数据用 `textContent` 写入，不走 `innerHTML`。
6. **构建兜底**：无桌面快照时生成 `source=empty` 空镜像，不伪造数据。

## 5. 验收记录

| 项目 | 结果 |
| --- | --- |
| `npm run android:shim:test` | 94/94 通过（含 5 条 S4 新断言） |
| `npm run bridge:check` | 通过（通道对账无回归） |
| `npm run android:perf:test` | 6/6 通过 |
| `npm test` | 94/94 通过（退出码 0） |
| `npm run typecheck` | 通过（退出码 0） |
| `node scripts/main-line-budget.mjs` | 通过，6057 / 6157 行 |
| `npm run verify:all:fast` | 57/57 ALL_GREEN（153.6s，退出码 0） |
| 桌面快照导出 | 3 条连接 / 0 记忆 / 0 任务 / 0 技能包；脱敏丢弃 0；SHA-256 `4732ce35…3e3` |
| APK 构建 | BUILD SUCCESSFUL in 29s；`android-dist/minibrowser-v0.2.0-readonly-mirror.apk`；SHA-256 `21f89ad4…71ae` |

## 6. 真机回归清单（需用户执行）

安装 v0.2.0 APK 后逐项确认：

- [ ] 冷启动：首次打开不白屏、不停在转圈
- [ ] 网页打开：任意 https 页面可达，不出现超时 / 错误码 -1
- [ ] 只读面板：左下角「只读镜像」可展开，四项分区可见，生成时间与来源正确
- [ ] 脱敏核对：连接区无端点与密钥字样
- [ ] 写操作：面板没有任何可写入按钮；尝试改记忆/任务必须回桌面
- [ ] 拷贝四件套：复制文本/链接/媒体/空文件不闪退、不产生空文件

## 7. 未做与风险

- **未安装到真机**：APK 仅本地构建，真机回归由用户执行。
- **快照是静态的**：桌面状态变化后需重跑 `npm run android:snapshot:export` 并重新构建 APK。
- **`source=empty` 语义**：任一数据源缺失仍标 `desktop-userdata`（只要有一组成功读取），面板只展示实际读到的条目。
- **推送已完成**：2026-12-05 12:15 后代理恢复，S3+S4 共 6 个提交已推到 `origin/main`（远端 HEAD `fff3b70`），ahead=0 / behind=0，工作树干净。
