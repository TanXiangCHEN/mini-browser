/**
 * S2 · 5 字段 cron 表达式与 IANA 时区（纯函数，零依赖）
 *
 * 支持：分 时 日 月 周，字段内 星号、n、a-b、星号/n、a-b/n、a,b,c；
 * 周字段 0 与 7 都表示周日。日/周同时受限时按 POSIX cron 的 OR 语义。
 *
 * 时区只认 IANA 名称（Asia/Shanghai、UTC、America/New_York…），用 Intl 做
 * wall-clock ↔ UTC 转换，不引入依赖；DST 跳过的时刻视为不存在并跳过。
 * 本模块不碰 Electron / SQLite / 网络，自检可直接调用。
 */

const FIELD_SPECS = [
  ["minute", 0, 59],
  ["hour", 0, 23],
  ["dom", 1, 31],
  ["month", 1, 12],
  ["dow", 0, 7],
];

const formatterCache = new Map();

function parseField(raw, min, max) {
  const set = new Set();
  for (const part of String(raw).split(",")) {
    if (!part) return null;
    const bits = part.split("/");
    if (bits.length > 2) return null;
    let base = bits[0];
    let step = 1;
    if (bits.length === 2) {
      if (!/^\d+$/.test(bits[1])) return null;
      step = Number(bits[1]);
      if (!Number.isInteger(step) || step < 1 || step > max - min + 1) return null;
    }
    let lo;
    let hi;
    if (base === "*") {
      lo = min;
      hi = max;
    } else if (/^\d+$/.test(base)) {
      lo = Number(base);
      hi = lo;
    } else if (/^(\d+)-(\d+)$/.test(base)) {
      const m = base.match(/^(\d+)-(\d+)$/);
      lo = Number(m[1]);
      hi = Number(m[2]);
      if (lo > hi) return null;
    } else {
      return null;
    }
    if (lo < min || hi > max) return null;
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return set;
}

/** 解析 cron 表达式。fail-closed：字段数、字符、越界、空列表任一不合法即拒绝。 */
export function parseCron(expr) {
  const raw = String(expr ?? "").trim();
  if (!raw || raw.length > 120) return { ok: false, code: "BAD_CRON", error: "cron 表达式不合法" };
  const parts = raw.split(/\s+/);
  if (parts.length !== 5)
    return { ok: false, code: "BAD_CRON", error: "cron 必须是 5 个字段：分 时 日 月 周" };
  const fields = {};
  const wildcards = {};
  for (let i = 0; i < FIELD_SPECS.length; i++) {
    const [name, min, max] = FIELD_SPECS[i];
    const set = parseField(parts[i], min, max);
    if (!set || !set.size) return { ok: false, code: "BAD_CRON", error: `cron 字段 ${name} 不合法` };
    fields[name] = set;
    wildcards[name] = parts[i] === "*";
  }
  // 7 是周日的另一种写法，归一化到 0，避免 nextCronAt 漏判
  if (fields.dow.has(7)) {
    fields.dow.add(0);
    fields.dow.delete(7);
  }
  return { ok: true, fields, wildcards, expr: raw };
}

/** IANA 时区校验：只接受简短的安全名字，再由 Intl 实际解析一次。 */
export function isIanaTimeZone(tz) {
  const s = String(tz ?? "").trim();
  if (!s || s.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(s)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: s }).format(0);
    return true;
  } catch {
    return false;
  }
}

function formatterFor(tz) {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(tz, f);
  }
  return f;
}

/** 某个 UTC 时刻在目标时区下的 wall-clock 字段。 */
export function zonedParts(ts, tz) {
  const out = {};
  for (const p of formatterFor(tz).formatToParts(new Date(ts))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return out;
}

/** wall-clock → UTC；DST 跳过导致目标时刻不存在时返回 null（不制造误触发）。 */
function wallClockToUtc(year, month, day, hour, minute, tz) {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let i = 0; i < 4; i++) {
    const p = zonedParts(guess, tz);
    if (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === hour &&
      p.minute === minute
    )
      return guess;
    const actual = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const delta = target - actual;
    if (Math.abs(delta) >= 86400000) return null;
    guess += delta;
  }
  return null;
}

function dayMatches(fields, wildcards, year, month, day) {
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const domHit = fields.dom.has(day);
  const dowHit = fields.dow.has(weekday);
  if (wildcards.dom && wildcards.dow) return true;
  if (wildcards.dom) return dowHit;
  if (wildcards.dow) return domHit;
  return domHit || dowHit; // POSIX：两者都受限时取并集
}

/**
 * 计算 afterMs 之后（含整分钟边界）下一次触发的 UTC 毫秒。
 * @returns {{ok:true, at:number}|{ok:false, code:string, error:string}}
 */
export function nextCronAt(expr, tz, afterMs = Date.now()) {
  const parsed = parseCron(expr);
  if (!parsed.ok) return parsed;
  const zone = String(tz ?? "Asia/Shanghai").trim();
  if (!isIanaTimeZone(zone))
    return { ok: false, code: "BAD_TIMEZONE", error: "时区必须是 IANA 名称，如 Asia/Shanghai" };
  const base = Number(afterMs);
  if (!Number.isFinite(base))
    return { ok: false, code: "BAD_TIME", error: "基准时间不合法" };
  const start = Math.floor(base / 60000) * 60000 + 60000;
  const p = zonedParts(start, zone);
  let year = p.year;
  let month = p.month;
  let day = p.day;
  const hours = [...parsed.fields.hour].sort((a, b) => a - b);
  const minutes = [...parsed.fields.minute].sort((a, b) => a - b);
  // 最多扫两年：像 2 月 30 日这种永不命中的表达式要明确报错，不能死循环
  for (let iter = 0; iter < 366 * 2; iter++) {
    if (
      parsed.fields.month.has(month) &&
      dayMatches(parsed.fields, parsed.wildcards, year, month, day)
    ) {
      for (const h of hours) {
        for (const mi of minutes) {
          const at = wallClockToUtc(year, month, day, h, mi, zone);
          if (at !== null && at >= start) return { ok: true, at };
        }
      }
    }
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
  return { ok: false, code: "NO_MATCH", error: "两年内没有匹配的触发时间" };
}
