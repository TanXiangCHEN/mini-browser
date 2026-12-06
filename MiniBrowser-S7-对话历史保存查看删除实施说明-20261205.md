# MiniBrowser S7 · 对话历史保存 / 查看 / 删除实施说明

日期：2026-12-05

## 一、问题与目标

此前 AI 对话是**纯内存**的：`app.js` 原注释明确写着「聊天内容不落盘——关掉浏览器即清空」，
`conversations.mjs` 只用 `Map` 保存会话，切换对话时主动清空 UI 日志且不回放。
结果是关掉浏览器或切换对话后，此前的对话无法查看。

S7 目标：**进行过的对话自动保存到本机，可查看、可删除**，不引入云端同步。

## 二、实现结构

### 1. 本地历史库 `electron/aichat/conv-store.mjs`（新增）

复用 `roundtable/sqlite.mjs` 的 `openDatabase` 适配层，落盘在
`<userData>/aichat/conversations.db`。两张表：`convs`（标题 / 时间 / 工作模式 / 轮数）、
`turns`（convId + seq + role + text）。

- **只存可见文字**：user 存用户原话，assistant 存最终答复；网页正文、@ 引用文件正文、
  工具调用与工具结果都不进历史库。
- **fail-closed 写入**：命中 `sk-`、`Bearer`、`api_key=`、`Cookie`、`Set-Cookie` 等高置信
  敏感串的整条消息直接跳过，不做「存了再脱敏」；单条超 4000 字也跳过。
- **有界容量**：最多 60 段对话、单段最多 400 轮、单段最多 200 万字；超出从最旧开始淘汰。
- 纯模块，无 Electron 依赖，可直接 Node 自检。

### 2. 会话捕获与恢复 `electron/aichat/session.mjs`

- `turns` 数组只镜像 `user` / `done` 事件对应的可见文字；`clear()` 同时清空。
- 新增 `transcript()` 导出可回看内容；构造时接受 `initialTurns`，把恢复的对话还原成
  user / assistant 消息对，使旧对话仍能接着聊。
- 历史轮次与上下文 `MAX_HISTORY` 对齐，不在内存里堆第二份无界数据。

### 3. 对话集持久化 `electron/aichat/conversations.mjs`

- 注入 `history` store 后，启动时恢复已保存对话（按最近更新排序，最近一段设为活动）；
- 新建 / 改名 / 删除 / 工作模式切换 / 每轮 `user`+`done` 都同步写库；
- 新增 `historyFor(id)` 供 UI 回放；不注入 store 时行为与旧版完全一致（Web 演示与自检降级）。

### 4. 主进程接线 `electron/aichat/wire.mjs`

- 设备级 `convHistory` 单例，惰性打开、最后一个窗口关闭时释放句柄，新窗口可重开；
- 新增 IPC `aichat:conv-history`；`preload.cjs` 暴露 `aiChatConvHistory`；
- SQLite 不可用时降级为纯内存多对话，不阻塞聊天。

### 5. 前端回放与删除 `app.js` / `app.css` / `preload.cjs`

- 切换对话和首屏初始化时，从 `aichat:conv-history` 取回可见文字，重建 `aiChatLog`；
  工具动作条不重放，避免把旧操作误显示成新动作。
- 历史侧栏每段对话新增逐条删除按钮「×」，悬停显现；点击删除即同步删库记录；
  原有的「清空全部」与重命名（对话条双击 / 右键）保持可用。
- 侧栏脚注改为「对话已存本机 · 不上传」。

## 三、安全与隐私边界

- 历史库只在本机 `userData`，不参与云同步、导出快照与崩溃上报；
- 单条写入前 fail-closed 筛查，敏感串不落盘；
- 删除是真删除（`DELETE` 对应 conv 与 turns），不是标记为隐藏；
- 回放只取纯文字，不重建工具副作用，不重新执行任何动作。

## 四、验证

- `aichat:check`：116/116 PASS（新增 4 项：敏感筛查、库读写删与有界淘汰、
  重启恢复与删除后不再恢复、接线契约）。
- `verify-all --fast`：57/57 ALL_GREEN。
- 验证中发现并修复：`trimTurns` 原用 `seq < ?` 导致最旧一条未删除，改为 `seq <= ?`；
  测试临时目录因 SQLite 句柄未释放而 EBUSY，补上幂等 `close()`。

## 五、待用户验收

1. 打开 AI 对话，发几条消息；关掉浏览器重开，左侧「会话」栏应仍在，点击可看到此前文字。
2. 历史侧栏悬停某段对话，点右侧「×」，确认该段消失且重开后不再出现。
3. 发一条含 `sk-...` 样式的内容，确认聊天里能看到，但历史回放里该条不出现。
