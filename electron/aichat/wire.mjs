/**
 * 内置 AI 对话 · 主进程接线
 *
 * 与「AI 驾驶模式」互补：驾驶模式是外部 AI 连进来操控浏览器；
 * 内置对话是用户在侧边栏直接和模型聊天——可以引用当前网页提问（对话模式），
 * 也可以显式打开「工作模式」让 AI 通过驾驶动作层操作浏览器（点击/输入/滚动等）。
 *
 * 安全边界：
 *   - LLM 请求只在主进程发出（渲染层 CSP 也不允许直连外网），API Key 走保险库，
 *     UI 只能拿到脱敏后的 maskedKey；
 *   - 工作模式默认关、只能 UI 人点开启；工具白名单收窄（无 eval / desktop.*）；
 *   - 页面正文只在用户勾选「引用当前页」时读取；
 *   - 全程事件流推给 UI，聊天流里能看到 AI 做的每个动作，可随时停止。
 *
 * 多窗口：session 按窗口序号隔离，事件只回发起窗口；配置仍是设备级单实例
 * （与档案切换无关）。窗口关闭时删除该窗口的会话，避免长会话内存泄漏。
 *
 * 与 p1/register.mjs 同款依赖注入：模块可被纯 Node 导入自检，不直接 require electron。
 */
import { basename, join } from "node:path";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
  unlinkSync,
  existsSync,
  readdirSync,
  statSync,
} from "node:fs";
import { execFile, spawn } from "node:child_process";
import { TRANSCRIBE_CODE } from "../cli/deps.mjs";
import { createVoiceWorker } from "./voice-worker.mjs";
import { distill } from "../creed/distiller.mjs";
import { createRuleStore } from "../creed/rule-store.mjs";
import { createAiChatConfig } from "./config.mjs";
import { createModelStateStore, markCooldowns } from "./model-state.mjs";
import { createAiChatSession } from "./session.mjs";
import { createArtifactBridge } from "./artifact-bridge.mjs";
import { createConversationSet, clampTitle } from "./conversations.mjs";
import { createConversationStore } from "./conv-store.mjs";
import { createTurnFileStore } from "./turn-files.mjs";
import { createProcessLog } from "./process-log.mjs";
import { registerLocalFiles } from "./local-files.mjs";
import { registerWorkspace } from "./workspace.mjs";
import { registerDocgen } from "./docgen-wire.mjs";
import { buildXlsxDigest, buildPptxDigest } from "./docgen/index.mjs";
import { createFileArtifactRegistry } from "./file-artifacts.mjs";
import { createAssetIndex } from "./assets.mjs";
import { createModel3DService } from "../model3d/index.mjs";
import { createModel3DRegistry } from "../model3d/registry.mjs";
import { createModelCapture } from "../model3d/capture.mjs";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { createChatSearch } from "./search.mjs";
import { createProbe } from "../cli/probe.mjs";
import { createRegistry } from "../cli/registry.mjs";
import { createSources } from "../cli/sources.mjs";
import { createPlugins } from "../cli/plugins.mjs";
import { createBundledPlugins } from "../cli/bundled.mjs";
import { createSkillBindings } from "../cli/skills.mjs";
import { createSkillPacks } from "../cli/skill-packs.mjs";
import { discoverLocalSkills, localSkillsPrompt } from "../cli/local-skills.mjs";
import { createLocalSkillStore } from "./local-skill-store.mjs";
import { createLocalSkillState } from "./local-skill-state.mjs";
import { createPersonaStore } from "./persona.mjs";
import { createProjectContext } from "./project-context.mjs";
import { webFetch, webSearch } from "./web-search.mjs";
import { createApplyPatchStore } from "./apply-patch.mjs";
import { createAutomationStore, AUTOMATION_ORIGIN } from "../automation/store.mjs";
import { publicAutomationJob } from "./automation-tools.mjs";
import { createNotifier } from "./notify.mjs";
import { projectDelegateResult } from "./delegate.mjs";
import { buildPack, serializePack, parsePack } from "./task-pack.mjs";
import { createMemoryStore, flushFromMessages } from "../memory/store.mjs";
import { createDependencyManager } from "../cli/deps.mjs";
import { createMcpServers } from "../cli/mcp-servers.mjs";
import { createMcpClient } from "../cli/mcp-client.mjs";
import { createMcpPolicy } from "../cli/mcp-policy.mjs";
import { createSandbox } from "../cli/sandbox.mjs";
import { createCliGate } from "../cli/gate.mjs";
import { createSecurity, gateAuditSink } from "../cli/security.mjs";
import { createLocalRunner } from "../cli/runner.mjs";
import { createCliExecutor } from "../cli/executor.mjs";
import { installCliHub } from "../cli/hub.mjs";
import { createWorkApproval } from "../work/approval.mjs";
import { createWorkControl } from "../work/control.mjs";
import { createDelegation } from "../work/delegation.mjs";
import { effectiveNetworkMode } from "../work/contracts.mjs";
import { createWorkRuntimeProvider, registerWorkHandlers } from "../work/wire.mjs";
import { createWorkspaceService } from "../work/workspace/service.mjs";
import { createWorkspaceReadDescriptors } from "../work/workspace/tool-descriptors.mjs";
import { createPatchTransactionStore } from "../work/patch/transaction.mjs";
import { createPatchToolDescriptors } from "../work/patch/tool-descriptors.mjs";
import { createProcessRegistry } from "../work/process/registry.mjs";
import { createProcessToolDescriptors } from "../work/process/tools.mjs";
import { createWinHost } from "../work/sandbox/win-host.mjs";
import { createDesktopSemanticService } from "../desktop/semantic.mjs";
import { createDesktopSemanticToolDescriptors } from "../desktop/semantic-tool-descriptors.mjs";
export { cliConnectText } from "../cli/connect-text.mjs";

/**
 * P3 工作模式交付终检（纯函数）：机械判定「失败动作未清零却宣称完成」。
 * 刻意不复用编排器的 finalCheck——那套要求 accepted/artifact/reviewChecklist 语义，
 * 与聊天轮次无关；这里只判能确定性判定的一项，避免误伤正常交付。
 */
export function createWorkFinalCheck() {
  return function workFinalCheck({ text = "", failed = 0, endReason = "" } = {}) {
    const body = String(text || "");
    const failedN = Math.max(0, Number(failed) || 0);
    const claimsDone = /已(完成|经完成)|全部(完成|成功)|都(已完成|搞定)/.test(body);
    const pendingFailures = failedN > 0 || endReason === "error";
    if (claimsDone && pendingFailures)
      return {
        pending: true,
        reason: `本轮有 ${failedN} 个动作未成功，结论不应写「已完成」`,
        failed: ["actions-unsettled"],
      };
    return { pending: false, failed: [] };
  };
}

