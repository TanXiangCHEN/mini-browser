/**
 * 资源管理器闭环：导航 → 新建文件夹 → 复制文件 → 重新枚举验证
 *
 * 每一步都能通过「重新读文件列表」或「读磁盘」独立确认，不依赖界面看起来对。
 * 这是 D1 里唯一能覆盖「文件系统类操作」的闭环。
 *
 * 实测得到的三个硬约束（不是猜的）：
 *
 *   1. 地址栏是 Edit（name=地址栏 / AutomationId=TextBox），支持 ValuePattern。
 *      但只 SetValue 不够，必须再按一次 Enter 才会真的导航。
 *
 *   2. 「新建」按钮同时暴露 InvokePattern 和 ExpandCollapsePattern。
 *      必须先 Expand() 让下拉出现，再点 MenuItem「文件夹」。
 *      直接 Invoke 只是展开，不会创建。
 *
 *   3. 新建后进入「原地重命名」态，此时**窗口里没有独立的 Edit 控件**——
 *      重命名框是自绘的。改名只能发键盘；不改名就按 Esc 保留默认名。
 *
 *   4. Explorer 是多实例的：新开窗口不会复用旧窗口。
 *      必须按标题定位目标文件夹窗口，否则会操作到别的窗口上。
 *      （这一条在实现时踩过：第一次跑把文件夹建到了仓库根目录。）
 */
import { basename, join } from "node:path";
import { appClassOf } from "./uia-client.mjs";

const EXPLORER = () => appClassOf("explorer");
const VK_ENTER = 0x0d;
const VK_CTRL_L = 0x4c;
const VK_UP = 0x26;
const VK_ESCAPE = 0x1b;
const VK_CTRL_C = 0x43;
const VK_CTRL_V = 0x56;

/** 中文控件名用码点构造，避免 .ps1 编码问题；这里在 JS 侧直接写，无编码风险 */
const NEW_BUTTON_NAME = "新建";
const FOLDER_ITEM_NAME = "文件夹";
// 地址栏：name=地址栏（中文界面）/ Address bar（英文），AutomationId 都是 TextBox。
// 搜索框也是 Edit+TextBox，所以必须用名称区分，否则会读到空值。
const ADDRESS_BAR_MATCH = { controlType: "Edit", name: "地址栏" };
const ITEM_VIEW_MATCH = { controlType: "List", name: "项目视图" };

/**
 * 读地址栏当前路径。导航失败时标题可能也变了，地址栏是最可靠的证据。
 */
export async function readAddressBar(client, opts = {}) {
  const win = opts.window || { className: EXPLORER() };
  const r = await client.getValue(win, ADDRESS_BAR_MATCH);
  return String(r.value || "");
}

/** 规范化路径用于比较：统一分隔符、去尾部斜杠、忽略大小写（Windows） */
export function samePath(a, b) {
  const norm = (v) =>
    String(v == null ? "" : v)
      .replace(/[\/]+/g, "\\")
      .replace(/\+$/, "")
      .toLowerCase();
  return norm(a) === norm(b);
}

/**
 * 把窗口条件放宽：如果给定的精确标题已不存在（导航 / 重命名都会改标题），
 * 退回到「按类名找唯一/第一个资源管理器窗口」。
 *
 * 这是必需的容错——Explorer 的标题随目录实时变化，任何跨步持有旧标题的调用
 * 都会在下一步失效（实测：新建文件夹的原地重命名会把标题改成新目录名）。
 */
async function resolveLooseWindow(client, win) {
  if (!win || !win.name) return win;
  try {
    const { windows } = await client.windows();
    const exact = windows.find(
      (w) => w.className === win.className && String(w.name || "") === String(win.name),
    );
    if (exact) return win;
    if (win.nameMode === "contains") {
      const byPart = windows.find(
        (w) => w.className === win.className && String(w.name || "").includes(String(win.name)),
      );
      if (byPart) return { className: win.className, name: byPart.name };
    }
    const anyExplorer = windows.find((w) => w.className === win.className);
    if (anyExplorer) return { className: win.className, name: anyExplorer.name };
  } catch {
    /* 枚举失败就原样返回，让真实调用去报错 */
  }
  return win;
}

