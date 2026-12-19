/**
 * AI 内容资产 · 跨对话只读聚合（阶段1）
 *
 * 目标：给「我的内容」面板提供一处能总览本机所有 AI 资产的入口。
 *
 * 纪律：
 *   - 零 electron 依赖、依赖注入，纯 Node 可自检（与 conv-store 同纪律）；
 *   - 只回投影：id / 标题 / 类型 / 来源 / 会话归属 / 时间；绝不回正文、路径、令牌；
 *   - 不新增任何写接口，不改 conv-store / artifact-bridge 的数据契约；
 *   - 产物正文与二进制文件的读取仍走现有 artifact-preview / artifact-open 门面，
 *     本模块只负责「有哪些、在哪一段对话、什么时候」的索引。
 *
 * 数据来源（全部只读）：
 *   - convs：设备级对话历史 createConversationStore().list()；
 *   - artifacts：ArtifactBridge.list({convId})（按每段对话取，桥内已限任务归属）；
 *   - binary：文件登记表 publicMeta（只含文件名 / MIME / 字节数）。
 */
import { basename } from "node:path";

/** 资产类型白名单（UI 的「对话 / 文档 / 数据 / 代码 / 图片」筛选以此为准） */
export const ASSET_KINDS = Object.freeze(["conversation", "report", "csv", "json", "text", "note", "binary"]);
/** 来源白名单：本地对话 / 工作台产物 / 文档导出 / 二进制登记 / 3D 导出登记 */
export const ASSET_SOURCES = Object.freeze(["aichat", "workbench", "doc", "file", "model3d"]);
const MAX_ASSETS = 600;
const MAX_TITLE = 120;
const MAX_LABEL = 80;
const MAX_CONV_TITLE = 80;

function clean(value, max, fallback = "") {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max) || fallback;
}

/** artifact.kind → 资产类型；未知一律 report，避免渲染层拿到意外值 */
export function assetKind(kind) {
  const k = String(kind || "");
  return ASSET_KINDS.includes(k) && k !== "conversation" && k !== "binary" ? k : "report";
}

/**
 * 二进制文件按扩展名给出可读类型标签（只做展示分类，不改 ASSET_KINDS 白名单）。
 * 文件名来自 publicMeta，不含路径。
 */
export function binaryLabel(name = "", mime = "") {
  const ext = String(name || "").split(".").pop().toLowerCase();
  const m = String(mime || "").toLowerCase();
  if (ext === "xlsx" || ext === "xls" || m.includes("spreadsheet")) return "表格";
  if (ext === "pptx" || ext === "ppt" || m.includes("presentation")) return "演示";
  if (ext === "pdf") return "PDF";
  if (/^(png|jpe?g|gif|webp|bmp|svg)$/.test(ext) || m.startsWith("image/")) return "图片";
  if (ext === "docx" || ext === "doc") return "文档";
  return "文件";
}

/**
 * 创建聚合器。
 * @param {object} deps
 * @param {() => Array} deps.listConversations 设备级对话列表（convHistory.list()）
 * @param {(convId: string) => {ok: boolean, items?: Array}} deps.listArtifacts 按对话取产物投影
 * @param {() => Array} deps.listBinaryMeta 二进制登记表 publicMeta 列表（无路径）
 * @param {() => Array} [deps.listModel3D] 3D 导出登记 publicMeta 列表（仅归因，无路径）
 * @param {() => number} deps.now
 * @param {(msg: string) => void} deps.log
 */
