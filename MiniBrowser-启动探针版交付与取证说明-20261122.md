# MiniBrowser 启动探针版交付与取证说明（2026-11-22）

## 一、视频证据与判断

用户回传的 1.09 秒录屏中，手指点击桌面上的 MiniBrowser 图标后，界面始终停留在桌面：
没有启动画面、没有错误提示、没有诊断徽标，也没有 0.1.5 那种带分隔线的白屏。

结论：这是**点击图标后进程立即退出（启动即闪退）**，与此前 0.1.5 的「白屏」不是同一现象。
0.1.6 的布局时序修复针对的是白屏，无法覆盖这一层。

## 二、为什么不再盲改

0.1.4 → 0.1.6 连续三层修复分别处理了插件重复注册、桥代理缺失、布局时序，
每一层都由真机证据推动。当前没有任何崩溃堆栈，继续修改原生代码只会引入新的竞争条件。

CrashGuard 从 0.1.5 起已经把未捕获异常写入 SharedPreferences 和
`Android/data/app.minibrowser.stage0/files/crash-last.txt`，但应用打不开就无法读取。
因此需要一个**不依赖应用本身能启动**的取证件。

## 三、探针版设计

新增 `BootProbeActivity`，并把它设为桌面启动入口：

- 纯 `android.app.Activity` + 系统 TextView/Button，**不创建 WebView、不启动 Capacitor Bridge、不加载前端脚本**；
- 打开即显示：APK 版本/版本代码、手机型号、Android 版本、System WebView 版本、
  SharedPreferences 与文件中的上次崩溃堆栈；
- 三个按钮：启动主应用、复制诊断报告、清除崩溃记录并刷新；
- 点「启动主应用」才进入 MainActivity；即使那里立刻崩溃，诊断页的堆栈与复制按钮仍然可用。

配套改动：
- `CrashGuard.record()`：允许主动记录一段异常，格式与未捕获异常一致；
- `AndroidManifest.xml`：LAUNCHER 从 MainActivity 移到 BootProbeActivity，MainActivity 保留但不再作为桌面入口；
- `build.gradle`：versionCode 8 / versionName `0.1.7-bootprobe`。

## 四、交付物与校验

| 文件 | 说明 | SHA-256 |
|---|---|---|
| `android-dist/MiniBrowser-启动探针版-v0.1.7.zip` | 手机安装包（含 APK + 安装说明） | `2e9a9031cdb87171beb0016bc373f2d7099612d007eb240f42070c887d930f63` |
| `android-dist/minibrowser-v0.1.7-bootprobe.apk` | 独立 APK | `aba18353877de14f6594650c1d1183dd38ca988b3f7b8fc9c2b6d03eea6511fe` |
| `android-dist/README-启动探针版.txt` | 手机端快速安装与取证步骤 | — |

构建校验：`./gradlew assembleDebug` BUILD SUCCESSFUL；aapt 确认
`versionCode=8 / versionName=0.1.7-bootprobe`，LAUNCHER 指向 `BootProbeActivity`，
`BootProbeActivity` 类位于 classes4.dex。

## 五、取证步骤

1. 安装本版（可直接覆盖 0.1.6；提示签名冲突时才先卸载旧版）。
2. 桌面打开「MiniBrowser 诊断」。若屏幕上已有崩溃堆栈，直接点「复制诊断报告」发回。
3. 若无记录，点「启动主应用（可能闪退）」；若回到桌面，重新打开诊断图标，再点「复制诊断报告」发回。
4. 若诊断页本身也打不开，记录手机型号、Android 版本和点图标时的系统提示。

## 六、结果分支

- **A. 拿到堆栈**：按栈顶定点修复，不再叠加外围兜底。
- **B. 无堆栈但主应用闪退**：崩溃发生在 CrashGuard 安装之前或属于 ANR/系统杀进程，
  下一步改为原生层可在桌面直接显示的启动阶段打点探针。
- **C. 诊断页也打不开**：问题在 APK 安装/签名/系统兼容层，需要核对安装包完整性与目标机型。
