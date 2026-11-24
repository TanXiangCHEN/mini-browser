# Mini Browser 安卓版：媒体拷贝能力补齐 + 卸载方式（2026-11-21）

## 一、判定：原版本没有可用的"拷贝视频和图片"功能

对用户问题逐层取证（前端 / shim 门面 / Java 原生三方）：

| 层 | 现状 | 结论 |
|---|---|---|
| `app.js` | `btnGrabber` 点击有 `if (!IS_ELECTRON)` 守卫（`app.js:6414`）提示"仅桌面版可用"；shim 伪装 `isElectron=true` 绕过守卫，面板能打开但无数据 | 空壳 |
| `app.js` 事件 | `onGrabberItem`/`onGrabberState`/`onGrabberToast` 订阅了，但 shim 从未 emit 过这些事件 | 永远空列表 |
| `app.js` 配置 | `grabberGetConfig` 返回常量 `{enabled:false, dir:''}` | 假状态 |
| `app.js` 动作 | `downloadControl` 落到兜底 `{ok:false, reason:'NOT_IMPLEMENTED'}` | 无法下载 |
| Java 原生 | `MediaTaskService` 是"视频+音频合并成 MP4"的后处理管线，输入必须在应用私有 `media/inbox`，没有任何上游把网页媒体喂进去 | 孤立管线 |
| 探针 | `content_probe.js` 只嗅探 B 站域名流媒体（m3u8/m4s/mp4），且只上报遥测 `contentProbe`，不下载、不缓存 | 无拷贝能力 |
| Manifest | 无存储/下载相关权限声明 | 不具备落地条件 |

**结论：桌面版那套完整拷贝能力（webRequest 拦截 + 拖放投放区 + 拾取模式）在手机端从未实现；只有被 shim 伪装"骗开"的空面板。**

## 二、补齐方案：手机端形态的媒体拷贝

不照搬桌面拖放交互（触屏不适用），改为**"自动嗅探当前页媒体 → 列出候选 → 点保存即用系统下载器抓原文件"**：

### 1. 原生侧（Java，5 处改动）
- **新增 `MediaDownloader.java`**：用 Android 系统 `DownloadManager` 按 URL 下载，存到公共 `Download/MiniBrowser`；校验 http(s) 白名单、文件名净化、MIME 推断；监听 `ACTION_DOWNLOAD_COMPLETE` 广播，把完成/失败通过 `notifyListeners("grabberItem", ...)` 回填 UI；提供 `listSaved()` 列已存文件。
  - 用系统下载器而非自建字节流：进度、通知栏、断点、分区存储权限全由系统处理，Android 10+ 写公共 Download 目录免 `WRITE_EXTERNAL_STORAGE`。
  - 编译时修正一个 API 错误：`setDestinationInInternalFilesDir` 不存在，回退分支改用 `setDestinationUri(Uri.fromFile(...))`。
- **`BrowserController.java`**：探针注入来源从"仅 B 站"放宽到全站（`PROBE_ORIGINS = "*"`）；`WebMessageListener` 识别 `type:"media"` 消息，去重缓存候选（上限 200）并推 `grabberItem` 事件；暴露 `saveMedia`/`mediaCandidatesJson`/`savedMediaJson`/`downloadDir`；`destroy()` 注销广播接收器。
- **`MiniBrowserPlugin.java`**：`@PluginMethod` 从 14 增至 24，新增 `getMediaCandidates`/`saveMedia`/`listSavedMedia`/`grabberGetConfig`/`grabberSetEnabled`/`grabberSetPicker`/`grabberChooseDir`/`grabberResetDir`/`grabberOpenDir`/`downloadControl`。
- **`www/native/content_probe.js`**：扩展嗅探 `img/videos/source/a[download]` 的 `src/currentSrc/data-src/srcset/href`，识别图片（jpeg/png/gif/webp…）与视频（mp4/webm/m3u8…）扩展名，上报 `type:"media"`；不再限于 B 站。

