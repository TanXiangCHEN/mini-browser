# MiniBrowser 打开阿里云 · 真机验证报告

> 日期：2026-12-12
> 触发：用户"用本地迷你浏览器清空打开并阿里云"（经澄清＝**用迷你浏览器以清空态打开阿里云，验证兼容性；不删除任何数据**）。
> 结论：**能正常打开**。阿里云首页与控制台入口均以同款 Electron 内核加载成功，无致命导航错误。

---

## 1. 验证了什么 / 怎么验的

| 项 | 说明 |
|---|---|
| 内核 | 项目自带 `node_modules/electron/dist/electron.exe`（与安装版同款 Electron，渲染核心一致） |
| 清空态 | 隔离 userData＝系统临时目录下的**全新空目录**（`aliyun-probe-<时间戳>`），无历史/无缓存/无登录态；**完全不碰**你在用的 `AppData/Roaming/omnibox-queryparser` |
| 配置对齐 | 与真实视图一致：`sandbox/contextIsolation/webSecurity:true`、`nodeIntegration:false`、独立会话分区、`webContents.setUserAgent` 覆盖为与真实浏览器相同的无 Electron 字样 UA |
| 口径 | **真机加载回读**（标题 / 最终 URL / readyState / DOM 文本量 / 链接数 / 控制台错误 / 导航失败事件）；不是真人点击体验 |
| 未做 | 未登录任何账号、未删除任何数据、未改服务器、未改产品代码 |

脚本：`scripts/check-aliyun-load.mjs`（驱动）+ `scripts/check-aliyun-load-child.mjs`（子进程探针）。手动运行：`node scripts/check-aliyun-load.mjs [URL]`。**未接入 `verify:all:fast`**（该门禁要求离线可跑，此探针依赖外网）。

---

## 2. 结果

### 2.1 阿里云首页 `https://www.aliyun.com`

**6/6 ALL PASS**

| 检查 | 结果 |
|---|---|
| 导航命中 aliyun.com | ✅ 最终 URL `https://www.aliyun.com/` |
| 有标题 | ✅ `阿里云-计算，为了无法计算的价值` |
| DOM 渲染完整 | ✅ readyState=complete，正文 10,294 字符 |
| 链接数 > 5 | ✅ 523 个链接、260 张图片 |
| 无致命导航错误 | ✅ failedLoads 为空 |
| 无脚本执行错误 | ✅ |

页面特征：含"阿里云/Alibaba Cloud"字样、登录/注册入口、控制台入口——首页内容完整渲染。

### 2.2 阿里云控制台 `https://home.console.aliyun.com/`

**5/5 ALL PASS**（清空态无登录，正确重定向到登录页）

| 检查 | 结果 |
|---|---|
| 导航命中 aliyun.com | ✅ 最终落到 `account.aliyun.com/login/login.htm?oauth_callback=...home.console.aliyun.com` |
| 有标题 | ✅ `阿里云登录页` |
| 无致命导航错误 | ✅ failedLoads 为空 |
| 识别为登录页 | ✅ readyState=complete，登录入口存在 |
| 无脚本执行错误 | ✅ |

控制台在**未登录**状态下跳登录页是预期行为；隔离清空态本来就不带登录态，所以看不到控制台内部内容，这**不是**加载失败。

---

## 3. 证据文件

| 文件 | 内容 |
|---|---|
| `release/aliyun-home-evidence.json` | 首页完整回读证据 |
| `release/aliyun-console-evidence.json` | 控制台重定向登录页证据 |
| `release/aliyun-load-evidence.json` | 最近一次运行（＝控制台页） |

---

## 4. 说明与边界（诚实声明）

- **`curl` 返回 403 不是浏览器打不开**：命令行直连 `https://www.aliyun.com` 时阿里云 ESA 因 curl UA 返回 `403 Forbidden`；换成同款浏览器内核 + 正常 Chrome UA 后 200 且完整渲染。这说明阿里云有 UA/风控策略，真实浏览器通道没问题。
- **控制台只验到登录页**：要看到控制台内部必须登录，那需要你的阿里云账号凭据。按你"清空态、不删数据"的口径，我没有登录、也不该代你登录。
- **探针 ≠ 真人点击**：验证的是"页面能否加载并渲染出内容"，不等于"登录、买机器、删资源"这类交互流程。
- **用的是项目自带 Electron 内核，不是直接驱动你已打开的那个窗口**：已运行的打包版没有调试端口、且有单实例锁，桌面自动化能力当前不可用，因此采用项目一贯的"真机探针"口径（同款内核 + 对齐配置）。渲染核心一致，但严格说不是同一个进程实例。
- 控制台里出现的 JS 报错是阿里云自有 worker 脚本与 Electron CSP 警告，属常见噪音，未导致加载失败。
- 本轮**未采购、未部署、未登录、未删除任何数据、未改产品代码、未提交、未推送**。腾讯云 FootyDB 与阿里云方案均未触碰。
