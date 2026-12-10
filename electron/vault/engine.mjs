/**
 * 本地密码保险库（P1）。
 *
 * 设计底线：
 *   - 密码永不明文落盘。scrypt(master) 派生 32 字节密钥，AES-256-GCM 加密整个条目表；
 *     verifier 单独加密一段固定魔数，用于校验主密码而不用存哈希。
 *   - 密钥只在解锁后的内存中存在，自动锁定 / 手动锁定立即丢弃。
 *   - 页面捕获只在表单提交时由内容脚本上报候选，且必须经用户确认才落盘；
 *     明文只驻留主进程内存，确认后立刻加密写入并丢弃，绝不进日志或渲染层。
 *   - 填充按 eTLD+1 绑定：条目 site 与当前页 site 不一致一律拒绝，避免给仿冒站送凭据；
 *     若本地信誉引擎判定该域名有风险，同样拒绝。
 *   - 直接查看必须经 reveal() 且保险库处于解锁态；UI 侧默认隐藏、限时自动关闭。
 *   - 零网络、零第三方依赖，纯 node:crypto + node:fs。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomInt, createCipheriv, createDecipheriv, scryptSync } from "node:crypto";
import { extractEtld1, normalizeHost } from "../reputation/heuristics.mjs";

const FILE = "vault.json";
const MAGIC = "minibrowser-vault-v1";
const KDF = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const AUTO_LOCK_OPTIONS = [0, 60000, 300000, 600000, 1800000];
const DEFAULT_SETTINGS = Object.freeze({ autoSave: true, autoFill: true, saveMode: "ask" });
const CHARSETS = {
  lower: "abcdefghijkmnopqrstuvwxyz",
  upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
  digit: "23456789",
  symbol: "!@#$%^&*()-_=+[]{}:,.?",
};

/** URL / 主机名 → 注册域名（eTLD+1），本地 file: 页返回空串。 */
export function siteOf(urlOrHost) {
  let host = String(urlOrHost || "").trim();
  if (!host) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) {
    try {
      host = new URL(host).hostname;
    } catch {
      return "";
    }
  }
  if (host.startsWith("data:") || host.startsWith("about:")) return "";
  const h = normalizeHost(host);
  // IP / localhost 没有「注册域名」概念，原样返回，避免被 eTLD+1 逻辑切成 0.1
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h) || h === "localhost" || h.startsWith("[")) return h;
  return extractEtld1(h).etld1;
}

/** 用加密学安全随机数生成强密码，每类至少一位，无模偏差。 */
export function generatePassword(opts = {}) {
  const len = Math.min(64, Math.max(8, Number(opts.length) || 20));
  const groups = [
    CHARSETS.lower,
    CHARSETS.upper,
    ...(opts.noSymbols ? [] : [CHARSETS.digit, CHARSETS.symbol]),
    CHARSETS.digit,
  ];
  const all = [...new Set(groups)].join("");
  const pick = (s) => s[randomInt(0, s.length)];
  const out = groups.map(pick);
  while (out.length < len) out.push(pick(all));
  // Fisher–Yates 打乱，避免「前 N 位必是各类首字母」的结构性弱点
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join("");
}

function derive(master, saltHex) {
  return scryptSync(String(master), Buffer.from(saltHex, "hex"), 32, KDF);
}

function seal(key, plainText) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(plainText, "utf8"), c.final()]);
  return {
    iv: iv.toString("hex"),
    tag: c.getAuthTag().toString("hex"),
    data: data.toString("hex"),
  };
}

function unseal(key, box) {
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "hex"));
  d.setAuthTag(Buffer.from(box.tag, "hex"));
  return Buffer.concat([d.update(Buffer.from(box.data, "hex")), d.final()]).toString("utf8");
}

/**
 * 页面内填充脚本（返回可序列化结果，由 webContents.executeJavaScript 执行）。
 * 用原型上的原生 setter 赋值再派发 input/change，React / Vue 受控输入也能感知。
 */
export function buildFillScript(entry, opts = {}) {
  const payload = JSON.stringify({
    username: String(entry?.username || ""),
    password: String(entry?.password || ""),
  });
  return `(() => {
  const cred = ${payload};
  const onlyEmpty = ${opts.onlyEmpty === true};
  const set = (el, val) => {
    if (!el || !val) return false;
    // 自动填充模式下不覆盖用户已输入的内容
    if (onlyEmpty && String(el.value || '').length) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    try { if (desc && desc.set) desc.set.call(el, val); else el.value = val; }
    catch { el.value = val; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return !!el.offsetParent && r.width > 0 && r.height > 0;
  };
  const pws = Array.from(document.querySelectorAll('input[type="password"]'));
  const pw = pws.find(visible) || pws[0];
  if (!pw) return { ok: false, reason: '页面上没有密码输入框' };
  const scope = pw.form || document;
  const users = Array.from(scope.querySelectorAll('input')).filter((el) =>
    el !== pw && /^(text|email|tel|username)$/i.test(el.type || 'text') &&
    /user|name|mail|phone|account|login|id/i.test((el.name || '') + (el.id || '') + (el.autocomplete || '')));
  const user = users.find(visible) || users[0] || null;
  const filled = [];
  if (set(pw, cred.password)) filled.push('password');
  if (user && set(user, cred.username)) filled.push('username');
  try { pw.focus(); } catch {}
  return { ok: true, filled, site: location.hostname };
})()`;
}

