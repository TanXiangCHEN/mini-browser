/**
 * 毕设包云后端 · 零存储核心（纯函数，零依赖，不碰 fs / net / 日志）
 *
 * 契约（A 纯计数口径，见 MiniBrowser-毕设包多人运行规划-20261212.md）：
 *   - 服务端只做「更新分发 + 请求计数」，不存任何用户数据、不落盘、不写访问日志
 *   - 每次 GET /latest.json 内存整数 +1；不记 IP / UA / 时间戳 / 版本 / 路径
 *   - 进程重启计数归零；/count 仅回环可读
 *
 * 本文件全部是纯函数或内存态工厂，便于在无网络的门禁里直接单测。
 */

/**
 * A 纯计数器：只有一个内存整数。
 * bump() 刻意不接收任何参数——从结构上杜绝把 ip/ua/time 写进计数。
 */
export function createCounter() {
  let count = 0;
  return {
    /** 每次调用 +1，不接收任何请求信息 */
    bump() {
      count += 1;
      return count;
    },
    /** 读取当前累计值（不自增） */
    value() {
      return count;
    },
    /** 仅供测试/重启模拟：归零 */
    reset() {
      count = 0;
    },
  };
}

/**
 * 回环地址判定：/count 只允许本机读取。
 * 覆盖 IPv4 127.0.0.0/8、IPv6 ::1、IPv4-mapped ::ffff:127.0.0.1。
 */
export function isLoopback(address) {
  if (typeof address !== 'string' || address.length === 0) return false;
  const a = address.trim().toLowerCase();
  if (a === '::1') return true;
  const mapped = a.startsWith('::ffff:') ? a.slice(7) : a;
  return /^127(?:\.\d{1,3}){3}$/.test(mapped);
}

/**
 * 安装包文件名防护：只接受「纯文件名 + .exe/.msi」白名单后缀。
 * 拒绝路径穿越（..、/、\）、绝对路径、空名、过长名、控制字符。
 */
const SAFE_INSTALLER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.(exe|msi)$/i;
export function safeInstallerName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 200) return null;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return null;
  if (name.includes('..')) return null;
  if (/[\x00-\x1f\x7f]/.test(name)) return null;
  if (!SAFE_INSTALLER.test(name)) return null;
  return name;
}

/** 清单里合法的安装包地址：仅 http(s)，且必须指向 installers/ 路径（直发护栏） */
export function validInstallerUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return /\/installers\/[^/]+$/.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * 清单格式校验：验证远程 latest.json 具备客户端消费所需的最小字段集。
 * 客户端 update-center.mjs 的 fetchLatest / resolveInstaller 依赖这些字段。
 */
export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: '清单不是对象' };
  }
  if (typeof manifest.app !== 'string' || manifest.app.length === 0) {
    return { ok: false, reason: '缺少 app' };
  }
  if (!Number.isInteger(manifest.buildSeq) || manifest.buildSeq < 0) {
    return { ok: false, reason: 'buildSeq 非法' };
  }
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+/.test(manifest.version)) {
    return { ok: false, reason: 'version 非法' };
  }
  const sha = manifest.sha256;
  if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/i.test(sha)) {
    return { ok: false, reason: 'sha256 非法' };
  }
  if (!Number.isInteger(manifest.size) || manifest.size <= 0) {
    return { ok: false, reason: 'size 非法' };
  }
  // 二选一：远程 installerUrl 或本地 installerFile（至少一个存在）
  const hasUrl = typeof manifest.installerUrl === 'string' && manifest.installerUrl.length > 0;
  const hasFile = typeof manifest.installerFile === 'string' && manifest.installerFile.length > 0;
  if (!hasUrl && !hasFile) {
    return { ok: false, reason: '缺少 installerUrl / installerFile' };
  }
  if (hasUrl && !validInstallerUrl(manifest.installerUrl)) {
    return { ok: false, reason: 'installerUrl 非法' };
  }
  return { ok: true, reason: '' };
}

/**
 * 单 IP 并发闸门（纯内存，不落盘、不记日志）。
 * 仅限制「同时进行的下载数」，不记录IP到磁盘、不用于统计人数。
 */
export function createConcurrencyGuard({ maxPerIp = 2 } = {}) {
  const active = new Map();
  return {
    /** 尝试占用一个名额；返回 release 函数，超限返回 null */
    acquire(ip) {
      const key = typeof ip === 'string' && ip.length ? ip : 'unknown';
      const current = active.get(key) || 0;
      if (current >= maxPerIp) return null;
      active.set(key, current + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (active.get(key) || 1) - 1;
        if (left <= 0) active.delete(key);
        else active.set(key, left);
      };
    },
    /** 当前某 IP 占用数（测试/诊断用） */
    activeOf(ip) {
      return active.get(ip) || 0;
    },
    maxPerIp,
  };
}

/**
 * 字节限速器（令牌桶，纯内存）。
 * take(bytes) 返回需要等待的毫秒数；调用方据此 sleep 后再写，实现节流。
 */
export function createByteLimiter({ bytesPerSecond = 2 * 1024 * 1024 } = {}) {
  let tokens = bytesPerSecond;
  let last = Date.now();
  return {
    /** 消费 bytes 字节，返回应等待毫秒数（>=0） */
    take(bytes) {
      const now = Date.now();
      tokens = Math.min(bytesPerSecond, tokens + ((now - last) / 1000) * bytesPerSecond);
      last = now;
      if (tokens >= bytes) {
        tokens -= bytes;
        return 0;
      }
      const deficit = bytes - tokens;
      tokens = 0;
      return Math.ceil((deficit / bytesPerSecond) * 1000);
    },
    bytesPerSecond,
  };
}
