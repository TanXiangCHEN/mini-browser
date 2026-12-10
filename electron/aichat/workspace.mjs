/**
 * 内置 AI 对话 · 工作空间（选一个文件夹，AI 按需读文件）
 *
 * 与 S5「@ 引用文件夹」的区别：
 *   - S5 是用户手动勾选后把文本正文塞进这一条消息；
 *   - 工作空间只建立一次元数据索引（路径 / 大小），AI 用工具先定位再分块读取，
 *     不同时把整个文件夹正文灌进上下文，也不让模型猜测白名单外的路径。
 *
 * 安全边界：
 *   - 根目录只能来自用户在本机对话框里选择，或用户手填的绝对路径（与 S5 同一口径）；
 *   - 索引与读取都做 realpath 越界校验，符号链接、隐藏目录、VCS / 依赖目录直接跳过；
 *   - 敏感串整文件拒绝，二进制拒绝，单文件读取有字节上限，单次返回有字符上限；
 *   - 渲染层只拿到 info / pick / set / clear，具体文件内容只经主进程工具层交给模型。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { hasSensitiveText, SKIP_DIR_NAMES } from "./local-files.mjs";

/** 索引上限：元数据只记路径和大小，1~2 万条足够一个项目，避免把磁盘扫爆 */
export const MAX_WORKSPACE_FILES = 20_000;
export const MAX_WORKSPACE_DEPTH = 12;
export const MAX_WORKSPACE_LIST = 80;
export const MAX_WORKSPACE_SEARCH = 40;
/** 单文件读取上限：超过就必须分块，模型不会拿到整本大文件 */
export const MAX_WORKSPACE_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_WORKSPACE_CHARS = 3600;

/**
 * S10 宽泛检索：少量高置信的单向同义词。
 * 只做「用户常说的词 → 文件名/目录里常见的词」，不做双向扩散、不引入向量或网络。
 * 字面命中永远优先于同义词命中（同义词分数打 0.85 折）。
 */
export const SEARCH_SYNONYMS = {
  配置: ["config"],
  设置: ["settings"],
  测试: ["test"],
  文档: ["docs"],
  指南: ["说明"],
  使用: ["usage"],
  setup: ["settings"],
  config: ["配置"],
  test: ["测试"],
  docs: ["文档"],
  源码: ["src"],
  工具: ["utils"],
  日志: ["log"],
  图片: ["image"],
  // S11：只补 S10 留出集登记的两个缺口，主卷用例与期望一律不动
  缓存: ["cache"],
  脚本: ["scripts"],
};
/** 在查询里出现但无检索价值的词，避免把「配置文件」拆成两词后误伤排序 */
export const SEARCH_STOPWORDS = new Set(["文件", "file", "的"]);

/** 把 camelCase / snake_case / kebab-case 拆成可精确比较的词 */
function splitTokens(text) {
  return String(text)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[-_.\s]+/)
    .filter(Boolean);
}

/** 路径拆成目录段、文件名、去扩展名主干、扩展名；打分层只用这些，不读正文 */
function pathParts(path) {
  const segs = path.split("/");
  const name = segs.at(-1) || "";
  const dot = name.lastIndexOf(".");
  return {
    segs,
    name,
    stem: dot > 0 ? name.slice(0, dot) : name,
    ext: dot > 0 ? name.slice(dot + 1) : "",
  };
}

/**
 * 单个词 × 单个候选词的匹配分。各维度相加，让「目录 + 文件名同时命中」胜过只命中一处。
 * 分数同时生成 why 原因，回灌给模型，让它知道该不该读这份文件。
 */
