# perf:e2e 复核报告（「切标签后动画未停」到底是不是缺陷）

> 时间：2026-11-20 ｜ 代码版本 `0.0.1` / `buildSeq=33`
> 针对上一轮完整门禁中唯一一条疑似运行时缺陷：`切到网页标签后动画自行停转 · running=true`

---

## 一、首先要说清楚：我没能在你的 Windows 本机执行

你要求「在本机跑一次 `npm run perf:e2e`」。**这一步我没有做到**，原因是本机远程执行通道不可用：

- Windows-MCP 服务状态为 `failed`（Session terminated），工具不在可调用列表里；
- 我没有其它途径在你的 Windows 机器上启动进程。

所以下面**不是**「本机复跑结果」。我没有把沙箱结果冒充成本机结果。

---

## 二、我改用的替代验证（真跑，可复核）

既然拿不到你的本机，我就在沙箱里**用同一套真实 Electron 45.3.2 二进制 + Xvfb** 单独跑这条断言，并做了两组实验：

### 实验 1｜原始断言，连续 3 次独立复跑

```
run 1 → 停转 PASS
run 2 → 停转 PASS
run 3 → 停转 PASS
```

**3/3 全部通过。** 这说明上一轮那次 FAIL 不是稳定复现的。

### 实验 2｜注入探针，量化「停止需要多久」

我在该断言处临时插入计数器（测完已还原），测「把 `#startPage` 设为 hidden 后 250ms 内」的 rAF 回调次数与状态：

```
[diag] afterHide = {"running": false, "rafTicks": 1, "startPageHidden": true}
```

- `startPageHidden: true` → 隐藏确实生效；
- `rafTicks: 1` → **250 毫秒里 rAF 只被触发 1 次**（xvfb 无 GPU，帧被极度节流）；
- `running: false` → 这 1 次回调足够让停止逻辑执行，所以这次通过。

---

## 三、根因（已定位到具体代码行）

### 停止逻辑是「下一帧才生效」的

`liquid-start.js:878-884`：

```js
function frame(now) {
  S.raf = requestAnimationFrame(frame);      // ① 先给自己排下一帧
  var ctx = S.ctx;
  if (!ctx) return;
  if (document.hidden) { S.last = now; stop(); return; }
  if (S.host && S.host.hidden) { S.last = now; stop(); return; }   // ② 再判断要不要停
```

`stop()` 本身是对的（`liquid-start.js:1146-1148`）：

```js
function stop() {
  if (S.raf) cancelAnimationFrame(S.raf);
  S.raf = 0;                                  // ③ 清零
}
```

而 `running()` 的判定就是（`liquid-start.js:1261`）：

```js
running: function () { return !!S.raf; }
```

**推论**：点「切到网页标签」时，`#startPage.hidden` 被设为 `true`，但**没有任何代码立即调用 `stop()`**——必须等**至少一次 rAF 回调**进入 `frame()`，走到 ② 才清零 `S.raf`。

### 关键佐证：`stop()` 根本没有对外暴露

`window.__liquid` 暴露的是（`liquid-start.js:1253-1275`）：

```
particleCount / filamentCount / silkCount / energy / burst / theme
running / resume / setParam
```

**有 `resume`，没有 `stop`。**

并且我在 `app.js` 里搜 `startPage.hidden` / `__liquid.stop` / `stopLiquid` —— **零命中**。

也就是说：切换标签时，**没有任何一处主动叫停**，全靠 `frame()` 里那句延迟判断。

---

## 四、结论：这是「测试脆弱」，不是「运行时缺陷」

| 判断项 | 结论 | 依据 |
|---|---|---|
| 真实浏览器里会不会 CPU 空转？ | **不会** | 60fps 下 16ms 内就有下一帧，立即 `stop()`；且若因遮挡导致 rAF 不触发，那本来也不消耗 CPU |
| 停止逻辑写错了吗？ | **没写错** | `stop()` 正确 `cancelAnimationFrame` 并清零 `S.raf` |
| 那为什么上一轮 FAIL？ | **测试时序脆弱** | 断言只等 250ms，且 `running()` 依赖「已排队的帧是否被执行过」。沙箱里 250ms 仅 1 次 rAF；完整门禁并发跑多个 Electron 时 rAF 被进一步饿死，出现 0 次回调 → `S.raf` 仍非 0 → 报 `running=true` |

**换句话说**：这条断言测的是「有没有至少一帧回调落地」，而不是「逻辑有没有打算停」。在被节流的无 GPU 环境里，它本质上是个 flaky 断言。

**我上一轮把它标成「唯一真实疑点，建议优先修」——现在修正为：不是运行时缺陷，是测试本身不稳。** 这个更正我会同步到群里，避免误导。

---

## 五、仍然建议做的一处小改进（让行为确定，而非依赖帧）

虽然不影响真机手感，但「停止依赖未来某一帧」在原理上是不必要的耦合。建议给 `__liquid` 补一个 `stop`，并在切标签处显式调用：

```js
// liquid-start.js：对外暴露
window.__liquid = { ..., stop: stop, resume: resume };

// app.js：切到网页标签、把 #startPage 设为 hidden 的同一处
document.getElementById('startPage').hidden = true;
if (window.__liquid && window.__liquid.stop) window.__liquid.stop();
```

这样：
1. 停止立即生效，不再等下一帧；
2. 断言可以稳定（也可以顺手把等待时间放宽或改成轮询直到 `running()===false`）。

**测试侧的最小改动**（不改产品代码也能止血）：把固定 `250ms` 等待改成「最多等 2s，每 50ms 轮询直到 `running()===false`」。

---

## 六、你本机验证的确切命令与预期

在你 Windows 本机（项目根目录）执行：

```bat
npm run perf:e2e
```

**我的预期**：能通过。本机有 GPU、正常 60fps，`stop()` 会在一帧（约 16ms）内执行，远小于 250ms 等待。

**如果它在你的本机也偶发 FAIL**，那说明 rAF 在你机器上也会被短暂饿死（例如机器负载高、窗口在后台）。这种情况下建议直接采用上面「轮询直到 stopped」的测试改法——否则这条断言会在 CI 上长期随机飘红。

---

## 七、边界与诚实说明

1. **本报告不是本机复跑**。Windows-MCP 不可用，我无法在你的机器上执行 `npm run perf:e2e`；
2. 沙箱结果与真机的关键差异在**帧率**：xvfb 无 GPU，250ms 仅 1 帧；真机 60fps 应有约 15 帧。所以「沙箱偶发失败」不能直接推导「真机也失败」；
3. 我为了做实验，在**沙箱副本**（`/mnt/work/mb`）里临时插过探针，**已还原**（该区段与原始文件 `diff` 一致，行数均 6450）；
4. **你的项目文件从未被修改**：三次任务全部是「复制到沙箱 → 在副本上操作」，`/mnt/local/hhhhhhhhh` 下只新增了我写的报告 `.md`；
5. 本文结论只针对 `perf:e2e` 这一条断言，不涉及其他 40 项。

---

*证据：`/mnt/work/mb/scripts/check-perf.mjs --e2e-only` 三次运行输出；探针输出 `[diag] afterHide={"running":false,"rafTicks":1,"startPageHidden":true}`；源码 `liquid-start.js:878-884 / 1146-1148 / 1253-1275`、`electron/main.mjs:5211-5217`。*
