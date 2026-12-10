/**
 * 内置 AI 对话 · 多对话管理（每窗口独立）
 *
 * 一个浏览器窗口里可以同时开多段对话：每段有自己的会话历史、工作模式开关、
 * 关联的网页标签；切换对话即切到那一段的上下文。会话对象通过注入的 factory
 * 创建（见 wire.mjs），本模块只管生命周期与索引，不碰 Electron / 网络。
 *
 * 安全与一致性：
 *   - 对话正在执行（running）时禁止切换，避免工具动作与事件流串到另一段对话；
 *   - 至少保留一段对话：删掉最后一段会新建一段空白对话顶上；
 *   - 标题来自用户/首条消息，长度有上限，避免被当成注入面。
 */
const MAX_TITLE = 60;
/** 同时载入的对话数；与 conv-store 的 MAX_CONVS 对齐，超出由 store 按时间淘汰 */
const MAX_CONVERSATIONS = 60;
const MAX_SESSIONS_PER_WINDOW = 8;

let seq = 0;
function nextId() {
  seq += 1;
  return "c" + Date.now().toString(36) + "-" + seq.toString(36);
}

/**
 * @param deps.history 可选的本地对话历史 store（conv-store.mjs）。注入后：
 *   - 启动时恢复已保存的对话（含可见文字）
 *   - 新建 / 改名 / 删除 / 每轮 user+assistant / 工作模式切换都同步落盘
 * 不注入时行为与旧版完全一致（纯内存），便于自检与 Web 降级。
 */
