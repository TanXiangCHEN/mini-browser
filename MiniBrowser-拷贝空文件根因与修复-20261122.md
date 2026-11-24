# MiniBrowser 拷贝空文件根因与修复（0.1.16-copyfix）

日期：2026-11-22

## 诉求
用户反馈「部分拷贝内容为空文件」，要求参考本地 Electron 版迷你浏览器的拷贝功能，
让手机端能拷贝任意图片/视频，并能定位、修复拷贝失败原因。

## 根因（对比桌面端后确定）
桌面端有两套下载通道：`wc.downloadURL()`（直链）+ `ses.fetch` buffer 通道（blob/分片），
共有三道内容防线：带 Referer/UA/Cookie 现取、按文件头魔数 `classifyMediaBuffer` 校验、
「假完成」判定（HTTP 200 但 `text/html`/`application/json` 视为失败并换候选）。

手机端旧版 `MediaDownloader` 用系统 `DownloadManager`：
1. **无法设置 Referer / Cookie**——防盗链站点（B 站等）对无来源请求返回 200 + HTML 错误页或 0 字节；
2. **`STATUS_SUCCESSFUL` 即判 completed**——不做任何内容校验，HTML/空响应被写成 `.jpg` 落盘，
   这就是用户看到的「空文件 / 打不开的假图片」；
3. 失败只有「系统错误码 N」，无法定位；无候选重试。

## 修复
重写 `MediaDownloader.java`（保留 `isHttpUrl/listSaved/publicDirPath/save` 对外契约）：

- **网络层**：HttpURLConnection 带页面 Referer（探针 save 消息新增 `page: location.href`）、
  UA、Cookie，自动跟随重定向，15s 连接 / 30s 读取超时，512MB 上限。
- **内容校验**：下载到私有临时文件，读头部 4KB 走 `classify()`（对齐桌面 `classifyMediaBuffer`）：
  `empty/html/json/playlist` 一律失败并删除临时文件；`unknown` 需 Content-Type 合理且 >1KB；
  视频候选返回图片判失败。按魔数修正扩展名，`nameForMagic()` 避免 mp4 实为 webm。
- **落盘**：API29+ 用 MediaStore.Downloads（IS_PENDING 事务），低版本用 File；
  统一到 `Download/MiniBrowser/`。
- **失败分类**：blocked / expired / limited / server / notmedia / empty / playlist /
  timeout / network / storage / unknown / http，中文原因随 `grabberItem` 事件弹 toast；
  记录 `lastCode`/`lastError`/成功失败计数，BrowserController 写入 `diagnosticsJson`，
  诊断面板第 1 节显示四行新字段。
- **候选重试**：保存时把同页已嗅探的其他候选一并传入，主候选失败自动试下一个，最多 3 个。
- **线程**：后台单线程池执行下载，事件回调不碰 WebView；toast 仍由 webView.post 回主线程。

`content_probe.js`：save 消息增加 `page: location.href` 作为 Referer 来源。
`diagnostics-panel.mjs`：新增 `saveOk/saveFail/saveLastCode/saveLastError` 四行。

## 验证
- 静态回归 **84/84 PASS**（根因测试锁定：不得再用 DownloadManager、必须带 Referer/Cookie、
  必须拒绝空/HTML/JSON、必须有失败分类与诊断输出、save 必须传页面地址）。
- 魔数逻辑独立 Java 单测 **13/13 PASS**：空/HTML/JSON/m3u8 被拒、JPEG/PNG/GIF/MP4/WebM/TS
  识别正确、扩展名按魔数修正。
- 编译 `assembleDebug` BUILD SUCCESSFUL；aapt 核对 versionCode=17 / 0.1.16-copyfix，
  包内含 `saveLastError`/失败中文提示/`page: location.href`/构建号。
  （编译期修掉一处遗留 `downloader.register()` 调用——新下载器不需广播注册。）

## 交付
- `android-dist/MiniBrowser-拷贝空文件修复版-v0.1.16.zip`
  SHA-256 `2726e9cdcf4d80792e8d8d7547e4b10943b922a620858859e14cea3b1067312d`
- `android-dist/minibrowser-v0.1.16-copyfix.apk`
  SHA-256 `b2a85a9052185af9073b1cc4d69392dac888cbceb59749f7f11aa6684c1179af`
- `android-dist/README-拷贝修复版.txt`（含失败代码对照表）

## 经验
「HTTP 200 + 系统下载成功」不等于媒体有效；任何自动拷贝都必须做内容层校验（魔数/MIME/大小），
否则会把错误页当成果。桌面端成熟实现的价值在于这套内容防线，而不是下载 API 本身。
移动端平台下载器（DownloadManager）便利性高但不可定制请求头，遇防盗链必须换自建下载。

## 待真机确认
- 防盗链站点（B 站）图片/视频能否成功落盘；
- 失败时 toast 中文原因与诊断报告 `saveLastError` 是否可读；
- MediaStore 在 Android 16 上的落盘位置与通知栏可见性。