export function registerAiChat({
  ipcMain,
  registerUiHandler,
  assertTrustedSender,
  windows,
  userDataDir,
  activeWc,
  runAction,
  agentEnabled,
  dialog,
  getWin,
  BrowserWindow = null,
  artifacts = null,
  // P2-A：manager 在 registerAiChat 之后才 setup，用惰性回调取受控委派 API。
  delegateApi = null,
  // Task 14：工作模式委派协调器（可选注入）；不注入时会话内惰性创建，行为兼容。
  workDelegation = null,
  desktopApi = null,
  modelCapture = null,
  isFeatureEnabled = null,
  denyObj = { ok: false, error: "untrusted sender" },
  onLog = (m) => console.warn(m),
} = {}) {
  if (!ipcMain || !registerUiHandler || !assertTrustedSender || !windows)
    throw new Error("aichat: 缺少 ipcMain / registerUiHandler / assertTrustedSender / windows");
  const log = (m) => onLog("[aichat] " + m);
  // P0-B：惰性取工作台产物区，避免 registerAiChat 早于 setupWorkbench 的初始化顺序问题。
  const artifactBridge = createArtifactBridge({ artifacts, log });

  // P3-A2：xlsx/pptx 等二进制产物的文件映射只存在于主进程，渲染层只拿 artifactId。
  let fileArtifacts = null;
  try {
    fileArtifacts = createFileArtifactRegistry({ userDataDir, log });
  } catch (e) {
    log("产物文件登记不可用：" + (e?.message || e));
  }

  /** 产物事件只带 id 与元信息，不带正文；按来源窗口定向投递 */
  function emitArtifact({ convId, windowId, artifactId, title, kind, source, turnId, truncated }) {
    const ev = {
      type: "artifact",
      convId,
      artifactId,
      title,
      kind,
      source,
      turnId,
      truncated: !!truncated,
    };
    if (Number.isFinite(Number(windowId)) && Number(windowId) > 0) {
      windows.send(Number(windowId), "omnibox:aichat-event", { ...ev, windowId: Number(windowId) });
      return;
    }
    for (const id of windows.allIds?.() || [])
      windows.send(id, "omnibox:aichat-event", { ...ev, windowId: id });
  }

  /** P3-A2：二进制文档只登记文本摘要；文件本体由主进程私有表按 artifactId 管理 */
  function docArtifactProjection({ format = "", content = "", title = "", source = "" } = {}) {
    const f = String(format || "");
    if (f !== "xlsx" && f !== "pptx") return { content, source };
    return {
      content:
        f === "xlsx"
          ? buildXlsxDigest({ markdown: content })
          : buildPptxDigest({ markdown: content, title }),
      source: source + ":" + f,
    };
  }

  function attachBinaryFile({ artifactId, convId, r = {} }) {
    if (!artifactId || !fileArtifacts || !r?.ok) return;
    try {
      fileArtifacts.register({
        artifactId,
        convId,
        path: String(r.path || ""),
        name: String(r.name || basename(String(r.path || "产物"))),
        mime: String(r.mime || "application/octet-stream"),
        bytes: Number(r.bytes) || 0,
      });
    } catch (e) {
      log("二进制产物登记失败：" + (e?.message || e));
    }
  }

  const config = createAiChatConfig({ dir: join(userDataDir(), "aichat"), onLog: log });
  // P2-A：模型档位持久化 + 失败冷却（只存下标与时间戳，无端点/密钥）
  let modelState = null;
  try {
    modelState = createModelStateStore({
      file: join(userDataDir(), "aichat", "model-state.json"),
      log,
    });
  } catch (e) {
    log("模型档位持久化不可用，按内存态继续：" + (e?.message || e));
  }
  /** 候选链按冷却过滤 + 从持久化档位起步；无 store 时完全保持旧行为 */
  function chainForSession() {
    const chain = config.failoverChain();
    if (!modelState) return chain;
    const st = modelState.state();
    return markCooldowns(chain, st);
  }
  // C4：工作模式的经验蒸馏与项目群共用同一份规则文件与白名单格式。
  const ruleStore = createRuleStore({ file: join(userDataDir(), "creed", "rules.json") });
  const convSets = new Map(); // windowNo -> ConversationSet
  /** P8：当前进行中 turn 的过程聚合器，key = convId；done/error 时落盘并清空 */
  const procActive = new Map();

  // ---- 阶段3：轻量长期记忆（local-first，设备级单例）----
  // 所有窗口共用一份记忆库，才谈得上「跨会话」；创建失败（无 SQLite 后端）时降级为空，
  // 不抛错、不阻塞对话启动，与压缩失败的兜底纪律一致。
  let memory = null;
  let memoryReady = false;
  // 首次真正用到记忆库时才打开 SQLite（启动路径只注册句柄，不做同步建库）。
  function getMemory() {
    if (!memoryReady) {
      memoryReady = true;
      try {
        memory = createMemoryStore({
          file: join(userDataDir(), "memory", "memories.db"),
          log,
        });
      } catch (e) {
        memory = null;
        log("长期记忆不可用，已降级为不注入：" + (e?.message || e));
      }
    }
    return memory;
  }

  // ---- S7：本地对话历史（设备级单例，与记忆库同纪律）----
  // 只存可见的 user / assistant 文字；SQLite 不可用时降级为纯内存多对话，不阻塞聊天。
  let convHistory = null;
  let convHistoryClosed = false;
  function openConvHistory() {
    if (convHistory && !convHistoryClosed) return convHistory;
    try {
      convHistory = createConversationStore({
        file: join(userDataDir(), "aichat", "conversations.db"),
        log,
      });
      convHistoryClosed = false;
    } catch (e) {
      convHistory = null;
      log("对话历史不可用，已降级为本次会话内存：" + (e?.message || e));
    }
    return convHistory;
  }
  openConvHistory();

  // @ 引用本机文件：与对话同域的 IPC，统一走 uiHandler（可信来源校验）
  let localFiles = null;
  if (dialog && getWin)
    localFiles = registerLocalFiles({
      registerUiHandler,
      dialog,
      getWin,
      userDataDir,
      log,
    });

  // S6 工作空间：用户手选一个文件夹，建立元数据索引；AI 只按需读用户指定的文件。
  // 与 localFiles 共用同一套「人选路径才授权」原则，文件内容只经会话工具层回灌。
  let workspace = null;
  if (dialog && getWin)
    workspace = registerWorkspace({
      registerUiHandler,
      dialog,
      getWin,
      userDataDir,
      log,
      onSet: (entry) => localFiles?.recents.add(entry),
    });

  // P1-B：项目级上下文（只读 .omnibox/ / .codebuddy/）。惰性同步：工作区路径变化时重载。
  const project = createProjectContext({ log });
  let projectLoadedPath = null;
  function syncProject() {
    const info = workspace ? workspace.info() : null;
    const path = info?.workspace?.path || "";
    if (path === projectLoadedPath) return;
    projectLoadedPath = path;
    if (path) {
      project.load(path);
      // 复用 workspace 的内存文件索引（只含 path/size），不二次扫盘、不读正文。
      try {
        project.setFiles(
          typeof workspace.filesForProject === "function" ? workspace.filesForProject() : [],
        );
      } catch {
        /* 资产索引失败不影响规则注入 */
      }
    }
  }
  function projectContextState() {
    syncProject();
    return project.state();
  }

  // docgen：AI 回答 / 模型主动生成 → md / docx / pdf，默认写进上面的工作空间。
  // 与工作空间共用同一目录授权；不可用时静默降级，不影响对话主流程。
  let docgen = null;
  if (workspace) {
    try {
      docgen = registerDocgen({
        registerUiHandler,
        dialog,
        getWin,
        BrowserWindow,
        workspace,
        // P0-B：UI 主动导出也进产物区；convId 由渲染层随导出请求带来。
        onSaved: (args = {}, r = {}) => {
          const convId = String(args.convId || "");
          if (!convId) return;
          const title = String(args.title || r.fileName || "AI 文档").slice(0, 120);
          const exportFormat = String(r.format || args.format || "").toLowerCase();
          const proj = docArtifactProjection({
            format: exportFormat,
            content: args.content,
            title,
            // W3：带格式后缀，供 UI 识别为已登记文件并给出「打开」按钮
            source: "doc_export:" + exportFormat,
          });
          const ar = artifactBridge.record({
            convId,
            title,
            kind: "report",
            content: proj.content,
            source: proj.source,
            sourceLabel: proj.source,
          });
          if (ar.ok) {
            attachBinaryFile({ artifactId: ar.artifactId, convId, r });
            emitArtifact({
              convId,
              windowId: args.windowId,
              artifactId: ar.artifactId,
              title,
              kind: "report",
              source: proj.source,
              truncated: ar.truncated,
            });
          }
        },
        log,
      });
    } catch (e) {
      log("文档生成能力不可用，已降级：" + (e?.message || e));
    }
  }

  // ---- CLI-Anything P2：本机软件清单 + 写操作确认闸（设备级单例）----
  // 清单惰性探测已安装软件；执行器通过 @ 白名单解析路径；闸把 mutating 命令转 pending。
  const cliRegistry = createRegistry({ probe: createProbe(), log });
  // 内置插件依赖管理：LibreOffice / 隔离 venv 语音包的探测与一键安装。
  const cliDeps = createDependencyManager({ userDataDir, probe: createProbe(), log });
  // P1 安全加固：转换类输出与 MCP 进程 cwd 都落在 userData 下的隔离目录，启动时清理过期项。
  const cliSandbox = createSandbox({
    root: join(userDataDir(), "cli-sandbox"),
    log,
  });
  void cliSandbox.cleanup();
  const cliRunner = createLocalRunner({
    resolveRef: (token) => localFiles?.resolveRef(token) || null,
    resolveExe: (key) => cliDeps.resolveExe(key),
    makeTempDir: (source, id) => cliSandbox.make(source || "local", id || "cmd"),
    log,
  });
  // P2：插件只读 userData/plugins/*/manifest.json，target 限于 runner 固定模板。
  const cliPlugins = createPlugins({
    dir: join(userDataDir(), "plugins"),
    allowedTargets: cliRunner.templates,
    log,
  });
  // 启动后稍后再后台探测：探测会拉起一批子进程，和首帧抢 CPU/磁盘；cli:apps 查询时会按需 refresh。
  setTimeout(() => void cliPlugins.refresh(), 1200);
  // 阶段2/6：受控技能绑定表——target 必须命中 runner 已注册模板，其余命令构造期丢弃。
  // 绑定表决定「能不能执行」，SKILL.md 只读扫描决定「本机装了什么」，两者不可混同。
  // 阶段6：本地清单只按 id 开关已审核的代码常量模板；文件不能写 target / preset / mutating。
  const cliSkillPacks = createSkillPacks({
    file: join(userDataDir(), "skills", "skill-packs.json"),
    log,
  });
  let currentSkillBindings = null;
  function rebuildSkillBindings() {
    currentSkillBindings = createSkillBindings({
      allowedTargets: cliRunner.templates,
      enabledPackIds: cliSkillPacks.list(),
    });
    log("[skill-packs] 已启用：" + (cliSkillPacks.list().join(",") || "无"));
    return currentSkillBindings;
  }
  rebuildSkillBindings();
  // S3a：只读发现本机提示词技能。结果与 SKILL_BINDINGS / SKILL_PACKS 完全隔离——
  // 只进 system prompt 与设置页，不进 appById / executor；realpath 越界条目直接拒绝。
  const localSkillDir = join(userDataDir(), "skills", "local");
  const localSkillRoots = [
    localSkillDir,
    join(process.env.USERPROFILE || process.env.HOME || "", ".workbuddy", "skills"),
  ];
  // P1-A1：let + 重扫，写入 / 开关后立刻生效；失败保留旧清单，不清空。
  let cliLocalSkills = null;
  function getLocalSkills() {
    if (!cliLocalSkills) cliLocalSkills = discoverLocalSkills({ dirs: localSkillRoots, log });
    return cliLocalSkills;
  }
  const localSkillStore = createLocalSkillStore({ dir: localSkillDir, log });
  const localSkillState = createLocalSkillState({
    file: join(userDataDir(), "skills", "local-state.json"),
    log,
  });
  function rescanLocalSkills() {
    const next = discoverLocalSkills({ dirs: localSkillRoots, log });
    cliLocalSkills = next;
    return next;
  }
  // P1-A2：专家人设（一次会话一个，只叠加 system 文本）
  const personaStore = createPersonaStore({
    dir: join(userDataDir(), "experts"),
    stateFile: join(userDataDir(), "experts", "state.json"),
    log,
  });
  // 门面对象：bundled / automation 持有它；切换清单后原地更新，不重建实例、不放宽闸。
  const cliSkillBindings = {
    has: (...args) => currentSkillBindings.has(...args),
    list: (...args) => currentSkillBindings.list(...args),
    appById: (...args) => currentSkillBindings.appById(...args),
    catalog: (...args) => currentSkillBindings.catalog(...args),
    snapshot: (...args) => currentSkillBindings.snapshot(...args),
    packs: (...args) => currentSkillBindings.packs(...args),
  };
  // 内置插件：清单来自代码常量；探测决定依赖是否就绪，未装的命令不暴露。
  // skill 扫描只读本机技能目录；沙箱打包时该目录不存在，如实返回空清单。
  const cliBundled = createBundledPlugins({
    probe: createProbe(),
    runBrowser: async (action, params) => {
      const r = await runAction(action, params, {});
      return {
        ok: r?.ok !== false,
        text: String(r?.text || r?.message || "已执行").slice(0, 4000),
      };
    },
    runRunner: (task) => cliRunner.run(task),
    deps: cliDeps,
    skillDirs: [
      join(userDataDir(), "skills"),
      join(process.env.USERPROFILE || process.env.HOME || "", ".workbuddy", "skills"),
    ],
    skillBindings: cliSkillBindings,
    log,
  });
  // P3：MCP 连接只读 userData/mcp-servers.json，不自动连接；外部工具进同一确认闸。
  // P1：stdio 进程命令需过白名单，自定义命令须用户显式信任。
  const cliMcpPolicy = createMcpPolicy({
    file: join(userDataDir(), "mcp-trusted.json"),
    log,
  });
  const cliMcpServers = createMcpServers({
    file: join(userDataDir(), "mcp-servers.json"),
    policy: cliMcpPolicy,
    log,
  });
  const cliMcpClient = createMcpClient({
    servers: cliMcpServers,
    policy: cliMcpPolicy,
    sandbox: cliSandbox,
    log,
  });
  // P5：安全总闸（回滚开关 + 本机审计落盘）。回滚时外部来源不可见、不可执行；
  // 审计只写 userData 本地文件，绝不外发。
  const cliSecurity = createSecurity({
    file: join(userDataDir(), "cli-security.json"),
    auditFile: join(userDataDir(), "cli-audit.jsonl"),
    log,
  });
  // S3b：补丁预览与写入分离。prepare 只生成预览；commit 只能由确认闸在用户批准后触发。
  // 工作区限定在 userData/workspace，原文件备份到 apply-patch-backups，realpath 双重校验。
  const applyPatchStore = createApplyPatchStore({
    baseDir: join(userDataDir(), "workspace"),
    backupDir: join(userDataDir(), "apply-patch-backups"),
    log,
  });
  // S10b：对话回退时按轮次恢复文件副作用（补丁用 .bak、CLI 沙箱目录整目录隔离）
  const turnFiles = createTurnFileStore({
    file: join(userDataDir(), "aichat", "turn-files.json"),
    workspaceRoot: join(userDataDir(), "workspace"),
    backupRoot: join(userDataDir(), "apply-patch-backups"),
    sandboxRoot: join(userDataDir(), "cli-sandbox"),
    quarantineDir: join(userDataDir(), "aichat", "turn-rollback-quarantine"),
    log,
  });
  // P8：工作过程日志（计划 / 工具轨迹 / 推理摘要 / 产物 id），独立落盘、不存正文
  const processLog = createProcessLog({ userDataDir, log });
  const cliSources = createSources({
    registry: cliRegistry,
    plugins: cliPlugins,
    bundled: cliBundled,
    mcp: cliMcpClient,
    security: cliSecurity,
  });
  // P2 patch approvals register opaque one-shot runners here. This map is
  // intentionally process-local and is never exposed through IPC or MCP.
  const workGateRunners = new Map();
  // Task 13：工作控制面在下方创建；cliGate 事件出口先以闭包引用，事件到达时必已赋值。
  let workControl = null;
  const cliGate = createCliGate({
    run: async (task) => {
      if (task?.workGateId) {
        const gateId = String(task.workGateId);
        const runner = workGateRunners.get(gateId);
        if (!runner) return { ok: false, code: "WORK_GATE_UNKNOWN" };
        if (runner.runId !== String(task.runId || "")) {
          return { ok: false, code: "WORK_GATE_MISMATCH" };
        }
        return runner.run(task);
      }
      // P1-B：浏览器写动作由统一闸放行后才真正执行（点击/输入走驾驶动作层）。
      if (task?.browserAction) {
        const { action, params } = task.browserAction;
        return runAction(action, params, { turnId: task.turnId });
      }
      // P3：外部 MCP 调用与本机 runner 分流；两者都只由 gate 触发，外部无法直连。
      if (task?.mcp) return cliMcpClient.call(task.mcp.server, task.mcp.tool, task.mcp.args || {});
      // 内置插件：browser 语义层 / runner 固定模板 / 只读技能扫描，均在 bundled 内分流。
      if (task?.bundled) return cliBundled.run(task.bundled);
      // S3b：补丁写入只认一次性预览 id，仍由同一确认闸放行；不新增执行入口。
      if (task?.applyPatch) {
        const r = await applyPatchStore.commit(task.applyPatch.id);
        if (r?.ok && r.turnId)
          turnFiles.record(r.turnId, { kind: "patch", target: r.target, backup: r.backup });
        // P0-B：补丁经闸写盘成功后登记为「变更」产物。只存短 diff，不改写入/回退语义。
        if (r?.ok && task.convId) {
          const pv = task.preview || {};
          const lines = [
            ...(Array.isArray(pv.removed) ? pv.removed.map((l) => "-" + l) : []),
            ...(Array.isArray(pv.added) ? pv.added.map((l) => "+" + l) : []),
          ]
            .slice(0, 400)
            .join("\n");
          const title = "补丁：" + String(pv.file || r.file || "文件").slice(0, 80);
          const ar = artifactBridge.record({
            convId: task.convId,
            title,
            kind: "text",
            content: lines,
            source: "apply_patch",
            sourceLabel: "轮次 " + String(r.turnId || "").slice(0, 40),
          });
          if (ar.ok)
            emitArtifact({
              convId: task.convId,
              windowId: String(task.origin || "").slice("aichat:".length),
              artifactId: ar.artifactId,
              title,
              kind: "text",
              source: "apply_patch",
              turnId: r.turnId,
              truncated: ar.truncated,
            });
        }
        return r;
      }
      // CLI 沙箱：只记执行后新增的目录；目录外写盘不可通用追踪，UI 明示边界。
      const sandboxBefore = new Set(cliSandbox.list().map((e) => e.path));
      const r = await cliRunner.run(task);
      if (task?.turnId) {
        for (const e of cliSandbox.list()) {
          if (!sandboxBefore.has(e.path))
            turnFiles.record(task.turnId, { kind: "sandbox", path: e.path });
        }
      }
      return r;
    },
    log,
    auditSink: gateAuditSink(cliSecurity),
    isAllowed: (kind, capability) => cliSecurity.isAllowed(kind, capability),
    // P3：主进程显式启用限时确认、按通道隔离的多队列、一次性凭据与严格 id 匹配。
    multiQueue: true,
    strictMismatch: true,
    requireToken: true,
    onEvent: (ev) => {
      // Task 13：工作运行的待确认项同步转成审批卡事件（带 id/token/expiresAt/preview）。
      try {
        workControl?.onGateEvent?.(ev);
      } catch (e) {
        log("work 审批事件转发失败：" + (e?.message || e));
      }
      // 设备级事件：广播给每个窗口的 AI 面板；渲染层按 cli-confirm 类型更新确认卡片
      for (const id of windows.allIds?.() || [])
        windows.send(id, "omnibox:aichat-event", { ...ev, windowId: id });
    },
  });
  const workApproval = createWorkApproval({ cliGate });
  function sandboxHostPath() {
    const packaged = process.resourcesPath
      ? join(process.resourcesPath, "sandbox-host", "mbx-sandbox-host.exe")
      : "";
    if (packaged && existsSync(packaged)) return packaged;
    return join(process.cwd(), "dist", "sandbox-host", "mbx-sandbox-host.exe");
  }
  let workRuntimeProvider = null;
  function getWorkRuntimeProvider() {
    if (!workRuntimeProvider) {
      const root = userDataDir();
      workRuntimeProvider = createWorkRuntimeProvider({
        dir: join(root, "work-runs"),
        protectedRoots: [
          join(root, "aichat"),
          join(root, "roundtable"),
          join(root, "account"),
          join(root, "flags"),
          join(root, "work-runs"),
        ],
        approval: workApproval,
        turnFiles,
        workGateRunners,
        // Task 13：runtime / tool registry 事件统一经控制面去重、补 work-state 后广播给窗口。
        events: {
          emit: (ev) => {
            try {
              workControl?.onRuntimeEvent?.(ev);
            } catch (e) {
              log("work 事件转发失败：" + (e?.message || e));
            }
          },
        },
        extensionFactories: [
          ({
            config: workConfig,
            pathPolicy,
            turnFiles: ledger,
            workGateRunners: gateRunners,
            runStore,
          }) => {
            const descriptors = [];
            const service = createWorkspaceService({
              root: workConfig.workspaceRoot,
              pathPolicy,
              log,
            });
            if (isFeatureEnabled?.("agent.workspaceToolsV2") === true) {
              descriptors.push(...createWorkspaceReadDescriptors({ service }));
            }
            let rollback = null;
            if (isFeatureEnabled?.("agent.patchTransactionsV2") === true) {
              const transaction = createPatchTransactionStore({
                root: workConfig.workspaceRoot,
                backupRoot: join(root, "work-runs", "backups"),
                journalRoot: join(root, "work-runs", "patch-journal"),
                pathPolicy,
                turnFiles: ledger,
                log,
              });
              descriptors.push(...createPatchToolDescriptors({ transaction, gateRunners }));
              // Task 13：控制面的 workRollback 按 runId 回滚该运行的全部补丁事务。
              rollback = (runId) => transaction.rollbackRun({ runId });
            }
            let processRegistry = null;
            let desktopSemantic = null;
            if (isFeatureEnabled?.("agent.processTools") === true) {
              const nativeSandbox = isFeatureEnabled?.("agent.nativeSandbox") === true;
              const sandboxHost = nativeSandbox
                ? createWinHost({ exePath: sandboxHostPath(), log })
                : null;
              processRegistry = createProcessRegistry({
                workspaceRoot: workConfig.workspaceRoot,
                pathPolicy,
                outputRoot: join(root, "work-runs", "processes"),
                sandboxHost,
                sandbox: nativeSandbox
                  ? {
                      enabled: true,
                      scratchRoot: join(root, "work-runs", "sandbox-scratch"),
                      readRoots: [workConfig.workspaceRoot],
                      writeRoots: [workConfig.workspaceRoot],
                      dependenciesRoot: join(root, "work-runs", "sandbox-deps"),
                      // U7-①：声明值保留以便审计/回显；真正下发给宿主的能力用
                      // effectiveNetworkMode() 归一化——allowlist 回落为 off。
                      network: workConfig.network,
                      networkEffective: effectiveNetworkMode(workConfig.network),
                      memoryMb: 1024,
                      cpuPercent: 50,
                    }
                  : null,
                log,
              });
              descriptors.push(
                ...createProcessToolDescriptors({
                  processRegistry,
                  workspaceRoot: workConfig.workspaceRoot,
                  workspaceService: service,
                  runStore,
                  gateRunners,
                }),
              );
            }
            if (
              isFeatureEnabled?.("agent.desktopSemanticTools") === true &&
              workConfig.desktop !== "off"
            ) {
              const desktop = typeof desktopApi === "function" ? desktopApi() : null;
              if (desktop) {
                desktopSemantic = createDesktopSemanticService({ controller: desktop });
                descriptors.push(
                  ...createDesktopSemanticToolDescriptors({ service: desktopSemantic }),
                );
              }
            }
            return {
              extensions: descriptors,
              services: {
                processRegistry,
                runCleanup: (runId) => desktopSemantic?.releaseRun(runId),
                rollback,
              },
            };
          },
        ],
        log,
      });
    }
    return workRuntimeProvider;
  }

  // ---- Task 13：工作模式控制面 ----
  // 控制面只做编排：运行实例来自 provider，审批走同一 cliGate，会话由下面三个适配函数对接。
  function workWorkspaceRoot(windowId, convId) {
    try {
      const info = workspace?.info?.()?.workspace;
      const path = info && typeof info === "object" ? info.path : info;
      if (path) return String(path);
    } catch {
      /* 无工作空间时退回每个对话的私有 scratch */
    }
    const set = convSetFor(windowId);
    const cid = String(convId || set?.state?.().active || "default");
    const safeConv = cid.replace(/[^a-zA-Z0-9_-]/g, "_");
    const scratch = join(userDataDir(), "work-scratch", String(windowId), safeConv);
    try {
      mkdirSync(scratch, { recursive: true });
    } catch {
      /* 建目录失败交给 normalizeWorkConfig 报错 */
    }
    return scratch;
  }

  /** 找到当前持有该运行的活动会话（暂停/恢复/停止要同时驱动会话的模型循环）。 */
  function findWorkSession(runId) {
    const rid = String(runId || "");
    if (!rid) return null;
    for (const set of convSets.values()) {
      for (const item of set.brief()) {
        const session = set.get(item.id)?.session;
        if (!session) continue;
        const st = session.state?.() || {};
        if (st.workRuntime === true && st.workRunId === rid) return session;
      }
    }
    return null;
  }

  /** 本轮受控文件变更（补丁台账），供控制面变更区展示。 */
  function workChangedFiles(run) {
    const turnId = String(run?.turnId || "");
    if (!turnId) return [];
    let list = [];
    try {
      list = turnFiles.list(turnId) || [];
    } catch {
      list = [];
    }
    const out = [];
    for (const item of list) {
      if (item?.kind !== "patch") continue;
      const p = String(item.target || item.path || "");
      if (p) out.push({ path: p, change: "modified" });
    }
    return out;
  }

  function startWorkRun({ windowId, runId, goal, config: workConfig, convId } = {}) {
    const set = convSetFor(windowId);
    const targetConvId = String(convId || set?.state?.().active || "");
    const session = sessionIn(windowId, targetConvId || undefined);
    if (!session) return { ok: false, code: "NO_SESSION", error: "找不到当前窗口的对话会话" };
    const st = session.state?.() || {};
    if (st.running)
      return { ok: false, code: "RUN_BUSY", error: "当前对话正在执行中，先停止或等待结束" };
    // 只用 publicState 判就绪（不含密钥）；secrets() 仅保留给会话 config 回调一处使用。
    const pub = config.publicState?.() || {};
    if (!pub.endpoint || !pub.model) {
      return { ok: false, code: "NO_MODEL", error: "先在上方配置 API 地址与模型" };
    }
    // 显式启动工作运行：工作模式开关未开时同步打开（驾驶模式占用时会被会话拒绝）。
    if (!st.workEnabled && typeof session.setWorkEnabled === "function") {
      const enabled = session.setWorkEnabled(true);
      if (enabled && enabled.ok === false) {
        return {
          ok: false,
          code: "WORK_BLOCKED",
          error: String(enabled.error || "无法开启工作模式"),
        };
      }
    }
    const reasoningLevel =
      workConfig?.reasoning && workConfig.reasoning !== "auto" ? workConfig.reasoning : undefined;
    let promise;
    try {
      promise = session.send({ text: goal, runId, workConfig, reasoningLevel });
    } catch (error) {
      return { ok: false, code: "START_FAILED", error: String(error?.message || error) };
    }
    Promise.resolve(promise)
      .then((r) => {
        if (r && r.ok === false)
          log("work:start 会话结束于失败：" + String(r.error || r.code || "unknown"));
      })
      .catch((e) => log("work:start 会话异常：" + String(e?.message || e)));
    return { ok: true, convId: targetConvId };
  }

  workControl = createWorkControl({
    provider: () => getWorkRuntimeProvider(),
    gate: cliGate,
    isEnabled: () => {
      try {
        return isFeatureEnabled?.("agent.workRuntimeV2") === true;
      } catch {
        return false;
      }
    },
    // 原生 AppContainer 沙箱开启且不是完整权限档时，运行才是真正隔离的。
    isolation: () => {
      try {
        return isFeatureEnabled?.("agent.nativeSandbox") === true;
      } catch {
        return false;
      }
    },
    workspaceRootFor: (windowId, convId) => workWorkspaceRoot(windowId, convId),
    activeRun: (windowId) => {
      const session = sessionIn(windowId);
      const st = session?.state?.() || {};
      if (!st.workRunId) return null;
      return {
        runId: String(st.workRunId),
        convId: String(convSetFor(windowId)?.state?.().active || ""),
      };
    },
    findSession: (runId) => findWorkSession(runId),
    startRun: (input) => startWorkRun(input),
    changedFiles: (run) => workChangedFiles(run),
    emit: (event) => {
      for (const id of windows.allIds?.() || []) {
        windows.send(id, "omnibox:aichat-event", { ...event, windowId: id });
      }
    },
    log,
  });

  // 首次进入时后台探测一次（不阻塞启动）；延后到首帧之后，避免探测子进程拖慢启动
  setTimeout(() => void cliRegistry.refresh(), 1500);

  // ---- CLI-Anything P4：安装设备级执行器到进程枢纽 ----
  // 外部 AI（HTTP / MCP / CLI）经 hub 调用同一份 executor；gate 与 registry
  // 就是上面内置对话共用的实例，所以写操作仍进同一个 pending、仍只由 UI 确认。
  // installCliHub 只暴露 call，confirm/halt/resume 不在外部可见的面上。
  // runAction 缺省（如多窗口自检只验证 IPC 隔离）时不装 hub：内置对话不受影响，
  // 外部 cliCall 会得到 CLI_NOT_READY，而不是构造期抛错。
  const cliExecutor =
    typeof runAction === "function"
      ? createCliExecutor({
          runAction,
          gate: cliGate,
          registry: cliRegistry,
          sources: cliSources,
          security: cliSecurity,
          targetCapabilities: cliRunner.templates,
          origin: "ui",
        })
      : null;
  const hub = cliExecutor
    ? installCliHub({ call: (tool, args, opts) => cliExecutor.call(tool, args, opts) })
    : null;

  // P2-B：本地系统通知（默认关闭）。无 Notification 能力时降级为 UNSUPPORTED，
  // 只发任务名与状态，不携带命令串 / 参数 / 返回值正文。
  let notifier = null;
  try {
    notifier = createNotifier({ file: join(userDataDir(), "aichat", "notify.json"), log });
  } catch (e) {
    log("本地通知不可用，已降级：" + (e?.message || e));
  }

  /** 一次任务运行的通知投影；missed / 重复 jobId+lastRunAt 由 notifier 自行过滤。 */
  function notifyAutomationRun(jobId, r) {
    if (!notifier) return;
    const status = String(r?.status || "");
    const kind =
      status === "pending" ? "pending" : r?.ok === false || status === "failed" ? "failed" : "done";
    notifier.maybeNotify({
      kind,
      jobId,
      at: Number(r?.job?.lastRunAt) || Date.now(),
      name: r?.job?.name || "",
      status,
    });
  }

  // ---- 阶段4：本地定时自动化（设备级单例）----
  // 到点只经 executor 的 automation origin 调用，复用同一确认闸；模块不持有 confirm，
  // mutating 任务进 pending 后只能由用户在 UI 确认，定时任务无法自确认。
  // 执行器不可用（如多窗口自检缺 runAction）时降级为空操作，不影响对话启动。
  let automation = null;
  try {
    automation = createAutomationStore({
      file: join(userDataDir(), "automation", "jobs.db"),
      skillBindings: cliSkillBindings,
      run: async (job) => {
        if (!cliExecutor)
          return { ok: false, code: "EXECUTOR_UNAVAILABLE", msg: "CLI 执行器不可用" };
        return cliExecutor.call("cli_run", { cmd: job.cmdText }, { origin: AUTOMATION_ORIGIN });
      },
      log,
    });
    // S2 启动漏跑恢复：默认 skip 不补跑，只有 missedPolicy='run' 的任务补一次。
    void automation
      .recoverMissed()
      .catch((e) => log("[automation] 漏跑恢复失败：" + (e?.message || e)));
    // 15 秒扫描一次到期任务；unref 避免拖住进程退出。tick 内每条失败独立降级。
    const automationTimer = setInterval(() => {
      void automation
        .tick()
        .then((results) => {
          for (const r of results || []) notifyAutomationRun(r?.id, r);
        })
        .catch((e) => log("[automation] tick 失败：" + (e?.message || e)));
    }, 15_000);
    automationTimer.unref?.();
    // close 时同时停表 + 关库，避免自检/关窗后残留句柄（Windows 下相关目录才能删净）。
    const baseClose = automation.close.bind(automation);
    automation.close = () => {
      clearInterval(automationTimer);
      baseClose();
    };
  } catch (e) {
    log("本地自动化不可用，已降级：" + (e?.message || e));
  }

  /**
   * P2-B：对话工具与面板共用同一 automation 实例。只做白名单转发 + 结果投影，
   * 不在这里拼命令、不做确认——mutating 的 pending 由既有 UI 确认卡处理。
   */
  const automationCall = (name = "", args = {}) => {
    if (!automation)
      return { ok: false, code: "AUTOMATION_UNAVAILABLE", error: "本机定时自动化不可用" };
    switch (name) {
      case "automation_list":
        return { ok: true, jobs: automation.list().map(publicAutomationJob) };
      case "automation_create":
        return automation.add(args);
      case "automation_pause":
        return automation.toggle(args.id, args.enabled);
      case "automation_run":
        return Promise.resolve(automation.fire(args.id)).then((r) => {
          notifyAutomationRun(args.id, r);
          return r;
        });
      case "automation_history":
        return automation.history(args.id, args.limit);
      default:
        return { ok: false, code: "UNKNOWN_TOOL" };
    }
  };

  const noWorkspace = {
    ok: false,
    code: "NO_WORKSPACE",
    error: "当前没有工作空间，请先在 @ 菜单里选择一个文件夹",
  };

  /**
   * P8/W1：把一轮工作事件聚合成一条过程记录，done/error 时落盘。
   * 事件已由 ConversationSet 补上 convId；W1 起收集工具参数与结果正文，
   * 正文在 session emitTrace 与 process-log.record 两处均已脱敏 + 限长。
   */
  function aggregateProcess(ev) {
    if (!ev || typeof ev !== "object" || !ev.convId) return;
    const t = String(ev.type || "");
    const convId = String(ev.convId);
    if (t === "user" && ev.turnId) {
      procActive.set(convId, {
        turnId: String(ev.turnId),
        at: Date.now(),
        status: "done",
        plan: [],
        steps: [],
        reasoning: "",
        artifactIds: [],
      });
      return;
    }
    const cur = procActive.get(convId);
    if (!cur) return;
    if (t === "plan" && Array.isArray(ev.steps)) {
      cur.plan.push(...ev.steps.map((s) => String(s ?? "")));
    } else if (t === "reasoning" && ev.text) {
      cur.reasoning += String(ev.text);
    } else if (t === "tool_trace") {
      cur.steps.push({
        _seq: ev.seq, // 仅内存对齐用，process-log.record 白名单不落盘
        tool: ev.tool,
        round: ev.round,
        ms: ev.ms,
        ok: ev.ok,
        code: ev.code,
        source: ev.source,
        cached: ev.cached,
        chars: ev.chars,
        target: ev.target,
      });
    } else if (t === "process_detail") {
      // W1：正文旁路事件，不进 UI。按 seq 找到刚 push 的 step 补正文。
      const step = Number.isFinite(ev.seq) ? cur.steps.find((s) => s?._seq === ev.seq) : null;
      if (step) {
        if (ev.argText !== undefined) step.argText = ev.argText;
        if (ev.resultText !== undefined) step.resultText = ev.resultText;
      }
    } else if (t === "artifact" && ev.artifactId) {
      cur.artifactIds.push(String(ev.artifactId));
    } else if (t === "done" || t === "error" || (t === "abort" && ev.turnId)) {
      if (ev.turnId) cur.turnId = String(ev.turnId);
      cur.status = t === "done" ? "done" : t === "error" ? "error" : "abort";
      cur.answerChars = Math.max(0, String(ev.text || "").length);
      cur.fileChanges = Number(ev.fileChanges) || 0;
      // done 事件在 windows.send 里才补 fileChanges，这里先按台账实时取
      if (cur.turnId) cur.fileChanges = turnFiles.list(cur.turnId).length;
      procActive.delete(convId);
      processLog.record(convId, cur);
    }
  }

  /** 某窗口的会话集合（按窗口号隔离，与既有结构一致） */
  function convSetFor(windowId) {
    const id = Number(windowId);
    if (!Number.isFinite(id) || id <= 0) return null;
    const existing = convSets.get(id);
    if (existing) return existing;
    const set = createConversationSet({
      history: openConvHistory(),
      factory: ({ onEvent, initialTurns, convId }) => {
        // P0-B：产物归属到当前对话；事件经 ConversationSet 自动补 convId。
        const recordArtifact = (payload = {}) => {
          const proj = docArtifactProjection({
            format: payload.format,
            content: payload.content,
            title: String(payload.title || ""),
            source: payload.source || "",
          });
          const r = artifactBridge.record({
            convId,
            ...payload,
            content: proj.content,
            source: proj.source,
            sourceLabel: proj.source,
          });
          if (r.ok) {
            attachBinaryFile({
              artifactId: r.artifactId,
              convId,
              r: {
                ok: true,
                path: payload.filePath,
                name: payload.fileName,
                mime: payload.mime,
                bytes: payload.bytes,
              },
            });
            onEvent({
              type: "artifact",
              artifactId: r.artifactId,
              title: String(payload.title || "").slice(0, 120),
              kind: payload.kind || "report",
              source: proj.source,
              turnId: payload.turnId || "",
              truncated: !!r.truncated,
            });
          }
          return r;
        };
        // P2-A：委派状态按对话隔离；manager 受控 API 通过惰性回调取，启动闸复用同一 cliGate。
        let activeDelegateRunId = null;
        const managerForDelegate = () => (typeof delegateApi === "function" ? delegateApi() : null);
        // Task 14：每个会话一个委派协调器（父 runId 用 convId），负责级联取消与审计；
        // 外部可注入共享实例。纯逻辑层，不注入时也不改变 P2-A 既有行为。
        const delegation =
          workDelegation ||
          createDelegation({
            platform: process.platform === "win32" ? "win32" : "posix",
            root: String(userDataDir || ""),
            log: (m) => log(m),
          });
        const delegateParentId = "aichat:" + String(convId || id).slice(0, 60);
        const asDelegateResult = (r = {}) => ({
          ok: r.ok !== false,
          code: r.code,
          runId: r.runId,
          status: r.status || r.state?.status,
          summary: r.summary || r.state?.summary || r.state?.lastSummary,
          artifactIds:
            r.artifactIds ||
            (Array.isArray(r.tasks) ? r.tasks.map((t) => t?.artifact).filter(Boolean) : []),
          reason: r.reason,
        });
        const pushDelegateEvent = (runId, status, summary, artifactIds = []) => {
          onEvent({
            type: "delegate",
            convId,
            runId,
            status: String(status || "").slice(0, 24),
            summary: String(summary || "").slice(0, 1000),
            artifactIds: artifactIds.slice(0, 20).map(String),
          });
        };
        const delegateGate = async ({ goal, turnId, signal, runId }) => {
          const submitted = cliGate.submit({
            browserAction: { action: "delegate-start", params: { goal } },
            mutating: true,
            app: "manager",
            cmd: "delegate-start",
            cmdText: "委派子任务 · " + String(goal).slice(0, 60),
            label: "委派子任务到项目群",
            source: "delegate",
            capability: "write-user",
            level: "write-user",
            reason: "委派会启动项目群自动化并可能触发外部执行，需你确认",
            origin: "aichat:" + id,
            turnId,
            runId,
            convId,
            argv: ["delegate-start"],
          });
          if (!submitted.ok) return submitted;
          onEvent({ type: "notice", code: "CONFIRM_PENDING", gateId: submitted.id, turnId });
          const terminal = await cliGate.waitTerminal(submitted.id, 330000, signal || null);
          if (terminal.code === "ABORTED")
            cliGate.reject({ id: submitted.id, reason: "用户已停止任务" });
          return terminal.ok === false
            ? { ok: false, code: terminal.code || "REJECTED", msg: terminal.msg }
            : { ok: true, gateId: submitted.id };
        };
        const delegateCall = async (args = {}) => {
          const api = managerForDelegate();
          if (!api) return { ok: false, code: "DELEGATE_UNAVAILABLE", error: "项目群委派不可用" };
          if (args.action === "start") {
            if (activeDelegateRunId) {
              // UI 侧也可能直接停掉子 run；先核对终态再决定是否真的 BUSY，避免残留占位。
              const prior = api.delegateStatus(activeDelegateRunId);
              const priorStatus = String(prior?.state?.status || "");
              const terminal =
                priorStatus === "done" ||
                priorStatus === "failed" ||
                priorStatus === "interrupted" ||
                priorStatus === "timeout";
              if (terminal) activeDelegateRunId = null;
              else return { ok: false, code: "DELEGATE_BUSY", error: "已有委派任务在进行" };
            }
            const r = await api.delegateStart({
              goal: args.goal,
              ...(args.role
                ? { manualTasks: [{ title: args.goal, assigneeName: args.role }] }
                : {}),
            });
            const out = projectDelegateResult(asDelegateResult(r));
            if (r?.ok && r.runId) {
              activeDelegateRunId = String(r.runId);
              // Task 14：登记子运行到协调器；写路径为空 = 仅审计/级联，不额外收窄既有权限。
              try {
                delegation.start({
                  parentRunId: delegateParentId,
                  runId: activeDelegateRunId,
                  goal: args.goal,
                  role: args.role,
                  parentConfig: {},
                  config: {},
                  writePaths: [],
                });
              } catch {
                /* 委派账本失败不得影响已批准的启动 */
              }
              pushDelegateEvent(r.runId, out.status || "running", out.summary, out.artifactIds);
            }
            return out;
          }
          if (args.action === "status") {
            const runId = args.runId || activeDelegateRunId;
            if (!runId) return { ok: false, code: "NO_RUN", error: "当前没有委派任务" };
            const r = api.delegateStatus(runId);
            const out = projectDelegateResult(asDelegateResult(r));
            pushDelegateEvent(runId, out.status || "pending", out.summary, out.artifactIds);
            return out;
          }
          if (args.action === "stop") {
            const runId = args.runId || activeDelegateRunId;
            if (!runId) return { ok: false, code: "NO_RUN", error: "当前没有委派任务" };
            const r = await api.delegateStop(runId, "immediate");
            activeDelegateRunId = null;
            const out = projectDelegateResult(asDelegateResult(r));
            pushDelegateEvent(
              runId,
              "interrupted",
              out.summary || "用户已停止委派",
              out.artifactIds,
            );
            return out;
          }
          return { ok: false, code: "BAD_ACTION" };
        };
        const onStop = () => {
          // Task 14：父停止先经协调器级联取消（含审计），再停 manager run。
          try {
            delegation.cancelParent(delegateParentId, "aichat-parent-stopped");
          } catch {
            /* best effort */
          }
          const api = managerForDelegate();
          if (!activeDelegateRunId || !api) return;
          const runId = activeDelegateRunId;
          activeDelegateRunId = null;
          void Promise.resolve(api.delegateStop(runId, "immediate")).catch(() => {});
          pushDelegateEvent(runId, "interrupted", "主任务已停止，子委派同步终止", []);
        };

        // 会话配置只在真正创建/发送会话时构造：此时再取记忆库句柄（懒打开）。
        const memory = getMemory();
        return createAiChatSession({
          convId,
          // failover：会话拿有序候选链（主进程专用，含明文 key；绝不进 publicState）。
          // 单连接时链长为 1，callModel 自动退化为原单 endpoint 行为。
          initialTurns,
          // S10b：回退时按轮次恢复受控文件；只传 turnId，台账内容不出主进程
          fileRollback: (turnId) => turnFiles.rollback(turnId),
          config: () => ({ ...config.secrets(), chain: chainForSession() }),
          // P2-A：档位起点取持久化值，failover 成功后回写、切换时给失败档位打冷却
          getModelIndex: () => {
            const n = modelState ? modelState.state().index : 0;
            return n;
          },
          onModelUsed: ({ index }) => {
            if (modelState) modelState.setIndex(index);
          },
          onModelSwitched: ({ from, label }) => {
            if (modelState) modelState.markCooldown(label || from);
          },
          activeWc: () =>
            (typeof windows.activeWcFor === "function" && windows.activeWcFor(id)) || activeWc?.(),
          tabId: () =>
            typeof windows.activeTabIdFor === "function" ? windows.activeTabIdFor(id) : null,
          workRuntimeEnabled: () => {
            try {
              return isFeatureEnabled?.("agent.workRuntimeV2") === true;
            } catch {
              return false;
            }
          },
          desktopEnabled: () => {
            try {
              const desktop = typeof desktopApi === "function" ? desktopApi() : null;
              return desktop?.isEnabled?.() === true && desktop?.isHalted?.() !== true;
            } catch {
              return false;
            }
          },
          workFeatureEnabled: (key) => {
            try {
              return isFeatureEnabled?.(key) === true;
            } catch {
              return false;
            }
          },
          workRuntimeFactory: ({ config: workConfig, dispatcher }) =>
            getWorkRuntimeProvider().createRuntime({
              config: workConfig,
              dispatcher,
            }),
          workScratchRoot: () => {
            const safeConv = String(convId || "default").replace(/[^a-zA-Z0-9_-]/g, "_");
            const scratch = join(userDataDir(), "work-scratch", String(id), safeConv);
            mkdirSync(scratch, { recursive: true });
            return scratch;
          },
          runAction,
          agentEnabled,
          cliGate,
          cliRegistry,
          // P2-B：工作模式内的定时任务工具；与 automation:* IPC 共用同一实例。
          automationCall,
          // P2-A：受控委派入口 + 启动闸 + 停止级联；manager 通过 delegateApi 惰性取。
          delegateCall,
          delegateGate,
          onStop,
          // P1-B：浏览器写动作命中高风险词时投同一确认闸，用户批准后才真正执行。
          // P4-A（A2）：投递后异步等待终态（确认执行/拒绝/过期/失败），把真实结果回灌模型，
          // 不再把 pending 当终态——模型能据结果继续下一步或如实总结。超时略大于闸过期时间，
          // 确保 EXPIRED 终态先到；abort/pause 与等待的联动见 P4-D。
          browserActionGate: async ({ name, action, params, word, turnId, signal, runId }) => {
            const label = `浏览器${name === "type_text" ? "输入" : "点击"}（命中「${word}」）`;
            const submitted = cliGate.submit({
              browserAction: { action, params },
              mutating: true,
              app: "browser",
              cmd: action,
              cmdText: label,
              label,
              source: "browser",
              capability: "write-user",
              level: "write-user",
              reason: "该操作命中高风险词（提交/支付/登录/删除等），需你确认后才执行",
              origin: "aichat:" + id,
              turnId,
              runId,
              convId,
              argv: [name, action],
            });
            if (!submitted.ok) return submitted;
            // P0-A：投递后把该对话标为「待确认」；终态由闸 done 事件恢复
            onEvent({ type: "notice", code: "CONFIRM_PENDING", gateId: submitted.id, turnId });
            const terminal = await cliGate.waitTerminal(submitted.id, 330000, signal || null);
            // P4-D：用户点「停止」时主动丢弃该 pending，避免之后点旧卡片触发幽灵执行；
            // reject 会 emit done(ok:false) 让 UI 卡片同步成「已拒绝/已停止」。
            if (terminal.code === "ABORTED")
              cliGate.reject({ id: submitted.id, reason: "用户已停止任务" });
            return {
              ok: terminal.ok !== false,
              id: submitted.id,
              code: terminal.code,
              msg: terminal.msg,
              text: terminal.text,
              confirmed: terminal.code !== "EXPIRED" && terminal.code !== "TIMEOUT",
              note:
                terminal.code === "EXPIRED" || terminal.code === "TIMEOUT"
                  ? "用户未在限时内确认，操作未执行"
                  : terminal.ok === false
                    ? "用户拒绝或操作失败，未产生效果"
                    : "用户已确认，操作已执行；请据结果继续或如实总结",
            };
          },
          // P3：工作模式交付终检——失败动作未清零却宣称完成即标 pending。
          workFinalCheck: createWorkFinalCheck(),
          // S3a：本机提示词技能只作上下文注入，不挂载任何执行工具
          // P1-A1：用户级开关只过滤提示词注入，不改工具表、不碰执行面。
          localSkillsPrompt: () =>
            localSkillsPrompt(
              getLocalSkills().skills.filter((s) => localSkillState.isEnabled(s.id)),
            ),
          // P1-A2：专家人设只叠加 system 文本，不授权任何工具。
          personaPrompt: () => personaStore.prompt(),
          // P1-B：项目级上下文（项目规则覆盖全局），切工作区即重载。
          projectPrompt: () => {
            projectContextState();
            return project.contextBlock();
          },
          // P1：每回合一次的上下文摘要（hash / 计数，无正文 / 无路径）
          contextInfo: () => {
            const ps = personaStore.state();
            const enabled = getLocalSkills().skills.filter((s) =>
              localSkillState.isEnabled(s.id),
            ).length;
            const proj = typeof projectContextState === "function" ? projectContextState() : {};
            return {
              personaId: ps.activeId,
              personaHash: ps.personaHash,
              skillsEnabled: enabled,
              projectRules: Number(proj.rules) || 0,
            };
          },
          // 阶段3/5：只读注入本机记忆文本块；本轮查询词只用于本地评分，写入走独立 IPC
          memoryContext: memory ? ({ query } = {}) => memory.contextBlock({ query }) : () => "",
          // S1：模型侧两个只读工具 + 压缩前静默沉淀；写权限仍不在模型手里
          memorySearch: memory
            ? ({ query, limit } = {}) => memory.rankedSearch(query, { limit })
            : () => ({ ok: false, code: "UNAVAILABLE", error: "本机长期记忆不可用" }),
          memoryGet: memory
            ? ({ id } = {}) => memory.get(id)
            : () => ({ ok: false, code: "UNAVAILABLE", error: "本机长期记忆不可用" }),
          memoryFlush: memory
            ? ({ userTexts } = {}) => flushFromMessages(userTexts, memory)
            : () => ({ ok: true, added: [], rejected: [], scanned: 0 }),
          // S6 工作空间：只在用户显式选过文件夹后才挂工具；索引 / 分块读都在主进程完成
          workspaceInfo: () => (workspace ? workspace.info() : noWorkspace),
          workspacePrompt: () => (workspace ? workspace.prompt() : ""),
          workspaceList: (args = {}) => (workspace ? workspace.list(args) : noWorkspace),
          workspaceSearch: (args = {}) => (workspace ? workspace.search(args) : noWorkspace),
          workspaceRead: (args = {}) => (workspace ? workspace.read(args) : noWorkspace),
          // docgen：模型主动把内容写成 md / docx / pdf（只写工作空间，同名不覆盖）
          // P0-B：成功落盘后自动登记为产物；产物区不可用也不影响文档写入成功。
          docSave: docgen
            ? async (args = {}) => {
                const r = await docgen.save(args);
                if (!r?.ok) return r;
                const ar = recordArtifact({
                  title: String(args.title || r.fileName || "AI 文档").slice(0, 120),
                  kind: "report",
                  content: args.content,
                  format: r.format || args.format,
                  filePath: r.path,
                  fileName: r.name,
                  mime: r.mime,
                  bytes: r.bytes,
                  source: "doc_save",
                  sourceLabel: "doc_save",
                });
                // P3-A2：二进制文档只回文件名与 id，绝不把 path 回给模型
                if (r.format === "xlsx" || r.format === "pptx")
                  return {
                    ok: true,
                    format: r.format,
                    name: r.name,
                    bytes: r.bytes,
                    mime: r.mime,
                    artifactId: ar?.artifactId || "",
                  };
                return r;
              }
            : undefined,
          // S3b 联网检索：只读、白名单出站，隐私筛查在纯模块内 fail-closed
          webSearch: ({ query, engine, limit } = {}) => webSearch({ query, engine, limit }),
          webFetch: ({ url, maxChars } = {}) => webFetch({ url, maxChars }),
          // S3b 补丁：只生成预览并投递到同一确认闸；模型拿不到 approve 参数。
          // 闸拒绝时立刻丢弃预览，避免一次性 id 泄漏后被复用。
          applyPatchPrepare: ({ patch, turnId, runId } = {}) => {
            const prepared = applyPatchStore.prepare(patch, { turnId });
            if (!prepared.ok) return prepared;
            const p = prepared.preview;
            const submitted = cliGate.submit({
              applyPatch: { id: prepared.id },
              mutating: true,
              app: "apply-patch",
              cmd: "write",
              cmdText:
                "apply-patch write " +
                p.file +
                " (+" +
                p.added.length +
                "/-" +
                p.removed.length +
                ")",
              label: "写入补丁：" + p.file,
              source: "local",
              capability: "write-user",
              level: "write-user",
              reason: "模型提交的文件补丁，必须由用户在面板确认",
              origin: "aichat:" + id,
              turnId,
              runId,
              convId,
              preview: { file: p.file, added: p.added, removed: p.removed },
              argv: [prepared.id, p.file],
            });
            if (!submitted.ok) {
              applyPatchStore.discard(prepared.id);
              return submitted;
            }
            onEvent({ type: "notice", code: "CONFIRM_PENDING", gateId: submitted.id, turnId });
            return {
              ok: true,
              pending: true,
              id: submitted.id,
              preview: p,
              note: submitted.note,
            };
          },
          // factory 传入的 onEvent 由 ConversationSet 包装（会自动加 convId），
          // 再由 ConversationSet 的 onEvent 统一发回该窗口，事件只发一次
          onEvent,
          onLog: log,
        });
      },
      onEvent: (ev) => {
        // P8/W1：在事件送到 UI 前聚合工作过程。process_detail 带正文，只落盘、
        // 绝不透传渲染层（正文不经 UI 的 IPC 通道，S9 事件流隐私契约不变）。
        if (ev?.type === "process_detail") {
          aggregateProcess(ev);
          return;
        }
        aggregateProcess(ev);
        return windows.send(id, "omnibox:aichat-event", {
          ...ev,
          windowId: id,
          // 本轮受控文件变更数：UI 挂在用户气泡上提示，内容/路径不出主进程日志
          ...(ev?.type === "done" && ev?.turnId
            ? { fileChanges: turnFiles.list(ev.turnId).length }
            : {}),
        });
      },
      onLog: log,
    });
    convSets.set(id, set);
    return set;
  }

  /** 兼容旧调用：取某窗口的活动会话 */
  function sessionFor(windowId) {
    return convSetFor(windowId)?.active()?.session || null;
  }

  const uiHandler = (fn) => async (event, arg) => {
    if (!assertTrustedSender(event).ok) return denyObj;
    try {
      return await fn(arg || {}, windows.idForSender(event.sender));
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  };

  // Task 13：工作控制面 IPC（work:*）全部经 registerUiHandler 注册，只接受可信 UI 帧。
  registerWorkHandlers({ registerUiHandler, uiHandler, control: workControl });

  ipcMain.handle("aichat:config-get", async (e) =>
    assertTrustedSender(e).ok ? await config.publicStateAsync() : null,
  );
  /**
   * P2-B：token 用量只读汇总（本次运行所有窗口 / 对话的累计）。
   * 只聚合 prompt / completion / calls 三个数字，不下发端点、密钥或对话正文。
   * 端点全会话都没回 usage 时 reported=false，UI 显示「端点未返回」而不是 0。
   */
  ipcMain.handle("aichat:usage-summary", (e) => {
    if (!assertTrustedSender(e).ok) return null;
    let prompt = 0;
    let completion = 0;
    let calls = 0;
    let conversations = 0;
    for (const set of convSets.values()) {
      const st = set.state();
      for (const c of Array.isArray(st?.conversations) ? st.conversations : []) {
        const u = c?.usage || {};
        prompt += Number(u.prompt) || 0;
        completion += Number(u.completion) || 0;
        calls += Number(u.calls) || 0;
        conversations += 1;
      }
    }
    return { prompt, completion, calls, conversations, reported: calls > 0 };
  });
  registerUiHandler(
    "aichat:config-set",
    uiHandler(async (patch = {}) =>
      config.update({
        // CLI-Anything 按需调用开关；默认 true，false 回退旧 11 工具表
        cliAnything: patch.cliAnything,
        // S12b：联网开关，默认关闭；只影响工具挂载，不改任何出站白名单
        webSearchEnabled: patch.webSearchEnabled,
        // 旧式单连接字段（兼容旧调用方）
        endpoint: patch.endpoint,
        model: patch.model,
        apiKey: patch.apiKey,
        // 多连接：切换不重填 Key；新增/更新连接时 apiKey 只在这里入保险库
        activeId: patch.activeId,
        connection: patch.connection,
        removeConnectionId: patch.removeConnectionId,
        reasoningLevel: patch.reasoningLevel,
      }),
    ),
  );
  /** 按 convId 取会话；不传则取活动对话（兼容旧调用方） */
  function sessionIn(windowId, convId) {
    const set = convSetFor(windowId);
    if (!set) return null;
    const c = convId ? set.get(String(convId)) : set.active();
    return c?.session || null;
  }

  registerUiHandler(
    "aichat:send",
    uiHandler(async ({ text, withPage, convId, refs, reasoningLevel } = {}, windowId) => {
      const set = convSetFor(windowId);
      // 发送时若指定了别的对话，先切过去（ send 前对话未在执行才允许）
      if (convId && set && !set.switchTo(String(convId)).ok)
        return { ok: false, error: "无法切换到该对话（可能正在执行）" };
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      // 首条消息自动命名对话
      if (set && set.active() && set.active().title === "新对话") {
        const t = clampTitle(
          String(text || "")
            .replace(/\s+/g, " ")
            .slice(0, 24),
        );
        if (t) set.rename(set.active().id, t);
      }
      return s.send({
        text: String(text || ""),
        withPage: !!withPage,
        refs,
        reasoningLevel,
      });
    }),
  );
  registerUiHandler(
    "aichat:stop",
    uiHandler(async ({ convId } = {}, windowId) => {
      sessionIn(windowId, convId)?.stop();
      return { ok: true };
    }),
  );
  registerUiHandler(
    "aichat:pause",
    uiHandler(async ({ convId } = {}, windowId) => {
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      return s.pause();
    }),
  );
  registerUiHandler(
    "aichat:resume",
    uiHandler(async ({ convId } = {}, windowId) => {
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      return s.resume();
    }),
  );
  registerUiHandler(
    "aichat:clear",
    uiHandler(async ({ convId } = {}, windowId) => {
      sessionIn(windowId, convId)?.clear();
      return { ok: true };
    }),
  );
  registerUiHandler(
    "aichat:set-work",
    uiHandler(async ({ enabled, convId } = {}, windowId) => {
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      return s.setWorkEnabled(!!enabled);
    }),
  );

  // ---- P1-A1：本地提示词技能（写入 / 开关 / 只读预览）----
  // 只影响 system 里的提示词清单；render 层无法指定落盘路径、无法碰到执行面。
  registerUiHandler(
    "aichat:local-skill-list",
    uiHandler(async () => {
      rescanLocalSkills();
      const ls = getLocalSkills();
      const skills = ls.skills.map((s) => ({
        ...s,
        enabled: localSkillState.isEnabled(s.id),
      }));
      return { skills, rejected: ls.rejected, state: localSkillState.snapshot() };
    }),
  );
  registerUiHandler(
    "aichat:local-skill-create",
    uiHandler(async (args = {}) => {
      const r = localSkillStore.create(args);
      if (!r.ok) return r;
      rescanLocalSkills();
      return { ...r, state: localSkillState.snapshot() };
    }),
  );
  registerUiHandler(
    "aichat:local-skill-update",
    uiHandler(async ({ id, ...patch } = {}, windowId) => {
      const r = localSkillStore.update(id, patch);
      if (!r.ok) return r;
      rescanLocalSkills();
      return { ...r, state: localSkillState.snapshot() };
    }),
  );
  registerUiHandler(
    "aichat:local-skill-remove",
    uiHandler(async ({ id } = {}, windowId) => {
      const r = localSkillStore.remove(id);
      if (!r.ok) return r;
      rescanLocalSkills();
      return { ...r, state: localSkillState.snapshot() };
    }),
  );
  registerUiHandler(
    "aichat:local-skill-read",
    uiHandler(async ({ id } = {}, windowId) => localSkillStore.read(id)),
  );
  registerUiHandler(
    "aichat:local-skill-set",
    uiHandler(async ({ id, enabled } = {}, windowId) => localSkillState.setEnabled(id, enabled)),
  );

  // ---- P1-A2：专家人设 + 上下文摘要 ----
  registerUiHandler(
    "aichat:persona-list",
    uiHandler(async () => personaStore.state()),
  );
  registerUiHandler(
    "aichat:persona-set",
    uiHandler(async ({ id } = {}, windowId) => {
      const active = convSetFor(windowId)?.state().active;
      if (active?.running) return { ok: false, code: "BUSY", msg: "任务进行中，不能切换专家" };
      return personaStore.setActive(id);
    }),
  );
  registerUiHandler(
    "aichat:context-state",
    uiHandler(async () => {
      const ps = personaStore.state();
      const enabled = getLocalSkills().skills.filter((s) => localSkillState.isEnabled(s.id)).length;
      const proj = projectContextState();
      return {
        personaId: ps.activeId,
        personaHash: ps.personaHash,
        skillsEnabled: enabled,
        projectRules: Number(proj.rules) || 0,
      };
    }),
  );
  registerUiHandler(
    "aichat:project-context",
    uiHandler(async () => projectContextState()),
  );

  // ---- 多对话管理 ----
  registerUiHandler(
    "aichat:conv-list",
    uiHandler(async ({ status, group, q } = {}, windowId) => {
      const s = convSetFor(windowId)?.state();
      if (!s) return null;
      const needle = String(q || "")
        .trim()
        .toLowerCase();
      const conversations = s.conversations.filter(
        (c) =>
          (!status || c.status === String(status)) &&
          (!group || c.taskGroup === String(group)) &&
          (!needle ||
            String(c.title || "")
              .toLowerCase()
              .includes(needle)),
      );
      return { ...s, conversations };
    }),
  );
  // ---- V4 任务步骤（复用会话载体；零新域、零 main 接线）----
  // 步骤落库时顺带把会话标成 task，避免「先建任务再标类型」造成两处状态不同步。
  registerUiHandler(
    "task:steps-save",
    uiHandler(async ({ convId, steps } = {}, windowId) => {
      const h = openConvHistory();
      return h ? h.saveSteps(String(convId || ""), steps) : { ok: false, error: "对话历史不可用" };
    }),
  );
  registerUiHandler(
    "task:steps-list",
    uiHandler(async ({ convId } = {}, windowId) => {
      const h = openConvHistory();
      return { ok: true, steps: h ? h.listSteps(String(convId || "")) : [] };
    }),
  );
  registerUiHandler(
    "task:step-update",
    uiHandler(async ({ convId, seq, patch } = {}, windowId) => {
      const h = openConvHistory();
      return h
        ? h.updateStep(String(convId || ""), Number(seq), patch)
        : { ok: false, error: "对话历史不可用" };
    }),
  );
  registerUiHandler(
    "aichat:conv-create",
    uiHandler(async ({ title } = {}, windowId) => convSetFor(windowId)?.create(title) || null),
  );
  registerUiHandler(
    "aichat:conv-switch",
    uiHandler(
      async ({ convId } = {}, windowId) =>
        convSetFor(windowId)?.switchTo(String(convId || "")) || { ok: false, error: "无会话" },
    ),
  );
  registerUiHandler(
    "aichat:conv-rename",
    uiHandler(
      async ({ convId, title } = {}, windowId) =>
        convSetFor(windowId)?.rename(String(convId || ""), title) || { ok: false, error: "无会话" },
    ),
  );
  registerUiHandler(
    "aichat:conv-remove",
    uiHandler(async ({ convId } = {}, windowId) => {
      const id = String(convId || "");
      const r = convSetFor(windowId)?.remove(id) || { ok: false, error: "无会话" };
      if (r?.ok) processLog.removeConv(id);
      return r;
    }),
  );
  /** P8：某对话的工作过程记录（只读，元数据与脱敏摘要，绝不返回正文） */
  registerUiHandler(
    "aichat:process-list",
    uiHandler(async ({ convId } = {}, _windowId) => processLog.list(String(convId || ""))),
  );
  registerUiHandler(
    "aichat:conv-patch",
    uiHandler(
      async ({ convId, patch } = {}, windowId) =>
        convSetFor(windowId)?.patch(String(convId || ""), patch || {}) || {
          ok: false,
          error: "无会话",
        },
    ),
  );
  registerUiHandler(
    "aichat:conv-history",
    uiHandler(async ({ convId } = {}, windowId) => {
      const set = convSetFor(windowId);
      if (!set) return { ok: false, code: "NO_SESSION" };
      return set.historyFor(String(convId || ""));
    }),
  );

  // ---- 新一轮 P0-B：置顶 / 分组 / 最近查看 ----
  // 分组 CRUD 走设备级单例 convHistory；单对话动作走 convSetFor（patch 内已有 running 拒绝）。
  const groupStore = () => openConvHistory();
  registerUiHandler(
    "aichat:group-list",
    uiHandler(async () => groupStore()?.listGroups() || []),
  );
  registerUiHandler(
    "aichat:group-create",
    uiHandler(
      async ({ name } = {}) => groupStore()?.createGroup(name) || { ok: false, code: "NO_STORE" },
    ),
  );
  registerUiHandler(
    "aichat:group-action",
    uiHandler(async ({ action, id, name } = {}, windowId) => {
      const store = groupStore();
      if (!store) return { ok: false, code: "NO_STORE" };
      const key = String(id || "");
      if (action === "rename") return store.renameGroup(key, name);
      if (action === "remove") return store.removeGroup(key);
      if (action === "pin") return store.setGroupPinned(key, !!name);
      return { ok: false, code: "BAD_ACTION" };
    }),
  );
  registerUiHandler(
    "aichat:conv-pin",
    uiHandler(
      async ({ convId, pinned } = {}, windowId) =>
        convSetFor(windowId)?.patch(String(convId || ""), { pinned: !!pinned }) || {
          ok: false,
          error: "无会话",
        },
    ),
  );
  registerUiHandler(
    "aichat:conv-group",
    uiHandler(
      async ({ convId, groupId } = {}, windowId) =>
        convSetFor(windowId)?.patch(String(convId || ""), { groupId: String(groupId || "") }) || {
          ok: false,
          error: "无会话",
        },
    ),
  );
  registerUiHandler(
    "aichat:conv-read",
    uiHandler(async ({ convId } = {}, windowId) => {
      const set = convSetFor(windowId);
      if (!set) return { ok: false, error: "无会话" };
      return { ok: set.markViewed(String(convId || "")) };
    }),
  );

  // ---- 阶段1：AI 内容资产索引（跨对话只读投影，供「我的内容」面板）----
  // 聚合设备级会话 + 各会话产物 + 二进制登记；只回 id/title/kind/来源/时间，
  // 正文与路径仍走 artifact-preview / artifact-open 的逐对话门面，不走这里。
  // P1：3D 导出登记只记归因字段，落在 userData 下，供「我的内容」回溯。
  let model3dRegistry = null;
  try {
    model3dRegistry = createModel3DRegistry({
      file: join(userDataDir(), "model3d", "exports.jsonl"),
      log,
    });
  } catch (e) {
    log("3D 导出登记不可用：" + (e?.message || e));
  }

  const assetIndex = createAssetIndex({
    listConversations: () => convHistory?.list() || [],
    listArtifacts: (convId) => artifactBridge.list({ convId }),
    listBinaryMeta: () => fileArtifacts?.listPublic?.() || [],
    listModel3D: () => model3dRegistry?.listPublic?.() || [],
    log,
  });
  registerUiHandler(
    "aichat:asset-list",
    uiHandler(async () => assetIndex.list()),
  );

  // P0 网页截图 → 3D 面板：只走本地域模块，零出网、只写 AI 工作空间。
  // 顶层 IPC 门面保持 12 键（通道落在 workspace 域，见 preload），main.mjs 零改动。
  const model3dService = createModel3DService({
    workspacePath: () => workspace?.info?.()?.workspace?.path || null,
    log,
    onExported: (entry) => model3dRegistry?.record?.(entry),
  });
  // 网页真实 3D 模型抓取：候选 URL 由主进程网络观察提供，下载复用页面会话。
  // 只接受「当前页面实际加载过」的候选 URL，杜绝渲染层传任意地址。
  let modelCaptureSvc = null;
  if (modelCapture && typeof modelCapture.fetchBytes === "function") {
    try {
      modelCaptureSvc = createModelCapture({
        fetchBytes: modelCapture.fetchBytes,
        workspacePath: () => workspace?.info?.()?.workspace?.path || null,
        // 复用 service 的路径安全校验：越界 / 同名都不放过
        resolveTarget: ({ ext, filename }) =>
          model3dService.resolveTargets({ filename, format: "glb", ext }),
        fs: nodeFs,
        path: nodePath,
      });
    } catch (e) {
      log("网页 3D 抓取初始化失败：" + (e?.message || e));
    }
  }
  const currentWcId = () => {
    const wc = typeof activeWc === "function" ? activeWc() : null;
    return wc && !wc.isDestroyed?.() ? wc.id : 0;
  };

  registerUiHandler("model3d:status", uiHandler(async () => {
    const s = model3dService.status();
    const candidates = modelCapture?.listSightings
      ? modelCapture.listSightings(currentWcId())
      : [];
    return { ...s, captureReady: !!modelCaptureSvc, candidates };
  }));
  registerUiHandler(
    "model3d:export",
    uiHandler(async (args = {}) => {
      // 抓取模式：从页面候选里取真实 GLB，原样落盘 + 可选转 OBJ，不经过本地几何生成
      if (args.capture === true) {
        if (!modelCaptureSvc) return { ok: false, error: "当前环境不支持网页 3D 抓取" };
        const wcId = currentWcId();
        const candidates = modelCapture?.listSightings ? modelCapture.listSightings(wcId) : [];
        const allowed = candidates.some((c) => c.url === args.url);
        if (!allowed)
          return { ok: false, code: "NOT_A_CANDIDATE", error: "该地址不是当前页面加载过的模型" };
        const res = await modelCaptureSvc.capture({
          url: args.url,
          filename: args.filename,
          convertObj: args.convertObj === true,
        });
        if (res.ok) {
          try {
            model3dRegistry?.record?.({
              name: res.files?.[0]?.name || "网页3D模型",
              kind: "web-capture",
              format: "glb",
              bytes: res.files?.reduce((n, f) => n + (f.bytes || 0), 0) || 0,
              files: (res.files || []).map((f) => f.name),
              createdAt: new Date().toISOString(),
            });
          } catch {
            /* 登记失败不影响结果 */
          }
        }
        return res;
      }
      const input = {
        dataUrl: args.dataUrl,
        format: args.format,
        filename: args.filename,
        params: args.params,
      };
      // preview=true 只返回几何，不落盘：渲染层预览与最终导出共用同一几何函数
      return args.preview === true
        ? model3dService.previewGeometry(input)
        : model3dService.exportModel(input);
    }),
  );

  // ---- P0-B：产物 / 变更只读门面，跨对话一律 NOT_FOUND ----
  function artifactConv(windowId, convId) {
    const set = convSetFor(windowId);
    if (!set) return null;
    const id = String(convId || set.active()?.id || "");
    return set.has(id) ? id : null;
  }
  registerUiHandler(
    "aichat:artifact-list",
    uiHandler(async ({ convId } = {}, windowId) => {
      const id = artifactConv(windowId, convId);
      return id ? artifactBridge.list({ convId: id }) : { ok: false, code: "NOT_FOUND" };
    }),
  );
  registerUiHandler(
    "aichat:artifact-preview",
    uiHandler(async ({ convId, id, limit } = {}, windowId) => {
      const taskId = artifactConv(windowId, convId);
      return taskId ? artifactBridge.preview(id, taskId, limit) : { ok: false, code: "NOT_FOUND" };
    }),
  );
  registerUiHandler(
    "aichat:artifact-review",
    uiHandler(async ({ convId, id, action, note } = {}, windowId) => {
      const taskId = artifactConv(windowId, convId);
      return taskId
        ? artifactBridge.review(id, action, taskId, note)
        : { ok: false, code: "NOT_FOUND" };
    }),
  );

  // ---- 新一轮 P0-A：全局搜索。只回投影，不回绝对路径 / 产物正文 / 令牌 ----
  // 数据源按调用时的 windowId 动态注入，避免多窗口串会话；搜索器本身无状态。
  function searchFor(windowId) {
    return createChatSearch({
      listConvs: () => convSetFor(windowId)?.state()?.conversations || [],
      historyFor: (id) => convSetFor(windowId)?.historyFor(String(id)) || { ok: false },
      listArtifacts: (id) => artifactBridge.list({ convId: id }),
      filesForProject: () => {
        try {
          return typeof workspace?.filesForProject === "function"
            ? workspace.filesForProject()
            : [];
        } catch {
          return [];
        }
      },
      log,
    });
  }
  registerUiHandler(
    "aichat:search",
    uiHandler(async ({ q, scope, convId, limit } = {}, windowId) => {
      if (!convSetFor(windowId)) return { ok: false, code: "NO_SESSION" };
      // 带 convId 时先做归属校验；渲染层不能借搜索探别的对话
      if (convId && !artifactConv(windowId, convId)) return { ok: false, code: "NOT_FOUND" };
      return searchFor(windowId).search({ q, scope, convId, limit });
    }),
  );
  // ---- P3-B：任务包导出 / 导入。路径只由主进程的系统对话框产生 ----
  registerUiHandler(
    "aichat:pack-export",
    uiHandler(async ({ convId } = {}, windowId) => {
      const id = artifactConv(windowId, convId);
      if (!id) return { ok: false, code: "NOT_FOUND" };
      if (!dialog?.showSaveDialog || !getWin) return { ok: false, code: "DIALOG_UNAVAILABLE" };
      const summary = convHistory?.exportSummary?.(id) || { id, title: "AI 对话" };
      const turns = convSetFor(windowId)?.historyFor(id)?.turns || [];
      const listed = artifactBridge.list({ convId: id });
      const pack = buildPack({
        conv: { summary, turns },
        artifacts: listed?.ok ? listed.items || [] : [],
      });
      const ser = serializePack(pack);
      if (!ser.ok) return ser;
      const res = await dialog.showSaveDialog(getWin() || undefined, {
        title: "导出 AI 任务包",
        defaultPath: "AI-任务包.aichatpack",
        filters: [{ name: "AI 任务包", extensions: ["aichatpack"] }],
        properties: ["showOverwriteConfirmation"],
      });
      if (res.canceled || !res.filePath) return { ok: true, canceled: true };
      try {
        writeFileSync(res.filePath, ser.text, { mode: 0o600 });
      } catch (e) {
        return { ok: false, error: String(e?.message || e).slice(0, 200) };
      }
      return {
        ok: true,
        name: basename(res.filePath),
        bytes: ser.bytes,
        skipped: pack.skipped,
      };
    }),
  );
  registerUiHandler(
    "aichat:pack-import",
    uiHandler(async (_arg, windowId) => {
      const set = convSetFor(windowId);
      if (!set) return { ok: false, code: "NO_SESSION" };
      if (!dialog?.showOpenDialog || !getWin) return { ok: false, code: "DIALOG_UNAVAILABLE" };
      const res = await dialog.showOpenDialog(getWin() || undefined, {
        title: "导入 AI 任务包",
        filters: [{ name: "AI 任务包", extensions: ["aichatpack", "json"] }],
        properties: ["openFile"],
      });
      if (res.canceled || !res.filePaths?.length) return { ok: true, canceled: true };
      let parsed;
      try {
        parsed = parsePack(readFileSync(res.filePaths[0]));
      } catch (e) {
        return { ok: false, code: "READ_FAILED", error: String(e?.message || e).slice(0, 200) };
      }
      if (!parsed.ok) return parsed;
      const imported = set.importConversation(parsed.value.conversation);
      if (!imported.ok) return imported;
      const wid = Number(windowId);
      if (Number.isFinite(wid) && wid > 0)
        windows.send(wid, "omnibox:aichat-event", {
          type: "notice",
          code: "PACK_IMPORTED",
          convId: imported.id,
          kept: imported.kept,
          windowId: wid,
        });
      return {
        ok: true,
        convId: imported.id,
        title: imported.title,
        status: imported.status,
        kept: imported.kept,
        artifactCount: parsed.value.artifacts.length,
      };
    }),
  );

  // ---- P3-A2：二进制产物的本机文件动作。只传 artifactId，路径不出主进程 ----
  registerUiHandler(
    "aichat:artifact-open-folder",
    uiHandler(async ({ convId, id } = {}, windowId) => {
      const taskId = artifactConv(windowId, convId);
      if (!taskId) return { ok: false, code: "NOT_FOUND" };
      const resolved = fileArtifacts?.resolve(id, taskId) || { ok: false, code: "NOT_FOUND" };
      if (!resolved.ok) return resolved;
      try {
        const { shell } = await import("electron");
        shell.showItemInFolder(resolved.path);
        return { ok: true, name: resolved.name };
      } catch (e) {
        return {
          ok: false,
          code: "SHELL_UNAVAILABLE",
          error: String(e?.message || e).slice(0, 200),
        };
      }
    }),
  );
  registerUiHandler(
    "aichat:artifact-open",
    uiHandler(async ({ convId, id } = {}, windowId) => {
      const taskId = artifactConv(windowId, convId);
      if (!taskId) return { ok: false, code: "NOT_FOUND" };
      const resolved = fileArtifacts?.resolve(id, taskId) || { ok: false, code: "NOT_FOUND" };
      if (!resolved.ok) return resolved;
      try {
        const { shell } = await import("electron");
        const code = await shell.openPath(resolved.path);
        // openPath 成功返回空串，非空即为错误描述
        if (code) return { ok: false, code: "OPEN_FAILED", error: String(code).slice(0, 200) };
        return { ok: true, name: resolved.name };
      } catch (e) {
        return {
          ok: false,
          code: "SHELL_UNAVAILABLE",
          error: String(e?.message || e).slice(0, 200),
        };
      }
    }),
  );
  registerUiHandler(
    "aichat:artifact-save-file",
    uiHandler(async ({ convId, id } = {}, windowId) => {
      const taskId = artifactConv(windowId, convId);
      if (!taskId) return { ok: false, code: "NOT_FOUND" };
      const resolved = fileArtifacts?.resolve(id, taskId) || { ok: false, code: "NOT_FOUND" };
      if (!resolved.ok) return resolved;
      if (!dialog?.showSaveDialog || !getWin) return { ok: false, code: "DIALOG_UNAVAILABLE" };
      const ext = String(resolved.name || "")
        .split(".")
        .pop()
        .toLowerCase();
      const res = await dialog.showSaveDialog(getWin() || undefined, {
        title: "另存产物文件",
        defaultPath: resolved.name,
        filters: [
          { name: (ext ? ext.toUpperCase() : "文件") + " 文件", extensions: [ext || "*"] },
          { name: "所有文件", extensions: ["*"] },
        ],
        properties: ["showOverwriteConfirmation"],
      });
      if (res.canceled || !res.filePath) return { ok: true, canceled: true };
      try {
        copyFileSync(resolved.path, res.filePath);
        return { ok: true, name: basename(res.filePath) };
      } catch (e) {
        return { ok: false, error: String(e?.message || e).slice(0, 200) };
      }
    }),
  );

  /**
   * 对话回退：按可见轮次下标截断会话。running 中由 session 拒绝；
   * 持久化由 conversations.mjs 监听 rollback 事件整段替换，UI 由同事件重放日志。
   */
  registerUiHandler(
    "aichat:rollback",
    uiHandler(async ({ convId, turnIndex } = {}, windowId) => {
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      return s.rollback(turnIndex);
    }),
  );
  registerUiHandler(
    "aichat:compact",
    uiHandler(async ({ convId } = {}, windowId) => {
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      return s.compact();
    }),
  );
  /**
   * C4 工作模式经验蒸馏：显式调用，不烧模型 token。
   * 只读可见 turn 文本（不含工具原文/端点/密钥），失败与纠正信号经 C3 脱敏归一后落盘；
   * 写盘失败返回错误但不影响会话，调用方下次仍可重试。
   */
  registerUiHandler(
    "aichat:distill",
    uiHandler(async ({ convId } = {}, windowId) => {
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      const turns = s
        .transcript()
        .map((t) => ({ role: String(t?.role || ""), text: String(t?.text || "") }));
      const goal = String(turns.find((t) => t.role === "user")?.text || "").slice(0, 200);
      const result = distill({ kind: "chat", turns, goal, workEnabled: s.state().workEnabled });
      if (!result.ok || !result.rules.length)
        return {
          ok: true,
          skipped: true,
          distilled: [],
          reason: result.reason,
          rules: ruleStore.load(),
        };
      try {
        const rules = ruleStore.persist([...ruleStore.load(), ...result.rules]);
        log("经验蒸馏写入 " + result.rules.length + " 条规则");
        return {
          ok: true,
          skipped: false,
          distilled: result.distilled,
          reason: result.reason,
          rules,
        };
      } catch (e) {
        return {
          ok: false,
          code: "RULE_WRITE_FAILED",
          error: String(e?.message || e).slice(0, 200),
          rules: ruleStore.load(),
        };
      }
    }),
  );

  // ---- 阶段3/5：长期记忆审阅 / 写入 / 更正 / 召回 / 导入导出（同域可信来源校验）----
  // 手工写入与更正来源恒为 user，导入恒为 import：渲染层不能伪造其它系统来源。
  // 记忆库不可用时如实返回 UNAVAILABLE，不伪装成功。
  const memoryUnavailable = () => ({
    ok: false,
    code: "UNAVAILABLE",
    error: "本机长期记忆不可用（缺少 SQLite 后端）",
  });
  registerUiHandler(
    "aichat:memory-list",
    uiHandler(async ({ kind } = {}) =>
      getMemory() ? getMemory().list({ kind }) : memoryUnavailable(),
    ),
  );
  registerUiHandler(
    "aichat:memory-search",
    uiHandler(async ({ query, kind, ranked, limit } = {}) =>
      memory
        ? ranked
          ? getMemory().rankedSearch(query, { kind, limit })
          : getMemory().search(query, { kind })
        : memoryUnavailable(),
    ),
  );
  registerUiHandler(
    "aichat:memory-get",
    uiHandler(async ({ id } = {}) => (getMemory() ? getMemory().get(id) : memoryUnavailable())),
  );
  registerUiHandler(
    "aichat:memory-add",
    uiHandler(async ({ kind, text, ttlDays } = {}) =>
      getMemory() ? getMemory().add({ kind, text, source: "user", ttlDays }) : memoryUnavailable(),
    ),
  );
  registerUiHandler(
    "aichat:memory-recall",
    uiHandler(async ({ query, kind, limit } = {}) =>
      getMemory() ? getMemory().recall(query, { kind, limit }) : memoryUnavailable(),
    ),
  );
  registerUiHandler(
    "aichat:memory-supersede",
    uiHandler(async ({ id, kind, text, ttlDays } = {}) =>
      getMemory()
        ? getMemory().supersede({ id, kind, text, source: "user", ttlDays })
        : memoryUnavailable(),
    ),
  );
  registerUiHandler(
    "aichat:memory-remove",
    uiHandler(async ({ id } = {}) => (getMemory() ? getMemory().remove(id) : memoryUnavailable())),
  );
  registerUiHandler(
    "aichat:memory-clear",
    uiHandler(async () => (getMemory() ? getMemory().clear() : memoryUnavailable())),
  );
  registerUiHandler(
    "aichat:memory-purge-expired",
    uiHandler(async () => (getMemory() ? getMemory().purgeExpired() : memoryUnavailable())),
  );
  registerUiHandler(
    "aichat:memory-export",
    uiHandler(async () => (getMemory() ? getMemory().exportData() : memoryUnavailable())),
  );
  registerUiHandler(
    "aichat:memory-import",
    uiHandler(async ({ payload } = {}) =>
      getMemory() ? getMemory().importData(payload, { source: "import" }) : memoryUnavailable(),
    ),
  );
  registerUiHandler(
    "aichat:memory-stats",
    uiHandler(async () => (getMemory() ? getMemory().stats() : memoryUnavailable())),
  );

  // ---- 阶段4：本地定时自动化 IPC（可信来源校验；只收结构化字段，不收原始命令串）----
  const automationUnavailable = () => ({
    ok: false,
    code: "AUTOMATION_UNAVAILABLE",
    error: "本机定时自动化不可用（缺少 SQLite 后端）",
  });
  registerUiHandler(
    "automation:list",
    uiHandler(async () => (automation ? automation.list() : automationUnavailable())),
  );
  registerUiHandler(
    "automation:add",
    uiHandler(async (raw = {}) =>
      automation
        ? automation.add({
            name: raw.name,
            plugin: raw.plugin,
            cmd: raw.cmd,
            argv: raw.argv,
            schedule: raw.schedule,
          })
        : automationUnavailable(),
    ),
  );
  registerUiHandler(
    "automation:remove",
    uiHandler(async ({ id } = {}) =>
      automation ? automation.remove(id) : automationUnavailable(),
    ),
  );
  registerUiHandler(
    "automation:toggle",
    uiHandler(async ({ id, enabled } = {}) =>
      automation ? automation.toggle(id, enabled) : automationUnavailable(),
    ),
  );
  registerUiHandler(
    "automation:stats",
    uiHandler(async () => (automation ? automation.stats() : automationUnavailable())),
  );
  // 手动触发一次（走同一 executor/gate，mutating 仍进 pending）——用于自检与用户即时运行。
  registerUiHandler(
    "automation:run",
    uiHandler(async ({ id } = {}) => (automation ? automation.fire(id) : automationUnavailable())),
  );
  // S2 运行历史：只读归因字段，面板按任务展开，不回显命令正文
  registerUiHandler(
    "automation:history",
    uiHandler(async ({ id, limit } = {}) =>
      automation ? automation.history(id, limit) : automationUnavailable(),
    ),
  );
  // P2-B：本地通知只读状态 + 显式开关；默认关闭，坏清单 fail-closed。
  registerUiHandler(
    "aichat:notify-state",
    uiHandler(async () => (notifier ? notifier.state() : { ok: false, code: "UNSUPPORTED" })),
  );
  registerUiHandler(
    "aichat:notify-set",
    uiHandler(async ({ enabled } = {}) =>
      notifier ? notifier.set(enabled) : { ok: false, code: "UNSUPPORTED" },
    ),
  );
  // P2-A：委派卡片的停止按钮；只接受 runId，路径 / 回调一律不进主进程。
  registerUiHandler(
    "aichat:delegate-stop",
    uiHandler(async ({ runId } = {}) => {
      const api = typeof delegateApi === "function" ? delegateApi() : null;
      if (!api) return { ok: false, code: "DELEGATE_UNAVAILABLE" };
      const id = String(runId || "").slice(0, 80);
      if (!id) return { ok: false, code: "BAD_RUN" };
      const r = await api.delegateStop(id, "immediate");
      return { ok: r?.ok !== false, runId: id };
    }),
  );
  ipcMain.handle("aichat:state", (e) =>
    assertTrustedSender(e).ok ? convSetFor(windows.idForSender(e.sender))?.state() || null : null,
  );

  // ---- CLI 确认闸 IPC：只读查询走 uiHandler，写确认/急停也走可信来源校验 ----
  registerUiHandler(
    "cli:state",
    uiHandler(async () => cliGate.state()),
  );
  registerUiHandler(
    "cli:apps",
    uiHandler(async () => {
      await cliRegistry.refresh();
      const snap = cliRegistry.snapshot();
      return {
        ...snap,
        plugins: cliPlugins.snapshot(),
        bundled: cliBundled.snapshot(),
        mcp: cliMcpClient.snapshot(),
      };
    }),
  );
  // 右下角扩展面板：只列「当前真实可用」的插件命令与 MCP 工具。
  // 回滚总闸关闭的来源直接不出现；MCP 未连接时只列连接项，不伪造工具。
  registerUiHandler(
    "cli:tool-list",
    uiHandler(async () => {
      await cliBundled.refresh(); // 依赖探测异步，清单查询前重探，避免构造期竞态
      const pluginsAllowed = cliSecurity.isAllowed("plugin");
      const mcpAllowed = cliSecurity.isAllowed("mcp");
      const plugins = pluginsAllowed
        ? cliPlugins.snapshot().installed.map((p) => {
            const app = cliPlugins.appById(p.id);
            return {
              id: p.id,
              name: p.name,
              enabled: p.enabled !== false,
              commands: (p.commands || []).map((c) => ({
                id: p.id + "." + c,
                label: app?.commands?.[c]?.label || c,
                mutating: !!app?.commands?.[c]?.mutating,
              })),
            };
          })
        : [];
      const mcp = mcpAllowed
        ? cliMcpClient.snapshot().configured.map((s) => ({
            id: s.id,
            name: s.name,
            transport: s.transport,
            enabled: s.enabled !== false,
            connected: !!s.connected,
            tools: s.connected
              ? cliMcpClient.toolList(s.id).map((t) => ({
                  id: "mcp." + s.id + "." + t.name,
                  name: t.name,
                  label: t.label || t.name,
                  mutating: true,
                }))
              : [],
          }))
        : [];
      // 内置插件不参与外部回滚；依赖未装的命令仍列出，但 available:false，UI 明确标注不可调用。
      const bundled = cliBundled.snapshot().installed.map((p) => ({
        id: p.id,
        name: p.name,
        bundled: true,
        enabled: p.enabled,
        available: p.available,
        missing: p.missing,
        description: p.description,
        commands: (p.commands || []).map((c) => {
          const app = cliBundled.appById(p.id);
          const def = app?.commands?.[c];
          return {
            id: p.id + "." + c,
            label: def?.label || c,
            mutating: !!def?.mutating,
            available: p.available,
          };
        }),
      }));
      return { plugins, bundled, mcp, rolledBack: !!cliSecurity.state().rolledBack };
    }),
  );
  registerUiHandler(
    "cli:bundled-list",
    uiHandler(async () => {
      // 依赖探测是异步的：清单查询前重探一次，避免构造期竞态导致"已装却显示不可用"。
      await cliBundled.refresh();
      return { plugins: cliBundled.snapshot(), skills: cliBundled.catalog() };
    }),
  );
  // 阶段6：本机技能包审阅 / 开关。写入只改启用 id，随后重建绑定门面；
  // 渲染层拿不到 target / preset，也无法绕过统一确认闸。
  registerUiHandler(
    "cli:local-skills-list",
    uiHandler(async () => {
      const ls = getLocalSkills();
      return {
        skills: ls.skills,
        rejected: ls.rejected,
        roots: ls.roots,
        truncated: ls.truncated,
      };
    }),
  );
  registerUiHandler(
    "cli:skillpacks-list",
    uiHandler(async () => ({
      packs: currentSkillBindings.packs(),
      manifest: cliSkillPacks.snapshot(),
    })),
  );
  registerUiHandler(
    "cli:skillpacks-set",
    uiHandler(async ({ id, enabled } = {}) => {
      const r = cliSkillPacks.setEnabled(id, enabled);
      if (!r.ok) return r;
      rebuildSkillBindings();
      return { ...r, packs: currentSkillBindings.packs() };
    }),
  );
  registerUiHandler(
    "cli:skillpacks-export",
    uiHandler(async () => cliSkillPacks.exportData()),
  );
  registerUiHandler(
    "cli:skillpacks-import",
    uiHandler(async ({ payload } = {}) => {
      const r = cliSkillPacks.importData(payload);
      if (!r.ok) return r;
      rebuildSkillBindings();
      return { ...r, packs: currentSkillBindings.packs() };
    }),
  );
  // 内置插件依赖：状态只读；安装只认白名单 id，走独立受控安装器，不进模型工具面。
  registerUiHandler(
    "cli:deps-state",
    uiHandler(async () => cliDeps.state()),
  );
  registerUiHandler(
    "cli:deps-install",
    uiHandler(async ({ id } = {}) => {
      const r = await cliDeps.install(id);
      void cliBundled.refresh(); // 安装后重探，命令即时恢复可调用
      return r;
    }),
  );
  // 语音输入专用通道：音频 base64 → 应用私有目录 → 隔离 venv 的 faster-whisper 转写。
  // 固定解释器 + 固定代码常量，运行时 HF_HUB_OFFLINE=1 零联网；临时文件用完即删。
  // A：修体积文案、启动清理残留、并发互斥；B：常驻 worker 复用模型，失败回退冷启动。
  const voiceTmpDir = join(userDataDir(), "aichat", "voice-tmp");
  const VOICE_MAX_B64 = 8 * 1024 * 1024; // base64 字符数上限，对应约 6MB 音频
  let voiceBusy = false; // 主进程互斥：多窗口同时点麦克风不会起多个模型进程
  let voiceWorker = null; // 常驻 worker 单例，惰性创建（未用语音功能不占内存）

  // A：启动时清理上次崩溃 / 强杀遗留的临时音频（超过 1 小时的 voice-* 文件）。
  try {
    if (existsSync(voiceTmpDir)) {
      const stale = Date.now() - 60 * 60 * 1000;
      for (const name of readdirSync(voiceTmpDir)) {
        if (!/^voice-/.test(name)) continue;
        const p = join(voiceTmpDir, name);
        try {
          if (statSync(p).mtimeMs < stale) unlinkSync(p);
        } catch {
          /* 单个文件清理失败不影响启动 */
        }
      }
    }
  } catch {
    /* 目录不可读时跳过清理 */
  }

  /** 冷启动回退：worker 不可用（启动失败/环境异常）时仍能用固定代码走完一次转写。 */
  async function voiceColdTranscribe(py, file) {
    const out = await new Promise((resolve) => {
      execFile(
        py,
        ["-c", TRANSCRIBE_CODE, file],
        {
          windowsHide: true,
          timeout: 240000,
          maxBuffer: 4 * 1024 * 1024,
          env: {
            ...process.env,
            HF_HUB_OFFLINE: "1",
            HF_HUB_DISABLE_TELEMETRY: "1",
            PYTHONUTF8: "1",
            PYTHONIOENCODING: "utf-8",
          },
        },
        (err, stdout, stderr) => resolve({ err, stdout, stderr }),
      );
    });
    if (out.err) throw new Error(String(out.stderr || out.err.message).slice(0, 200));
    return String(out.stdout || "").trim();
  }

  registerUiHandler(
    "aichat:voice-transcribe",
    uiHandler(async ({ audio, mime } = {}) => {
      if (voiceBusy) return { ok: false, code: "VOICE_BUSY", error: "上一段语音仍在转写，请稍候" };
      const b64 = String(audio || "");
      if (!b64 || b64.length > VOICE_MAX_B64)
        return { ok: false, error: "音频为空或超过 8MB 上限" };
      if (!/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) return { ok: false, error: "音频数据格式不正确" };
      const py = cliDeps.venvPython();
      if (!existsSync(py) || !(await cliDeps.installed("whisper")))
        return { ok: false, error: "本地语音转写依赖未安装" };
      voiceBusy = true; // 校验通过后才上锁，前置校验失败不占用互斥
      mkdirSync(voiceTmpDir, { recursive: true });
      const ext = String(mime || "").includes("mp4")
        ? "m4a"
        : String(mime || "").includes("ogg")
          ? "ogg"
          : "webm";
      const file = join(
        voiceTmpDir,
        "voice-" + Date.now() + "-" + Math.random().toString(36).slice(2) + "." + ext,
      );
      try {
        writeFileSync(file, Buffer.from(b64, "base64"));
        let text;
        let engine = "worker";
        try {
          if (!voiceWorker || voiceWorker.state().disposed) {
            voiceWorker = createVoiceWorker({
              py,
              spawn,
              onLog: log,
              env: {},
            });
          }
          text = await voiceWorker.transcribe(file);
        } catch (e) {
          // worker 首启 / 崩溃后回退冷启动，保证一次转写仍然能完成。
          log("常驻 worker 不可用，回退冷启动：" + String(e?.message || e).slice(0, 120));
          try {
            voiceWorker?.dispose();
          } catch {
            /* 忽略 */
          }
          voiceWorker = null;
          engine = "cold";
          text = await voiceColdTranscribe(py, file);
        }
        return { ok: true, text, engine };
      } catch (e) {
        return { ok: false, error: String(e?.message || e).slice(0, 200) };
      } finally {
        try {
          unlinkSync(file);
        } catch {
          /* 临时文件已删或从未生成 */
        }
        voiceBusy = false;
      }
    }),
  );
  // 手动调用与模型侧共用 executor/gate：无新执行路径，写操作仍进同一确认闸。
  registerUiHandler(
    "cli:tool-call",
    uiHandler(async ({ target, args } = {}) => {
      const t = String(target || "")
        .trim()
        .toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(t))
        return { ok: false, code: "BAD_TARGET", msg: "工具目标不合法" };
      // MCP 工具的 app id 是 mcp.<server>（第二段也属于 app），不能只取第一段。
      const parts = t.split(".");
      const appId = t.startsWith("mcp.") ? parts.slice(0, 2).join(".") : parts[0];
      if (!cliExecutor || !cliSources.has(appId))
        return { ok: false, code: "UNKNOWN_TOOL", msg: "工具当前不可用" };
      // 内置插件依赖未装时给出可解释的原因，不伪装成未知命令。
      const bundledApp = cliBundled.appById(appId);
      if (bundledApp && !bundledApp.commands[parts[1]]) {
        const p = cliBundled.snapshot().installed.find((x) => x.id === appId);
        return {
          ok: false,
          code: "DEPENDENCY_MISSING",
          msg: "内置插件依赖未安装：" + (p?.missing || []).join("、"),
        };
      }
      const raw = String(args || "").trim();
      if (raw.length > 1000)
        return { ok: false, code: "ARGS_TOO_LONG", msg: "参数过长（上限 1000 字）" };
      try {
        return await cliExecutor.runOne(raw ? t + " " + raw : t);
      } catch (e) {
        return {
          ok: false,
          code: e?.code || "TOOL_CALL_FAILED",
          msg: String(e?.message || e).slice(0, 200),
        };
      }
    }),
  );
  registerUiHandler(
    "cli:tool-result",
    uiHandler(async ({ id } = {}) => cliGate.result(id)),
  );
  registerUiHandler(
    "cli:plugins",
    uiHandler(async () => {
      void cliPlugins.refresh();
      return cliPlugins.snapshot();
    }),
  );
  registerUiHandler(
    "cli:plugin-toggle",
    uiHandler(async ({ id, enabled } = {}) => cliPlugins.setEnabled(id, enabled === true)),
  );
  // P3：MCP 连接只接受用户显式操作。添加后不自动连接，须再点「连接」。
  registerUiHandler(
    "cli:mcp-list",
    uiHandler(async () => ({ ...cliMcpServers.snapshot(), sessions: cliMcpClient.snapshot() })),
  );
  registerUiHandler(
    "cli:mcp-add",
    uiHandler(async (raw = {}) => cliMcpServers.add(raw)),
  );
  registerUiHandler(
    "cli:mcp-remove",
    uiHandler(async ({ id } = {}) => {
      if (cliMcpClient.isConnected(id)) cliMcpClient.disconnect(id);
      return cliMcpServers.remove(id);
    }),
  );
  registerUiHandler(
    "cli:mcp-toggle",
    uiHandler(async ({ id, enabled } = {}) => {
      const r = cliMcpServers.setEnabled(id, enabled === true);
      if (r.ok && !enabled) cliMcpClient.disconnect(id);
      return r;
    }),
  );
  registerUiHandler(
    "cli:mcp-connect",
    uiHandler(async ({ id } = {}) => cliMcpClient.connect(id)),
  );
  registerUiHandler(
    "cli:mcp-disconnect",
    uiHandler(async ({ id } = {}) => cliMcpClient.disconnect(id)),
  );
  registerUiHandler(
    "cli:confirm",
    uiHandler(async ({ id, approve, scope, token, origin } = {}) => ({
      ok: true,
      gate: await cliGate.confirm({ id, approve, scope, token, origin }),
    })),
  );
  registerUiHandler(
    "cli:reject",
    uiHandler(async ({ id, reason } = {}) => ({ ok: true, gate: cliGate.reject({ id, reason }) })),
  );
  registerUiHandler(
    "cli:halt",
    uiHandler(async ({ reason } = {}) => cliGate.halt(reason)),
  );
  registerUiHandler(
    "cli:resume",
    uiHandler(async () => cliGate.resume()),
  );

  // ---- P5 安全加固：回滚总闸与本机审计复核（全部可信来源校验）----
  registerUiHandler(
    "cli:security-state",
    uiHandler(async () => cliSecurity.state()),
  );
  registerUiHandler(
    "cli:security-flag",
    uiHandler(async ({ kind, enabled } = {}) => cliSecurity.setFlag(kind, enabled)),
  );
  registerUiHandler(
    "cli:audit",
    uiHandler(async ({ limit } = {}) => cliSecurity.auditList(limit)),
  );
  registerUiHandler(
    "cli:audit-clear",
    uiHandler(async () => cliSecurity.auditClear()),
  );
  // P4：链完整性、异常统计与用户显式导出；仍只接受可信 UI，外部通道拿不到。
  registerUiHandler(
    "cli:audit-verify",
    uiHandler(async () => cliSecurity.auditVerify()),
  );
  registerUiHandler(
    "cli:audit-stats",
    uiHandler(async () => cliSecurity.auditStats()),
  );
  registerUiHandler(
    "cli:audit-export",
    uiHandler(async () => cliSecurity.auditExport()),
  );
  registerUiHandler(
    "cli:rollback",
    uiHandler(async ({ scope } = {}) => {
      const r = cliSecurity.rollback(scope);
      // 回滚即断：任何档位的回滚都断开 MCP 会话，避免残留连接继续驻留。
      if (r.ok) cliMcpClient.close();
      return r;
    }),
  );
  registerUiHandler(
    "cli:restore-request",
    uiHandler(async ({ scope } = {}) => cliSecurity.restoreRequest(scope)),
  );
  registerUiHandler(
    "cli:restore",
    uiHandler(async (opts = {}) => cliSecurity.restore(opts)),
  );

  return {
    config,
    sessionFor,
    convSetFor,
    cliGate,
    workControl,
    cliRegistry,
    cliPlugins,
    cliBundled,
    cliDeps,
    cliMcpServers,
    cliMcpClient,
    cliMcpPolicy,
    cliSandbox,
    cliSecurity,
    cliSources,
    cliExecutor,
    cliHub: hub,
    get memory() {
      return getMemory();
    },
    automation,
    docgen,
    convHistory,
    sessionCount: () => convSets.size,
    emergencyStop: (reason = "global emergency stop") => {
      let stopped = 0;
      for (const set of convSets.values()) {
        for (const brief of set.brief()) {
          const session = set.get(brief.id)?.session;
          if (!session) continue;
          try {
            if (session.state?.().running) stopped += 1;
            session.stop?.();
          } catch {
            /* continue stopping other sessions */
          }
        }
      }
      let cancelled = 0;
      try {
        cancelled = Number(cliGate.cancelAll(reason)?.cancelled) || 0;
      } catch {
        /* approval cancellation is best effort */
      }
      return { ok: true, reason, stopped, cancelled };
    },
    disposeWindow: (windowId) => {
      const set = convSets.get(Number(windowId));
      set?.dispose();
      convSets.delete(Number(windowId));
      // 最后一个窗口关闭时释放 SQLite 句柄（测试临时目录可清理；新窗口会惰性重开）
      if (!convSets.size && convHistory && !convHistoryClosed) {
        try {
          convHistory.close();
        } catch {
          /* 已关闭 */
        }
        convHistoryClosed = true;
      }
    },
    /** 驾驶模式被开启时关掉活动窗口所有对话的工作模式（共用动作层，不能并发） */
    disableActiveWork: () => {
      const set = convSets.get(Number(windows.idForSender(null)));
      if (!set) return;
      for (const c of set.brief()) {
        if (c.workEnabled) set.get(c.id)?.session?.setWorkEnabled(false);
      }
    },
  };
}
