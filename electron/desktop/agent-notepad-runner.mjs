/**
 * AI 接线 · 隔离记事本演示执行器
 *
 * 与「打开用户正在编辑的文档」不同：这里只操作**自己创建的临时目录 + 临时文件**。
 * 模型提供的只有正文；路径、文件名、窗口标题片段均由本模块生成，因此：
 *   1. 模型无法借 desktop.notepad 读取或覆盖任意本地文件；
 *   2. 收尾按标题片段精确关窗，不会误伤用户开着的记事本；
 *   3. 失败时保留文件与差异摘要（不含正文）便于排查，不静默清理证据。
 *
 * 流程：建临时文件 → 记事本打开 → 写入 → 回读比对 → Ctrl+S → 磁盘核对 → 关闭。
 * 「重开再读」由 desktop:notepad 自检覆盖；这里优先保证一次调用内可控、可回读。
 */

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  compareWritten,
  saveDocument,
  waitForNotepadWindow,
  bindWindow,
  writeDocument,
} from "./notepad.mjs";

const SEED = "AI-DESKTOP-SEED-DO-NOT-KEEP";
const TITLE_PREFIX = "mb-ai-notepad";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
}

/** 打开记事本：detached + unref，避免窗口随 Node 进程退出而消失。 */
function openWithNotepad(path) {
  const p = spawn("notepad.exe", [path], {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  p.unref();
  return p;
}

function readDisk(path) {
  const buf = readFileSync(path, "utf8");
  return String(buf).replace(/^\uFEFF/, "");
}

/** 文件名与目录都用纯 ASCII，规避 PowerShell 5.1 与地址栏的编码路径问题。 */
function makeTarget(textLength) {
  const dir = mkdtempSync(join(tmpdir(), "mb-ai-desktop-"));
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, "")
    .slice(4, 14);
  const file = join(dir, TITLE_PREFIX + "-" + stamp + "-" + (textLength % 97) + ".txt");
  writeFileSync(file, SEED, "utf8");
  return { dir, file, titlePart: basename(file, ".txt") };
}

/**
 * 真正执行：返回 { ok, compare, codepoints, diskOk, kept, tempDir } 等可审计摘要。
 * 任何一步失败都抛出带 step 的错误，并保留临时目录作为失败证据；
 * 成功且 keepTemp=false 时删除临时目录，避免长期堆积。
 */
export async function runIsolatedNotepadDemo(deps = {}) {
  const client = deps.client;
  if (!client) throw new Error("缺少 UIA 客户端");
  const body = String(deps.text ?? "");
  if (!body.trim()) throw new Error("缺少要写入的正文");
  const settleMs = Number(deps.settleMs) || 500;
  const keepTemp = deps.keepTemp === true;
  const target = makeTarget(body.length);
  const report = { titlePart: target.titlePart, steps: [] };

  const step = async (name, fn) => {
    const t0 = Date.now();
    try {
      const data = await fn();
      report.steps.push({ name, ok: true, ms: Date.now() - t0 });
      return data;
    } catch (e) {
      report.steps.push({ name, ok: false, ms: Date.now() - t0, error: String(e?.message || e) });
      throw Object.assign(new Error("步骤失败：" + name + " — " + (e?.message || e)), {
        step: name,
        report,
      });
    }
  };

  let win = null;
  let succeeded = false;
  try {
    openWithNotepad(target.file);
    const found = await step("open", () => waitForNotepadWindow(client, target.titlePart, 8000));
    win = bindWindow(found, target.titlePart);

    const wrote = await step("write", () => writeDocument(client, body, { settleMs, window: win }));
    await step("verify-after-write", () => {
      const cmp = compareWritten(body, wrote.readBack);
      if (!cmp.ok) {
        const e = new Error("写入后回读不一致（首处差异第 " + cmp.firstDiff + " 字符）");
        e.compare = cmp;
        throw e;
      }
      report.compare = { ok: true };
      report.codepoints = wrote.codepoints;
      return cmp;
    });

    await step("save", async () => {
      await saveDocument(client, { settleMs, window: win });
      await sleep(300);
      return { saved: true };
    });

    const disk = await step("disk-verify", async () => {
      const onDisk = readDisk(target.file);
      const cmp = compareWritten(body, onDisk);
      if (!cmp.ok)
        throw new Error("磁盘内容与写入正文不一致（首处差异第 " + cmp.firstDiff + " 字符）");
      if (onDisk.includes(SEED)) throw new Error("磁盘仍是预置内容，Ctrl+S 未生效");
      return { ok: true, length: onDisk.length };
    });
    report.disk = disk;
    succeeded = true;
  } finally {
    if (win) {
      await client.closeWindow(win, { settleMs: 300 }).catch(() => {});
      await sleep(250);
    }
    // 成功且未要求保留 → 删除临时目录；失败则保留，作为可排查证据（不含正文回显）。
    let kept = true;
    if (succeeded && !keepTemp) {
      try {
        rmSync(target.dir, { recursive: true, force: true });
        kept = false;
      } catch {
        kept = true;
      }
    }
    report.kept = kept;
    report.tempDir = kept ? target.dir : "";
  }

  report.ok = true;
  return report;
}