### 2. shim 侧（`omnibox-shim.mjs`）
- 新增 `MEDIA_PARAM_CONTRACT`（11 通道）：按 Java getter key 把位置参数适配成命名对象，与导航契约同机制。
- 新增 `NATIVE_EVENT_MAP`：`grabberItem/grabberState/grabberToast/download` 原生事件 → `onGrabberItem` 等 app.js 订阅回调；通过 `bridge.addListener` 建立转发。
- `grabberGetConfig` 从 QUERY_DEFAULTS 移除，改走真实插件。
- `app.js` **零改动**。

### 3. 测试（`media-copy.test.mjs`，9 条）
覆盖：契约表完整性、`saveMedia` 命名对象下发与 Java getter 对齐、缺省参数、`downloadControl` 的 act/path、`grabberSetEnabled` 布尔、原生事件转发到 `onGrabberItem`、事件映射表、Java 侧方法与 MediaDownloader 静态检查、探针图片/视频嗅探。

## 三、验证结果

- **测试：29/29 PASS**（原 20 + 新增 9）。
- **真编译：BUILD SUCCESSFUL**，APK 4.5MB（4,701,593 字节），已签名。
- **铁证**：
  - javap 确认 `MiniBrowserPlugin` 10 个媒体方法、`MediaDownloader` 的 `save/register/listSaved/isHttpUrl` 均已编译进 class（进而进 dex）。
  - APK 内 `assets/public/native/content_probe.js` 为新版（`img,video,source` + `type:"media"`）。
  - APK 内 `omnibox-shim.global.js` 含 `saveMedia/getMediaCandidates/grabberItem`。
  - 用 APK 内真实 shim 做 WebView 模拟：`grabberGetConfig.enabled=true`、原生 `grabberItem` 事件能触发 `onGrabberItem`、`saveMedia` 下发 `{url,kind,filename}` 正确 → **媒体拷贝闭环 PASS**。
  - 下载服务端到端：新 APK 下载哈希与本地完全一致（`ec26116f…dc5`）。

## 四、边界（不虚报）

- **未在真机跑过**：本机 `adb devices` 无设备、无模拟器。DownloadManager 的实际写入权限、通知栏、文件落盘、系统事件回传均需真机确认。
- **桌面交互未移植**：拖放投放区 / 拾取自定义播放器（B 站、抖音）不适用触屏，手机端改为"自动嗅探 + 点保存"。
- **加密/鉴权媒体不可拷贝**：AES-128 / DRM 加密流、需登录鉴权的分片媒体无法直接抓，属已知限制。
- `downloadControl` 的 `open/reveal` 在手机端目前只返回 ok（用系统文件管理器从「文件夹」入口查看），未做 Intent 拉起第三方播放器。

## 五、卸载方式（已写入交付包说明 + 安装中心页）

1. **桌面图标**：长按「Mini Browser Stage 0」→ 卸载 / 拖到卸载区。
2. **系统设置**：设置 → 应用管理 → Mini Browser Stage 0 → 卸载。
3. **adb**（USB 调试）：`adb uninstall app.minibrowser.stage0`。

包名：`app.minibrowser.stage0`。卸载不会自动删除 `Download/MiniBrowser` 里已拷贝的文件，需手动清理。

## 六、交付物

- 更新后的 `android-dist/minibrowser-v0.1.0.apk`（含媒体拷贝）
- `android-dist/使用说明.md`、`android-dist/index.html`（新增媒体拷贝用法 + 卸载区块）
- 新增 `android-bridge/media-copy.test.mjs`
- 修改 `android-bridge/omnibox-shim.mjs`、`omnibox-shim.global.js`、`omnibox-shim.test.mjs`、`make-install-page.mjs`、`package.json`
- Java 5 文件：`MediaDownloader.java`（新）、`BrowserController.java`、`MiniBrowserPlugin.java`、`content_probe.js`、`AndroidManifest`（未改，公共目录免权限）