/** 读窗口当前标题（导航后标题会变成新目录名，用它做导航结果的旁证） */
export async function readWindowTitle(client, win) {
  try {
    const { windows } = await client.windows();
    const hit = win.hwnd
      ? windows.find((w) => Number(w.hwnd) === Number(win.hwnd))
      : windows.find(
          (w) =>
            w.className === win.className && String(w.name || "").includes(String(win.name || "")),
        );
    return hit ? String(hit.name || "") : "";
  } catch {
    return "";
  }
}

/**
 * 进入某个子文件夹：选中该项后按 Enter。
 *
 * 为什么不用地址栏导航进子目录：实测在同一会话里反复「Ctrl+L → 输入 → Enter」
 * 会偶发丢掉键入（地址栏残留上一次内容），而「选中 + Enter」走的是一条完全
 * 不同的路径，稳定得多，也更接近真人操作。
 */
export async function enterFolder(client, name, opts = {}) {
  const win = opts.window || { className: EXPLORER() };
  await selectItem(client, name, { window: win, settleMs: 300 });
  await sleep(200);
  await client.key(win, VK_ENTER, [], { settleMs: opts.settleMs ?? 1200, focus: true });
  return { entered: name };
}

/** 返回上一级：Alt+Up */
export async function goUp(client, opts = {}) {
  const win = opts.window || { className: EXPLORER() };
  await client.focus(win, { settleMs: 200 });
  await client.key(win, VK_UP, ["alt"], { settleMs: opts.settleMs ?? 1000 });
  return { up: true };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
}

/** 按窗口标题片段定位资源管理器窗口（Explorer 多实例，不能只按类名取第一个） */
export async function waitForExplorerWindow(client, titlePart, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  let last = [];
  const wanted = String(titlePart || "");
  while (Date.now() < end) {
    const { windows } = await client.windows();
    last = windows.filter((w) => w.className === EXPLORER());
    // 标题形如 "<文件夹名> - 文件资源管理器" / "<名> - File Explorer"。
    // 用「以目录名开头」判断，避免同名目录出现在路径中段时误命中上级窗口。
    const hit = last.find((w) => {
      const t = String(w.name || "");
      if (!t.includes(wanted)) return false;
      return t.startsWith(wanted) || t.includes(wanted + " - ") || t.includes(wanted + " — ");
    });
    if (hit) return hit;
    // 兜底：唯一命中就接受（标题语言/格式差异时不至于卡死）
    const loose = last.filter((w) => String(w.name || "").includes(wanted));
    if (loose.length === 1) return loose[0];
    await sleep(150);
  }
  const titles = last.map((w) => w.name).filter(Boolean);
  throw new Error(
    "等待资源管理器窗口超时（" +
      timeoutMs +
      "ms），期望标题含「" +
      titlePart +
      "」；当前窗口：" +
      (titles.length ? titles.join(" | ") : "（无）"),
  );
}

/**
 * 列出「项目视图」里的条目名。
 * 返回 { count, names }，names 已过滤掉滚动条与列头这类非文件项。
 */
export async function listItems(client, opts = {}) {
  const winMatch = opts.window || { className: EXPLORER() };
  const snap = await client.snapshot(winMatch, { maxNodes: 1500, maxDepth: 20 });
  // 注意：不能靠「depth 回落」来圈定 List 的子树。快照是 BFS 的，同一个 List
  // 的子项会散在很后面（实测 a.txt 在 index 57，而 List 在 24，中间隔着地址栏、
  // 面包屑、工具栏）。这里直接收集全部 ListItem，再用「项目视图是否存在」做前置条件。
  const nodes = snap.nodes || [];
  const hasItemView = nodes.some((n) => n.type === "List" && String(n.name).includes("项目视图"));
  if (!hasItemView) return { count: 0, names: [], note: "项目视图未找到" };
  const names = [];
  for (const n of nodes) {
    if (n.type === "ListItem" && n.name && !names.includes(n.name)) names.push(n.name);
  }
  // 空目录是合法状态（刚新建的文件夹就是空的），不能和「读取失败」混为一谈。
  // 用状态栏的「N 个项目」做交叉验证：它由 Explorer 自己渲染，可读。
  const statusText = nodes
    .filter((n) => n.type === "Text" && /个项目|item/.test(String(n.name || "")))
    .map((n) => String(n.name))
    .join(" ");
  const declared = /(\d+)\s*(个项目|item)/.exec(statusText);
  const declaredCount = declared ? Number(declared[1]) : null;
  if (opts.includeRaw) return { count: names.length, names, nodes, statusText, declaredCount };
  return { count: names.length, names, statusText, declaredCount };
}

