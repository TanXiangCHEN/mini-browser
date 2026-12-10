/**
 * docgen · 统一服务层（路径安全 + 格式分派 + 落盘）
 *
 * 安全边界：
 *   - 默认只能写进用户显式选择过的 AI 工作空间，realpath 越界一律拒绝；
 *   - 调用方传入 targetPath（系统保存对话框的结果）时视为用户已授权该位置，
 *     但仍拒绝明显非法路径（空、目录穿越到盘符根、系统敏感目录）；
 *   - 同名文件不覆盖，自动追加 -1 / -2，AI 主动生成不会毁掉用户已有文档；
 *   - 渲染层拿不到任意路径写能力，所有写盘都经主进程这一层。
 *
 * 零 electron 依赖：fs / path / os / renderHtml 全部注入，纯 Node 可自检。
 */
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { buildMarkdown, safeFileName } from "./markdown.mjs";
import { buildDocx } from "./docx.mjs";
import { buildXlsx } from "./xlsx.mjs";
import { buildPptx } from "./pptx.mjs";
import { renderDocPdf } from "./pdf.mjs";

export const DOC_FORMATS = Object.freeze({
  md: { ext: ".md", mime: "text/markdown; charset=utf-8" },
  docx: {
    ext: ".docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  pdf: { ext: ".pdf", mime: "application/pdf" },
  xlsx: {
    ext: ".xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  pptx: {
    ext: ".pptx",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
});

export function normalizeFormat(format) {
  const f = String(format || "md").toLowerCase().replace(/^\./, "");
  return Object.prototype.hasOwnProperty.call(DOC_FORMATS, f) ? f : null;
}

/** Windows 大小写不敏感 → 统一小写后判断包含关系 */
function inside(root, target) {
  const r = resolve(root).toLowerCase();
  const t = resolve(target).toLowerCase();
  return t === r || t.startsWith(r + sep);
}

/** 拒绝盘符根 / 系统敏感目录的直接写入（用户另存时也要守） */
function forbiddenPath(target) {
  const p = resolve(target);
  const lower = p.toLowerCase();
  const root = dirname(p) === p; // 盘符根 C:\ 或 /
  const sensitive = [
    "\\windows\\",
    "\\program files\\",
    "\\program files (x86)\\",
    "\\system32\\",
    "/etc/",
    "/usr/",
    "/system/",
  ].some((s) => lower.includes(s));
  return root || sensitive;
}

/**
 * @param {object} deps
 * @param {() => string|null} deps.workspacePath 当前 AI 工作空间根目录
 * @param {(html: string, opts: object) => Promise<Buffer>} [deps.renderHtml] PDF 渲染通道
 * @param {() => Date} [deps.now]
 * @param {(m: string) => void} [deps.log]
 */
export function createDocService({ workspacePath, renderHtml, now = () => new Date(), log = () => {} } = {}) {
  if (typeof workspacePath !== "function") throw new Error("docgen/service: 缺少 workspacePath");

  /** 校验目标文件所在目录；返回 { ok, path, error } */
  function resolveTarget({ filename, targetPath, format }) {
    const fmt = normalizeFormat(format);
    if (!fmt) return { ok: false, error: "不支持的文档格式" };
    const ext = DOC_FORMATS[fmt].ext;
    let full;
    if (targetPath) {
      // 用户从系统保存对话框明确指定：允许工作空间外，但仍守基本底线
      if (typeof targetPath !== "string" || !isAbsolute(targetPath))
        return { ok: false, error: "另存路径必须是绝对路径" };
      full = extname(targetPath).toLowerCase() === ext ? resolve(targetPath) : resolve(targetPath + ext);
      if (forbiddenPath(full)) return { ok: false, error: "该位置不允许写入" };
    } else {
      const root = workspacePath();
      if (!root || typeof root !== "string") return { ok: false, code: "NO_WORKSPACE", error: "请先在 AI 工作空间设置里选择一个文件夹" };
      let rootReal;
      try {
        rootReal = realpathSync(root);
      } catch {
        return { ok: false, code: "NO_WORKSPACE", error: "工作空间目录已失效，请重新选择" };
      }
      const name = safeFileName(filename, "AI-文档") + ext;
      full = join(rootReal, name);
      if (!inside(rootReal, full)) return { ok: false, error: "目标路径超出工作空间" };
    }
    // 默认路径（工作空间）下同名不覆盖；用户从保存对话框明确指定的路径尊重其选择
    let final = full;
    if (!targetPath) {
      let n = 1;
      const stem = final.slice(0, final.length - ext.length);
      while (existsSync(final)) {
        final = stem + "-" + n + ext;
        n += 1;
        if (n > 999) return { ok: false, error: "同名文件过多，请换一个文件名" };
      }
    }
    return { ok: true, path: final, format: fmt, ext };
  }

  /**
   * 生成并落盘。
   * @param {object} args
   * @param {string} args.title 文档标题
   * @param {string} args.content 正文（Markdown）
   * @param {string} [args.format] md / docx / pdf
   * @param {string} [args.filename] 不含扩展名的文件名
   * @param {string} [args.targetPath] 用户另存的绝对路径（可选）
   * @param {string} [args.source] 来源说明
   * @param {string[]} [args.tags] 参考来源
   * @param {object} [args.printOptions] PDF 打印参数
   */
  async function saveDocument(args = {}) {
    const title = safeFileName(args.title || "AI 回答");
    const content = String(args.content ?? "");
    if (!content.trim()) return { ok: false, error: "文档内容为空" };
    const resolved = resolveTarget({
      filename: args.filename || title,
      targetPath: args.targetPath,
      format: args.format,
    });
    if (!resolved.ok) return resolved;
    const rawNow = now();
    const stamp = rawNow instanceof Date ? rawNow : new Date(rawNow);
    const markdown = buildMarkdown({
      title,
      content,
      source: args.source || "迷你浏览器 AI 对话",
      date: stamp,
      tags: args.tags,
    });
    let buffer;
    try {
      if (resolved.format === "md") {
        buffer = Buffer.from(markdown, "utf8");
      } else if (resolved.format === "docx") {
        buffer = buildDocx({ title, markdown, date: stamp });
      } else if (resolved.format === "xlsx") {
        buffer = buildXlsx({ markdown });
      } else if (resolved.format === "pptx") {
        buffer = buildPptx({ markdown, title });
      } else {
        if (typeof renderHtml !== "function")
          return { ok: false, code: "PDF_UNAVAILABLE", error: "当前环境不支持生成 PDF" };
        const out = await renderDocPdf({
          renderHtml,
          title,
          markdown,
          source: args.source || "迷你浏览器 AI 对话",
          date: stamp,
          printOptions: args.printOptions || {},
        });
        buffer = out.buffer;
      }
    } catch (e) {
      return { ok: false, error: "生成文档失败：" + String(e?.message || e).slice(0, 200) };
    }
    try {
      mkdirSync(dirname(resolved.path), { recursive: true });
      // 二次检查：目录创建后确认没有越过工作空间（符号链接竞态兜底）
      if (!args.targetPath) {
        const root = workspacePath();
        let realRoot;
        try {
          realRoot = realpathSync(root);
          const realDir = realpathSync(dirname(resolved.path));
          if (!inside(realRoot, realDir))
            return { ok: false, error: "目标目录超出工作空间，已拒绝写入" };
        } catch (e) {
          return { ok: false, error: "目标目录校验失败，已拒绝写入" };
        }
      }
      writeFileSync(resolved.path, buffer);
    } catch (e) {
      return { ok: false, error: "写入文件失败：" + String(e?.message || e).slice(0, 200) };
    }
    log(`docgen: 已生成 ${resolved.format} ${basename(resolved.path)} (${buffer.length} 字节)`);
    return {
      ok: true,
      format: resolved.format,
      path: resolved.path,
      name: basename(resolved.path),
      bytes: buffer.length,
      mime: DOC_FORMATS[resolved.format].mime,
      createdAt: stamp.toISOString(),
    };
  }

  return { saveDocument, resolveTarget, normalizeFormat, DOC_FORMATS };
}
