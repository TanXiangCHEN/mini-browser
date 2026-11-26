# 标签固定与数量提示 · 执行报告（2026-11-25）

> 对应《MiniBrowser 再优化规划（2026-11-25）》的 **③  P2-E(2)**。
> 性质：**已实现并实测**（含真实像素测量），未打包、未安装。
> 基线口径不变：`源码存在 ≠ 历史通过 ≠ 本轮通过 ≠ 已打包 ≠ 已安装验证`。

---

## 1. 一句话结论

标签右键菜单新增「固定标签页」，并把固定做成**四条可验证的承诺**：
真实宽度从 **186px → 40px**、永远排最左、不参与 Ctrl+Tab、不被「关闭其他」波及。
标签超过 20 个时给一次轻提示。

---

## 2. 现状核对：原先完全没有实现

| 曾出现的位置 | 实际情况 |
|---|---|
| `pinTab` / `pinnedTab` / `MAX_TABS` / 「标签过多」 | 全仓**零命中** |
| `createTabEl` 上方注释「标签右键菜单：固定 / 复制 / 静音 / 关闭其他 / 关闭右侧」 | 注释里有「固定」，**菜单里没有** |
| 右键菜单实际项数 | 6 项（重载 / 复制 / 静音 / 关闭其他 / 关闭右侧 / 关闭） |

也就是：**注释先行于实现**。这类「文档说做了、代码没做」的落差，正好是 11-20 优化清单里
「P2-D 标签治理还剩两项：无固定、无数量上限」所指的内容。

---

## 3. 四条承诺与实现

固定的价值不在「加一个图钉图标」，而在这四件**能被量出来**的事。少任何一条，用户就会认为「固定没用」。

| # | 承诺 | 实现位置 | 关键代码 |
|---|---|---|---|
| ① | 压成图标宽 | `app.css` `.tab.pinned` | `width:40px` + `.tab-title`/`.tab-close { display:none }` |
| ② | 永远排最左 | `app.js` `reorderPinnedFirst()` | `state.tabs = [...pinned, ...rest]` |
| ③ | 不参与 Ctrl+Tab | `app.js` `switchTabBy()` | `const movable = state.tabs.filter(t => !t.pinned)` |
| ④ | 不被「关闭其他/右侧」波及 | `closeOtherTabs` / `closeTabsToRight` | 两处均 `.filter(t => !t.pinned)` |

### ③ 的一个边界

若**所有标签都被固定**，`movable.length < 2`，此时退回为「全体参与循环」：

```js
const pool = movable.length >= 2 ? movable : state.tabs;
```

否则 Ctrl+Tab 会彻底失效——为了一个次要规则牺牲核心快捷键，是错的取舍。

### ④ 为什么「关闭其他」要保护固定标签

这是固定的核心承诺。若「关闭其他」把固定标签一起关掉，用户固定了常驻站点后
点一次就全没了，固定等于白设。同理，按钮的禁用条件也改成
「没有『非固定且非自身』的标签」——避免出现「能点但点了什么都没发生」。

---

## 4. 其他落地细节

| 项 | 处理 | 为什么 |
|---|---|---|
| 持久化 | 写入 `pinned`；恢复时 `t.pinned === true` | 旧存档没有该字段，若用 `!!t.pinned` 则 `undefined` 也成立——会把所有老标签误判成已固定 |
| 数量上限 | `MAX_PINNED = 12`，超出给提示 | 12 与 Chrome 同量级；再多图标会小到看不清 |
| 无障碍 | 标题不可见后同步 `aria-label` | 固定后只剩图标，读屏必须另有可读名称，否则一排无字图标无从判断 |
| 数量提示 | `TAB_SOFT_LIMIT = 20`，越线提示一次 | 每次新建都弹会变成噪音；回落到阈值以下才复位，避免清理后永久静音 |
| 视觉分隔 | `.tab.pinned + .tab:not(.pinned) { margin-left: 6px }` | 一排图标没有边界时容易看成一团 |

---

## 5. 验收证据（真实像素，不是只读 CSS）

**方法**：把断言加进 `app:check` 的真实 Electron 窗口自检里（窗口已就绪、标签已渲染），
用 `getBoundingClientRect()` 量**屏幕上的真实宽度**，用 `getComputedStyle()` 判**计算后的真实 display**。

