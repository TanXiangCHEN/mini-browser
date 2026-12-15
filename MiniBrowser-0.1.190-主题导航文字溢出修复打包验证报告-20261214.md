# MiniBrowser 0.1.190 · 整页主题导航胶囊文字溢出修复 · 打包验证报告

日期：2026-12-14
版本：0.1.190（buildSeq=190，channel=stable，NSIS）
安装包：`release/MiniBrowser-0.1.190-20261214143600-nsis.exe`
SHA-256：`1318af4f1ba43103dd9e0656ddd97e8790ebc478aa0a8f1b650491451feff641`
大小：150.2 MB（未签名，本机自用；分发需 OV 证书）

## 1. 问题与根因
用户截图反馈：整页主题顶部胶囊「AI 模式 / 工作台 / 默认主页 / 书签 / 配色 / 设置」中，
「AI 模式」「默认主页」文字被压缩，与相邻「书签」挤在一起。

根因：L9 曾按当时 3 枚按钮（书签 / 配色 / 设置）写死位置宽度：
- `.an6-actions button:nth-child(1)`、`:nth-child(3)` → 45px
- `.an6-actions button:nth-child(2)` → 133px

后续在前面插入 3 枚 `themeNavPills()`（AI 模式 / 工作台 / 默认主页）后变为 6 枚，
但宽度锁未同步：错位套在「AI 模式=45px / 工作台=133px / 默认主页=45px」，
`white-space:nowrap` 下文字溢出。

## 2. 修复
- `app.css`：整段改为按语义 `data-*` 属性定宽，彻底移除 `nth-child` 宽度锁。
  六枚按钮宽度：AI 模式 68 / 工作台 60 / 默认主页 72 / 书签 62 / 配色 133 / 设置 62 px。
  配色按钮保留 133px + `text-overflow: ellipsis`，主题名长短不再造成横向位移（保留 L9 约束）。
- `scripts/check-ui-tokens.mjs`：追加回归断言——禁止再用 `nth-child` 锁这些按钮宽度、
  6 个 `data-*` 属性定宽必须存在、`nowrap`+`ellipsis` 兜底、三枚导航胶囊必须渲染。
  纠错＝补拦网，防止插入按钮后再次错位。

## 3. 验证结果
| 项目 | 结果 |
|---|---|
| 设计 token 门禁 `ui:tokens:check` | 188/188 通过 |
| 全量快速门禁 `verify:all:fast` | 73/73 ALL_GREEN |
| 真机 DOM 回读（源码态，Electron 加载真实页面） | 9 套主题 × 6 按钮，`scrollWidth ≤ clientWidth`，宽度 68/60/72/62/133/62，4/4 PASS |
| 构建前置安全门禁 | 14 PASS / 1 WARN（上游 npm 版本巡检不可达，非阻断） |
| 包清单与源码逐文件哈希 | 236/236 一致 |
| `package:hash` | 236/236 通过 |
| `update:check` | 9/9，buildSeq=190 全链路自洽 |
| 静默安装 `installer.exe /S` | 退出码 0 |
| 安装目录版本回读 | 0.1.190 / buildSeq=190（元数据 + 落盘一致） |
| 安装态 `app.css` 与源码 SHA-256 | 一致：`6c7461ea…3929b4c8` |
| 安装态 `installed:check` / `desktop` / `mcp` | 全 PASS |
| 真机 DOM 回读（安装态 app-root） | 9 套主题零溢出、宽度正确、4/4 PASS |
| 真机窗口启动 | PID 19012，标题「迷你浏览器 · Mini Browser」，主窗口可见 |

## 4. 版本说明
构建前 `build:check` dry-run 将 buildSeq 由 188 推进至 189，本次出包再自增至 190；
`electron/version-meta.json` 已写 0.1.190，**尚未提交**，需随源码一并 commit，否则 `update:check` 漂移。

## 5. 状态与回滚
- 已静默安装并成功启动，真机窗口可见。
- 旧产物同盘归档（零删除）：`D:/engine-backup-pre189-1797258894`、
  `D:/win-unpacked-backup-pre189-1797258894`；可回滚版本清单 `release/manifest.json`。
- 所有源码改动**未提交、未推送**。
- 证据：`.tmp/nav-evidence.json`（源码态）、`.tmp/nav-ud-installed/nav-evidence.json`（安装态）。
