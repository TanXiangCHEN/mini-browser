# MiniBrowser 拷贝栏三处拖动增强（0.1.15-drag）

日期：2026-11-22

## 诉求
用户要求拷贝栏可以拖动移动。

## 现状与真实缺陷
代码里其实已有拖动，但只有展开时的小条绑定了 pointer 事件，且存在两个实质问题：
1. 收起后的圆标 `#__mbCopyBarMini` 和展开面板的标题栏都没有拖动逻辑；
2. 拖动边界用整个 root 的 `rect.height` 计算——面板展开时 root 很高，
   `Math.min(vh - rect.height - 4, ...)` 会把 y 钳到顶部，实际几乎拖不动。

## 改动（content_probe.js）
1. 抽出通用 `attachDrag(handle, target, onTap)`：按把柄自身尺寸算边界
   （`vp.w - 4 - hw - hx` / `vp.h - 4 - hh - hy`），面板展开也能拖到任意位置；
   未移动（位移 ≤7px）才触发 onTap，避免点击被误判为拖动。
2. 三处绑定：
   - `attachDrag(chipEl, root, tap)` —— 小条，点按展开/收起，按住拖动；
   - `attachDrag(head, root, null)` —— 展开面板标题栏，标题栏按钮通过
     `e.target.closest('button')` 排除，点击不受影响；
   - `attachDrag(mini, mini, tap)` —— 收起圆标，点按恢复，按住拖动。
3. 位置对 root 与 mini 共用 `barState.x/y`，但 `place()` 按各自尺寸钳制，
   切换状态时位置连续且不越界；`touchAction='none'` 防止触屏拖动被页面滚动抢占。
4. BAR_VERSION 保持 2 —— 位置语义未变，用户已拖过的位置应保留。

## 验证
- 静态回归：新增 1 组测试锁死三处把柄、把柄边界算法、touchAction、按钮排除；
  全套 **83/83 PASS**。
- 浏览器实测：`simulate-copybar.mjs` 升级到 **16/16 PASS**，
  逐项实测小条拖动、展开标题栏拖动、收起圆标拖动均发生真实位移。
  另外修正了脚本里旧的 `.click()` 写法（圆标改用 pointer onTap 后需发 pointerdown/up）。
- 编译：`assembleDebug` BUILD SUCCESSFUL；aapt versionCode=16 / versionName=0.1.15-drag；
  包内三处 attachDrag 绑定与 shim 构建号均已核对。

## 交付
- `android-dist/MiniBrowser-拷贝栏拖动增强版-v0.1.15.zip`
  SHA-256 `cdd21eb415aff2a083237a3a15b6f24d6708c2d46b0647559766e54c29022740`
- `android-dist/minibrowser-v0.1.15-drag.apk`
  SHA-256 `11d843fd9dc2a8ee4fc207fbaa1603dfabc9e2bf3cd1cd032fdc46d4993e0f4d`
- `android-dist/README-拖动增强版.txt`

## 经验
浮层拖动要覆盖全部可见形态（展开条 / 面板标题 / 收起圆标），不能只绑主把柄；
边界必须按把柄尺寸而非整个容器算，否则容器展开后拖动会被钳死。