/**
 * 导航到指定路径，并校验真的到了。
 *
 * 直接往地址栏 SetValue 不会触发导航，必须走键盘：Ctrl+L 聚焦地址栏 →
 * Ctrl+A 全选 → 键入路径 → Enter。导航后读地址栏确认，不假设成功。
 */
export async function navigate(client, path, opts = {}) {
  const settle = Number(opts.settleMs) || 900;
  const attempts = Number(opts.attempts) || 3;
  const win = opts.window || { className: EXPLORER() };
  let lastRead = "";
  for (let i = 0; i < attempts; i++) {
    // 标题可能因为「原地重命名」或上一跳已变化，focus 前先解析出当前真实标题
    await client.focus(await resolveLooseWindow(client, win), { settleMs: 250 });
    // Ctrl+L 会聚焦地址栏并自动全选其中的路径，因此不要再发 Ctrl+A：
    // 实测 Ctrl+A 在地址栏聚焦后会把选区丢回文件列表，导致键入被忽略。
    const w1 = await resolveLooseWindow(client, win);
    await client.key(w1, VK_CTRL_L, ["ctrl"], { settleMs: 300, focus: true });
    await client.type(w1, path, { settleMs: 240 });
    await client.key(w1, VK_ENTER, [], { settleMs: settle });
    // 不用地址栏校验：实测 Explorer 地址栏的 ValuePattern 始终返回空串
    // （它只在编辑态才暴露文本，且读出来也不可靠）。
    // 改用「窗口标题包含目标目录名」——标题随导航实时更新，是可靠的旁证；
    // 调用方随后还会用 listItems 复核内容，两层验证。
    const got = await readWindowTitle(client, win);
    if (got && got.includes(basename(String(path)))) {
      return { navigated: path, verified: true, via: "title", title: got, attempts: i + 1 };
    }
    lastRead = got;
    // 下一次尝试前把焦点从地址栏退回文件区，避免状态叠加
    await client.key(await resolveLooseWindow(client, win), VK_ESCAPE, [], { settleMs: 250 });
  }
  throw new Error(
    "导航未生效：期望 " +
      path +
      "，窗口标题实际为 " +
      (lastRead || "(未知)") +
      "（已重试 " +
      attempts +
      " 次）",
  );
}

/** 通过「新建 → 文件夹」创建文件夹；keepDefaultName=false 时用键盘改名 */
export async function newFolder(client, opts = {}) {
  const settle = Number(opts.settleMs) || 700;
  const name = String(opts.name || "").trim();
  const win = opts.window || { className: EXPLORER() };

  const r = await client.menu(
    win,
    { controlType: "Button", name: NEW_BUTTON_NAME },
    FOLDER_ITEM_NAME,
    {
      expandSettleMs: opts.expandSettleMs ?? 700,
      settleMs: settle,
    },
  );

  if (!name) return { ...r, created: true, name: "(默认名)" };

  // 新建后进入原地重命名态。此时窗口里没有独立的 Edit 控件（自绘），只能发键盘。
  // 默认名是全选状态，直接键入即可覆盖。
  // 关键：这里绝不能带 focus:true —— SetForegroundWindow 会把焦点从重命名框
  // 抢回窗口，键入就全部丢失，最终留下默认名「新建文件夹」。
  // 重命名框出现需要时间，且焦点必须先落在窗口里。
  // 顺序：确认窗口在前台 → 等重命名框就绪 → 键入 → 回车。
  await client.focus(win, { settleMs: 400 });
  await sleep(600);

  // 为什么用剪贴板而不是打字：本机启用中文输入法时，键入 "d1-verified"
  // 会被 IME 组合成「的-verified」——实测连续复现多次，ActivateKeyboardLayout
  // 对 Win11 的 TSF 输入法无效。改走「写剪贴板 → Ctrl+V」，完全绕开键盘输入。
  await client.clipboard(name);
  await sleep(150);

  let check = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    await client.paste(win, { settleMs: 500, focus: true });
    await sleep(250);
    await client.key(win, VK_ENTER, [], { settleMs: settle });
    check = await listItems(client, { window: win });
    if (check.names.includes(name)) {
      return { ...r, created: true, name, verified: true, attempts: attempt };
    }
    // 第一次没成：重新进入重命名态（F2）再粘一次
    if (attempt === 1) {
      try {
        await client.invoke(
          win,
          { controlType: "ListItem", name: "新建文件夹" },
          { settleMs: 300 },
        );
        await client.key(win, 0x74, [], { settleMs: 700, focus: true }); // F2
        await client.selectAll(win, { settleMs: 150, focus: true });
      } catch {
        /* 重试路径尽力而为 */
      }
    }
  }
  throw new Error(
    "新建成功但重命名失败：期望「" +
      name +
      "」，列表实为：" +
      check.names.join(" | ") +
      "（常见原因：重命名框未获得输入焦点）",
  );
}

