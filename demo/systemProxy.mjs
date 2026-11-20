// 系统代理解析（只读）：读取 Windows「Internet 设置」里的系统代理，
// 让引擎的服务端抓取（/proxy 的「内部打开」）跟随用户已开启的代理工具。
// 只读注册表、只做字符串解析，绝不改任何系统设置。
import { execSync } from "node:child_process";

const REG_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

/**
 * Windows ProxyServer 的取值有两种形态：
 *   "127.0.0.1:7890"                      —— 对所有协议生效
 *   "ftp=…;http=…;https=…;socks=…"        —— 按协议分别配置
 * 统一归一成 "http://host:port"；只有 socks（HTTP 客户端无法直接用）或解析失败返回 null。
 */
export function parseProxyServer(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.includes("=")) {
    const parts = s.split(";").map((x) => x.trim());
    // 优先 https=，其次 http=（Windows 会把两者都写上，https 才是 fetch 用的）
    const pick =
      parts.find((x) => x.startsWith("https=")) ||
      parts.find((x) => x.startsWith("http="));
    if (!pick) return null;
    const v = pick.slice(pick.indexOf("=") + 1).trim();
    return v ? `http://${v}` : null;
  }
  if (/^https?:\/\//i.test(s)) return s;
  return `http://${s}`;
}

/** 读注册表系统代理；未开启 / 值缺失 / 非 Windows 一律返回 null（调用方按直连处理） */
export function detectWindowsSystemProxy() {
  if (process.platform !== "win32") return null;
  try {
    const enable = execSync(`reg query "${REG_KEY}" /v ProxyEnable`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enable)) return null;
    const server = execSync(`reg query "${REG_KEY}" /v ProxyServer`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const m = server.match(/ProxyServer\s+REG_SZ\s+(\S+)/i);
    return m ? parseProxyServer(m[1]) : null;
  } catch {
    return null;
  }
}