function aliasScore(parts, alias) {
  let score = 0;
  const why = [];
  const top = parts.segs[0] || "";
  const dirs = parts.segs.slice(0, -1);

  if (top === alias) {
    score += 14;
    why.push(`顶层目录精确:${alias}`);
  }
  if (dirs.some((d) => d === alias && d !== top)) {
    score += 11;
    why.push(`目录精确:${alias}`);
  }
  // 用户直接输入带扩展名的完整文件名（如 app.js）时，必须仍然精确命中
  if (parts.name === alias) {
    score += 12;
    why.push(`完整文件名:${alias}`);
  }

  const stem = parts.stem;
  const tokens = splitTokens(stem);
  let nameScore = 0;
  let nameWhy = "";
  if (stem === alias) {
    nameScore = 10;
    nameWhy = `文件名精确:${alias}`;
  } else if (tokens.includes(alias)) {
    nameScore = 9;
    nameWhy = `文件名分词:${alias}`;
  } else if (stem.startsWith(alias)) {
    nameScore = 8;
    nameWhy = `文件名前缀:${alias}`;
  } else if (stem.endsWith(alias)) {
    nameScore = 7;
    nameWhy = `文件名后缀:${alias}`;
  } else if (stem.includes(alias)) {
    nameScore = 6;
    nameWhy = `文件名包含:${alias}`;
  }
  score += nameScore;
  if (nameWhy) why.push(nameWhy);

  if (dirs.some((d) => d !== alias && d.includes(alias))) {
    score += 4;
    why.push(`目录包含:${alias}`);
  }
  if (parts.ext === alias) {
    score += 3;
    why.push(`扩展名:${alias}`);
  }
  return { score, why: why.join("+") };
}

function isInside(root, candidate) {
  return (
    candidate.toLowerCase() === root.toLowerCase() ||
    candidate.toLowerCase().startsWith(root.toLowerCase() + sep.toLowerCase())
  );
}

function toPosix(p) {
  return p.split(sep).join("/");
}

/** 既是绝对路径又是盘符根 / 文件系统根时拒绝，避免把整个磁盘当工作空间 */
function isDiskRoot(abs) {
  return abs === resolve("/") || /^[A-Za-z]:[\\/]?$/.test(abs);
}

/** 把用户给的路径（相对或绝对、Windows 或 POSIX 斜杠）收敛成索引内的相对路径 */
function normalizeRelative(root, input) {
  const raw = String(input ?? "").trim();
  if (!raw) return "";
  const unified = raw.replace(/\\/g, "/");
  const abs = resolve(root, unified);
  if (!isInside(root, abs)) return null;
  const rel = toPosix(relative(root, abs));
  return rel === "." ? "" : rel;
}

/** 只读扫描：建立文件清单，不读正文；隐藏 / 依赖 / 符号链接一并跳过 */
function buildIndex(realRoot) {
  const files = [];
  let bytes = 0;
  let truncated = false;

  function walk(dir, depth) {
    if (files.length >= MAX_WORKSPACE_FILES) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    } catch {
      truncated = true;
      return;
    }
    for (const ent of entries) {
      if (files.length >= MAX_WORKSPACE_FILES) {
        truncated = true;
        return;
      }
      if (ent.name.startsWith(".") || ent.isSymbolicLink()) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIR_NAMES.has(ent.name.toLowerCase()) || depth >= MAX_WORKSPACE_DEPTH) {
          truncated = truncated || depth >= MAX_WORKSPACE_DEPTH;
          continue;
        }
        let real;
        try {
          real = realpathSync(full);
        } catch {
          continue;
        }
        if (!isInside(realRoot, real)) continue;
        walk(real, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      files.push({
        path: toPosix(relative(realRoot, full)),
        size: st.size,
        ext: ent.name.includes(".") ? ent.name.slice(ent.name.lastIndexOf(".")).toLowerCase() : "",
      });
      bytes += st.size;
    }
  }

  walk(realRoot, 0);
  return { files, bytes, truncated };
}

/**
 * @param {object} deps
 * @param {object} deps.registerUiHandler 已包好可信来源校验的 handler 注册器
 * @param {object} deps.dialog            Electron dialog
 * @param {Function} deps.getWin          取当前 BrowserWindow
 * @param {Function} deps.userDataDir     userData 路径 getter
 * @param {Function} deps.log             日志
 * @param {Function} deps.onSet           用户选定后回写 @ 最近使用（可选）
 */
