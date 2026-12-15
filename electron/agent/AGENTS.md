# AI 操控指引 · Mini Browser 驾驶模式

> 给「要操控这个浏览器」的 AI 读。**先读这里，再动手**——能省掉大部分试错和 token。
> 这份文件由 `scripts/check-agent.mjs` 校验：动作名必须与代码里的 `ACTION_SPECS` 一致，数字必须与实测一致。

---

## 1. 三十秒接入

浏览器里点工具栏 🤖 开启「AI 驾驶模式」（**只能人点**，AI 无法开启）。然后二选一：

```bash
# A. 命令行（自动发现端口与令牌，最省事）
node electron/agent/cli.mjs state
node electron/agent/cli.mjs goto https://example.com
node electron/agent/cli.mjs snap          # 看页面上能点什么（带编号）
node electron/agent/cli.mjs click 3       # 点第 3 项

# B. 直接发 HTTP
curl -H "X-MB-Agent-Token: $TOKEN" http://127.0.0.1:17860/help?compact=1
curl -H "X-MB-Agent-Token: $TOKEN" -H "Content-Type: application/json" \
     -d '{"action":"goto","url":"https://example.com"}' http://127.0.0.1:17860/act
```

端口与令牌存在 `userData/agent-bridge.json`，每次开启都会换令牌——**不要写死**。

---

## 2. 能力清单（签名即用法）

```
goto(url|text)             打开网址或直接写搜索词
observe([limit,from,delta,mode]) 看页面有什么（紧凑，推荐；mode=ax 走语义树）
snapshot([limit,mode])     看页面有什么（完整 JSON，费 token；mode=ax 返回 e1/e2）
click(ref|text|selector)   点击（ref 可以是数字、AX 的 eN，或帧内 f1:2）
see([maxEdge])             视觉兜底：给一张带坐标网格的缩略图 + 会话 ref
clickAt(ref,x,y[,source])  按图上的图像像素坐标点击（附注：不需人工确认，会回读验证）
type(target,value)         输入文字
press(key[,modifiers])     按键（Enter / Tab / Escape / 字母）
scroll([dir,amount])       滚动
read([limit])              读正文（含同源 iframe 内文本，帧内容带 [f1] 前缀）
screenshot()               截图
wait([ms|selector|until])  等待；until={nodes,text,selector,stable,networkIdle} 等到条件而非固定毫秒
plan(steps[])              列任务清单（人会在浏览器里看到进度）
say(text)                  播报一句话（解释思路用）
highlight(target)          把某个元素圈出来给人看
back() forward() reload()  历史 / 刷新
activate(tabId) closetab([tabId])  标签页
eval(code)                 在页面里执行只读表达式
scholar.search(query[,n])  检索论文（OpenAlex/arXiv/PubMed，DOI 去重）
scholar.open(id|doi)       打开论文卡片（只读，离线返回缓存或明确失败）
scholar.save(card[,confirm]) 存入本地文献库（写操作，需人确认）
```

**学术动作（`scholar.*`）三条铁律**：
1. `scholar.search` / `scholar.open` 默认**零外发**——学术增强关闭时直接返回 `SCHOLAR_DISABLED`，不发任何请求；开启后也只把查询词/DOI 发到白名单域名，绝不含页面正文、Cookie、令牌。
2. `scholar.open` 只读，不改动文献库；论文卡片来自接口或本地缓存，取不到就明说，不编造元数据。
3. `scholar.save` 是写操作：不带 `confirm` 只返回**待确认预览**，绝不静默入库；确认 id 必须与该卡片标识符严格一致，且只能由人在学术面板点确认——**AI 不能自行确认**。

桌面动作（`desktop.*`）属于另一套受控能力，见 `GET /help`，**不在本指引范围**。

---

## 3. Token 节约铁律（每条都带实测数字）

| # | 做法 | 省多少 |
|---|---|---|
| 1 | 用 `GET /help?compact=1` 而不是 `GET /help` | 1982 → **180** tokens |
| 2 | 一次 `observe` 拿够编号，别每步都 observe | 60 项 **1504 → 488** tokens |
| 3 | 用 `observe` 的增量（`delta:true`），只看新增 | 整页 → **仅新增项** |
| 4 | 多步一次提交 `steps:[...]`，别单步往返 | 单步往返 **6558 → 10** tokens |
| 5 | `read` 先 `limit:2000`，不够再加 | 6000 字 **2345 → 780** tokens |
| 6 | 失败直接执行响应里的 `hint`，别自己推理 | 省 1 轮完整往返 |

**最关键的一条**：`POST /act` 默认只回本步结果（`{ok,t,d,ch,ms}`），历史状态在 `GET /state`。
不要把 `/act` 当状态查询用——那是旧用法，会把 120 条时间线一起拖进你的上下文。

> 需要一次拿全貌（调试 / 集成测试）时才用 `/act?verbose=1`。

---

## 4. 标准工作流

```
1. goto 打开页面
2. 若内容由脚本异步填充 → wait({until:{nodes:N,text:'关键字'},ms:5000})，确认 ready:true
3. observe 取编号（一次拿够，别反复看；iframe 内元素编号形如 f1:2）
4. click / type 按编号操作
5. 看响应里的 ch（页面变了什么）判断成没成
6. 失败 → 直接执行 hint（它已是可提交的 action JSON）
7. 结束前 say 一句结论，人会在浏览器里看到
```