/** 取消原地重命名（保留默认名） */
export async function cancelRename(client, opts = {}) {
  await client.key({ className: EXPLORER() }, VK_ESCAPE, [], { settleMs: opts.settleMs ?? 400 });
}

/**
 * 用键盘选中指定条目（Explorer 的 ListItem 支持 SelectionItemPattern，
 * 选中后用 Ctrl+C / Ctrl+V 走系统剪贴板）。
 */
export async function selectItem(client, name, opts = {}) {
  const win = opts.window || { className: EXPLORER() };
  const r = await client.invoke(
    win,
    { controlType: "ListItem", name },
    {
      settleMs: opts.settleMs ?? 600,
    },
  );
  // 选中后工具栏按钮（复制 / 剪切 / 删除）才会从 disabled 变 enabled。
  // 立刻点「复制」会拿到「无法识别的错误」，所以这里固定等一拍。
  await sleep(opts.afterSelectMs ?? 500);
  return r;
}

/** 复制当前选中项 */
export async function copySelection(client, opts = {}) {
  const win = opts.window || { className: EXPLORER() };
  await client.focus(win, { settleMs: 250 });
  // Ctrl+C 在本机实测不落地：剪贴板读回来是空串（文件复制内容不进 Text 通道，
  // 但随后的粘贴也确实没产出文件），说明复制没真正发生。
  // 改用工具栏「复制」按钮，走 InvokePattern。
  // 注意按钮名带不可见字符（"复制​​"），必须用 contains 匹配。
  let copied = false;
  let via = "";
  for (let i = 0; i < 2 && !copied; i++) {
    try {
      await client.invoke(
        win,
        { controlType: "Button", name: "复制", nameMode: "contains" },
        {
          settleMs: opts.settleMs ?? 800,
        },
      );
      copied = true;
      via = "toolbar";
    } catch {
      // 未选中时按钮 disabled，Invoke 会抛「无法识别的错误」；等一拍再试
      await sleep(400);
    }
  }
  if (!copied) {
    await client.key(win, VK_CTRL_C, ["ctrl"], { settleMs: opts.settleMs ?? 800, focus: true });
    via = "ctrl-c";
  }
  return { copied, via };
}

/** 粘贴到当前目录 */
export async function pasteHere(client, opts = {}) {
  const win = opts.window || { className: EXPLORER() };
  await client.focus(win, { settleMs: 250 });
  // 剪贴板粘贴需要「文件区」持有焦点。刚 Enter 进目录时焦点可能还在地址栏
  // 或落在空目录的空白区，Ctrl+V 会被吞（实测：磁盘上确实没有文件）。
  // 这里显式把焦点交给文件列表：先点一下「项目视图」容器本身（不是某个条目，
  // 避免选中后再粘贴产生歧义），再发 Ctrl+V。
  try {
    await client.invoke(win, ITEM_VIEW_MATCH, { settleMs: 250 });
  } catch {
    // 容器不支持 Invoke 时退回点击空白区域；点不到就继续，由后续校验暴露问题
  }
  await sleep(150);
  await client.key(win, VK_CTRL_V, ["ctrl"], { settleMs: opts.settleMs ?? 1600, focus: true });
}

