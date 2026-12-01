/**
 * S5-3 综述流水线（纯逻辑，零 electron 依赖）
 *
 * 研究问题 → S2 聚合检索 → DOI 去重 → 纳入/排除标准 →
 * 结构化提取（样本量/方法/数据集/结论）→ CSV 导出 → 带句级引用的综述草稿。
 *
 * 依赖全部注入：search（scholar.search）、artifacts（A-03）、trace（A-04）、
 * 以及可选的 scholarService（S5-2 的 paperCard/library）。不直接 fetch、不直接读写文件。
 * 隐私门由注入的 search 负责：关闭时 search 返回 ok=false，本模块零外发继续降级。
 *
 * 引用链：每条结论都带来源 item 的 identifier 与句级锚点（若抽取给出），
 * 并写入 A-04 trace（claim/evidence/challenge/accept），最终挂到 A-03 artifactId。
 */
import { dedupItems } from "./search.mjs";

const CAP_ITEMS = 60;
const CAP_TEXT = 4000;

function clean(value, limit) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, limit);
}

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** 默认纳入/排除判定：关键词规则，用户规则优先（注入 criteria.test） */
function defaultDecide(item, criteria) {
  const text = [item.title, item.abstract, item.venue, String(item.year || "")]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const include = (criteria.include || []).map((x) => String(x).toLowerCase()).filter(Boolean);
  const exclude = (criteria.exclude || []).map((x) => String(x).toLowerCase()).filter(Boolean);
  if (exclude.some((kw) => text.includes(kw))) return { ok: false, reason: "命中排除词" };
  if (include.length && !include.some((kw) => text.includes(kw)))
    return { ok: false, reason: "未命中任何纳入词" };
  return { ok: true, reason: "符合标准" };
}

/**
 * @param deps.search       { search(q,{limit}) }  必需；返回 {ok,items,sources,dedup}
 * @param deps.artifacts    A-03 createArtifactZone 实例；可选
 * @param deps.trace        A-04 createTrace 实例；可选
 * @param deps.scholarService 可选 { paperCard, library }，用于详情补全与入库（save 仍需人确认）
 */