**判断“成没成”看 `ch`，不要只看 `ok`。**
`ok:true` 只代表代码没抛错；`ch` 才告诉你页面真的变了（地址 / 标题 / 元素数 / 出现错误提示）。

**判断"等没等到"看 `ready`，不要只看 `wait` 的 `ok`。**
`wait` 超时时 `ok` 仍是 true，但 `ready:false`；此时 `why` 告诉你卡在哪个条件，`n`/`blocked` 告诉你现状——按这个决定继续等、scroll 找懒加载，还是 say 停手。

---

## 5. 常见陷阱与正确动作

| 现象 | 识别信号 | 正确动作 |
|---|---|---|
| **懒加载**：列表只有前几条 | `observe` 的 `n` 远小于页面可见条目 | `scroll` 到底 → 再 `observe`（不要重试 click） |
| **异步渲染**：读到空壳/只有 2 项 | 内容由脚本稍后填入，`read` 正文很短 | `wait({until:{nodes:N,text:'关键字'},ms:5000})`，**看返回 `ready`**；`ready:false` 时按 `n`/`blocked` 决定 scroll 还是停手 |
| **iframe 内元素** | `observe` 的 `n` 不含题目；ref 形如 `f1:2` | 同源 iframe 已被递归读取与点击，`click('f1:2')` 直接操作；跨域帧读不到才 `say` 停手 |
| **需要登录** | `err:NEED_LOGIN` | 停手，`say` 让用户登录；AI 无法也不应该代为登录 |
| **页面正在跳转** | `err:NOT_READY` | 执行响应里的 `hint`（已是带 until 的 wait），**不要**立刻重试同一动作 |
| **找不到元素** | `err:NO_TARGET` | 先 `observe` 看编号有没有偏移，再用 `text`/`selector` 兜底 |
| **SPA 路由**：点了但地址没变 | `ch` 为空但 DOM 变了 | 再 `observe` 确认，别当失败 |
| **多标签** | 动作打到错页面 | 先 `activate` 切到目标 tabId（见 `/state` 的 tabs） |

---

## 6. 失败分类码（`err` 字段）

| code | 含义 | 可自动重试 | 自带 hint |
|---|---|---|---|
| `NO_TARGET` | 没找到元素 | 是 | `observe` |
| `NOT_READY` | 页面没准备好 | 是 | `wait until nodes/stable` |
| `TIMEOUT` | 30 秒超时 | 是 | `observe` |
| `NEED_LOGIN` | 需要登录 | **否** | `say` 停下 |
| `IN_FRAME` | 元素在跨域 iframe 内 | **否** | `observe` 重取（同源）/ `say`（跨域） |
| `NO_PAGE` | 当前没有网页 | 否 | `goto` |
| `BAD_URL` | 地址不支持 | 否 | `say` 换一个 |
| `AX_UNAVAILABLE` | 语义树读不到 | 否 | 退回数字 `observe` |
| `AX_STALE` | AX 角色编号过期 | 是 | `observe(mode=ax)` 重取 |
| `PICK_OCCLUDED` | 选点被遮挡/点空 | 是 | `observe` / `see` 重取 |
| `VIEW_CHANGED` | 布局重排或截图会话过期 | 是 | `see` 重取 |
| `VISION_UNAVAILABLE` | 视觉通道不可用 | 否 | 退回数字 `observe` |
| `PICK_OUT_OF_VIEWPORT` | 坐标落在视口外 | 否 | `see` 重取后重新给点 |

**不可重试的类别不要硬试**：登录墙和 iframe 越试越费 token，且不会成功。
**`AX_STALE` / `PICK_OCCLUDED` / `VIEW_CHANGED` 是同一族**：都属于"重新取快照即可恢复"，`recoverFrom()` 会带 `resnapshot:true`，按 hint 重取，不要换目标硬点。
**`clickAt` 返回 `ok:true` 不等于生效**：先看 `verified`。`false` 只说明 CDP 事件发出去了，页面没有可验证的变化，别当成已完成。

---

## 7. 安全红线（不可协商）

1. **AI 不能开启驾驶模式**——只能人在浏览器点按钮；`POST /mode {"enabled":true}` 会被 403。
2. **AI 不能绕过令牌**——所有请求带 `X-MB-Agent-Token`，否则 401。
3. **只监听 127.0.0.1**——非回环 Host 一律 403（防 DNS rebinding）。
4. **不能代替人确认桌面写操作**——`desktop.notepad` 只返回 pending，确认只能在面板点。
5. **用户点「我来接管」后必须停手**——继续发动作会收到 423，不要重试。
6. **学术增强默认关闭、零外发**——不能自己开启，也不能把页面正文当查询词发出；`scholar.save` 必须等人确认，不能自造 confirmId。
7. **视觉点击等同普通网页点击**——`see` / `clickAt` 与 `click(ref)` 同级，走同一条审计时间线；不要指望它绕过人工确认，也不能用它代替桌面写操作的确认闸。标注图只在本地生成，不回传外网。

---

## 8. 人能看到什么

你做的每一步都会实时变成中文，出现在三个地方：
- 浏览器顶栏大字（含任务进度条与「第 N/M 步」）
- 网页内浮层 HUD（含已运行计时，长任务不会看起来像卡死）
- 抽屉里的时间线（含**目标**、**页面变化**、失败时的**建议**）

所以请用 `plan` 列清单、用 `say` 解释思路——**这两样是给人看的，不消耗浏览器性能，但极大提升可理解度**。
