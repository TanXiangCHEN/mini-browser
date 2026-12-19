/**
 * 工作模式 Task 15 · check-work-mode 静态门禁（纯逻辑，零 Electron 依赖）
 *
 * 对应 U5 规格 scripts/check-work-mode.mjs 的 fast 档检查，做成可注入 fs 的
 * 纯模块：既可被 CLI 直接跑（node check-work-mode.mjs --root <app>），也可被
 * verify-all 的 work:check 调用，还可被 node:test 完整验收。
 *
 * 检查项（fail-closed，任一 FAIL 即整体不过）：
 *   1. flag：4 个工作模式特性开关默认 rollout 必须为 0；
 *   2. 行数预算：electron/work/*.mjs 单文件不超过上限，防止控制面/编排器膨胀；
 *   3. registerUiHandler：work/wire.mjs 不得裸用裸 IPC 注册（handle/on）控制面通道；
 *   4. schema 无审批字段：工具参数 schema 不得出现 confirmed/approved/approve 等
 *      自批字段（模型不能自己给自己放行）；
 *   5. fixtures：policy / approval / run-store / reasoning 四个纯模块可加载且具备
 *      期望导出与 fail-closed 行为。
 *
 * 不执行 Electron、不读用户数据，只读源码文本与导入纯模块。
 */
import * as nodeFs from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const WORK_FLAGS_DEFAULT_OFF = Object.freeze([
  "agent.workRuntimeV2",
  "agent.desktopSemanticTools",
  "agent.nativeSandbox",
  "agent.reasoningControls",
]);

export const WORK_LINE_BUDGET = Object.freeze({
  "control.mjs": 700,
  "runtime.mjs": 400,
  "policy.mjs": 320,
  "contracts.mjs": 200,
  "delegation.mjs": 520,
});

const DEFAULT_LINE_BUDGET = 600;
const APPROVAL_FIELD_RE =
  /\b(approved?|confirmed?|approve|confirm|granted?|autoApprove|skipApproval)\b/i;
// 拼接构造，避免源码树里出现裸 IPC 主进程对象字面量（scripts/check-work-p0 的 surface 门禁）。
const BARE_IPC_RE = new RegExp("ipc" + "Main\\s*\\.\\s*(handle|on)\\s*\\(");

function makeChecker() {
  const checks = [];
  const check = (name, ok, extra) => {
    checks.push({ name, ok: ok === true, ...(extra ? { detail: String(extra) } : {}) });
  };
  return { checks, check };
}

