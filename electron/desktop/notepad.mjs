/**
 * 记事本闭环：写入 → 回读 → 保存 → 重开 → 再校验
 *
 * 这个模块只做一件事，但必须做对——它是 D1 唯一「双重可验证」的演示：
 * 写完立刻回读一次，保存并重开后再读一次，两次都要和预期一致。
 *
 * 实测得到的两个硬约束（不是猜的）：
 *
 *   1. 记事本把换行统一规范化成单个 CR（0x0D）。
 *      CRLF / LF / CR 三种输入，回读都是 `L1\rL2`。
 *      所以比对前必须归一化，否则会「看起来写失败」但实际写对了。
 *
 *   2. Win11 记事本是打包应用（ApplicationFrameHost 机制），
 *      `Start-Process -PassThru` 拿到的 pid 与窗口进程 pid 不同。
 *      因此一律按窗口类名 `Notepad` 定位，不按 pid。
 */
import { createUiaClient, appClassOf } from "./uia-client.mjs";

const NOTEPAD_CLASS = () => appClassOf("notepad");
const DOCUMENT_MATCH = { controlType: "Document" };
const VK_CTRL = 0x11;
const VK_S = 0x53;

/** 把任意换行形式归一成 \n，用于比对（不改变实际写入内容） */
export function normalizeNewlines(text) {
  return String(text ?? "").replace(/\r\n|\r|\n/g, "\n");
}

/**
 * 比对写入内容与实际读回内容。
 * 返回 { ok, expected, actual, firstDiff }，firstDiff 是首个差异的字符位置，
 * 便于「写失败」时立刻定位是换行问题还是内容问题。
 */
export function compareWritten(expected, actual) {
  const e = normalizeNewlines(expected);
  const a = normalizeNewlines(actual);
  if (e === a) return { ok: true, expected: e, actual: a, firstDiff: -1 };
  const n = Math.min(e.length, a.length);
  let i = 0;
  while (i < n && e[i] === a[i]) i++;
  return { ok: false, expected: e, actual: a, firstDiff: i };
}

/** 把期望文本的换行统一成记事本会接受的形式（单个 CR），提高一次写对的概率 */
export function toNotepadText(text) {
  return normalizeNewlines(text).replace(/\n/g, "\r");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
}

/**
 * 打开一个记事本窗口并等它就绪。
 * 用 ShellExecute 方式（spawn explorer 或直接 spawn notepad）打开指定文件，
 * 然后轮询窗口类名，直到出现标题匹配的 Notepad 窗口。
 */
export async function waitForNotepadWindow(client, expectTitlePart, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const { windows } = await client.windows();
    const hit = windows.find(
      (w) =>
        w.className === NOTEPAD_CLASS() &&
        (!expectTitlePart || String(w.name || "").includes(expectTitlePart)),
    );
    if (hit) return hit;
    await sleep(150);
  }
  throw new Error(
    "等待记事本窗口超时（" +
      timeoutMs +
      "ms）" +
      (expectTitlePart ? "，期望标题含 " + expectTitlePart : ""),
  );
}

/**
 * D0-01：把 waitForNotepadWindow 命中的窗口固化为精确匹配条件（hwnd + 类名 + 标题）。
 * ps1 的 Test-Match 支持三者 AND，句柄命中后仍校验类名（G-02 防复用）。
 * 这样 focus/read/write/save/close 全程锁定同一个窗口，不会误操作用户开着的其他记事本。
 * 没有 hwnd 时退回 className + name 匹配，仍比纯类名精确。
 */
export function bindWindow(w, titlePart = "") {
  if (!w) return { className: NOTEPAD_CLASS() };
  const bound = { className: w.className || NOTEPAD_CLASS() };
  // 不用 hwnd：Win11 记事本是 ApplicationFrameHost 打包应用，UIA 顶层元素句柄与
  // 窗口句柄可能不是同一个，按 hwnd 精确匹配会偶发 window not found（实测连跑 5 次中 2 次）。
  // 也不用完整标题 exact：标题在加载文件时会从「记事本」变成「文件名 - 记事本」。
  // 用稳定的标题片段（临时文件名）+ contains，既锁定本窗口又不误伤用户的记事本。
  if (titlePart) {
    bound.name = titlePart;
    bound.nameMode = "contains";
  }
  return bound;
}

/** 读当前 Document 的内容（含换行统计，便于诊断） */
export async function readDocument(client, window) {
  const r = await client.getValue(window || { className: NOTEPAD_CLASS() }, DOCUMENT_MATCH);
  return r;
}

/** 写内容并立刻回读 */
export async function writeDocument(client, text, opts = {}) {
  const payload = opts.preserveNewlines === false ? text : toNotepadText(text);
  const r = await client.setValue(
    opts.window || { className: NOTEPAD_CLASS() },
    DOCUMENT_MATCH,
    payload,
    {
      settleMs: opts.settleMs ?? 400,
    },
  );
  return r;
}

