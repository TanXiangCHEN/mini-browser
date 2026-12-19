/**
 * 多 AI 圆桌 · 密钥保险库
 *
 * 连接令牌 / API Key / 嘉宾令牌不再以明文写进配置文件：
 *   - Windows：DPAPI（CurrentUser）加密，密文绑定当前用户账户；
 *   - 其他平台 / DPAPI 不可用：AES-256-GCM，密钥由本机用户上下文派生，不落密钥文件。
 * 配置文件里只存 `vault:<id>` 引用，密文单独放 secrets.vault（0600）。
 *
 * 保险库失败时不阻断圆桌：open() 遇到无法解密的引用返回空串，调用方按「未配置」处理。
 */
import { spawn, spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

const VAULT_FILE = "secrets.vault";
const ENTROPY = Buffer.from("mini-browser-roundtable-v1", "utf8");
const PROTECT_SCRIPT = `Add-Type -AssemblyName System.Security
$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$entropy=[Text.Encoding]::UTF8.GetBytes('mini-browser-roundtable-v1')
$out=[Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($out))`;
const UNPROTECT_SCRIPT = `Add-Type -AssemblyName System.Security
$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$entropy=[Text.Encoding]::UTF8.GetBytes('mini-browser-roundtable-v1')
$out=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Text.Encoding]::UTF8.GetString($out))`;

function dpapi(script, input) {
  if (process.platform !== "win32") return null;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    input,
    encoding: "utf8",
    windowsHide: true,
    timeout: 8000,
  });
  if (r.error || r.status !== 0) return null;
  return String(r.stdout || "").trim();
}

/**
 * 异步 DPAPI：PowerShell 启动 + Add-Type 约 0.7s，同步版会卡死主进程事件循环
 * （启动时渲染层查配置即触发，首帧被拖到 2s+）。读路径走异步，不阻塞首帧。
 */
function dpapiAsync(script, input) {
  if (process.platform !== "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      resolve(null);
      return;
    }
    let out = "";
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish(null);
    }, 8000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code === 0 ? out.trim() : null));
    try {
      child.stdin.end(input);
    } catch {
      finish(null);
    }
  });
}

/** AES-256-GCM 记录解密（无 DPAPI 的兜底格式） */
function openAes(record) {
  const decipher = createDecipheriv("aes-256-gcm", fallbackKey(), Buffer.from(record.iv, "base64"));
  decipher.setAuthTag(Buffer.from(record.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(record.data, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

/** 无 DPAPI 时的本地派生密钥：同一用户 + 同一台机器稳定，不写盘 */
function fallbackKey() {
  const who = (() => {
    try {
      return userInfo().username;
    } catch {
      return "";
    }
  })();
  return scryptSync(
    [homedir(), who, process.platform, "mini-browser-roundtable"].join("|"),
    ENTROPY,
    32,
  );
}

export function isSecretRef(value) {
  return /^vault:[a-z0-9]+$/i.test(String(value || ""));
}

export function createSecretVault(dir, opts = {}) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const vaultPath = join(dir, VAULT_FILE);
  const onLog = opts.onLog || (() => {});
  const refToPlain = new Map();
  const plainToRef = new Map();
  const pendingOpens = new Map();
  let records = {};

  function load() {
    try {
      if (!existsSync(vaultPath)) return;
      records = JSON.parse(readFileSync(vaultPath, "utf8"))?.records || {};
    } catch (e) {
      onLog("读取密钥保险库失败：" + e?.message);
    }
  }

  function persist() {
    try {
      writeFileSync(vaultPath, JSON.stringify({ version: 1, records }, null, 2) + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      chmodSync(vaultPath, 0o600);
    } catch (e) {
      onLog("写入密钥保险库失败：" + e?.message);
    }
  }

  function seal(plain) {
    const value = String(plain ?? "");
    if (!value) return "";
    if (plainToRef.has(value)) return plainToRef.get(value);
    const id =
      "s" +
      createHash("sha256")
        .update(value + randomBytes(8))
        .digest("hex")
        .slice(0, 24);
    let record;
    const protectedValue = dpapi(PROTECT_SCRIPT, Buffer.from(value, "utf8").toString("base64"));
    if (protectedValue) {
      record = { alg: "dpapi-v1", at: Date.now(), data: protectedValue };
    } else {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", fallbackKey(), iv);
      const enc = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      record = {
        alg: "aes-gcm-v1",
        at: Date.now(),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        data: enc.toString("base64"),
      };
    }
    records[id] = record;
    persist();
    const ref = "vault:" + id;
    plainToRef.set(value, ref);
    refToPlain.set(ref, value);
    return ref;
  }

  function open(ref) {
    const value = String(ref ?? "");
    if (!isSecretRef(value)) return value; // 兼容旧存档里的明文
    if (refToPlain.has(value)) return refToPlain.get(value);
    const record = records[value.slice(6)];
    if (!record) return "";
    try {
      let plain = "";
      if (record.alg === "dpapi-v1") {
        const raw = dpapi(UNPROTECT_SCRIPT, record.data);
        if (!raw) return "";
        plain = raw;
      } else if (record.alg === "aes-gcm-v1") {
        plain = openAes(record);
      } else {
        return "";
      }
      refToPlain.set(value, plain);
      plainToRef.set(plain, value);
      return plain;
    } catch (e) {
      onLog("解密密钥失败：" + e?.message);
      return "";
    }
  }

  /** 异步解密：不阻塞主进程事件循环（启动路径 / IPC 只读查询用）。同引用并发只起一个子进程。 */
  function openAsync(ref) {
    const value = String(ref ?? "");
    if (!isSecretRef(value)) return Promise.resolve(value);
    if (refToPlain.has(value)) return Promise.resolve(refToPlain.get(value));
    const inflight = pendingOpens.get(value);
    if (inflight) return inflight;
    const record = records[value.slice(6)];
    if (!record) return Promise.resolve("");
    const task = (async () => {
      try {
        let plain = "";
        if (record.alg === "dpapi-v1") {
          const raw = await dpapiAsync(UNPROTECT_SCRIPT, record.data);
          if (!raw) return "";
          plain = raw;
        } else if (record.alg === "aes-gcm-v1") {
          plain = openAes(record);
        } else {
          return "";
        }
        refToPlain.set(value, plain);
        plainToRef.set(plain, value);
        return plain;
      } catch (e) {
        onLog("解密密钥失败：" + e?.message);
        return "";
      }
    })();
    pendingOpens.set(value, task);
    task.then(
      () => pendingOpens.delete(value),
      () => pendingOpens.delete(value),
    );
    return task;
  }

  load();
  // 启动预热缓存（ref → 明文）：由异步 openAsync 预先解出，同步 open 直接命中。
  if (opts.seed && typeof opts.seed.forEach === "function") {
    for (const [ref, plain] of opts.seed) {
      if (typeof ref !== "string" || !plain) continue;
      refToPlain.set(ref, plain);
      plainToRef.set(plain, ref);
    }
  }
  return { seal, open, openAsync, vaultPath, isRef: isSecretRef, records: () => records };
}