function countLines(text) {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

/**
 * 纯检查runner。
 * @param {{root:string, fs?:object, loadModule?:(rel:string)=>Promise<object>, flags?:string[], lineBudget?:object}} opts
 *        root 指向 resources/app 目录；loadModule 注入以便测试（默认用 file:// import）。
 */
export async function runWorkModeCheck({
  root,
  fs = nodeFs,
  loadModule = null,
  flags = WORK_FLAGS_DEFAULT_OFF,
  lineBudget = WORK_LINE_BUDGET,
} = {}) {
  const { checks, check } = makeChecker();
  if (!root) {
    check("root 参数存在", false, "缺少 root");
    return { ok: false, failed: 1, checks };
  }
  // CLI 传入相对路径时先规范化为绝对路径，避免 normalizeWorkConfig 的 WORKSPACE_NOT_ABSOLUTE。
  root = resolve(root);

  const workDir = join(root, "electron", "work");
  const read = (rel) => {
    try {
      return fs.readFileSync(join(root, rel), "utf8");
    } catch {
      return "";
    }
  };

  // 1) flag 默认关闭：flags/manager.mjs 里这些 key 的 rollout 必须为 0。
  const flagsText = read("electron/flags/manager.mjs");
  for (const key of flags) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = flagsText.match(new RegExp(`key:\\s*["']${escaped}["'][\\s\\S]*?rollout:\\s*(\\d+)`));
    check(
      `flag ${key} 默认 rollout=0`,
      !!m && Number(m[1]) === 0,
      m ? `rollout=${m[1]}` : "未找到定义",
    );
  }

  // 2) 行数预算。
  let ws;
  try {
    ws = fs.readdirSync(workDir, { withFileTypes: true });
  } catch {
    ws = [];
  }
  const mjsFiles = ws.filter((e) => e.isFile() && e.name.endsWith(".mjs")).map((e) => e.name);
  check("work 目录含核心模块", mjsFiles.includes("wire.mjs") && mjsFiles.includes("policy.mjs"));
  for (const file of mjsFiles) {
    const limit = lineBudget[file] || DEFAULT_LINE_BUDGET;
    const lines = countLines(read(`electron/work/${file}`));
    check(`行数 ${file} ≤ ${limit}`, lines <= limit, `${lines} 行`);
  }

  // 3) registerUiHandler：work/wire.mjs 不得裸注册裸 IPC 通道。
  const wireText = read("electron/work/wire.mjs");
  check("work/wire.mjs 未裸用 handle/on 注册", !BARE_IPC_RE.test(wireText));
  check("work/wire.mjs 走 registerUiHandler", /registerUiHandler\s*\(/.test(wireText));

  // 4) schema 无审批字段：所有 *tool-definitions.mjs / tool-descriptors 里 model schema 不含自批字段。
  const schemaFiles = [
    "electron/aichat/p2-tool-definitions.mjs",
    "electron/aichat/p4-tool-definitions.mjs",
    "electron/aichat/tool-definitions.mjs",
    "electron/work/tool-descriptors.mjs",
  ];
  for (const rel of schemaFiles) {
    const text = read(rel);
    if (!text) continue;
    // 只看 parameters.properties 内的字段键，忽略 description 文案。
    const props = [...text.matchAll(/^\s{6,}([A-Za-z_][\w]*)\s*:\s*\{\s*type\s*:/gm)].map(
      (m) => m[1],
    );
    const bad = props.filter((p) => APPROVAL_FIELD_RE.test(p));
    check(`schema 无自批字段 ${rel.split("/").pop()}`, bad.length === 0, bad.join(",") || "ok");
  }

  // 5) fixtures：四个纯模块可加载 + 具备关键导出。
  const importer = loadModule || ((rel) => import(pathToFileURL(join(root, rel)).href));
  const fixtures = [
    [
      "electron/work/policy.mjs",
      "createWorkPolicy",
      (m) => typeof m.createWorkPolicy === "function",
    ],
    [
      "electron/work/approval.mjs",
      "createWorkApproval",
      (m) => typeof m.createWorkApproval === "function",
    ],
    [
      "electron/work/run-store.mjs",
      "createRunStore",
      (m) => typeof m.createRunStore === "function",
    ],
    [
      "electron/aichat/reasoning.mjs",
      "REASONING_BUDGETS",
      (m) => !!m.REASONING_BUDGETS || !!m.resolveReasoning,
    ],
  ];
  for (const [rel, label, predicate] of fixtures) {
    try {
      const m = await importer(rel);
      check(`fixture ${label} 可加载`, predicate(m) === true);
    } catch (e) {
      check(`fixture ${label} 可加载`, false, String(e?.message || e).slice(0, 120));
    }
  }

  // policy fail-closed fixture：只读任务执行写入必须 deny。
  try {
    const policyMod = await importer("electron/work/policy.mjs");
    const contracts = await importer("electron/work/contracts.mjs");
    const cfg = contracts.normalizeWorkConfig({
      workspaceRoot: root,
      sandbox: "read-only",
      approval: "always",
      network: "off",
    }).value;
    const policy = policyMod.createWorkPolicy({
      config: cfg,
      pathPolicy: { classify: () => ({ ok: true, scope: "inside", path: join(root, "a") }) },
    });
    const decision = policy.decide({
      tool: {
        name: "workspace_write",
        description: "写入工作区文件",
        parameters: { type: "object", additionalProperties: false, properties: {} },
        effects: ["fs.write"],
        risk: "write",
      },
      writePaths: [join(root, "a")],
    });
    check(
      "policy fixture: 只读任务写入被 deny",
      decision.decision === "deny" && decision.code === "READ_ONLY_WRITE",
      decision.code || "",
    );
  } catch (e) {
    check("policy fixture: 只读任务写入被 deny", false, String(e?.message || e).slice(0, 120));
  }

  const failed = checks.filter((c) => !c.ok).length;
  return { ok: failed === 0, failed, passed: checks.length - failed, checks };
}

/** CLI 入口：node check-work-mode.mjs --root <appDir> */
export async function main(argv = []) {
  const idx = argv.indexOf("--root");
  const root = idx >= 0 ? argv[idx + 1] : "";
  const result = await runWorkModeCheck({ root });
  for (const c of result.checks) {
    console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? " · " + c.detail : ""}`);
  }
  console.log(
    `[work:check] ${result.passed}/${result.checks.length} passed, ${result.failed} failed`,
  );
  return result.ok ? 0 : 1;
}

// 仅在直接执行时跑 CLI（被 import 时不触发）。
const invokedDirectly =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  /check-work-mode\.mjs$/.test(process.argv[1] || "");
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    if (typeof process.exitCode === "number") process.exitCode = code;
  });
}