export function registerWorkspace({
  registerUiHandler,
  dialog,
  getWin,
  userDataDir,
  log = () => {},
  onSet = () => {},
} = {}) {
  if (!registerUiHandler || !dialog || !getWin || !userDataDir)
    throw new Error("aichat/workspace: 缺少依赖");
  const file = join(userDataDir(), "aichat", "workspace.json");
  let state = null; // { root, realRoot, files, byPath, bytes, truncated, indexedAt }

  function persist() {
    try {
      mkdirSync(join(userDataDir(), "aichat"), { recursive: true });
      writeFileSync(
        file,
        JSON.stringify({ path: state?.root || null }, null, 2),
        { mode: 0o600 },
      );
    } catch (e) {
      log("[workspace] 工作空间配置保存失败：" + (e?.message || e));
    }
  }

  function setPath(input, { save = true } = {}) {
    const abs = typeof input === "string" ? resolve(input.trim()) : "";
    if (!abs || isDiskRoot(abs)) return { ok: false, error: "请选择有效的文件夹，不能是磁盘根目录" };
    if (!existsSync(abs)) return { ok: false, error: "路径不存在或无法读取" };
    let st;
    try {
      st = statSync(abs);
    } catch (e) {
      return { ok: false, error: "路径无法读取：" + (e?.message || e) };
    }
    if (!st.isDirectory()) return { ok: false, error: "工作空间必须是文件夹" };
    let realRoot;
    try {
      realRoot = realpathSync(abs);
    } catch {
      return { ok: false, error: "文件夹无法解析" };
    }
    const index = buildIndex(realRoot);
    state = {
      root: abs,
      realRoot,
      files: index.files,
      byPath: new Map(index.files.map((f) => [f.path, f])),
      bytes: index.bytes,
      truncated: index.truncated,
      indexedAt: Date.now(),
    };
    if (save) {
      persist();
      try {
        onSet({ kind: "folder", name: basename(abs), path: abs });
      } catch {
        /* 最近使用写失败不影响工作空间本身 */
      }
    }
    log(`[workspace] 已索引 ${abs}：${index.files.length} 个文件`);
    return { ok: true, workspace: info().workspace };
  }

  function clear() {
    state = null;
    persist();
    return { ok: true, workspace: null };
  }

  function info() {
    return {
      ok: true,
      workspace: state
        ? {
            path: state.root,
            files: state.files.length,
            bytes: state.bytes,
            truncated: state.truncated,
            indexedAt: state.indexedAt,
          }
        : null,
    };
  }

  /** 给 system prompt 的短指引：告诉模型「先定位，再读」，杜绝全量扫读 */
  function prompt() {
    if (!state) return "";
    const root = state.root.length > 260 ? state.root.slice(0, 257) + "…" : state.root;
    return (
      "\n\n【本机工作空间】" +
      root +
      "\n已建立文件名索引：" +
      state.files.length +
      " 个文件" +
      (state.truncated ? "（索引已到上限，未列全）" : "") +
      "。用户问到工作空间里的文件时：先用 workspace_search(query) 按文件名 / 路径定位，" +
      "按返回的 score 与 why（命中原因：文件名 / 目录 / 同义词）挑最相关的一条，" +
      "优先读 why 里有「精确」「分词」的条目；全是「包含」或没有结果时再用 workspace_list(dir) 浏览目录；" +
      "再用 workspace_read(path, offset, limit) 只读相关文件，" +
      "一次最多 " +
      MAX_WORKSPACE_CHARS +
      " 字，hasMore=true 时用 nextOffset 续读。不要逐个读完整个工作空间，也不要猜索引外的路径。" +
      "同一文件同一区间只读一次；已经读过的区间会记在「已读记录」里，不要重复调用。" +
      "信息足够就立刻停止工具并用简体中文回答，不要把轮次花在重复读取或无关的网页快照上。" +
      "隐藏文件、依赖目录、敏感串与二进制文件不提供正文。"
    );
  }

  function requireState() {
    return state
      ? null
      : {
          ok: false,
          code: "NO_WORKSPACE",
          error: "当前没有工作空间，请先在 @ 菜单里选择一个文件夹",
        };
  }

  /** 列目录：只从索引取直接子项，不碰磁盘正文 */
  function list({ dir, limit } = {}) {
    const missing = requireState();
    if (missing) return missing;
    const rel = normalizeRelative(state.root, dir || "");
    if (rel === null) return { ok: false, code: "OUTSIDE_WORKSPACE", error: "目录不在工作空间内" };
    const prefix = rel ? rel + "/" : "";
    const dirs = new Set();
    const files = [];
    for (const f of state.files) {
      if (prefix && !f.path.startsWith(prefix)) continue;
      const rest = prefix ? f.path.slice(prefix.length) : f.path;
      const slash = rest.indexOf("/");
      if (slash >= 0) dirs.add(prefix + rest.slice(0, slash));
      else files.push({ path: f.path, type: "file", size: f.size });
    }
    const items = [
      ...[...dirs].sort().map((p) => ({ path: p, type: "dir" })),
      ...files.sort((a, b) => a.path.localeCompare(b.path)),
    ];
    const cap = Math.min(Math.max(Number(limit) || MAX_WORKSPACE_LIST, 1), MAX_WORKSPACE_LIST);
    return {
      ok: true,
      root: state.root,
      dir: rel,
      items: items.slice(0, cap),
      total: items.length,
      truncated: items.length > cap,
    };
  }

  /**
   * 文件名 / 路径检索：只查内存索引，不扫正文。
   * S10：按命中位置加权、允许少量同义词、每个结果回灌 why 命中原因。
   * 分数与原因都来自路径元数据，不含任何文件正文。
   */
  function search({ query, limit } = {}) {
    const missing = requireState();
    if (missing) return missing;
    const terms = String(query || "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t && !SEARCH_STOPWORDS.has(t))
      .slice(0, 6);
    if (!terms.length)
      return { ok: false, code: "EMPTY_QUERY", error: "请先给文件名或路径关键词" };

    const hits = [];
    for (const f of state.files) {
      const parts = pathParts(f.path.toLowerCase());
      let total = 0;
      let covered = 0;
      const reasons = [];
      for (const term of terms) {
        let termScore = 0;
        const termWhy = [];
        const aliases = [
          { value: term, literal: true },
          ...(SEARCH_SYNONYMS[term] || []).map((v) => ({ value: v, literal: false })),
        ];
        for (const alias of aliases) {
          const hit = aliasScore(parts, alias.value);
          if (!hit.score) continue;
          // 字面命中优先：同义词一律打折，避免「指南」把 README 顶到精确文件名前面
          const weighted = alias.literal ? hit.score : hit.score * 0.85;
          termScore += weighted;
          termWhy.push((alias.literal ? "" : `${term}→${alias.value} `) + hit.why);
        }
        if (termScore > 0) {
          covered += 1;
          total += termScore;
          reasons.push(termWhy.join(" / "));
        }
      }
      if (!covered) continue;
      hits.push({
        path: f.path,
        type: "file",
        size: f.size,
        score: Math.round((total + (covered === terms.length ? 5 : 0)) * 10) / 10,
        why: reasons.join("；").slice(0, 160),
        _stem: parts.stem,
      });
    }
    // 高分优先；同分时短文件名主干优先（通常是主文件），再比路径长度与字典序
    hits.sort(
      (a, b) =>
        b.score - a.score ||
        a._stem.length - b._stem.length ||
        a.path.length - b.path.length ||
        a.path.localeCompare(b.path),
    );
    const cap = Math.min(Math.max(Number(limit) || MAX_WORKSPACE_SEARCH, 1), MAX_WORKSPACE_SEARCH);
    const items = hits.slice(0, cap).map(({ _stem, ...item }) => item);
    return {
      ok: true,
      query: terms.join(" "),
      items,
      total: hits.length,
      truncated: hits.length > cap,
    };
  }

  /** 分块读取：路径必须在索引里，越界 / 二进制 / 敏感串一律拒绝 */
  function read({ path, offset, limit } = {}) {
    const missing = requireState();
    if (missing) return missing;
    const rel = normalizeRelative(state.root, path);
    if (rel === null)
      return { ok: false, code: "OUTSIDE_WORKSPACE", error: "路径越出工作空间" };
    if (!rel) return { ok: false, code: "EMPTY_PATH", error: "请给出工作空间内的文件路径" };
    if (!state.byPath.has(rel))
      return { ok: false, code: "OUTSIDE_WORKSPACE", error: "文件不在工作空间索引内" };
    const abs = join(state.realRoot, ...rel.split("/"));
    let real;
    try {
      real = realpathSync(abs);
    } catch {
      return { ok: false, code: "READ_FAILED", error: "文件已移动或无法读取" };
    }
    if (!isInside(state.realRoot, real))
      return { ok: false, code: "OUTSIDE_WORKSPACE", error: "路径越出工作空间" };
    let st;
    try {
      st = statSync(real);
    } catch (e) {
      return { ok: false, code: "READ_FAILED", error: "文件无法读取：" + (e?.message || e) };
    }
    if (!st.isFile()) return { ok: false, code: "NOT_FILE", error: "该路径不是文件" };
    if (st.size > MAX_WORKSPACE_FILE_BYTES)
      return {
        ok: false,
        code: "TOO_LARGE",
        error: "文件超过 4 MB，请让用户在原软件中截取需要的部分后再引用",
      };
    let buf;
    try {
      buf = readFileSync(real);
    } catch (e) {
      return { ok: false, code: "READ_FAILED", error: "读取失败：" + (e?.message || e) };
    }
    if (buf.includes(0))
      return { ok: false, code: "BINARY", error: "看起来是二进制文件，不提供正文" };
    const text = buf.toString("utf8");
    if (hasSensitiveText(text))
      return { ok: false, code: "SENSITIVE", error: "文件含疑似密钥 / Cookie，已跳过正文" };
    const start = Math.max(0, Math.min(Number(offset) || 0, text.length));
    const cap = Math.min(Math.max(Number(limit) || MAX_WORKSPACE_CHARS, 1), MAX_WORKSPACE_CHARS);
    const chunk = text.slice(start, start + cap);
    const next = start + chunk.length;
    return {
      ok: true,
      root: state.root,
      path: rel,
      text: chunk,
      offset: start,
      chars: chunk.length,
      totalChars: text.length,
      hasMore: next < text.length,
      nextOffset: next,
    };
  }

  // 重启后只恢复根目录，索引惰性重建；文件被删 / 盘符失效时静默降级为空工作空间
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (typeof saved?.path === "string" && saved.path) setPath(saved.path, { save: false });
  } catch {
    /* 首次运行没有配置文件 */
  }

  registerUiHandler("aichat:workspace-info", async () => info());

  registerUiHandler("aichat:workspace-pick", async () => {
    const res = await dialog.showOpenDialog(getWin() || undefined, {
      title: "选择 AI 工作空间文件夹",
      properties: ["openDirectory"],
    });
    if (res.canceled || !Array.isArray(res.filePaths) || !res.filePaths.length)
      return { ok: true, canceled: true, workspace: info().workspace };
    return setPath(res.filePaths[0]);
  });

  /** 系统对话框选不了当前目录时，与 S5 一致给手填绝对路径的兜底 */
  registerUiHandler("aichat:workspace-set", async ({ path } = {}) => setPath(path));

  registerUiHandler("aichat:workspace-clear", async () => clear());

  return {
    info,
    prompt,
    list,
    search,
    read,
    setPath,
    clear,
    /** P1-B：只读文件清单（path + size），供项目资产索引复用；不读正文、不放宽 workspace_read */
    filesForProject: () => (state ? state.files.map((f) => ({ path: f.path, size: f.size })) : []),
    /** 测试注入：只供纯 Node 自检使用，渲染层拿不到 */
    setPathForTest: (p) => setPath(p, { save: false }),
  };
}
