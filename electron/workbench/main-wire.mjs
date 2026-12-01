/**
 * 学生工作台主进程接线（A-01/A-03/A-04 + S5-1/3/4）。
 *
 * 为什么单独成模块：main.mjs 受 S0-1 棘轮预算约束。这里的模板/交付物/轨迹/
 * 综述流水线实现全在 electron/roundtable 与 electron/scholar 域模块，
 * 本文件只做「实例装配 + IPC 注册」，主进程只留 import 与一行 setupWorkbench。
 *
 * 红线：
 * - 交付物只暴露 artifactId，真实文件落 userData；外部 path 不当路径用；
 * - 写操作（删除交付物、修正轨迹、入库）全部走严格确认闸；
 * - 综述流水线复用已注入的 scholar 服务，隐私门关闭时零外发；
 * - 所有 IPC 经 assertTrustedSender。
 */
import { join } from "node:path";
import {
  listTemplates,
  getTemplate,
  applyTemplate,
  isScholarTemplate,
} from "../roundtable/templates.mjs";
import { createArtifactZone } from "../roundtable/artifacts.mjs";
import { createTrace } from "../roundtable/trace.mjs";
import { createReviewPipeline } from "../scholar/review.mjs";

const DENY = { ok: false, error: "untrusted sender" };

export function setupWorkbench({
  ipcMain,
  app,
  assertTrustedSender = null,
  scholarService = null,
} = {}) {
  if (!ipcMain || !app) throw new Error("workbench: 缺少 ipcMain / app");
  const userData = app.getPath("userData");
  const artifacts = createArtifactZone({ userDataDir: join(userData, "workbench") });
  const trace = createTrace({ store: artifacts });
  const review = createReviewPipeline({
    search: {
      search: async (query, opts) => {
        const svc = typeof scholarService === "function" ? scholarService() : scholarService;
        if (!svc?.scholarSearch)
          return { ok: false, error: "SCHOLAR_DISABLED", items: [], sources: [] };
        if (svc.privacy && typeof svc.privacy.isEnabled === "function" && !svc.privacy.isEnabled())
          return { ok: false, error: "SCHOLAR_DISABLED", items: [], sources: [] };
        return svc.scholarSearch.search(query, opts);
      },
    },
    artifacts,
    trace,
    scholarService,
  });

  const trusted = (event) =>
    typeof assertTrustedSender === "function" ? assertTrustedSender(event) : { ok: true };
  const register = (name, fn) => {
    ipcMain.handle(name, async (event, arg) => {
      const verdict = trusted(event);
      if (!verdict.ok) return { ...DENY, error: verdict.error || DENY.error };
      try {
        return await fn(arg || {});
      } catch (e) {
        return { ok: false, error: e?.message || String(e), code: e?.code || null };
      }
    });
  };

  // A-01 模板
  register("workbench:templates", () => ({ ok: true, templates: listTemplates() }));
  register("workbench:template", ({ id } = {}) => {
    try {
      return { ok: true, template: getTemplate(id), scholar: isScholarTemplate(id) };
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
  register("workbench:template-apply", ({ id, roles, tasks } = {}) => {
    try {
      return applyTemplate(id, { roles, tasks });
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  // A-03 交付物区
  register("workbench:artifact-add", (input) => artifacts.add(input));
  register("workbench:artifact-attach", ({ id, ...rest } = {}) => artifacts.attach(id, rest));
  register("workbench:artifact-list", (opts) => ({ ok: true, items: artifacts.list(opts) }));
  register("workbench:artifact-get", ({ id } = {}) => artifacts.get(id));
  register("workbench:artifact-versions", ({ id } = {}) => artifacts.versions(id));
  register("workbench:artifact-version", ({ id, version } = {}) =>
    artifacts.versionContent(id, version),
  );
  register("workbench:artifact-preview", ({ id, limit } = {}) => artifacts.preview(id, limit));
  register("workbench:artifact-export", ({ id } = {}) => artifacts.exportPayload(id));
  register("workbench:artifact-review", ({ id, action, by, note } = {}) =>
    artifacts.review(id, action, { by, note }),
  );
  register("workbench:artifact-remove", ({ id, confirmId } = {}) =>
    artifacts.remove(id, confirmId),
  );

  // A-04 协作轨迹
  register("workbench:trace-query", ({ artifactId, limit } = {}) =>
    trace.query(artifactId, { limit }),
  );
  register("workbench:trace-list", () => ({
    ok: true,
    edges: trace.list(),
    corrections: trace.corrections(),
  }));
  register("workbench:trace-verify", () => trace.verify());
  register("workbench:trace-correct", ({ edgeId, patch } = {}) =>
    trace.correct(edgeId, patch || {}),
  );

  // S5-3 综述流水线：选中模板时把 A-01 角色草稿注入，综述按模板分工展开。
  // 只传 id/name/roles（提示文字），不传 adapter/端点/密钥；未知模板明确失败，不静默降级。
  // C2：结构化提取表在前端逐行编辑后，由同一 toCsv 生成 CSV，避免两套转义规则
  register("workbench:review-csv", ({ rows } = {}) => {
    const list = Array.isArray(rows) ? rows.slice(0, 200) : [];
    return { ok: true, csv: review.toCsv({ rows: list }) };
  });

  register("workbench:review-run", (input) => {
    let template = null;
    if (input?.templateId) {
      try {
        const t = getTemplate(input.templateId);
        template = { id: t.id, name: t.name, roles: t.roles };
      } catch (e) {
        return { ok: false, error: e?.message || "未知模板" };
      }
    }
    return review.run({ ...input, template });
  });

  return { artifacts, trace, review };
}
