# L9 · 配色主题切换时按键位置恒定（2026-12-14）

## 需求

> 统一主题配色更改时的各主题按键位置不变，只改变配色，按这个版本来（截图：29 套配色按钮规整 2 列，当前高亮「苔原呼吸」）。

## 根因（两层，都已修）

1. **按钮布局本身随主题变**：`.skin-seg` 基础是 `flex-wrap:wrap`（按钮宽度随名字长短、换行位置会变），只有 8 套 skin（swiss/glitch/ink/pixel/jelly/moss/air/brass）额外套了 `display:grid; grid-template-columns:1fr 1fr`。切到那 8 套之外的主题，按钮就从规整 2 列变成乱排，位置跳变。
2. **容器宽度随主题变**：24 条主题规则把滚动条宽度改成 6/8/10/12px（默认 9px），5 条主题规则把抽屉左边框改成 2/3px（默认 1px）。切换时内容区宽度漂移 1–3px，按钮被整体挤窄位移（实测 pixel 主题按钮 151px→148px、x 偏 2px）。

## 改动

### `app.css`

- `.skin-seg` 从 `flex-wrap` 改为**对全部主题统一生效**的固定 2 列 grid：`display:grid; grid-template-columns:1fr 1fr; width:100%`；按钮 `justify-content:flex-start; min-width:0`，长名字省略号防撑破列宽。
- 删除原「仅 8 套主题的 2 列排列」特例块（已冗余且混淆）。
- 把 24 条主题 `::-webkit-scrollbar` 宽度统一为默认 9px、把主题 `.drawer` 的 `border-left` 宽度统一为 1px。**颜色 / 背景 / 圆角等视觉表达全部保留**——只剥离尺寸类属性。

### `app.js`

零改动。按钮仍由 `Object.entries(SKINS)` 按定义顺序渲染（29 套，顺序与截图一致），`applySkin()` 只改 `html[data-skin]` 与高亮，从不重排 DOM。

### 验证设施

- 新增 `scripts/l9-ui-child.mjs` + `scripts/check-l9-ui.mjs`，npm script `l9:ui:check`。
- 真机用 Electron `getBoundingClientRect()` 采集 29 个按钮的 id/顺序/x/y/w/h，依次切换 `default / aurora-page / neon / moss / pixel / motion` 六套主题（含原先会漂移的 default/pixel），逐像素比对几何完全一致，并校验高亮唯一且跟随当前主题。
- `scripts/check-ui-tokens.mjs`（+3 条 L9 契约）、`scripts/check-aichat.mjs`（+1 条 L9 接线断言）把"位置恒定"锁进 CI，防止以后新增主题时再加布局特例。

## 验收（全部实测）

- `ui:tokens:check` **174/174**（171→174）；`aichat:check` **242/242**（241→242）。
- 真机 `npm run l9:ui:check` **5/5 ALL PASS**（证据 `release/l9-ui-evidence/after.json`）：29 按钮渲染、id 齐全、固定 2 列、跨 6 套主题几何恒定、高亮跟随。
- `verify:all:fast` **72/72 ALL_GREEN**。
- 口径：DOM 坐标回读，非真人观感。

## 边界

- 主题之间仍可自由改颜色、背景、圆角、字号等视觉表达；只有**滚动条宽度与抽屉边框宽度**被统一为默认值——这是"位置不变"的必要代价。
- 窗口本身尺寸变化（用户拖大/拖小浏览器窗口）仍会让按钮随容器重排，属正常响应式行为，不在本次范围。
