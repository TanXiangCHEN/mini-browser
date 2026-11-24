# Mini Browser Android 阶段 0 验证报告

日期：2026-11-21

## 1. 本次交付范围

本工程是 Capacitor + Android 系统 WebView 的阶段 0 工程与验证夹具，包含可信 UI、单内容 WebView、标签状态、受限桥接、内容注入、媒体任务控制与重封装适配等基础代码。

**未包含原 Electron 项目的 `index.html`、`app.css`、`app.js` 和 `electron/grabber/`。** 当前 Web 文件是明确标识的测试夹具，不代表原 Mini Browser 前端已迁移。

## 2. 已实际执行的验证

| 验证项 | 实际结果 | 覆盖范围 |
|---|---|---|
| 前端夹具测试 | **3/3 通过** | 夹具身份声明、限制性 CSP、原生调用经 Capacitor 插件而非不可信页面桥 |
| 纯 Java JUnit 4 测试 | **11/11 通过** | `TabStore`、`UrlPolicy`、`MediaCommandPlanner`、`MediaValidator` |
| Android 原生 Java 接口编译 | **通过，生成 107 个 class 文件** | 真实 Capacitor、Cordova 与业务 Java 源码共同编译；业务源码无编译错误 |

测试复跑环境：JDK 21、Android SDK 35、Build Tools 35.0.0、Capacitor 7.6.10、Cordova 10.1.1、AppCompat 1.7.0。纯 Java 测试使用 `--release 17` 与 JUnit 4.13.2。

### 原生编译验证的边界

直接编译使用 `android.jar`、从实际 AAR 提取的依赖类、正确的 `androidx.annotation:annotation-jvm` 和 Cordova `classes.jar`。由于沙盒中的完整 Gradle 资源/依赖转换管线受磁盘容量限制，编译验证另用了独立的**仅编译用 `R` 常量符号文件**。

这些符号不属于交付源码，也不会进入 APK。因此上述结果证明 Java 类型与接口可共同编译，**不等同于完整资源链接、APK 打包、安装或运行成功**。

## 3. 尚未完成 / 不得视为已通过

- 未生成并安装可交付 APK/AAB；完整 Gradle `assembleDebug` 仍需在本机 Android Studio 或更大构建环境执行。
- 未在模拟器或真机验证 WebView 首页、地址栏、注入时机、生命周期与后台行为。
- 未测量真实标签切换时间或滚动/表单恢复；`<500 ms` 仍是验收目标，不是实测结果。
- 未执行真实 B 站播放页注入及媒体嗅探；跨域 iframe 能力未验证。
- 未使用真实 DASH 样本验证有声单文件 MP4、音画同步、时长、拖动播放、临时文件清理及内存/耗时。
- 官方 FFmpeg Kit 已退休，当前保留运行时执行器适配；发布前仍须确定维护中的二进制来源、编解码器配置、ABI 体积与许可证。
- 未完成原前端接入、110 通道差集核对及阶段 1–3 的完整移植。

## 4. 本机继续执行

1. 使用 JDK 21 和 Node.js 20+，在工程目录执行 `npm ci`。
2. 执行 `npm run sync`，再用 Android Studio 打开 `android/`。
3. 使用 SDK 35 / Build Tools 35.0.0 构建并安装 Debug APK。
4. 先运行本工程验证夹具，再接入原 Electron 前端；不得用夹具结果替代原前端验收。
5. 按 `DEVELOPMENT_PLAN.md` 的四项阶段 0 门槛在真机上验收，并记录真实结果。

轻量前端测试可复跑：

```bash
npm run test:fixture
```

## 5. 结论

当前可交付物是**经轻量测试和原生 Java 接口编译验证的阶段 0 源码工程**。阶段 0 尚未整体通过；下一关键路径是本机完整 APK 构建与真机验收，以及获取原 Electron 源码和真实、合法授权的媒体测试样本。
