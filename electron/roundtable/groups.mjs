/**
 * 多项目群管理器
 *
 * 一个工作项目 = 一个独立群聊：成员、消息、轮次与存档都彼此隔离。
 * 本模块不重写调度内核，而是为每个群持有一个 createRoundtable() 实例，
 * 再把 UI / HTTP 桥 / MCP 的调用按 group 参数路由到对应实例。
 *
 * 兼容：老版本只有一份 roundtable.json，首次启动会迁移成「默认项目群」，
 * 原存档继续在原目录使用，不会丢消息或嘉宾令牌。
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRoundtable, prewarmRoundtableSecrets } from "./engine.mjs";
import { isStoreBuild } from "../store-mode.mjs";

const REGISTRY = "roundtable-groups.json";
const LEGACY_STORE = "roundtable.json";
const MAX_GROUPS = 20;
const ID = (prefix) =>
  prefix + "-" + Date.now().toString(36) + "-" + randomBytes(3).toString("hex");

function cleanName(value) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 60);
}

function stripGroup(input) {
  const { group, groupId, ...rest } = input || {};
  return rest;
}

export function createRoundtableGroups(opts = {}) {
  const dir = () =>
    (typeof opts.userDataDir === "function" ? opts.userDataDir() : opts.userDataDir) ||
    process.cwd();
  const registryPath = () => join(dir(), REGISTRY);
  const onLog = opts.onLog || (() => {});
  const emit = opts.emit || (() => {});
  const engines = new Map();
  const listeners = new Set();
  let registry = { version: 2, activeGroupId: "", groups: [] };
  let enabled = false;

  function storeDir(group) {
    return group.legacy ? dir() : join(dir(), "rt-groups", group.id);
  }

  function save() {
    try {
      if (!existsSync(dir())) mkdirSync(dir(), { recursive: true });
      writeFileSync(registryPath(), JSON.stringify(registry, null, 2) + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
    } catch (e) {
      onLog("项目群清单存档失败：" + e?.message);
    }
  }

  function summaryFromState(s) {
    const last = (s?.messages || []).slice(-1)[0];
    const raw = last
      ? last.kind === "report"
        ? (last.project ? last.project + "：" : "") + (last.content || last.text || "")
        : last.text || ""
      : "";
    return {
      memberCount: (s?.participants || []).length,
      lastMessage: String(raw || "").slice(0, 120),
    };
  }

  function load() {
    try {
      if (existsSync(registryPath())) {
        const data = JSON.parse(readFileSync(registryPath(), "utf8"));
        if (data?.version === 2 && Array.isArray(data.groups) && data.groups.length) {
          registry.groups = data.groups.slice(0, MAX_GROUPS).map((g) => ({
            id: String(g.id || ID("grp")),
            name: cleanName(g.name) || "未命名项目群",
            topic: String(g.topic || "").slice(0, 500),
            legacy: !!g.legacy,
            createdAt: Number(g.createdAt) || Date.now(),
            updatedAt: Number(g.updatedAt) || Date.now(),
            memberCount: Number(g.memberCount) || 0,
            lastMessage: String(g.lastMessage || "").slice(0, 120),
          }));
          registry.activeGroupId = registry.groups.some((g) => g.id === data.activeGroupId)
            ? data.activeGroupId
            : registry.groups[0].id;
          return;
        }
      }
    } catch (e) {
      onLog("读取项目群清单失败：" + e?.message);
    }

    // 迁移旧单群存档：保留原 roundtable.json 与其令牌，只补一份群清单
    const hasLegacy = existsSync(join(dir(), LEGACY_STORE));
    const group = {
      id: hasLegacy ? "legacy" : ID("grp"),
      name: "默认项目群",
      topic: "",
      legacy: hasLegacy,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      memberCount: 0,
      lastMessage: "",
    };
    registry = { version: 2, activeGroupId: group.id, groups: [group] };
    save();
  }

  function activeGroup() {
    return (
      registry.groups.find((g) => g.id === registry.activeGroupId) || registry.groups[0] || null
    );
  }

  function groupIdOf(engine) {
    for (const [id, e] of engines) if (e === engine) return id;
    return registry.activeGroupId;
  }

  function groupsForUI() {
    return registry.groups.map((g) => {
      const e = engines.get(g.id);
      const s = e ? e.stateForUI() : null;
      return {
        id: g.id,
        name: g.name,
        topic: g.topic,
        active: g.id === registry.activeGroupId,
        running: e ? e.isRunning() : false,
        memberCount: s ? s.participants.length : g.memberCount || 0,
        lastMessage: g.lastMessage || "",
        updatedAt: g.updatedAt,
      };
    });
  }

  function stateForUI() {
    const group = activeGroup();
    const engine = group ? engineFor(group.id) : null;
    const base = engine
      ? engine.stateForUI()
      : { participants: [], messages: [], topic: "", rounds: 2, host: {}, stats: {} };
    return {
      ...base,
      enabled: enabled && !!engine?.isEnabled(),
      groups: groupsForUI(),
      activeGroupId: registry.activeGroupId,
      groupName: group?.name || "默认项目群",
    };
  }

  function makeEngine(group, warmSecrets = null) {
    const e = createRoundtable({
      ...opts,
      // W6：商店版不启动用户自装的 CLI 智能体；测试可显式传 allowCli 覆盖。
      allowCli: opts.allowCli !== undefined ? opts.allowCli : !isStoreBuild(),
      userDataDir: () => storeDir(group),
      ...(warmSecrets ? { warmSecrets } : {}),
      emit: (s) => {
        const meta = summaryFromState(s);
        group.memberCount = meta.memberCount;
        group.lastMessage = meta.lastMessage;
        group.updatedAt = Date.now();
        save();
        emit(stateForUI());
      },
      emitEvent: (event) => {
        const enriched = { ...event, groupId: group.id, groupName: group.name };
        for (const listener of listeners) {
          try {
            listener(enriched);
          } catch (e) {
            onLog("推送项目群事件失败：" + e?.message);
          }
        }
      },
      onLog,
    });
    engines.set(group.id, e);
    if (enabled && !e.isEnabled()) e.setEnabled(true);
    return e;
  }

  function engineFor(groupId) {
    const group = registry.groups.find((g) => g.id === groupId) || activeGroup();
    if (!group) return null;
    if (!engines.has(group.id)) makeEngine(group);
    return engines.get(group.id);
  }

  /** 启动预热：先异步解密当前群引用的密钥，再同步建引擎，避免同步 DPAPI 卡住主进程。 */
  async function prepare() {
    const group = activeGroup();
    if (!group || engines.has(group.id)) return;
    let seed = null;
    try {
      const dirPath = storeDir(group);
      // 存档还没落盘就没有密文引用可预热，直接交给 makeEngine 建库，避免重复打开 SQLite。
      if (existsSync(join(dirPath, "roundtable.db"))) {
        seed = await prewarmRoundtableSecrets(dirPath, { onLog });
      }
    } catch (e) {
      onLog("预热项目群密钥失败：" + (e?.message || e));
    }
    if (!engines.has(group.id)) makeEngine(group, seed);
  }

  /** 路由规则：显式 group > 嘉宾令牌反查 > 当前群 */
  function resolveGroup(primary, secondary) {
    const input =
      primary && typeof primary === "object"
        ? primary
        : secondary && typeof secondary === "object"
          ? secondary
          : {};
    const explicit = typeof primary === "string" ? primary : input.group || input.groupId || "";
    if (explicit) {
      if (!registry.groups.some((g) => g.id === explicit))
        throw new Error("项目群不存在：" + explicit);
      return engineFor(explicit);
    }
    if (input.token) {
      for (const g of registry.groups) {
        const e = engineFor(g.id);
        if (e?.findByToken?.(input.token)) return e;
      }
    }
    return engineFor(registry.activeGroupId);
  }

  function setEnabled(value) {
    enabled = !!value;
    for (const g of registry.groups) {
      const e = engineFor(g.id);
      if (e && e.isEnabled() !== enabled) e.setEnabled(enabled);
    }
    save();
    emit(stateForUI());
    return stateForUI();
  }

  function setConfig(patch = {}) {
    return resolveGroup(patch).setConfig(stripGroup(patch));
  }

  function addParticipant(input = {}) {
    const e = resolveGroup(input);
    const result = e.addParticipant(stripGroup(input));
    return { ...result, groupId: groupIdOf(e) };
  }

  function removeParticipant(arg) {
    const input = typeof arg === "string" ? { id: arg } : arg || {};
    return resolveGroup(input).removeParticipant(input.id);
  }

  function updateParticipantByToken(input = {}) {
    const e = resolveGroup(input);
    const patch = {};
    for (const key of ["name", "role", "hint"]) {
      if (input[key] !== undefined) patch[key] = input[key];
    }
    const result = e.updateParticipantByToken(input.token, patch);
    return { ...result, groupId: groupIdOf(e) };
  }

  function start(input = {}) {
    const e = resolveGroup(input);
    const result = e.start(stripGroup(input));
    return { ...result, groupId: groupIdOf(e) };
  }

  function stop(input) {
    const e = resolveGroup(input || {});
    return e.stop();
  }

  function pause(input = {}) {
    const e = resolveGroup(input);
    return { ...e.pause(), groupId: groupIdOf(e) };
  }

  function resume(input = {}) {
    const e = resolveGroup(input);
    return { ...e.resume(), groupId: groupIdOf(e) };
  }

  function stopAll() {
    for (const e of engines.values()) e.stop();
    return { ok: true };
  }

  function closeAll() {
    for (const e of engines.values()) {
      e.stop();
      e.close?.();
    }
    engines.clear();
  }

  /** 订阅所有项目群的协作事件；返回取消订阅函数 */
  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function clear(input = {}) {
    return resolveGroup(input).clear();
  }

  function answer(id, text, group) {
    return resolveGroup(typeof group === "string" ? group : group || {}).answer(id, text);
  }

  function userSay(input = {}) {
    return resolveGroup(input).userSay(stripGroup(input).text);
  }

  function reportWork(input = {}) {
    const e = resolveGroup(input);
    const result = e.reportWork(stripGroup(input));
    return { ...result, groupId: groupIdOf(e) };
  }

  function taskList(input = {}) {
    return resolveGroup(input).taskList();
  }

  function taskAction(input = {}) {
    const e = resolveGroup(input);
    return { ...e.taskAction(stripGroup(input)), groupId: groupIdOf(e) };
  }

  function createGroup(input = {}) {
    if (registry.groups.length >= MAX_GROUPS)
      throw new Error("最多创建 " + MAX_GROUPS + " 个项目群");
    const name = cleanName(input.name || input.topic) || "项目群 " + (registry.groups.length + 1);
    const group = {
      id: ID("grp"),
      name,
      topic: String(input.topic || name).slice(0, 500),
      legacy: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      memberCount: 0,
      lastMessage: "",
    };
    registry.groups.push(group);
    registry.activeGroupId = group.id;
    save();
    const e = engineFor(group.id);
    if (e) {
      if (enabled) e.setEnabled(true);
      e.setConfig({ topic: group.topic });
    }
    emit(stateForUI());
    return { ok: true, groupId: group.id, name: group.name };
  }

  function switchGroup(input) {
    const id = typeof input === "string" ? input : input?.groupId || input?.group;
    if (!registry.groups.some((g) => g.id === id)) throw new Error("项目群不存在：" + id);
    registry.activeGroupId = id;
    save();
    emit(stateForUI());
    return { ok: true, groupId: id, name: activeGroup().name };
  }

  function renameGroup(input = {}) {
    const id = input.groupId || input.group || registry.activeGroupId;
    const name = cleanName(input.name);
    if (!name) throw new Error("群名称不能为空");
    const group = registry.groups.find((g) => g.id === id);
    if (!group) throw new Error("项目群不存在：" + id);
    group.name = name;
    group.updatedAt = Date.now();
    save();
    emit(stateForUI());
    return { ok: true, groupId: id, name };
  }

  function removeGroup(input) {
    const id = typeof input === "string" ? input : input?.groupId || input?.group;
    if (registry.groups.length <= 1) throw new Error("至少保留一个项目群");
    if (!registry.groups.some((g) => g.id === id)) throw new Error("项目群不存在：" + id);
    const removed = engines.get(id);
    removed?.stop();
    removed?.close?.();
    engines.delete(id);
    registry.groups = registry.groups.filter((g) => g.id !== id);
    if (registry.activeGroupId === id) registry.activeGroupId = registry.groups[0].id;
    save();
    emit(stateForUI());
    return { ok: true, groupId: id };
  }

  function groupList() {
    return { ok: true, activeGroupId: registry.activeGroupId, groups: groupsForUI() };
  }

  function connectText() {
    const group = activeGroup();
    return (
      engineFor(group?.id)?.connectText({
        groupId: group?.id,
        groupName: group?.name,
        groups: groupsForUI(),
      }) || "项目群尚未初始化。"
    );
  }

  function help() {
    const base = engineFor(registry.activeGroupId)?.help() || {};
    return {
      ...base,
      groups: groupsForUI().map((g) => ({ id: g.id, name: g.name, active: g.active })),
      note: "一个工作项目一个群；所有工具可用 group 参数指定群，不传则用当前群。",
    };
  }

  load();

  return {
    stateForUI,
    prepare,
    setEnabled,
    setConfig,
    addParticipant,
    removeParticipant,
    updateParticipantByToken,
    start,
    stop,
    pause,
    resume,
    stopAll,
    closeAll,
    subscribe,
    clear,
    answer,
    userSay,
    reportWork,
    taskList,
    taskAction,
    createGroup,
    switchGroup,
    renameGroup,
    removeGroup,
    groupList,
    connectText,
    help,
    isEnabled: () => enabled,
    isRunning: () => [...engines.values()].some((e) => e.isRunning()),
    resolveGroup,
    save,
  };
}
