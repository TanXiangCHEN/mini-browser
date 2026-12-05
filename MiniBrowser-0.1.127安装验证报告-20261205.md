# MiniBrowser 0.1.127 安装验证报告（S1—S4 全量能力）

日期：2026-12-05　基线：`origin/main = 9cfed9c`（S0—S4 全部已推送，工作树干净）　目标：把当前源码打包为本机安装版并回读验证。

## 一、安装包

| 项目 | 结果 |
| --- | --- |
| 产物 | `release/MiniBrowser-0.1.127-20261205042036-nsis.exe` |
| 大小 | 149.9 MB（150 MB） |
| SHA-256 | `d7fa14ff7df1819403a7d11f938e6b26bfaeaf0b2a888a02026093370dacb178` |
| 构建序号 | buildSeq 127（上次 126） |
| 签名 | 未签名（本机自用已知取舍，对外分发需 OV 证书） |
| 安全门禁 | `build:check` 14 PASS / 1 WARN / 0 FAIL（WARN：Electron 45.3.2 落后维护线 2 个补丁） |
| 包清单 | 171/171 文件与源码字节一致 |
| 回滚 | 已登记 `npm run rollback -- --to 0.1.127`，可回滚版本 3 个 |

## 二、构建过程的两处安全拦截

WorkBuddy 的批量删除保护（阈值 50 文件）拦了两次构建产物的重建：

1. `build-engine.mjs` 要清空 `engine/`（2916 文件 / 83 MB）。
2. electron-builder 要清空 `release/win-unpacked/locales`（64 文件）。

处理：把旧产物**同盘移入** `_archive/` 保留（`engine-before-0.1.127`、`engine-prebuild-*`、`win-unpacked-*`），让构建脚本重建新目录；**未关闭安全机制、未批量删除**。归档区当前约 881 MB，可自行清理。

## 三、安装与回读

| 项目 | 结果 |
| --- | --- |
| 安装前实例 | 5 个 `omnibox-queryparser.exe` 正在运行（用户会话） |
| 安装命令 | `MiniBrowser-0.1.127-20261205042036-nsis.exe /S` |
| 安装退出码 | 0 |
| 注册表 | `DisplayName = omnibox-queryparser 0.1.127`，`DisplayVersion = 0.1.127` |
| 安装目录 | `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser` |
| `version-meta.json` | `0.1.127 / buildSeq=127 / channel=stable / storeBuild=false` |
| 安装包哈希回读 | 与构建报告一致（`d7fa14ff…dacb178`） |

## 四、能力落盘核对（S1—S4）

安装目录 `resources/app/` 下逐文件确认存在：

| 能力 | 文件 | 结果 |
| --- | --- | --- |
| S1 记忆工具 | `electron/memory/store.mjs` | OK |
| S2 cron / 时区 | `electron/automation/cron.mjs`、`store.mjs` | OK |
| S3 本地技能发现 | `electron/cli/local-skills.mjs` | OK |
| S3 web_search | `electron/aichat/web-search.mjs` | OK |
| S3 apply_patch | `electron/aichat/apply-patch.mjs` | OK |

## 五、验收命令

| 命令 | 结果 |
| --- | --- |
| `npm run package:hash` | 15 PASS / 2 WARN / 0 FAIL（包内 171/171 一致；WARN：上游巡检、未签名） |
| `npm run installed:check` | PASS（零 node_modules、node:sqlite 后端、首启→关闭→重开回读一致、令牌封存） |

## 六、注意事项

- **需要重启应用**：安装时 5 个实例仍在运行，磁盘文件已是 0.1.127，但内存中的进程仍是旧代码。关闭并重新打开 MiniBrowser 后才会加载 S1—S4 能力。
- **Android 端不受影响**：手机端仍是 v0.2.0 只读镜像 APK，未安装真机（无设备连接）。
- **构建噪声**：`electron/reputation/blocklist.json` 的 `updatedAt` 被构建重生成，已还原，仅提交 `version-meta.json` 的版本标记。
