# MiniBrowser 资源拷贝栏（0.1.12-copybar）交付说明

日期：2026-11-22

## 一、问题

用户在真机上反馈：网页里的图片/视频**可以拖动**，但页面里**没有接收拖放的栏目**，导致拖了也保存不了；要求增加一个**可隐藏/显示的拷贝栏**。

根因：桌面版由 Electron 主进程往每个网页注入「资源拷贝投放区」，而安卓端只有内容 WebView，没有这一层注入，媒体嗅探到的候选也只体现在起始页工具面板里，网页全屏态无从操作。

## 二、方案

在内容 WebView 的 document-start 探针脚本（`www/native/content_probe.js`）里自建一个 fixed 悬浮拷贝栏，不依赖主进程：

- **投放区**：面板上半部虚线区，接管 `dragenter/dragover/drop`，从 `text/uri-list`、`text/plain`、`text/html` 三类 DataTransfer 数据里提取图片/视频 URL；
- **候选列表**：本页嗅探到的图片/视频按时间倒序列出（最近 24 条），点条目或「保存」即下载——这是触屏设备的主路径（Android WebView 触屏没有 HTML5 drag）；
- **显示/隐藏**：点悬浮条展开/收起面板；点「隐藏」缩成右下角小圆标「📎」，点圆标恢复；状态写入 localStorage；
- **可拖位置**：按住「📎 拷贝」条拖动换位，避免挡住网页内容；
- **补扫**：「重扫本页」按钮 + 面板展开时滚动节流补扫（2.5 秒），覆盖懒加载图片；收起时不扫描，不增加常驻开销；
- **只在主框架挂载**：`window.top === window`，并有 1.2 秒定时重挂，兼容 SPA 替换 body。

原生侧（`BrowserController.installProbe` 的 web message 回调）新增 `type:"save"` 分支：校验 http(s) 后调 `MediaDownloader.save()` 交给系统 DownloadManager，并用 `webView.post` 在主线程弹 Toast 反馈。

## 三、验证

- 回归测试新增 2 组断言（拷贝栏注入/投放区/隐藏/拖动/save 通道，原生 save 校验/下载器/主线程 Toast），并修正批量上报断言以兼容 batch 变量；
- 全套 **80/80 PASS**；
- aapt 核对：`versionCode 13 / versionName 0.1.12-copybar`，桌面入口仍为 MainActivity，assets 内 `content_probe.js` 含 `__mbCopyBarRoot`，dex 含「已加入拷贝」Toast 文案，shim 构建号一致；
- 编译 `assembleDebug` 成功。

## 四、交付物

- `android-dist/MiniBrowser-资源拷贝栏版-v0.1.12.zip`（SHA-256 `c5593d5c8654d20a88d865dfff692fb4531592b9db82c4132c3e8630d8edd867`）
- `android-dist/minibrowser-v0.1.12-copybar.apk`（SHA-256 `51ebb0c23d498ceb3da91986a71a11c83fa00460e95aee43222ba57f60ce4947`）
- `android-dist/README-拷贝栏版.txt`

## 五、经验

- 用 `element.style.cssText` 写 `display:none!important` 后，JS 的 `style.display='block'` 会被 important 覆盖导致显示切换失效——需要动态切换的 display 不要带 important；
- 触屏 WebView 里 HTML5 drag-and-drop 基本不可用，「拖放投放区」只能作为鼠标场景补充，必须有「列表点按保存」主路径；
- document-start 注入脚本在文档元素建立前执行，任何 `document.documentElement.appendChild` 都要做空值保护并靠定时器重试。
