# MiniBrowser 拷贝栏拖放失败定位与修复（0.1.13-copyfix）

日期：2026-11-22

## 一、用户现象

用户回传截图：在 bilibili 视频页把图片移到"拷贝栏"，没有发生拷贝。

## 二、定位过程

### 2.1 截图判读
截图右下角的半透明「↑」按钮是 **bilibili 页面自带的「回到顶部」**，不是应用注入的拷贝栏。
真正的应用拷贝栏是深色小条「📎 拷贝 N」。用户是把图片拖到了网页自己的按钮上。

### 2.2 CDP 模拟实测（新增 `android-bridge/simulate-copybar.mjs`）
用 Chrome headless + CDP 复刻内容 WebView：注入 `miniBrowserContent` 桥与示例图片，
用 document-start 方式执行真实 `content_probe.js`，再逐项验证：
- 拷贝栏根节点挂载 ✅
- 面板默认收起 / 点击展开 ✅
- 候选列表渲染保存按钮 ✅
- media 批量上报 3 个候选 ✅
- drop 事件提取图片 URL → save 消息 ✅
- 点保存 → save 消息 ✅
- 隐藏 / 恢复 ✅

功能通道本身是通的，但发现一处真实缺陷：

### 2.3 真实缺陷
`flush()` 收到新候选时调用的 `renderBar()` 只更新面板内的数字徽标 `countEl`，
**没有更新悬浮 chip 的文字**——chip 一直显示空的「📎 拷贝 」，
用户看不出它是可点的拷贝栏，进一步导致误认成页面按钮。

## 三、修复

1. 抽出 `updateChip()`，`renderBar()` 每次刷新候选时同步更新 chip 文字与候选数；
2. 探针的 media 消息携带 `bar`（拷贝栏版本）与 `barMounted`（是否挂载）；
3. 原生 `cacheMediaBatch` 记录这两个值，`diagnosticsJson()` 新增三个字段：
   - `copyBarVersion`（0 表示探针未回报）
   - `copyBarMounted`
   - `mediaCandidates`
4. 诊断面板报告第 1 节显示这三个字段——真机一眼能判断拷贝栏是否注入成功，不再靠猜；
5. README 明确说明：截图右下角是网页按钮，以及**安卓触屏没有 HTML5 drag，应点列表保存**。

## 四、验证

- 新增 CDP 模拟脚本 `simulate-copybar.mjs`：**11/11 通过**；
- 新增静态测试锁死 chip 刷新与自检字段；
- 全套回归 **81/81 PASS**；
- 编译成功；aapt 核对 versionCode 14 / 0.1.13-copyfix，assets 含 `barMounted`，dex 含 `copyBarVersion`。

## 五、交付

- `android-dist/MiniBrowser-拷贝栏修复版-v0.1.13.zip`（SHA-256 `a18bd2023dd43c73d5116f1b73a44261c5ff796e7fea8d0f4e9e3937b6c818d9`）
- `android-dist/minibrowser-v0.1.13-copyfix.apk`（SHA-256 `57371928ba1806ad82e691cec6c925eea5f51623514f069e92801b1fc2459b44`）
- `android-dist/README-拷贝栏修复版.txt`

## 六、经验

- 网页内注入的浮层与页面自带控件要在截图上明确区分，否则用户会认错目标；
- 触屏 WebView 的 HTML5 拖放不可用，"拖进投放区"只能作为鼠标场景补充，必须有点按主路径并在说明中强调；
- 动态数字要在所有刷新路径上同步（面板与悬浮入口两处），否则入口看起来像装饰；
- 网页层功能必须把注入状态回报到原生诊断，真机问题才能自证，避免逐版猜测。
