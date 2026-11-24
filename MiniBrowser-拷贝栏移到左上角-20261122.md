# MiniBrowser 拷贝栏移到左上角（0.1.14-corner）

日期：2026-11-22

## 诉求
用户反馈拷贝栏与手机右下角的系统返回键（手势导航）重合，要求移到左上角。

## 改动
全部在内容页注入脚本 `www/native/content_probe.js`（同步到 assets/public/native）：

1. **默认位置**：根节点 `#__mbCopyBarRoot` 与收起圆标 `#__mbCopyBarMini` 的定位从
   `right:10px; bottom:12px` 改为 `left:10px; top:12px`。
2. **面板展开方向**：root 的 `align-items` 从 `flex-end` 改为 `flex-start`，chip 改为
   `align-self:flex-start` 并置于 DOM 首位，面板 `#__mbCopyBarPanel` 在其后，
   因此点开 chip 后面板向下展开，不会盖住 chip。
3. **旧坐标迁移**（关键）：v1 会把拖动后的右下角坐标持久化到 localStorage 的
   `__mbCopyBarState`。仅改 CSS 对已升级用户无效——`applyBar()` 会用旧 x/y 覆盖
   left/top。因此把 `BAR_VERSION` 升到 2，读取存档时若 `saved.v !== BAR_VERSION`
   则清空 x/y，保留 minimized/panel 状态；写入时带 `v: 2`。老用户覆盖安装后自动回到左上角。
4. 面板新增稳定 id `__mbCopyBarPanel`，避免模拟/测试依赖 DOM 顺序。

## 验证
- 静态回归：新增 1 组测试锁死「根节点/圆标左上角定位、chip 左对齐且先于面板、
  v1 右下角坐标迁移」。全套 **82/82 PASS**。
- 浏览器实测：`android-bridge/simulate-copybar.mjs` 升级为 **13/13 PASS**。
  特意在注入探针前用 v1 旧存档（x=300,y=700）模拟老用户，
  实测拷贝栏与收起圆标 bounding rect 均落在 left≈10 / top≈12；
  展开、候选列表、media 上报、drop 提取、save、隐藏/恢复全部保持正常。
  修了一个 CDP 坑：`Object.defineProperty(window,...)` 返回 window，
  需显式 `undefined;` 结尾，否则 `Object reference chain is too long`。
- 编译：`assembleDebug` BUILD SUCCESSFUL；aapt 核对 versionCode=15 /
  versionName=0.1.14-corner；包内 content_probe.js 含左上角定位与 BAR_VERSION=2，
  shim 构建号 0.1.14-corner。

## 交付
- `android-dist/MiniBrowser-拷贝栏左上角版-v0.1.14.zip`
  SHA-256 `33c6d25eb1866adc8bda1435aef601eb374a4582f10c3aab7bcb2ea352bf8700`
- `android-dist/minibrowser-v0.1.14-corner.apk`
  SHA-256 `9d1df06a041e6e0df679e8b2bf243fa487d31036bfc699b1297b784b687a21ca`
- `android-dist/README-左上角版.txt`

## 经验
带持久化位置的浮层改默认位置时，必须同时处理旧存档迁移，否则老用户看不到变化；
模拟测试要故意注入旧状态才能覆盖升级路径。CDP Runtime.evaluate 返回值会被序列化，
表达式末尾须显式返回原始值，避免返回宿主对象。