> 为什么必须这样：`width: 40px` 写在样式表里不等于屏幕上就是 40——flex 收缩、`min-width`、
> 容器约束都可能改变最终值。只断言 CSS 文本等于没验。

实测输出（`npm run app:check`）：

```json
{
  "pinWidthBefore": 186, "pinWidthAfter": 40, "pinWidthNarrowed": true,
  "pinTitleHidden": true, "pinCloseHidden": true,
  "pinAriaLabel": "已固定：example.org",
  "pinApplied": true, "pinClass": true, "pinFirst": true, "pinCount": 1,
  "pinSkipSwitch": true, "pinSurvivesCloseOthers": true,
  "pinRemoved": true, "menuItems": 7
}
[selftest] 阶段1 判定：全部通过
```

逐项含义：

| 字段 | 证明 |
|---|---|
| `pinWidthBefore:186 → pinWidthAfter:40` | 真的变窄（不是只改了 class） |
| `pinTitleHidden` / `pinCloseHidden` | 计算后的样式确实是 `display:none` |
| `pinAriaLabel:"已固定：example.org"` | 标题不可见时读屏仍有可读名称 |
| `pinFirst` | 固定后确实排到第一位 |
| `pinSkipSwitch` | 从固定标签出发按 Ctrl+Tab，落到的是非固定标签 |
| `pinSurvivesCloseOthers` | 「关闭其他」后只剩固定标签 + 它自身，说明没被误关 |
| `menuItems:7` | 菜单由 6 项增至 7 项 |

### 回归

```text
npx vitest run                  →  35 files / 452 tests passed
npm run app:check               →  PASS（阶段1 判定全部通过）
npm run verify:all:fast         →  39/39
npm run lint                    →  0 errors
npm run format:check            →  pass
npm run typecheck               →  pass
```

新增 `test/tabPinContract.test.ts`（**16 条**）：四条承诺、持久化旧档兼容、菜单状态切换、
提示不重复触发、无障碍兜底、以及「必须量真实像素而非只读 CSS」。

---

## 6. 过程中修掉的两类问题

### 6.1 测试切片方向写反（3 次失败，非代码缺陷）

我最初用「函数 A 起点 → 函数 B 起点」作为切片范围，但 `closeTabMenu` 实际定义在
`openTabMenu` **之前**、`renderTabs` 在 `updateTabEl` **之前**，切片为空导致断言落空。
改为「函数起点 + 固定窗口长度」后通过。

**这条值得记**：断言失败时先确认「是代码错了还是断言定位错了」，否则容易去"修"本来正确的代码。

### 6.2 `vitest` 间歇性 worker 崩溃（环境问题）

`recallWorker.test.ts` 曾出现 `Worker exited unexpectedly with exit code 3221225477`（0xC0000005 访问违规）。
**归因过程**：该测试只 import `src/recall` / `src/queryParser`，完全不碰 `app.js` / `main.mjs` / `app.css`；
在 HEAD 版本的干净 worktree 里 **13/13 全过**；随后在主工作区连跑 3 次也 **35/35 全过**。
结论：与本次改动无关的偶发抖动（Windows 上 `vmForks` + 原生模块的内存压力），
触发时机多与 `app:check` 刚跑完（Electron 残留进程/内存占用）重叠。

**未修**：不属本次范围，但已记录现象与归因路径。

---

## 7. 边界与未做（如实标注）

1. **未打包、未安装到 0.1.48 之上**。本轮只做源码态验证；`release/` 里仍是 0.1.49 包（上一步产物，与本改动无关）。
2. **拖拽排序与固定区的交互未保护**：把固定标签拖到中间不会自动取消固定（下一次 `reorderPinnedFirst` 也不一定被触发）。Chrome 的做法是「拖出固定区即自动取消固定」，本轮未做。
3. **固定标签的关闭只能走右键菜单**（视觉上隐藏了 `×`）——这是刻意降低误触，但也意味着习惯点 `×` 的用户会觉得"关不掉"。未加"悬停时才显示 ×"。
4. **`scripts/probe-tab-pin-visual.mjs` 是一个失败的探针**：独立拉起 Electron 时卡在 `whenReady`/`loadFile`（无输出、无截图），
   因此视觉证据改由 `app:check` 承担。该文件与空目录 `release/tab-pin-evidence/` 因文件保留机制未能删除，**均为无用残留**，可手动清理。
5. **阅读模式仍未实现**（P2-E 的另一半）。