export function createConversationSet({ factory, onEvent, onLog, history } = {}) {
  const list = new Map(); // id -> { id, title, session, createdAt }
  let activeId = null;
  const log = typeof onLog === "function" ? onLog : () => {};
  const emit =
    typeof onEvent === "function"
      ? onEvent
      : () => {
          /* 无事件通道时静默 */
        };
  const persist =
    history && typeof history === "object"
      ? (fn, ...args) => {
          try {
            return typeof history[fn] === "function" ? history[fn](...args) : null;
          } catch (e) {
            log("对话历史写入失败：" + (e?.message || e));
            return null;
          }
        }
      : () => null;

  function makeSession(id, turns = []) {
    if (typeof factory !== "function") throw new Error("会话工厂未接线");
    // 会话事件带上对话 id，UI 才能把流送到正确的对话窗口；同时转发给外层订阅者
    // S7：每轮 user / done 之后把可见文字落盘；工作模式切换只更新元信息。
    return factory({
      initialTurns: turns,
      onEvent: (ev) => {
        // 回退是整段截断：与 user/done 一样整段替换历史，天然幂等，不留已删轮次
        if (ev?.type === "user" || ev?.type === "done" || ev?.type === "rollback") saveTurns(id);
        else if (ev?.type === "work") persist("setWork", id, !!ev.workEnabled);
        emit({ ...ev, convId: id });
      },
    });
  }

  /** 把某段对话的可见文字整段同步到历史库（整段替换，天然幂等） */
  function saveTurns(id) {
    const c = list.get(id);
    if (!c || typeof c.session?.transcript !== "function") return;
    persist("replaceTurns", id, c.session.transcript());
  }

  // S7：启动时从本机历史库恢复对话（含可见文字），最近的排在前面并设为活动
  if (history && typeof history.list === "function") {
    const saved = history.list();
    for (const s of saved.slice(0, MAX_CONVERSATIONS)) {
      const turns = typeof history.get === "function" ? history.get(s.id)?.turns || [] : [];
      list.set(s.id, {
        id: s.id,
        title: s.title || "新对话",
        session: makeSession(s.id, turns),
        createdAt: Number(s.createdAt) || Date.now(),
      });
    }
    if (saved.length) activeId = saved[0].id;
  }

  function ensure() {
    if (list.size) return;
    const id = nextId();
    const createdAt = Date.now();
    list.set(id, { id, title: "新对话", session: makeSession(id), createdAt });
    persist("upsertConv", { id, title: "新对话", createdAt });
    activeId = id;
    log("创建默认对话 " + id);
  }

  function activate(id) {
    ensure();
    if (!list.has(id)) return false;
    activeId = id;
    return true;
  }

  /** 新建一段对话并切过去；running 中拒绝（先停当前对话） */
  function create(title) {
    ensure();
    if (list.size >= MAX_CONVERSATIONS)
      return { ok: false, error: `最多同时开 ${MAX_CONVERSATIONS} 段对话` };
    const active = list.get(activeId);
    if (active?.session?.state?.().running)
      return { ok: false, error: "当前对话正在执行，先停止再新建" };
    const id = nextId();
    const safeTitle = clampTitle(title || "新对话");
    const createdAt = Date.now();
    list.set(id, { id, title: safeTitle, session: makeSession(id), createdAt });
    persist("upsertConv", { id, title: safeTitle, createdAt });
    activeId = id;
    emit({ type: "conversations-changed", activeId, conversations: brief() });
    return { ok: true, id, title: safeTitle };
  }

  /** 切换对话：目标必须存在，且当前对话不能在执行 */
  function switchTo(id) {
    ensure();
    if (!list.has(id)) return { ok: false, error: "对话不存在" };
    if (id === activeId) return { ok: true, id };
    const active = list.get(activeId);
    if (active?.session?.state?.().running)
      return { ok: false, error: "当前对话正在执行（读网页/调用工具中），不能切换" };
    activeId = id;
    emit({ type: "conversations-changed", activeId, conversations: brief() });
    return { ok: true, id };
  }

  function rename(id, title) {
    const c = list.get(id);
    if (!c) return { ok: false, error: "对话不存在" };
    c.title = clampTitle(title);
    persist("rename", id, c.title);
    emit({ type: "conversations-changed", activeId, conversations: brief() });
    return { ok: true, title: c.title };
  }

  /** 删除对话：删的是活动对话时切到相邻的一段；最后一段被删则重建空白对话 */
  function remove(id) {
    if (!list.has(id)) return { ok: false, error: "对话不存在" };
    const c = list.get(id);
    if (c.session?.state?.().running) return { ok: false, error: "该对话正在执行，先停止再删除" };
    list.delete(id);
    persist("remove", id);
    try {
      c.session?.stop?.();
    } catch {
      /* 已停止 */
    }
    if (!list.size) {
      const freshId = nextId();
      const createdAt = Date.now();
      list.set(freshId, {
        id: freshId,
        title: "新对话",
        session: makeSession(freshId),
        createdAt,
      });
      persist("upsertConv", { id: freshId, title: "新对话", createdAt });
      activeId = freshId;
    } else if (activeId === id) {
      activeId = [...list.keys()][0];
    }
    emit({ type: "conversations-changed", activeId, conversations: brief() });
    return { ok: true };
  }

  /** S7：取某段对话的可见历史；活动会话优先用内存 transcript（含本轮刚产生的内容） */
  function historyFor(id) {
    const c = list.get(String(id || ""));
    if (c && typeof c.session?.transcript === "function") {
      return { ok: true, turns: c.session.transcript() };
    }
    if (history && typeof history.get === "function") {
      const saved = history.get(String(id || ""));
      if (saved) return { ok: true, turns: saved.turns || [], title: saved.title };
    }
    return { ok: false, code: "NOT_FOUND" };
  }

  function has(id) {
    return list.has(id);
  }

  function get(id) {
    return list.get(id) || null;
  }

  function active() {
    ensure();
    return list.get(activeId);
  }

  function brief() {
    return [...list.values()].map((c) => ({
      id: c.id,
      title: c.title,
      running: !!c.session?.state?.().running,
      workEnabled: !!c.session?.state?.().workEnabled,
      messageCount: Number(c.session?.state?.().messageCount) || 0,
      usage: c.session?.state?.().usage || { prompt: 0, completion: 0, calls: 0 },
      linkedTabs: c.session?.linkedTabList?.() || [],
    }));
  }

  function state() {
    ensure();
    const a = active();
    return {
      activeId,
      conversations: brief(),
      // id 必须下发：渲染层靠它调用 aichat:conv-history 回放已保存的可见文字。
      // 只给 title 会出现「列表里有旧对话、点进去却是空白」的假丢失。
      active: a ? { ...a.session?.state?.(), id: a.id, title: a.title } : null,
      maxReached: list.size >= MAX_CONVERSATIONS,
    };
  }

  function dispose() {
    for (const c of list.values()) {
      try {
        c.session?.stop?.();
      } catch {
        /* 忽略 */
      }
    }
    list.clear();
    activeId = null;
  }

  return {
    create,
    switchTo,
    rename,
    remove,
    has,
    get,
    historyFor,
    active,
    brief,
    state,
    dispose,
    MAX_SESSIONS_PER_WINDOW,
  };
}

export function clampTitle(title) {
  const s = String(title ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "新对话";
  return s.length > MAX_TITLE ? s.slice(0, MAX_TITLE) + "…" : s;
}