export function createReviewPipeline(deps = {}) {
  if (!deps.search || typeof deps.search.search !== "function")
    throw new Error("综述流水线需要 search");

  /** 阶段一：检索 + 去重 + 纳入排除 */
  async function collect(input = {}) {
    const question = clean(input.question ?? input.query, 500);
    if (!question) return { ok: false, error: "EMPTY_QUESTION", items: [] };
    const limit = Math.max(1, Math.min(CAP_ITEMS, Number(input.limit) || 30));
    const criteria = {
      include: Array.isArray(input.include)
        ? input.include.map((x) => clean(x, 60)).filter(Boolean)
        : [],
      exclude: Array.isArray(input.exclude)
        ? input.exclude.map((x) => clean(x, 60)).filter(Boolean)
        : [],
    };
    const result = await deps.search.search(question, { limit });
    if (!result?.ok) {
      return {
        ok: false,
        error: result?.error || "SEARCH_FAILED",
        question,
        items: [],
        sources: result?.sources || [],
        note: "学术检索未启用或全部来源失败；未产生任何外发结果。",
      };
    }
    const items = dedupItems((result.items || []).slice(0, CAP_ITEMS));
    const decide = typeof input.criteria?.test === "function" ? input.criteria.test : defaultDecide;
    const included = [];
    const excluded = [];
    for (const item of items) {
      const verdict = decide(item, criteria);
      if (verdict?.ok) included.push(item);
      else excluded.push({ item, reason: clean(verdict?.reason, 120) || "不符合标准" });
    }
    return {
      ok: true,
      question,
      criteria,
      items: included,
      excluded,
      sources: result.sources || [],
      dedup: result.dedup || { before: items.length, after: items.length, removed: 0 },
    };
  }

  /** 阶段二：结构化提取。能从 item 字段拿就拿，拿不到留空，绝不编造。 */
  function extract(collected) {
    const rows = (collected.items || []).map((item, index) => {
      const evidence = item.evidence || {};
      return {
        index: index + 1,
        title: clean(item.title, 300),
        identifier: clean(item.identifier?.value ?? item.doi ?? item.id, 160),
        // 保留标识符类型供本地入库构造卡片；缺失时从 DOI 形态推断，绝不猜其它类型。
        identifierKind: clean(
          item.identifier?.kind ?? (/^10\./i.test(String(item.doi || "")) ? "doi" : ""),
          16,
        ),
        year: Number(item.year) || "",
        authors: Array.isArray(item.authors)
          ? item.authors.slice(0, 8).join("; ")
          : clean(item.authors, 200),
        venue: clean(item.venue, 160),
        sample: clean(evidence.sample ?? item.sample, 120),
        method: clean(evidence.method ?? item.method, 200),
        dataset: clean(evidence.dataset ?? item.dataset, 160),
        conclusion: clean(evidence.conclusion ?? item.abstract ?? item.summary, CAP_TEXT),
        anchor: clean(evidence.anchor ?? item.anchor, 120),
        source: clean(item.source ?? item.sourceName, 80),
      };
    });
    return {
      ok: true,
      rows,
      missing: rows.filter((r) => !r.sample || !r.method || !r.conclusion).length,
    };
  }

  /** 阶段三：CSV 导出（内容串；落盘由调用方走系统对话框 + assertSafeExportPath） */
  function toCsv(structured) {
    const header = [
      "序号",
      "标题",
      "标识符",
      "年份",
      "作者",
      "来源",
      "样本量",
      "方法",
      "数据集",
      "结论",
      "锚点",
    ];
    const lines = [header.map(csvCell).join(",")];
    for (const r of structured.rows || []) {
      lines.push(
        [
          r.index,
          r.title,
          r.identifier,
          r.year,
          r.authors,
          r.source,
          r.sample,
          r.method,
          r.dataset,
          r.conclusion,
          r.anchor,
        ]
          .map(csvCell)
          .join(","),
      );
    }
    return lines.join("\r\n") + "\r\n";
  }

  /** 阶段四：带句级引用的综述草稿。每条结论附 [n] → identifier/anchor。
   * 传入 template 时追加「角色分工」段：只写模板自带的 hint/challengeDuty，
   * 不替角色编造结论；角色草稿来自 A-01，综述结论仍只来自检索条目。 */
  function draft(structured, collected, template = null) {
    const rows = structured.rows || [];
    if (!rows.length) return { ok: false, error: "NO_INCLUDED_ITEMS", text: "" };
    const parts = [
      "# 文献综述草稿",
      "",
      "## 研究问题",
      "",
      clean(collected.question, 500),
      "",
      "## 纳入文献（" + rows.length + " 篇）",
      "",
    ];
    const citations = [];
    for (const r of rows) {
      const marker = "[" + r.index + "]";
      parts.push(
        "- **" +
          (r.title || "未命名文献") +
          "** " +
          r.year +
          " · " +
          (r.venue || "未标注来源") +
          " · " +
          marker,
      );
      if (r.conclusion) parts.push("  - 结论：" + r.conclusion + " " + marker);
      if (r.sample) parts.push("  - 样本：" + r.sample);
      if (r.method) parts.push("  - 方法：" + r.method);
      if (r.anchor) parts.push("  - 句级锚点：" + r.anchor);
      citations.push({
        marker,
        identifier: r.identifier,
        anchor: r.anchor,
        title: r.title,
      });
    }
    parts.push("", "## 引用索引", "");
    for (const c of citations) {
      parts.push(
        c.marker +
          " " +
          (c.title || "未命名") +
          " · " +
          (c.identifier || "无标识符") +
          (c.anchor ? " · " + c.anchor : ""),
      );
    }
    if (template && Array.isArray(template.roles) && template.roles.length) {
      parts.push("", "## 角色分工（" + clean(template.name, 80) + "）", "");
      for (const role of template.roles) {
        parts.push(
          "- **" +
            clean(role.role, 40) +
            "**：" +
            clean(role.hint, 240) +
            (role.challengeDuty ? " 质疑职责：" + clean(role.challengeDuty, 240) : ""),
        );
      }
      parts.push(
        "",
        "> 角色分工来自所选模板，仅作协作提示；上方纳入结论仍只来自检索条目，未经角色确认。",
      );
    }
    parts.push(
      "",
      "> 本草稿仅汇总检索到的条目与字段；未提供的样本量/方法/锚点保持空缺，不做推断。",
    );
    return { ok: true, text: parts.join("\n"), citations };
  }

  /** 阶段五：串起全流水线；产物进 A-03、引用链进 A-04（都可选，缺则仅返回内容） */
  async function run(input = {}) {
    const collected = await collect(input);
    if (!collected.ok) return { ...collected, stage: "collect" };
    const structured = extract(collected);
    const csv = toCsv(structured);
    // 模板联动：template 来自 A-01 getTemplate（主进程注入），只取角色提示，不预设结论。
    const template = input.template && typeof input.template === "object" ? input.template : null;
    const review = draft(structured, collected, template);
    if (!review.ok) return { ...review, stage: "draft", collected, structured, csv };

    let artifactId = "";
    let csvArtifactId = "";
    if (deps.artifacts) {
      const saved = deps.artifacts.add({
        title: clean(input.title, 120) || "综述：" + collected.question.slice(0, 60),
        kind: "report",
        taskId: clean(input.taskId, 80),
        groupId: clean(input.groupId, 80),
        by: clean(input.by, 40) || "综述流水线",
        source: "S5-3 本地综述流水线",
        content: review.text,
      });
      if (!saved.ok) return { ok: false, error: saved.error, stage: "artifact" };
      artifactId = saved.artifactId;
      const csvSaved = deps.artifacts.add({
        title: "结构化提取表",
        kind: "csv",
        taskId: clean(input.taskId, 80),
        groupId: clean(input.groupId, 80),
        by: clean(input.by, 40) || "综述流水线",
        source: "S5-3 结构化提取",
        content: csv,
      });
      if (csvSaved.ok) csvArtifactId = csvSaved.artifactId;
    }

    if (deps.trace && artifactId) {
      for (const c of review.citations) {
        deps.trace.record({
          kind: "claim",
          from: { type: "paper", id: c.identifier || c.title },
          to: { type: "claim", id: "claim-" + c.marker.replace(/\[|\]/g, "") },
          actor: clean(input.by, 40) || "综述流水线",
          role: "检索员",
          basis: c.anchor || c.identifier,
          artifactId,
          taskId: clean(input.taskId, 80),
          groupId: clean(input.groupId, 80),
        });
        deps.trace.record({
          kind: "evidence",
          from: { type: "claim", id: "claim-" + c.marker.replace(/\[|\]/g, "") },
          to: { type: "paper", id: c.identifier || c.title },
          actor: clean(input.by, 40) || "综述流水线",
          role: "检索员",
          basis: c.anchor || c.identifier,
          artifactId,
        });
      }
      // 模板联动：质疑员对「缺样本量/方法/锚点」的条目留一条真实质疑边。
      // 质疑依据是字段缺失这一事实，不是编造结论；无模板时不额外造边。
      const challenger = template?.roles?.find((r) => /质疑/.test(String(r?.role || "")));
      if (challenger) {
        for (const r of structured.rows || []) {
          if (r.sample && r.method && r.anchor) continue;
          deps.trace.record({
            kind: "challenge",
            from: { type: "claim", id: "claim-" + r.index },
            to: { type: "challenge", id: "gap-" + r.index },
            actor: clean(input.by, 40) || "综述流水线",
            role: String(challenger.role).slice(0, 40),
            basis:
              [!r.sample && "样本量", !r.method && "方法", !r.anchor && "句级锚点"]
                .filter(Boolean)
                .join("/") + "缺失",
            artifactId,
          });
        }
      }
    }

    return {
      ok: true,
      question: collected.question,
      artifactId,
      csvArtifactId,
      templateId: clean(template?.id, 40),
      review,
      structured,
      csv,
      collected: {
        items: collected.items.length,
        excluded: collected.excluded.length,
        // C2：排除明细与纳入/排除标准随结果返回，UI 可逐条核对「为什么排除」
        excludedList: (collected.excluded || []).slice(0, 100).map(({ item, reason }) => ({
          title: clean(item?.title, 300) || "",
          identifier: clean(item?.identifier?.value ?? item?.doi ?? item?.id, 160),
          source: clean(item?.source, 80),
          year: Number(item?.year) || null,
          reason: clean(reason, 120),
        })),
        criteria: collected.criteria,
        dedup: collected.dedup,
        sources: collected.sources,
      },
    };
  }

  return { collect, extract, toCsv, draft, run };
}