export function createAssetIndex({
  listConversations = () => [],
  listArtifacts = () => ({ ok: false }),
  listBinaryMeta = () => [],
  listModel3D = () => [],
  now = () => Date.now(),
  log = () => {},
} = {}) {
  function safeConvs() {
    try {
      const rows = listConversations();
      return Array.isArray(rows) ? rows : [];
    } catch (e) {
      log("资产索引：对话列表读取失败 " + (e?.message || e));
      return [];
    }
  }

  function safeArtifacts(convId) {
    try {
      const r = listArtifacts(String(convId || ""));
      if (!r || r.ok === false || !Array.isArray(r.items)) return [];
      return r.items;
    } catch (e) {
      log("资产索引：产物列表读取失败 " + (e?.message || e));
      return [];
    }
  }

  function safeBinary() {
    try {
      const rows = listBinaryMeta();
      return Array.isArray(rows) ? rows : [];
    } catch (e) {
      log("资产索引：二进制登记读取失败 " + (e?.message || e));
      return [];
    }
  }

  function safeModel3D() {
    try {
      const rows = listModel3D();
      return Array.isArray(rows) ? rows : [];
    } catch (e) {
      log("资产索引：3D 登记读取失败 " + (e?.message || e));
      return [];
    }
  }

  /**
   * 全量聚合（无筛选），按 updatedAt 倒序、有界。
   * scope/kind/q 的筛选留给渲染层，避免主进程成为筛选逻辑的真相源。
   */
  function list() {
    const convs = safeConvs();
    const convMap = new Map();
    for (const c of convs) convMap.set(String(c?.id || ""), String(c?.title || ""));
    const items = [];

    for (const c of convs) {
      const id = String(c?.id || "");
      if (!id) continue;
      items.push({
        id: "conv:" + id,
        convId: id,
        kind: "conversation",
        title: clean(c.title, MAX_CONV_TITLE, "未命名对话"),
        label: "对话",
        source: "aichat",
        sourceLabel: "本地对话",
        updatedAt: Number(c.updatedAt) || 0,
        pinned: !!c.pinned,
        archived: !!c.archived,
        status: String(c.status || "planning"),
        messageCount: Number(c.messageCount) || 0,
        hasFile: false,
      });

      for (const a of safeArtifacts(id)) {
        const artifactId = String(a?.artifactId || a?.id || "");
        if (!artifactId) continue;
        const kind = assetKind(a.kind);
        const src = String(a.source || "");
        const isDoc = src.startsWith("doc_export:") || src === "doc_save";
        items.push({
          id: "art:" + artifactId,
          artifactId,
          convId: id,
          kind,
          title: clean(a.title, MAX_TITLE, "未命名产物"),
          label: kind === "report" ? "文档" : kind === "csv" || kind === "json" ? "数据" : kind === "text" ? "文本" : "笔记",
          source: isDoc ? "doc" : "workbench",
          sourceLabel: clean(a.sourceLabel || src || "AI 工作模式", MAX_LABEL, "AI 工作模式"),
          updatedAt: Number(a.updatedAt) || now(),
          pinned: !!c.pinned,
          archived: !!c.archived,
          status: String(a.status || "pending"),
          hasFile: false,
        });
      }
    }

    for (const b of safeBinary()) {
      const artifactId = String(b?.artifactId || "");
      if (!artifactId) continue;
      const convId = String(b.convId || "");
      // 已由 artifacts 登记过的二进制只保留文件标记，不重复成行
      const existing = items.find((x) => x.artifactId === artifactId && x.convId === convId);
      if (existing) {
        existing.hasFile = true;
        existing.label = binaryLabel(b.name, b.mime);
        continue;
      }
      items.push({
        id: "file:" + artifactId,
        artifactId,
        convId,
        kind: "binary",
        title: clean(b.name, MAX_TITLE, basename(String(b.name || "产物")) || "产物"),
        label: binaryLabel(b.name, b.mime),
        source: "file",
        sourceLabel: "本地文件",
        updatedAt: Number(b.createdAt) || now(),
        pinned: convMap.has(convId) ? !!convs.find((c) => String(c?.id || "") === convId)?.pinned : false,
        archived: false,
        status: "done",
        hasFile: true,
        bytes: Math.max(0, Number(b.bytes) || 0),
      });
    }

    // P1：3D 导出登记作为独立来源投影，只回归因；格式与几何类型写入 label，路径不出现。
    for (const m of safeModel3D()) {
      const id = String(m?.id || "");
      if (!id || !/^m3d-[0-9]+$/.test(id)) continue;
      const kind = /^[a-z]+$/.test(String(m.kind || "")) ? m.kind : "panel";
      const format = String(m.format || "glb") === "obj" ? "OBJ+MTL" : "GLB";
      const kindLabel = { panel: "面板", cube: "立方体", card: "卡牌", book: "书页" }[kind] || "模型";
      items.push({
        id: "m3d:" + id,
        kind: "binary",
        title: clean(m.name, MAX_TITLE, "未命名 3D 模型"),
        label: kindLabel + " · " + format,
        source: "model3d",
        sourceLabel: "3D 导出",
        updatedAt: Number(new Date(m.createdAt).getTime()) || now(),
        pinned: false,
        archived: false,
        status: "done",
        hasFile: true,
        bytes: Math.max(0, Number(m.bytes) || 0),
      });
    }

    items.sort((a, b) => b.updatedAt - a.updatedAt);
    const truncated = items.length > MAX_ASSETS;
    return { ok: true, items: truncated ? items.slice(0, MAX_ASSETS) : items, truncated, total: items.length };
  }

  return { list, kinds: ASSET_KINDS, sources: ASSET_SOURCES };
}
