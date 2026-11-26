/**
 * 账号身份 · 令牌保险库
 *
 * 为什么单独做：账号访问令牌属于长期凭据，绝不能落在渲染层 localStorage
 * （XSS / 页面脚本可读），也不该明文写进 userData。这里沿用圆桌密钥保险库的
 * 成熟方案：Windows 用 DPAPI（CurrentUser）绑定当前用户，其他平台用本机
 * scrypt 派生密钥 + AES-256-GCM；密文 0600 落盘，配置里只留 vault:<id> 引用。
 *
 * 与圆桌保险库的边界：不共用文件、不共用熵值。两套凭据的泄露半径要分开，
 * 一个被攻破不应该顺带解出另一个。
 *
 * 零 npm 运行依赖：只用 node:crypto / node:fs / node:child_process。
 */
import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

const VAULT_FILE = "identity.vault";
const ENTROPY = Buffer.from("mini-browser-account-v1", "utf8");
const PROTECT_SCRIPT = `Add-Type -AssemblyName System.Security
$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$entropy=[Text.Encoding]::UTF8.GetBytes('mini-browser-account-v1')
$out=[Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($out))`;
const UNPROTECT_SCRIPT = `Add-Type -AssemblyName System.Security
$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$entropy=[Text.Encoding]::UTF8.GetBytes('mini-browser-account-v1')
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

function fallbackKey() {
  const who = (() => {
    try {
      return userInfo().username;
    } catch {
      return "";
    }
  })();
  return scryptSync(
    [homedir(), who, process.platform, "mini-browser-account"].join("|"),
    ENTROPY,
    32,
  );
}

export function createIdentityVault(dir, opts = {}) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const vaultPath = join(dir, VAULT_FILE);
  const onLog = opts.onLog || (() => {});
  const decrypted = new Map();
  let records = {};

  function load() {
    try {
      if (!existsSync(vaultPath)) return;
      records = JSON.parse(readFileSync(vaultPath, "utf8"))?.records || {};
    } catch (e) {
      onLog("读取身份保险库失败：" + (e?.message || e));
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
      onLog("写入身份保险库失败：" + (e?.message || e));
    }
  }

  function seal(plain) {
    const value = String(plain ?? "");
    if (!value) return "";
    const protectedValue = dpapi(PROTECT_SCRIPT, Buffer.from(value, "utf8").toString("base64"));
    let record;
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
    const id =
      "i" +
      createHash("sha256")
        .update(value + randomBytes(8))
        .digest("hex")
        .slice(0, 24);
    records[id] = record;
    persist();
    const ref = "vault:" + id;
    decrypted.set(ref, value);
    return ref;
  }

  function open(ref) {
    const value = String(ref ?? "");
    if (!/^vault:[a-z0-9]+$/i.test(value)) return "";
    if (decrypted.has(value)) return decrypted.get(value);
    const record = records[value.slice(6)];
    if (!record) return "";
    try {
      let plain = "";
      if (record.alg === "dpapi-v1") {
        plain = dpapi(UNPROTECT_SCRIPT, record.data) || "";
      } else if (record.alg === "aes-gcm-v1") {
        const decipher = createDecipheriv(
          "aes-256-gcm",
          fallbackKey(),
          Buffer.from(record.iv, "base64"),
        );
        decipher.setAuthTag(Buffer.from(record.tag, "base64"));
        plain = Buffer.concat([
          decipher.update(Buffer.from(record.data, "base64")),
          decipher.final(),
        ]).toString("utf8");
      }
      if (plain) decrypted.set(value, plain);
      return plain;
    } catch (e) {
      onLog("解密身份令牌失败：" + (e?.message || e));
      return "";
    }
  }

  function forget(ref) {
    const value = String(ref ?? "");
    if (!/^vault:[a-z0-9]+$/i.test(value)) return;
    decrypted.delete(value);
    const id = value.slice(6);
    if (records[id]) {
      delete records[id];
      persist();
    }
  }

  load();
  return { seal, open, forget, vaultPath, recordCount: () => Object.keys(records).length };
}
