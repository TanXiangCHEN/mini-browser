# MiniBrowser 唤回按钮缩小与拖动（0.1.17-recall-drag）

日期：2026-11-22

## 1. 问题现象

用户真机截图显示：进入网页全屏态后，右上角深蓝色「▾」唤回按钮与页面自身的「×」关闭按钮重叠，两个键位难以区分，也容易误触。

截图放大后可见两个符号上下叠在同一块深蓝区域中：

- 白色「▾」：应用原生悬浮唤回按钮；
- 灰色「×」：网页右上角自带的关闭控件。

## 2. 根因

`MainActivity.installBrowser()` 中唤回按钮的旧实现：

- `TextView` 字号 20sp，左右各 10dp padding，实际尺寸约 50dp 方形；
- 布局参数使用 `Gravity.TOP | Gravity.END`，`topMargin = 10dp`、`rightMargin = 10dp`；
- 该区域正好覆盖网页右上角控件所在位置；
- 按钮只能点击，不能移动，用户无法自行避开。

## 3. 修复内容

版本：`0.1.17-recall-drag`，`versionCode = 18`。

### 3.1 尺寸与默认位置

- 按钮改为固定 30dp × 30dp 方形；
- 字号从 20sp 降到 14sp，去掉内边距；
- 默认 `topMargin = 8dp`、`rightMargin = 8dp`，从右上角内缩，避免压住网页「×」；
- 背景色保持深蓝，轻点仍切换「网页全屏 ↔ 浏览器 UI 覆盖层」，符号在「≡ / ▾」间切换。

### 3.2 拖动与持久化

- 用 `OnTouchListener` 统一处理轻点和拖动：
  - `ACTION_DOWN`：若仍是 `Gravity.END`，换算成绝对左边距；
  - `ACTION_MOVE`：超过 5dp 阈值判定为拖动，按父容器尺寸 clamp 边界；
  - `ACTION_UP`：拖动则保存坐标，未拖动则按轻点处理；
- 坐标以 dp 存入 `SharedPreferences`（`mb_recall_button` / `x_dp` / `y_dp`），避免不同屏幕密度导致位置跳变；
- 启动后与每次进入网页态时恢复坐标，并 clamp 到当前屏幕范围；
- 原 `setOnClickListener` 改为 `setOnTouchListener`，避免点击与拖动互相抢占。

### 3.3 构建号同步

- `MOBILE_BUILD`、`DIAG_BUILD`、`build.gradle versionName` 统一为 `0.1.17-recall-drag`；
- 重新生成 `omnibox-shim.global.js`、`diagnostics-panel.global.js`，并重新接入前端；
- 本地脚本缓存哈希随内容变化自动更新。

## 4. 验证

| 项目 | 结果 |
| --- | --- |
| Android 静态回归 `node --test android-bridge/*.test.mjs` | 86/86 PASS |
| 新增按钮尺寸/拖动回归 | 2/2 PASS |
| JDK 21 + SDK 35 `assembleDebug` | BUILD SUCCESSFUL |
| aapt 版本核对 | `versionCode=18`，`versionName=0.1.17-recall-drag` |
| APK 内构建号核对 | shim 与诊断面板均含 `0.1.17-recall-drag` |
| 安装中心页 | 已指向新 APK，二维码与 SHA-256 已刷新 |

## 5. 交付物

- ZIP：`android-dist/MiniBrowser-唤回按钮拖动版-v0.1.17.zip`
  - SHA-256：`e831b417d083b94da912c080f74827bdf740c9711b76cb635001a385d02b3f22`
- APK：`android-dist/minibrowser-v0.1.17-recall-drag.apk`
  - SHA-256：`b5701bd78294173b0450e71420cb023afc8dfd7e0f1187817b390c9f945fad22`
- 说明：`android-dist/README-唤回按钮拖动版.txt`
- 安装中心：`android-dist/index.html`

## 6. 真机验收点

1. 覆盖安装后打开任意网页，进入网页全屏态；
2. 右上角蓝色按钮应明显变小，且不再压住网页的「×」；
3. 轻点蓝色按钮，仍能唤回地址栏 / 标签栏；再轻点可收起回到全屏；
4. 按住蓝色按钮移动到任意位置，松手后位置保存；
5. 重新打开网页，按钮仍在刚才放下的位置。