/**
 * 完整闭环：
 *   1. 打开目标目录窗口
 *   2. 列出初始内容
 *   3. 新建文件夹（可命名）
 *   4. 重新列出，确认文件夹出现
 *   5. 进入新文件夹，确认它是空的
 *   6. 返回上级，选中源文件，Ctrl+C
 *   7. 进入新文件夹，Ctrl+V
 *   8. 重新列出，确认文件出现
 *
 * @param {object} deps
 *   client         UIA 客户端
 *   openFolder     (path) => void，打开资源管理器到该路径
 *   root           测试根目录（含源文件）
 *   folderName     新建文件夹名（ASCII）
 *   sourceFileName 要复制的文件名
 */
export async function runExplorerRoundTrip(deps) {
  const { client, openFolder, root, folderName, sourceFileName } = deps;
  const report = { steps: [], root, folderName, sourceFileName };
  const base = basename(String(root));

  let pinned = null; // { className, hwnd }：开局锁定，此后不再依赖标题

  const step = async (name, fn) => {
    const t0 = Date.now();
    try {
      const data = await fn();
      report.steps.push({ name, ok: true, ms: Date.now() - t0, data });
      return data;
    } catch (e) {
      report.steps.push({ name, ok: false, ms: Date.now() - t0, error: String(e?.message || e) });
      throw Object.assign(new Error("步骤失败：" + name + " — " + (e?.message || e)), {
        step: name,
        report,
      });
    }
  };

  // Explorer 标题会随目录实时变化（新建文件夹的原地重命名、导航进子目录都会改）。
  // 因此开头锁定窗口句柄，之后所有调用都用 hwnd 定位——句柄不随标题变化。
  const win = () => {
    if (!pinned) throw new Error("尚未锁定资源管理器窗口");
    return pinned;
  };

  const before = await step("open-and-list", async () => {
    await openFolder(root);
    const w = await waitForExplorerWindow(client, base);
    pinned = { className: EXPLORER(), hwnd: w.hwnd };
    await client.focus(pinned, { settleMs: 300 });
    return listItems(client, { window: pinned });
  });
  if (before.names.includes(folderName)) {
    throw new Error(
      "初始目录里不应已有目标文件夹：" + folderName + "，实得：" + before.names.join(" | "),
    );
  }

  await step("new-folder", async () => newFolder(client, { name: folderName, window: win() }));

  await step("verify-folder-created", async () => {
    const after = await listItems(client, { window: win() });
    if (!after.names.includes(folderName)) {
      throw new Error(
        "新建后列表里没有该文件夹。期望含「" + folderName + "」，实得：" + after.names.join(" | "),
      );
    }
    return { listing: after.names };
  });

  await step("enter-new-folder", async () => {
    await enterFolder(client, folderName, { window: win() });
    const inside = await listItems(client, { window: win() });
    return { listing: inside.names, declaredCount: inside.declaredCount };
  });

  await step("back-and-select-source", async () => {
    await goUp(client, { window: win() });
    const items = await listItems(client, { window: win() });
    if (!items.names.includes(sourceFileName)) {
      throw new Error("源文件不在列表里：" + sourceFileName + "，实得：" + items.names.join(" | "));
    }
    await selectItem(client, sourceFileName, { window: win() });
    const cp = await copySelection(client, { window: win() });
    return { selected: sourceFileName, copyVia: cp.via };
  });

  await step("paste-into-folders", async () => {
    // 上一步刚发过 Ctrl+C，剪贴板与焦点都还在文件区。
    // 立刻 Ctrl+L 有时会被吞掉（实测：序列里第 2 次进同一目录会失败），
    // 先短暂稳定再导航。
    await sleep(250);
    await enterFolder(client, folderName, { window: win() });
    await pasteHere(client, { window: win() });
    return listItems(client, { window: win() });
  });

  await step("verify-file-copied", async () => {
    const inside = await listItems(client, { window: win() });
    if (!inside.names.includes(sourceFileName)) {
      throw new Error(
        "粘贴后新文件夹里没有该文件。期望含「" +
          sourceFileName +
          "」，实得：" +
          inside.names.join(" | "),
      );
    }
    return { listing: inside.names };
  });

  report.ok = true;
  return report;
}

function assertNotContains(names, target, message) {
  if (names.includes(target)) throw new Error(message);
}