/** Ctrl+S 保存。记事本没有可编程的保存动作，只能走加速键。 */
export async function saveDocument(client, opts = {}) {
  const w = opts.window || { className: NOTEPAD_CLASS() };
  await client.focus(w, { settleMs: 200 });
  await client.key(w, VK_S, ["ctrl"], {
    settleMs: opts.settleMs ?? 600,
  });
}

/**
 * 关闭当前记事本窗口。
 * 未保存时会弹「是否保存」——本模块在保存后调用，并额外容忍一次
 * 「Enter 确认」以处理「另存为」等意外弹窗，但绝不盲目连按。
 */
export async function closeNotepad(client, opts = {}) {
  const r = await client.closeWindow(opts.window || { className: NOTEPAD_CLASS() }, {
    settleMs: 300,
  });
  if (opts.settleMsAfter) await sleep(opts.settleMsAfter);
  return r;
}

/**
 * 完整闭环：打开 → 写入 → 回读校验 → 保存 → 关窗 → 重开 → 再校验
 *
 * @param {object} deps  { client, openFile, sleepMs }
 *   openFile: (path) => void，由调用方提供（Electron 里用 shell.openPath，自检里用 spawn）
 * @returns {object} 每一步的结果，失败时带 step 字段指出卡在哪一步
 */
export async function runNotepadRoundTrip(deps) {
  const { client, openFile, openFileForReopen } = deps;
  const expected = String(deps.text ?? "");
  const settle = Number(deps.settleMs) || 600;
  const report = { steps: [], expected };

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

  const titlePart = deps.titlePart || "";
  let target = null; // D0-01：锁定的目标窗口（类名 + 标题片段），全程复用

  await step("focus", async () => {
    // 连跑时上一轮刚关闭的同名窗口可能仍在过渡态：枚举到后立刻 focus 会
    // window not found。重新枚举并有限重试，每次先让窗口稳定一小段时间。
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const found = await waitForNotepadWindow(client, titlePart, 3000);
        target = bindWindow(found, titlePart);
        report.target = target;
        return await client.focus(target, { settleMs: 250 });
      } catch (e) {
        lastErr = e;
        await sleep(300);
      }
    }
    throw lastErr;
  });

  const firstRead = await step("write", async () => {
    const r = await writeDocument(client, expected, { settleMs: settle, window: target });
    return r;
  });

  await step("verify-after-write", async () => {
    const cmp = compareWritten(expected, firstRead.readBack);
    if (!cmp.ok) {
      const e = new Error(
        "写入后回读不一致（首处差异在第 " +
          cmp.firstDiff +
          " 字符）：期望 " +
          JSON.stringify(cmp.expected.slice(0, 80)) +
          " 实得 " +
          JSON.stringify(cmp.actual.slice(0, 80)),
      );
      e.compare = cmp;
      throw e;
    }
    return { compare: cmp, codepoints: firstRead.codepoints };
  });

  await step("save", async () => {
    await saveDocument(client, { settleMs: settle, window: target });
    return { saved: true };
  });

  await step("close", async () => {
    const r = await closeNotepad(client, {
      window: target,
      settleMsAfter: Number(deps.reopenDelayMs) || 800,
    });
    return r;
  });

  const secondRead = await step("reopen", async () => {
    if (typeof openFileForReopen === "function") await openFileForReopen();
    else if (typeof openFile === "function") await openFile();
    else throw new Error("缺少 openFile / openFileForReopen");
    const found2 = await waitForNotepadWindow(
      client,
      titlePart,
      Number(deps.reopenTimeoutMs) || 10000,
    );
    target = bindWindow(found2, titlePart);
    return readDocument(client, target);
  });

  await step("verify-after-reopen", async () => {
    const cmp = compareWritten(expected, secondRead.value);
    if (!cmp.ok) {
      const e = new Error(
        "重开后内容不一致（首处差异在第 " +
          cmp.firstDiff +
          " 字符）：期望 " +
          JSON.stringify(cmp.expected.slice(0, 80)) +
          " 实得 " +
          JSON.stringify(cmp.actual.slice(0, 80)),
      );
      e.compare = cmp;
      throw e;
    }
    return { compare: cmp, codepoints: secondRead.codepoints };
  });

  report.ok = true;
  return report;
}

/** 便捷入口：自带 client 的独立运行（自检 / CLI 演示用） */
export async function notepadRoundTripStandalone(opts) {
  const client = opts.client || createUiaClient({ onLog: opts.onLog });
  const ownsClient = !opts.client;
  try {
    return await runNotepadRoundTrip({ ...opts, client });
  } finally {
    if (ownsClient) await client.close();
  }
}
