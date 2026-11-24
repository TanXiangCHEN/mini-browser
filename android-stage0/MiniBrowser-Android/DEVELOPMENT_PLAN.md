# Mini Browser Android 开发执行计划

日期：2026-11-21  
依据：`MiniBrowser-Android实施方案-20261121.md`

## 执行原则

- 仅 Android，使用 Capacitor 7 + 系统 WebView。
- UI 与内容浏览分离：应用 UI 保持可信，页面 JavaScript 只能访问受限、非敏感桥。
- 单一内容 WebView；标签保存 URL、标题、图标、滚动位置和可选表单值，切回时重新加载。
- 媒体任务串行；优先重封装，不兼容时显式转码；只交付通过完整性检查的单个 MP4。
- 不把前端夹具称为原 `app.js`，不把逻辑测试称为真机验证。

## 阶段 0（本次优先）

1. Capacitor 壳与双 WebView：可信 UI + 单个内容 WebView。
2. 受限 `omnibox` UI 门面：导航、标签、设置等接口契约；页面使用独立受限候选桥。
3. 内容注入器：优先 `WebViewCompat.addDocumentStartJavaScript`，保留 `shouldInterceptRequest` HTML 注入作为待验证备选。
4. 标签状态机：创建、切换、关闭、前后导航、URL/滚动/可选表单恢复。
5. 媒体阶段：私有临时目录、空间预检、单任务前台服务、FFmpeg 重封装/转码命令、原子交付、取消与清理。
6. 自动测试：标签状态机、媒体命令/容器兼容策略、校验器。

## 阶段 1–3

- 接入原 Electron `index.html + app.css + app.js`，补齐 110 通道并以 192 处引用做差集扫描。
- 移植 B 站 WBI、OkHttp 分片下载、AES-128、时效性/网络守卫/诊断、本地代理与边下边播缓存。
- Room、下载管理、无痕 Cookie 隔离、广告拦截、按 ABI 构建和内测。

## 验收门槛

- 原前端首页、地址栏真实可用。
- 真实 B 站主站/播放页能注入并嗅探地址，跨域 iframe 单独记录。
- 真机标签切换与滚动恢复；目标 <500 ms，须实测。
- 自有/获授权真实 DASH 样本输出有声 MP4，音画同步、时长正确、可拖动播放。
- 记录 ABI 体积、内存、耗时、失败清理和 FFmpeg 许可证审查。

## 当前验证状态与环境缺口

- 前端夹具测试 3/3、纯 Java JUnit 测试 11/11 已通过；原生 Java 接口编译通过并生成 107 个 class 文件，详见 `VALIDATION_REPORT.md`。
- 沙盒已安装 JDK 21、Android SDK 35 与 Build Tools 35.0.0，但完整 Gradle 资源/依赖转换受磁盘容量限制，尚未生成 APK。
- 沙盒无可用 ADB 设备、模拟器或真实 Android 设备。
- 未提供 Electron 源码或本地目录挂载；只有方案文档。
- 因此完整资源打包、安装运行和真机验收均明确标记为待验证，不虚报通过。