export function createVaultEngine({ dir, reputation = null, now = () => Date.now() } = {}) {
  if (!dir) throw new Error("vault: 缺少 dir");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, FILE);

  let key = null;
  let entries = [];
  let lastActivity = 0;
  let autoLockMs = 600000;
  let settings = { ...DEFAULT_SETTINGS };

  function readDisk() {
    if (!existsSync(file)) return null;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (raw?.v !== 1 || !raw.kdf?.salt || !raw.verifier || !raw.payload) return null;
      return raw;
    } catch {
      return null;
    }
  }

  function writeDisk(keyToUse) {
    const raw = readDisk();
    const saltHex = raw?.kdf?.salt || randomBytes(16).toString("hex");
    const box = {
      v: 1,
      kdf: { salt: saltHex, ...KDF },
      verifier: seal(keyToUse, MAGIC),
      payload: seal(keyToUse, JSON.stringify(entries)),
      meta: {
        autoLockMs,
        settings: { ...settings },
        updatedAt: new Date().toISOString(),
        count: entries.length,
      },
    };
    writeFileSync(file, JSON.stringify(box), { encoding: "utf8", mode: 0o600 });
  }

  function touch() {
    if (!key) return false;
    if (autoLockMs > 0 && now() - lastActivity > autoLockMs) {
      lock();
      return false;
    }
    lastActivity = now();
    return true;
  }

  function lock() {
    if (key) key.fill(0);
    key = null;
    entries = [];
    lastActivity = 0;
  }

  function getState() {
    const raw = readDisk();
    return {
      exists: !!raw,
      initialized: !!raw,
      locked: !key,
      count: key ? entries.length : (raw?.meta?.count ?? 0),
      autoLockMs: raw?.meta?.autoLockMs ?? autoLockMs,
      autoLockOptions: AUTO_LOCK_OPTIONS,
      settings: { ...settings },
      sites: key ? [...new Set(entries.map((e) => e.site))].sort() : [],
    };
  }

  function setup(master) {
    if (String(master || "").length < 8) return { ok: false, error: "主密码至少 8 位" };
    if (readDisk()) return { ok: false, error: "保险库已存在，请直接解锁" };
    const salt = randomBytes(16).toString("hex");
    key = derive(master, salt);
    // 先落一次盘把 salt 固定下来，再用同一密钥写正式内容
    writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        kdf: { salt, ...KDF },
        verifier: seal(key, MAGIC),
        payload: seal(key, "[]"),
        meta: {
          autoLockMs,
          settings: { ...settings },
          updatedAt: new Date().toISOString(),
          count: 0,
        },
      }),
      { encoding: "utf8", mode: 0o600 },
    );
    entries = [];
    lastActivity = now();
    return { ok: true, state: getState() };
  }

  function unlock(master) {
    const raw = readDisk();
    if (!raw) return { ok: false, error: "保险库尚未建立" };
    const candidate = derive(String(master || ""), raw.kdf.salt);
    try {
      const magic = unseal(candidate, raw.verifier);
      if (magic !== MAGIC) throw new Error("mismatch");
      const list = JSON.parse(unseal(candidate, raw.payload));
      if (!Array.isArray(list)) throw new Error("bad payload");
      key = candidate;
      entries = list;
      autoLockMs = raw.meta?.autoLockMs ?? 600000;
      settings = { ...DEFAULT_SETTINGS, ...(raw.meta?.settings || {}) };
      lastActivity = now();
      return { ok: true, state: getState() };
    } catch {
      candidate.fill(0);
      return { ok: false, error: "主密码不正确或保险库已损坏" };
    }
  }

  function setAutoLock(ms) {
    const n = Number(ms);
    autoLockMs = AUTO_LOCK_OPTIONS.includes(n) ? n : 600000;
    if (key) writeDisk(key);
    return { ok: true, autoLockMs };
  }

  /** 自动保存 / 自动填充开关：只接受布尔与白名单模式，避免把任意对象写进 vault.json。 */
  function setSettings(patch) {
    if (!touch()) return { ok: false, error: "保险库已锁定" };
    for (const k of ["autoSave", "autoFill"]) {
      if (patch?.[k] !== undefined) settings[k] = !!patch[k];
    }
    if (patch?.saveMode === "ask" || patch?.saveMode === "silent") {
      settings.saveMode = patch.saveMode;
    }
    writeDisk(key);
    return { ok: true, settings: { ...settings }, state: getState() };
  }

  /**
   * 提交确认后的落盘：同站点 + 同用户名视为同一条登录，覆盖更新而不是反复新增。
   * 空用户名不写入——没有用户名的凭据没有可靠的去重键。
   */
  function upsert(input) {
    if (!touch()) return { ok: false, error: "保险库已锁定" };
    const url = String(input?.url || "").trim();
    const site = siteOf(url) || siteOf(input?.site || "");
    if (!site) return { ok: false, error: "站点不合法" };
    const username = String(input?.username || "").trim();
    const password = String(input?.password || "");
    if (!username || !password) return { ok: false, error: "用户名或密码为空" };
    const ts = now();
    const hit = entries.find(
      (e) => e.site === site && String(e.username || "").trim() === username,
    );
    if (hit) {
      hit.password = password;
      hit.url = url || hit.url;
      if (input?.note) hit.note = String(input.note).slice(0, 200);
      hit.updatedAt = ts;
    } else {
      entries.push({
        id: randomBytes(9).toString("hex"),
        site,
        url,
        username,
        password,
        note: String(input?.note || "").slice(0, 200),
        createdAt: ts,
        updatedAt: ts,
      });
    }
    writeDisk(key);
    return { ok: true, updated: !!hit, state: getState() };
  }

  /** 直接查看：只在解锁态返回明文，调用方必须经可信 UI 通道且不写入任何日志。 */
  function reveal(id) {
    if (!touch()) return { ok: false, error: "保险库已锁定" };
    const e = entries.find((x) => x.id === id);
    if (!e) return { ok: false, error: "条目不存在" };
    return { ok: true, username: e.username, password: e.password, site: e.site };
  }

  /** UI 列表：密码字段留空，避免明文在渲染进程里常驻。 */
  function listForUI() {
    if (!touch()) return null;
    return entries
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((e) => ({
        id: e.id,
        site: e.site,
        url: e.url,
        username: e.username,
        note: e.note,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        password: "",
      }));
  }

  function add(input) {
    if (!touch()) return { ok: false, error: "保险库已锁定" };
    const url = String(input?.url || "").trim();
    const site = siteOf(url) || siteOf(input?.site || "");
    if (!site) return { ok: false, error: "请填写合法网址（用于绑定站点，防止填到仿冒站）" };
    const password = String(input?.password || "");
    if (!password) return { ok: false, error: "密码不能为空" };
    const ts = now();
    const entry = {
      id: randomBytes(9).toString("hex"),
      site,
      url,
      username: String(input?.username || ""),
      password,
      note: String(input?.note || "").slice(0, 200),
      createdAt: ts,
      updatedAt: ts,
    };
    entries.push(entry);
    writeDisk(key);
    return { ok: true, id: entry.id, state: getState() };
  }

  function update(id, patch) {
    if (!touch()) return { ok: false, error: "保险库已锁定" };
    const e = entries.find((x) => x.id === id);
    if (!e) return { ok: false, error: "条目不存在" };
    if (patch?.url !== undefined) {
      const site = siteOf(patch.url);
      if (!site) return { ok: false, error: "网址不合法" };
      e.url = String(patch.url);
      e.site = site;
    }
    for (const k of ["username", "password", "note"]) {
      if (patch?.[k] !== undefined && patch[k] !== "") e[k] = String(patch[k]);
    }
    e.updatedAt = now();
    writeDisk(key);
    return { ok: true, state: getState() };
  }

  function remove(id) {
    if (!touch()) return { ok: false, error: "保险库已锁定" };
    const before = entries.length;
    entries = entries.filter((x) => x.id !== id);
    writeDisk(key);
    return { ok: entries.length < before, state: getState() };
  }

  function destroy() {
    lock();
    try {
      rmSync(file, { force: true });
    } catch {
      /* 忽略 */
    }
    return { ok: true, state: getState() };
  }

  /** 按站点找条目（脱敏），供 UI 展示可填充列表。 */
  function matches(url) {
    if (!touch()) return [];
    const site = siteOf(url);
    if (!site) return [];
    return listForUI().filter((e) => e.site === site);
  }

  /**
   * 填充前的最后一道闸：站点必须一致，且本地信誉不得判为风险域名。
   * 返回 { ok, script } 或 { ok:false, error }，绝不把密码交给渲染进程。
   */
  function fillVerdict(url, id, opts = {}) {
    if (!touch()) return { ok: false, error: "保险库已锁定，请先解锁" };
    const site = siteOf(url);
    if (!site) return { ok: false, error: "当前页面不是可识别的网站" };
    const entry = entries.find((x) => x.id === id);
    if (!entry) return { ok: false, error: "条目不存在" };
    if (entry.site !== site) {
      return { ok: false, error: `站点不匹配：凭据属于 ${entry.site}，当前是 ${site}，已拒绝填充` };
    }
    try {
      const verdict = reputation?.check?.(url);
      if (verdict?.blocked) {
        return {
          ok: false,
          error: `本地信誉判定 ${site} 有风险，已拒绝自动填充（${verdict.reason || verdict.category}）`,
        };
      }
    } catch {
      /* 信誉引擎不可用时不影响正常填充 */
    }
    return { ok: true, script: buildFillScript(entry, opts), site };
  }

  return {
    getState,
    setup,
    unlock,
    lock,
    setAutoLock,
    setSettings,
    listForUI,
    reveal,
    upsert,
    add,
    update,
    remove,
    destroy,
    matches,
    fillVerdict,
    siteOf,
    generatePassword,
  };
}
